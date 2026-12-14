CREATE TABLE blueprint_run_input (
    run_id uuid PRIMARY KEY REFERENCES agent_task_queue(id) ON DELETE CASCADE,
    issue_id uuid NOT NULL REFERENCES issue(id) ON DELETE CASCADE,
    workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    captured_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    changed_at timestamptz,
    snapshot jsonb NOT NULL
);
CREATE INDEX blueprint_run_input_issue ON blueprint_run_input(issue_id,captured_at DESC,run_id DESC);
CREATE INDEX blueprint_run_input_materials ON blueprint_run_input USING gin ((snapshot->'attachment_ids'));

CREATE FUNCTION blueprint_current_run_input(task uuid, workspace uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
    WITH RECURSIVE published AS MATERIALIZED (
        SELECT v.id,v.number,v.graph FROM issue i JOIN project_blueprint_version v
          ON v.workspace_id=i.workspace_id AND v.project_id=i.project_id
        WHERE i.id=$1 AND i.workspace_id=$2 ORDER BY v.number DESC LIMIT 1
    ), graph_edges AS MATERIALIZED (
        SELECT e.upstream,e.downstream FROM issue i
        CROSS JOIN LATERAL blueprint_issue_edges(i.workspace_id,i.project_id) e
        WHERE i.id=$1 AND i.workspace_id=$2
    ), ancestors(id,depth) AS (
        SELECT upstream,1 FROM graph_edges WHERE downstream=$1
        UNION
        SELECT e.upstream,a.depth+1 FROM ancestors a JOIN graph_edges e ON e.downstream=a.id
        WHERE a.depth<100
    ), source AS (
        SELECT id,min(depth) AS depth FROM ancestors GROUP BY id
    ), versions AS MATERIALIZED (
        SELECT i.id,i.title,i.number,s.depth,latest.version,latest.attachments,latest.decided_at
        FROM source s JOIN issue i ON i.id=s.id AND i.workspace_id=$2 AND i.status='done'
        JOIN LATERAL (
            SELECT r.version,r.attachments,r.decided_at,r.decision FROM issue_delivery_review r
            WHERE r.issue_id=i.id ORDER BY version DESC LIMIT 1
        ) latest ON latest.decision IN ('approved','completed')
        WHERE NOT EXISTS(SELECT 1 FROM blueprint_prerequisite_review pending WHERE pending.issue_id=i.id)
    ), files AS MATERIALIZED (
        SELECT v.id,v.title,v.number,v.depth,v.version,v.decided_at,f->>'id' AS file_id,f->>'name' AS name
        FROM versions v CROSS JOIN LATERAL jsonb_array_elements(v.attachments) f
        JOIN LATERAL jsonb_array_elements(issue_delivery_files(v.id)) live ON live->>'id'=f->>'id'
    )
    SELECT jsonb_build_object(
        'version_id',v.id,'version',v.number,'project_id',p.id,'project_title',p.title,
        'project_goal',coalesce(p.description,''),'project_spec_revision',p.updated_at,
        'issue_id',i.id,'title',i.title,'description',coalesce(i.description,''),
        'upstream_ids',coalesce((SELECT jsonb_agg(id ORDER BY id) FROM source),'[]'),
        'materials',coalesce((
            SELECT jsonb_agg(jsonb_build_object('id',file_id,'name',name,'issueId',id,'title',title,'number',number,
                'depth',depth,'version',version,'approvedAt',decided_at) ORDER BY depth,number,name,file_id) FROM files
        ),'[]'),
        'attachment_ids',coalesce((SELECT jsonb_agg(DISTINCT file_id) FROM files),'[]'))
    FROM issue i JOIN project p ON p.id=i.project_id AND p.workspace_id=i.workspace_id
    LEFT JOIN published v ON true WHERE i.id=$1 AND i.workspace_id=$2;
$$;

-- Capture at the common daemon dispatch boundary. Reoffers of the same run
-- retain their input. A separately queued retry receives its own snapshot.
CREATE FUNCTION freeze_blueprint_run_input() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    ws uuid;
    inputs jsonb;
    verified jsonb;
BEGIN
    IF NEW.issue_id IS NULL OR NEW.status NOT IN ('dispatched','running')
        OR EXISTS(SELECT 1 FROM blueprint_run_input WHERE run_id=NEW.id) THEN
        RETURN NEW;
    END IF;
    IF TG_OP='UPDATE' AND OLD.status='running' THEN RETURN NEW; END IF;
    SELECT workspace_id INTO ws FROM issue WHERE id=NEW.issue_id;
    inputs := blueprint_current_run_input(NEW.issue_id,ws);
    IF inputs IS NULL THEN RETURN NEW; END IF;
    -- Serialize attachment removal with capture. Fail fast rather than
    -- waiting behind a write that may also need this queue row.
    PERFORM id FROM attachment
    WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(inputs->'attachment_ids'))
    ORDER BY id FOR SHARE NOWAIT;
    verified := blueprint_current_run_input(NEW.issue_id,ws);
    IF verified IS DISTINCT FROM inputs THEN
        RAISE EXCEPTION '蓝图运行输入正在更新，请重试' USING ERRCODE='40001';
    END IF;
    INSERT INTO blueprint_run_input(run_id,issue_id,workspace_id,snapshot)
    VALUES (NEW.id,NEW.issue_id,ws,inputs) ON CONFLICT DO NOTHING;
    RETURN NEW;
END; $$;
CREATE TRIGGER mobilework_freeze_blueprint_run AFTER INSERT OR UPDATE OF status ON agent_task_queue
FOR EACH ROW EXECUTE FUNCTION freeze_blueprint_run_input();

CREATE FUNCTION record_blueprint_run_contract_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE blueprint_run_input s SET changed_at=clock_timestamp()
    FROM agent_task_queue q WHERE s.issue_id=NEW.id AND q.id=s.run_id AND s.changed_at IS NULL
        AND q.status IN ('dispatched','running','waiting_local_directory');
    RETURN NEW;
END; $$;
CREATE TRIGGER mobilework_blueprint_run_contract_change AFTER UPDATE OF description ON issue
FOR EACH ROW WHEN (NEW.description IS DISTINCT FROM OLD.description)
EXECUTE FUNCTION record_blueprint_run_contract_change();

CREATE FUNCTION protect_frozen_blueprint_attachment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP='UPDATE' AND ROW(NEW.id,NEW.issue_id,NEW.workspace_id,NEW.url,NEW.filename,NEW.size_bytes)
        IS NOT DISTINCT FROM ROW(OLD.id,OLD.issue_id,OLD.workspace_id,OLD.url,OLD.filename,OLD.size_bytes) THEN
        RETURN NEW;
    END IF;
    IF EXISTS(
        SELECT 1 FROM blueprint_run_input s JOIN agent_task_queue q ON q.id=s.run_id
        WHERE (s.snapshot->'attachment_ids') @> jsonb_build_array(OLD.id::text)
        AND q.status IN ('queued','dispatched','running','waiting_local_directory')
        AND EXISTS(SELECT 1 FROM workspace w WHERE w.id=s.workspace_id)
    ) THEN
        RAISE EXCEPTION '此交付物已锁定给正在执行的下游任务'
            USING ERRCODE='23514', CONSTRAINT='mobilework_issue_review_guard';
    END IF;
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END; $$;
CREATE TRIGGER mobilework_frozen_blueprint_attachment BEFORE DELETE OR UPDATE OF id,issue_id,workspace_id,url,filename,size_bytes
ON attachment FOR EACH ROW EXECUTE FUNCTION protect_frozen_blueprint_attachment();
