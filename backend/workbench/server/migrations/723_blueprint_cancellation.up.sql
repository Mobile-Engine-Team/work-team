CREATE TABLE blueprint_cancellation (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    issue_id uuid NOT NULL REFERENCES issue(id) ON DELETE CASCADE,
    project_id uuid REFERENCES project(id) ON DELETE CASCADE,
    requested_by uuid NOT NULL,
    requested_at timestamptz NOT NULL DEFAULT now(),
    decided_by uuid,
    decided_at timestamptz,
    decision text CHECK (decision IN ('direct','reconnect','skip','cascade','superseded')),
    version integer,
    cancelled_issues uuid[]
);
CREATE UNIQUE INDEX blueprint_cancellation_pending ON blueprint_cancellation(issue_id) WHERE decision IS NULL;
CREATE INDEX blueprint_cancellation_project ON blueprint_cancellation(project_id) WHERE decision IS NULL;

CREATE FUNCTION guard_blueprint_cancellation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP='UPDATE' AND NEW.project_id IS NOT DISTINCT FROM OLD.project_id
        AND (NEW.status IS NOT DISTINCT FROM OLD.status OR NEW.status<>'cancelled') THEN
        RETURN NEW;
    END IF;
    -- A project update and an issue update may already hold their own row locks.
    -- Make the competing operation retry instead of waiting in reverse order.
    IF OLD.project_id IS NOT NULL THEN
        PERFORM 1 FROM project WHERE id=OLD.project_id FOR SHARE NOWAIT;
        IF NOT FOUND AND TG_OP='DELETE' THEN RETURN OLD; END IF;
    END IF;
    IF TG_OP='UPDATE' AND OLD.status IS DISTINCT FROM NEW.status AND NEW.status='cancelled' THEN
        IF NEW.project_id IS DISTINCT FROM OLD.project_id
            OR current_setting('mobilework.cancel_issue',true) IS DISTINCT FROM OLD.id::text
            OR EXISTS(SELECT 1 FROM blueprint_issue_edges(OLD.workspace_id,OLD.project_id) WHERE upstream=OLD.id) THEN
            RAISE EXCEPTION '请从任务详情取消，带下游的节点需要在蓝图裁决'
                USING ERRCODE='23514', CONSTRAINT='mobilework_issue_review_guard';
        END IF;
    ELSIF EXISTS(
        SELECT 1 FROM blueprint_issue_edges(OLD.workspace_id,OLD.project_id)
        WHERE upstream=OLD.id OR downstream=OLD.id
    ) THEN
        RAISE EXCEPTION '请先处理施工蓝图中的节点依赖'
            USING ERRCODE='23514', CONSTRAINT='mobilework_issue_review_guard';
    END IF;
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION '施工蓝图正在更新，请重试'
        USING ERRCODE='23514', CONSTRAINT='mobilework_issue_review_guard';
END; $$;
CREATE TRIGGER mobilework_blueprint_cancellation_guard BEFORE UPDATE OF status,project_id OR DELETE ON issue
FOR EACH ROW EXECUTE FUNCTION guard_blueprint_cancellation();

CREATE FUNCTION guard_blueprint_cancelled_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS(
        SELECT 1 FROM jsonb_array_elements(NEW.graph->'nodes') n
        JOIN issue i ON i.id::text=n->>'issue_id' AND i.workspace_id=NEW.workspace_id AND i.project_id=NEW.project_id
        JOIN LATERAL jsonb_array_elements(NEW.graph->'edges') e ON e->>'from'=n->>'id'
        WHERE i.status='cancelled'
    ) THEN
        RAISE EXCEPTION '已取消任务不能作为前置依赖'
            USING ERRCODE='23514', CONSTRAINT='mobilework_issue_review_guard';
    END IF;
    RETURN NEW;
END; $$;
CREATE TRIGGER mobilework_blueprint_cancelled_source BEFORE INSERT ON project_blueprint_version
FOR EACH ROW EXECUTE FUNCTION guard_blueprint_cancelled_source();

-- Preserve existing links and their stronger gate when a reconnected pair already exists.
CREATE FUNCTION adjudicate_blueprint_graph(graph jsonb, task uuid, affected uuid[], decision text)
RETURNS jsonb LANGUAGE sql VOLATILE AS $$
    WITH nodes AS MATERIALIZED (
        SELECT n FROM jsonb_array_elements($1->'nodes') n
    ), removed AS (
        SELECT n->>'id' AS id FROM nodes WHERE n->>'issue_id'=$2::text
    ), cancelled AS (
        SELECT n->>'id' AS id FROM nodes WHERE n->>'issue_id'=ANY($3::text[])
    ), edges AS MATERIALIZED (
        SELECT e FROM jsonb_array_elements($1->'edges') e
    ), retained AS (
        SELECT e FROM edges WHERE e->>'from' NOT IN (SELECT id FROM cancelled)
            AND ($4<>'reconnect' OR e->>'to' NOT IN (SELECT id FROM removed))
    ), joined AS (
        SELECT a.e->>'from' AS source,b.e->>'to' AS target,
            bool_or(coalesce(a.e->>'requires_delivery'='true',false) OR coalesce(b.e->>'requires_delivery'='true',false)) AS gated,
            left(string_agg(DISTINCT nullif(concat_ws(E'\n',nullif(a.e->>'handoff',''),nullif(b.e->>'handoff','')),''),
                E'\n'),4000) AS handoff
        FROM removed r JOIN edges a ON a.e->>'to'=r.id JOIN edges b ON b.e->>'from'=r.id
        WHERE $4='reconnect' GROUP BY 1,2
    ), updated AS (
        SELECT CASE WHEN j.gated THEN jsonb_set(r.e,'{requires_delivery}','true') ELSE r.e END AS e
        FROM retained r LEFT JOIN joined j ON j.source=r.e->>'from' AND j.target=r.e->>'to'
        UNION ALL
        SELECT jsonb_build_object('id',gen_random_uuid(),'from',j.source,'to',j.target,
            'requires_delivery',j.gated,'handoff',coalesce(j.handoff,''))
        FROM joined j WHERE NOT EXISTS (SELECT 1 FROM retained r WHERE r.e->>'from'=j.source AND r.e->>'to'=j.target)
    )
    SELECT jsonb_set(jsonb_set($1,'{nodes}',coalesce((
        SELECT jsonb_agg(n) FROM nodes WHERE $4<>'reconnect' OR n->>'id' NOT IN (SELECT id FROM removed)
    ),'[]')),'{edges}',coalesce((SELECT jsonb_agg(e) FROM updated),'[]'));
$$;
