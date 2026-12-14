CREATE VIEW issue_time_reminder_conditions AS
SELECT i.id AS issue_id,i.workspace_id,i.title,i.owner_member_id,i.assignee_type,i.assignee_id,
       alert.kind,alert.cycle
FROM issue i
CROSS JOIN LATERAL (
    SELECT CASE WHEN i.due_date<(now() AT TIME ZONE 'Asia/Shanghai')::date THEN 'overdue'
                ELSE 'due_soon' END AS kind,
           to_char(i.due_date,'YYYY-MM-DD') AS cycle
    WHERE i.due_date<=(now() AT TIME ZONE 'Asia/Shanghai')::date+1
    UNION ALL
    SELECT 'issue_stalled',extract(epoch FROM i.updated_at)::text
    WHERE i.status IN ('in_progress','blocked') AND i.updated_at<=now()-interval '7 days'
) alert
WHERE i.status NOT IN ('done','cancelled');

CREATE UNIQUE INDEX issue_time_reminder_once ON inbox_item
    (issue_id,recipient_id,type,(details->>'time_reminder_cycle'))
    WHERE details ? 'time_reminder_cycle';

CREATE FUNCTION reconcile_issue_time_reminders() RETURNS void LANGUAGE sql AS $$
    INSERT INTO inbox_item(workspace_id,recipient_type,recipient_id,type,severity,issue_id,title,body,details)
    SELECT r.workspace_id,'member',m.user_id,r.kind,'attention',r.issue_id,
        CASE r.kind WHEN 'due_soon' THEN '任务临近截止' WHEN 'overdue' THEN '任务已逾期' ELSE '任务长期停滞' END,
        r.title,jsonb_build_object('time_reminder_cycle',r.cycle)
    FROM issue_time_reminder_conditions r
    JOIN member m ON m.workspace_id=r.workspace_id AND m.role<>'guest'
        AND (m.user_id=r.owner_member_id OR (r.assignee_type='member' AND m.user_id=r.assignee_id))
    ON CONFLICT (issue_id,recipient_id,type,(details->>'time_reminder_cycle'))
        WHERE details ? 'time_reminder_cycle' DO NOTHING;
$$;
