CREATE INDEX blueprint_ready_latest ON inbox_item(issue_id,created_at DESC,id DESC)
    WHERE type='blueprint_ready';

CREATE UNIQUE INDEX blueprint_start_reminder_once ON inbox_item ((details->>'ready_id'))
    WHERE type='blueprint_start_overdue';

CREATE VIEW blueprint_pending_human_start AS
SELECT i.id AS issue_id,i.workspace_id,i.title,n.recipient_id,n.id AS ready_id,n.created_at AS ready_at
FROM issue i
JOIN project p ON p.id=i.project_id AND p.workspace_id=i.workspace_id
    AND p.status NOT IN ('completed','cancelled')
JOIN LATERAL (
    SELECT n.id,n.recipient_id,n.created_at
    FROM inbox_item n WHERE n.issue_id=i.id AND n.workspace_id=i.workspace_id AND n.type='blueprint_ready'
    ORDER BY n.created_at DESC,n.id DESC LIMIT 1
) n ON n.recipient_id=i.assignee_id
JOIN member m ON m.workspace_id=i.workspace_id AND m.user_id=n.recipient_id AND m.role<>'guest'
WHERE i.status IN ('backlog','todo') AND i.assignee_type='member'
    AND blueprint_run_can_start(i.id)
    AND EXISTS (
        SELECT 1 FROM (
            SELECT v.graph FROM project_blueprint_version v
            WHERE v.project_id=p.id AND v.workspace_id=p.workspace_id
            ORDER BY number DESC LIMIT 1
        ) plan
        CROSS JOIN LATERAL jsonb_array_elements(plan.graph->'nodes') node
        CROSS JOIN LATERAL jsonb_array_elements(plan.graph->'edges') edge
        WHERE node->>'issue_id'=i.id::text AND edge->>'to'=node->>'id'
    );

CREATE FUNCTION reconcile_blueprint_start_reminders(start_delay interval)
RETURNS void LANGUAGE sql AS $$
    INSERT INTO inbox_item(workspace_id,recipient_type,recipient_id,type,severity,issue_id,title,body,details)
    SELECT p.workspace_id,'member',p.recipient_id,'blueprint_start_overdue','action_required',p.issue_id,
        '蓝图任务就绪后尚未开工',p.title,jsonb_build_object('ready_id',p.ready_id)
    FROM blueprint_pending_human_start p
    WHERE p.ready_at<=now()-start_delay
    ON CONFLICT ((details->>'ready_id')) WHERE type='blueprint_start_overdue' DO NOTHING;
$$;
