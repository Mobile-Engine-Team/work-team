CREATE TABLE blueprint_prerequisite_review (
    issue_id uuid PRIMARY KEY REFERENCES issue(id) ON DELETE CASCADE,
    project_id uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    generation uuid NOT NULL DEFAULT gen_random_uuid(),
    changed_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE blueprint_prerequisite_decision (
    issue_id uuid NOT NULL REFERENCES issue(id) ON DELETE CASCADE,
    generation uuid NOT NULL,
    decided_by uuid NOT NULL,
    decision text NOT NULL CHECK (decision IN ('approve','confirm','reopen')),
    decided_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(issue_id,generation)
);

CREATE FUNCTION blueprint_issue_edges(workspace uuid, project uuid)
RETURNS TABLE (upstream uuid, downstream uuid, requires_delivery boolean) LANGUAGE sql STABLE AS $$
    WITH published AS (
        SELECT graph FROM project_blueprint_version v
        WHERE v.workspace_id=$1 AND v.project_id=$2 ORDER BY number DESC LIMIT 1
    ), nodes AS MATERIALIZED (
        SELECT node->>'id' AS node_id, i.id AS issue_id
        FROM published CROSS JOIN LATERAL jsonb_array_elements(graph->'nodes') node
        JOIN issue i ON i.id::text=node->>'issue_id' AND i.workspace_id=$1 AND i.project_id=$2
    )
    SELECT source.issue_id,target.issue_id,coalesce(edge->'requires_delivery'='true'::jsonb,false)
    FROM published CROSS JOIN LATERAL jsonb_array_elements(graph->'edges') edge
    JOIN nodes source ON source.node_id=edge->>'from'
    JOIN nodes target ON target.node_id=edge->>'to';
$$;

CREATE FUNCTION blueprint_prerequisite_reason(task uuid, workspace uuid, project uuid)
RETURNS text LANGUAGE sql STABLE AS $$
    SELECT coalesce((
        SELECT CASE
            WHEN NOT coalesce(i.status='done',false) OR pending.issue_id IS NOT NULL THEN '等待前置交付：' || i.title
            ELSE '等待前置（缺件）：' || i.title END
        FROM blueprint_issue_edges($2,$3) e
        JOIN issue i ON i.id=e.upstream
        LEFT JOIN blueprint_prerequisite_review pending ON pending.issue_id=i.id AND pending.project_id=$3
        WHERE e.downstream=$1 AND (i.status<>'done' OR pending.issue_id IS NOT NULL
            OR (e.requires_delivery AND NOT issue_has_covered_delivery(i.id)))
        ORDER BY i.id LIMIT 1
    ),'');
$$;

CREATE FUNCTION lock_blueprint_prerequisites(task uuid, workspace uuid, project uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    -- A project action may already hold task rows in ID order. Fail fast on
    -- competing writes so backward edge locks cannot deadlock a project action.
    PERFORM i.id FROM blueprint_issue_edges($2,$3) e
    JOIN issue i ON i.id=e.upstream WHERE e.downstream=$1 ORDER BY i.id FOR SHARE OF i NOWAIT;
EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION '前置交付正在更新，请重试'
        USING ERRCODE='23514', CONSTRAINT='mobilework_issue_review_guard';
END; $$;

CREATE FUNCTION mark_blueprint_prerequisites(workspace uuid, project uuid, changed uuid) RETURNS void LANGUAGE sql AS $$
    WITH RECURSIVE edges AS MATERIALIZED (
        SELECT * FROM blueprint_issue_edges($1,$2)
    ), affected(id) AS (
        SELECT downstream FROM edges WHERE upstream=$3
        UNION
        SELECT e.downstream FROM affected a JOIN edges e ON e.upstream=a.id
        JOIN issue parent ON parent.id=a.id WHERE parent.status<>'cancelled'
    ), marked AS (
        INSERT INTO blueprint_prerequisite_review(issue_id,project_id)
        SELECT i.id,$2 FROM affected JOIN issue i USING (id)
        WHERE i.status IN ('in_progress','in_review','done')
            OR (i.status='blocked' AND (i.first_executed_at IS NOT NULL OR EXISTS(
                SELECT 1 FROM agent_task_queue q WHERE q.issue_id=i.id AND q.started_at IS NOT NULL
            )))
        ORDER BY i.id
        ON CONFLICT(issue_id) DO UPDATE
            SET project_id=excluded.project_id,generation=excluded.generation,changed_at=excluded.changed_at
        RETURNING issue_id
    ), archive AS (
        UPDATE inbox_item SET archived=true WHERE issue_id IN (SELECT issue_id FROM marked)
            AND type='blueprint_prerequisite_review' AND NOT archived
    )
    INSERT INTO inbox_item(workspace_id,recipient_type,recipient_id,type,severity,issue_id,title,body)
    SELECT DISTINCT $1,'member',m.user_id,'blueprint_prerequisite_review','action_required',i.id,
        '前置已变更待复核',i.title
    FROM marked JOIN issue i ON i.id=marked.issue_id
    JOIN member m ON m.workspace_id=$1 AND m.role<>'guest'
        AND (m.user_id=i.owner_member_id OR (i.assignee_type='member' AND m.user_id=i.assignee_id));
$$;

CREATE FUNCTION guard_blueprint_prerequisite_review() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    reason text;
BEGIN
    IF OLD.status='done' AND NEW.status NOT IN ('done','cancelled') AND (
        NEW.status<>'in_progress' OR current_setting('mobilework.reopen_issue',true) IS DISTINCT FROM NEW.id::text
    ) THEN
        RAISE EXCEPTION '请由任务负责人或项目负责人从任务详情重开'
            USING ERRCODE='23514', CONSTRAINT='mobilework_issue_review_guard';
    END IF;
    IF NEW.status IS NOT DISTINCT FROM OLD.status OR NEW.project_id IS NULL THEN
        RETURN NEW;
    END IF;
    IF NEW.status='done' OR (NEW.status='in_progress' AND (
        OLD.status IN ('backlog','todo') OR (OLD.status='blocked' AND OLD.first_executed_at IS NULL
            AND NOT EXISTS(SELECT 1 FROM agent_task_queue q WHERE q.issue_id=OLD.id AND q.started_at IS NOT NULL))
    )) THEN
        PERFORM lock_blueprint_prerequisites(NEW.id,NEW.workspace_id,NEW.project_id);
        reason := blueprint_prerequisite_reason(NEW.id,NEW.workspace_id,NEW.project_id);
        IF reason<>'' THEN
            RAISE EXCEPTION '%', reason USING ERRCODE='23514', CONSTRAINT='mobilework_issue_review_guard';
        END IF;
        IF NEW.status='done' AND EXISTS(SELECT 1 FROM blueprint_prerequisite_review r
                  WHERE r.issue_id=NEW.id AND r.project_id=NEW.project_id) THEN
            RAISE EXCEPTION '前置已变更，请先复核交付'
                USING ERRCODE='23514', CONSTRAINT='mobilework_issue_review_guard';
        END IF;
    END IF;
    RETURN NEW;
END; $$;
CREATE TRIGGER mobilework_blueprint_prerequisite_guard BEFORE UPDATE OF status ON issue
FOR EACH ROW EXECUTE FUNCTION guard_blueprint_prerequisite_review();

CREATE FUNCTION cascade_issue_reopen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM mark_blueprint_prerequisites(OLD.workspace_id,OLD.project_id,OLD.id);
    RETURN NEW;
END; $$;
CREATE TRIGGER mobilework_blueprint_reopen_cascade AFTER UPDATE OF status ON issue
FOR EACH ROW WHEN (OLD.project_id IS NOT NULL AND OLD.status='done' AND NEW.status='in_progress')
EXECUTE FUNCTION cascade_issue_reopen();

CREATE FUNCTION cascade_delivery_supplement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM mark_blueprint_prerequisites(i.workspace_id,i.project_id,i.id)
    FROM issue i WHERE i.id=NEW.issue_id AND i.project_id IS NOT NULL;
    RETURN NEW;
END; $$;
CREATE TRIGGER mobilework_blueprint_supplement_cascade AFTER UPDATE OF confirmed_at ON issue_delivery_supplement
FOR EACH ROW WHEN (OLD.confirmed_at IS NULL AND NEW.confirmed_at IS NOT NULL)
EXECUTE FUNCTION cascade_delivery_supplement();
