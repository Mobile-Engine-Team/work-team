DROP TRIGGER mobilework_blueprint_delivery_guard ON issue;
DROP FUNCTION guard_blueprint_delivery();
DROP FUNCTION issue_has_covered_delivery(uuid);
DROP FUNCTION issue_delivery_required_by_plan(issue);

CREATE OR REPLACE FUNCTION issue_delivery_files(task_id uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',a.id,'name',a.filename) ORDER BY a.created_at,a.id),'[]')
    FROM attachment a WHERE a.issue_id=$1 AND a.size_bytes>0 AND btrim(a.url)<>'';
$$;
