CREATE FUNCTION work_patrol_issue_signature(task issue) RETURNS text LANGUAGE sql STABLE AS $$
    SELECT md5(jsonb_build_array(task.title,task.description,task.due_date,task.status)::text);
$$;

ALTER TABLE work_patrol_sync ADD COLUMN issue_signature text;
UPDATE work_patrol_sync s SET issue_signature=work_patrol_issue_signature(i)
FROM issue i WHERE i.id=s.issue_id AND i.updated_at=s.issue_revision;

CREATE VIEW work_patrol_active_sync AS
SELECT s.*
FROM work_patrol_sync s
JOIN work_patrol_policy p ON p.workspace_id=s.workspace_id AND p.enabled AND p.sync
JOIN issue i ON i.id=s.issue_id AND i.workspace_id=s.workspace_id
JOIN work_patrol_linked_issues l ON l.room_id=s.room_id AND l.issue_id=i.id
WHERE s.applied_at IS NULL AND s.issue_signature=work_patrol_issue_signature(i)
AND i.status NOT IN ('done','cancelled')
AND NOT EXISTS (
    SELECT 1 FROM work_patrol_mute m WHERE m.workspace_id=s.workspace_id
    AND ((m.scope_kind='room' AND m.scope_id=s.room_id) OR (m.scope_kind='issue' AND m.scope_id=s.issue_id))
);

CREATE UNIQUE INDEX work_patrol_sync_recipient
ON inbox_item ((details->>'suggestion_id'), recipient_id)
WHERE type='work_patrol_sync';
