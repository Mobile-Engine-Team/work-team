CREATE TABLE blueprint_missing_delivery_notice (
    issue_id uuid NOT NULL REFERENCES issue(id) ON DELETE CASCADE,
    recipient_id uuid NOT NULL,
    inbox_id uuid NOT NULL REFERENCES inbox_item(id) ON DELETE CASCADE,
    PRIMARY KEY (issue_id, recipient_id)
);

CREATE FUNCTION reconcile_blueprint_missing_delivery() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    IF NOT pg_try_advisory_xact_lock(hashtextextended('mobilework.blueprint_missing_delivery', 0)) THEN
        RETURN;
    END IF;
    WITH current_plans AS (
        SELECT DISTINCT ON (v.project_id) v.project_id,v.workspace_id,v.graph
        FROM project_blueprint_version v JOIN project p
          ON p.id=v.project_id AND p.workspace_id=v.workspace_id AND p.status NOT IN ('completed','cancelled')
        ORDER BY v.project_id,v.number DESC
    ), required AS MATERIALIZED (
        SELECT DISTINCT i.id,i.workspace_id,i.title,i.owner_member_id,i.assignee_type,i.assignee_id
        FROM current_plans p
        CROSS JOIN LATERAL jsonb_array_elements(p.graph->'edges') edge
        CROSS JOIN LATERAL jsonb_array_elements(p.graph->'nodes') node
        JOIN issue i ON i.id::text=node->>'issue_id' AND i.project_id=p.project_id AND i.workspace_id=p.workspace_id
        WHERE edge->>'from'=node->>'id' AND edge->'requires_delivery'='true'::jsonb
          AND i.status='done'
          AND EXISTS (
              SELECT 1 FROM jsonb_array_elements(p.graph->'nodes') downstream
              JOIN issue successor ON successor.id::text=downstream->>'issue_id'
                AND successor.workspace_id=p.workspace_id AND successor.project_id=p.project_id
              WHERE downstream->>'id'=edge->>'to' AND successor.status NOT IN ('done','cancelled')
          )
          AND NOT issue_has_covered_delivery(i.id)
    ), recipients AS MATERIALIZED (
        SELECT DISTINCT r.id,r.workspace_id,r.title,m.user_id
        FROM required r JOIN member m ON m.workspace_id=r.workspace_id AND m.role<>'guest'
         AND (m.user_id=r.owner_member_id OR (r.assignee_type='member' AND m.user_id=r.assignee_id))
    ), resolved AS (
        DELETE FROM blueprint_missing_delivery_notice tracked
        WHERE NOT EXISTS(SELECT 1 FROM recipients r WHERE (r.id,r.user_id)=(tracked.issue_id,tracked.recipient_id))
        RETURNING tracked.inbox_id
    ), archive AS (
        UPDATE inbox_item SET archived=true WHERE id IN (SELECT inbox_id FROM resolved)
    ), new_notices AS (
        INSERT INTO inbox_item(workspace_id,recipient_type,recipient_id,type,severity,issue_id,title,body)
        SELECT r.workspace_id,'member',r.user_id,'blueprint_delivery_missing','action_required',
            r.id,'蓝图前置交付缺件',r.title
        FROM recipients r
        WHERE NOT EXISTS (SELECT 1 FROM blueprint_missing_delivery_notice tracked
            WHERE (tracked.issue_id,tracked.recipient_id)=(r.id,r.user_id))
        RETURNING id,issue_id,recipient_id
    )
    INSERT INTO blueprint_missing_delivery_notice(issue_id,recipient_id,inbox_id)
    SELECT issue_id,recipient_id,id FROM new_notices;
END; $$;
