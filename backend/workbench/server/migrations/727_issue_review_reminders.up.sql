CREATE INDEX issue_delivery_pending_age ON issue_delivery_review(submitted_at, issue_id)
    WHERE decision IS NULL;

CREATE UNIQUE INDEX issue_review_reminder_once ON inbox_item
    (issue_id,recipient_id,(details->>'version'),(details->>'round'))
    WHERE type='review_overdue';

CREATE FUNCTION reconcile_issue_review_reminders(first_delay interval, escalation_delay interval)
RETURNS void LANGUAGE sql AS $$
    WITH due AS (
        SELECT i.id,i.workspace_id,i.project_id,i.title,i.owner_member_id,d.version,
            CASE WHEN d.submitted_at<=now()-escalation_delay THEN 2 ELSE 1 END AS round
        FROM issue_delivery_review d JOIN issue i ON i.id=d.issue_id
        WHERE d.decision IS NULL AND i.status='in_review' AND d.submitted_at<=now()-first_delay
        AND NOT EXISTS(SELECT 1 FROM issue_delivery_review newer
            WHERE newer.issue_id=d.issue_id AND newer.version>d.version)
    ), candidates AS (
        SELECT d.*,m.user_id
        FROM due d LEFT JOIN project p ON p.id=d.project_id AND p.workspace_id=d.workspace_id
        JOIN member m ON m.workspace_id=d.workspace_id AND m.role<>'guest'
        AND (m.user_id=d.owner_member_id OR (d.round=2 AND
            (m.role IN ('owner','admin') OR (p.lead_type='member' AND p.lead_id=m.user_id))))
        WHERE NOT EXISTS (
            SELECT 1 FROM inbox_item n WHERE n.type='review_overdue' AND n.issue_id=d.id
            AND n.recipient_id=m.user_id AND n.details->>'version'=d.version::text
            AND n.details->>'round'=d.round::text
        )
    ), notices AS (
        SELECT c.*, EXISTS (
            SELECT 1 FROM (
                SELECT v.graph FROM project_blueprint_version v
                WHERE v.project_id=c.project_id AND v.workspace_id=c.workspace_id
                ORDER BY v.number DESC LIMIT 1
            ) plan
            CROSS JOIN LATERAL jsonb_array_elements(plan.graph->'nodes') source
            CROSS JOIN LATERAL jsonb_array_elements(plan.graph->'edges') edge
            CROSS JOIN LATERAL jsonb_array_elements(plan.graph->'nodes') target
            JOIN issue successor ON successor.id::text=target->>'issue_id'
                AND successor.workspace_id=c.workspace_id AND successor.project_id=c.project_id
            WHERE source->>'issue_id'=c.id::text AND source->>'id'=edge->>'from'
                AND target->>'id'=edge->>'to' AND successor.status IN ('backlog','todo')
        ) AS blocks_blueprint
        FROM candidates c
    )
    INSERT INTO inbox_item(workspace_id,recipient_type,recipient_id,type,severity,issue_id,title,body,details)
    SELECT workspace_id,'member',user_id,'review_overdue','action_required',id,
        CASE WHEN round=2 THEN '任务待验收超时 · 已升级' ELSE '任务待验收超时' END,
        title || CASE WHEN blocks_blueprint THEN ' · 阻塞下游蓝图任务' ELSE '' END,
        jsonb_build_object('version',version,'round',round,'blocks_blueprint',blocks_blueprint)
    FROM notices
    ON CONFLICT (issue_id,recipient_id,(details->>'version'),(details->>'round'))
        WHERE type='review_overdue' DO NOTHING;
$$;
