DROP TRIGGER remote_assistant_member_departure ON member;
DROP FUNCTION revoke_remote_assistant_member();
DROP FUNCTION remote_assistant_user_allowed(uuid,uuid);
-- Keep task history and configured agents by removing their dedicated runtime references.
UPDATE agent_task_queue SET status='cancelled',completed_at=now()
WHERE runtime_id IN (SELECT id FROM remote_assistant_node) AND completed_at IS NULL;
UPDATE agent_task_queue SET runtime_id=NULL WHERE runtime_id IN (SELECT id FROM remote_assistant_node);
UPDATE agent SET runtime_id=NULL WHERE runtime_id IN (SELECT id FROM remote_assistant_node);
DELETE FROM agent_runtime WHERE id IN (SELECT id FROM remote_assistant_node);
DROP TABLE remote_assistant_member;
DROP TABLE remote_assistant_node;
