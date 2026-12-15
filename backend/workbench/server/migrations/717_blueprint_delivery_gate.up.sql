CREATE FUNCTION issue_delivery_required_by_plan(task issue) RETURNS boolean LANGUAGE sql STABLE AS $$
    WITH published AS (
        SELECT graph FROM project_blueprint_version
        WHERE project_id=task.project_id AND workspace_id=task.workspace_id
        ORDER BY number DESC LIMIT 1
    )
    SELECT EXISTS (
        SELECT 1 FROM published,
            jsonb_array_elements(graph->'nodes') node,
            jsonb_array_elements(graph->'edges') edge
        WHERE node->>'issue_id'=task.id::text
            AND edge->>'from'=node->>'id'
            AND edge->'requires_delivery'='true'::jsonb
    );
$$;

CREATE FUNCTION issue_has_covered_delivery(task_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS(
        SELECT 1 FROM (
            SELECT decision,attachments FROM issue_delivery_review
            WHERE issue_id=task_id ORDER BY version DESC LIMIT 1
        ) latest
        CROSS JOIN LATERAL jsonb_array_elements(latest.attachments) covered
        JOIN LATERAL jsonb_array_elements(issue_delivery_files(task_id)) live
            ON covered->>'id'=live->>'id'
        WHERE latest.decision IN ('approved','completed')
    );
$$;

CREATE OR REPLACE FUNCTION issue_delivery_files(task_id uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',a.id,'name',a.filename) ORDER BY a.created_at,a.id),'[]')
    FROM attachment a WHERE a.issue_id=$1 AND a.size_bytes>0 AND btrim(a.url)<>''
        AND (a.url NOT LIKE 'db-content:%' OR EXISTS (
            SELECT 1 FROM attachment_content bytes WHERE bytes.attachment_id=a.id AND octet_length(bytes.content)>0
        ))
        AND (a.comment_id IS NULL OR EXISTS (
            SELECT 1 FROM comment c WHERE c.id=a.comment_id AND c.deleted_at IS NULL
        ));
$$;

CREATE FUNCTION guard_blueprint_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status IS DISTINCT FROM OLD.status AND OLD.status NOT IN ('done','in_review')
        AND NEW.status IN ('done','in_review') AND issue_delivery_required_by_plan(NEW)
        AND issue_delivery_files(NEW.id)='[]'::jsonb THEN
        RAISE EXCEPTION '下游任务需要此交付，请先上传交付物' USING ERRCODE='23514', CONSTRAINT='mobilework_issue_review_guard';
    END IF;
    RETURN NEW;
END; $$;
CREATE TRIGGER mobilework_blueprint_delivery_guard BEFORE UPDATE OF status ON issue
FOR EACH ROW EXECUTE FUNCTION guard_blueprint_delivery();
