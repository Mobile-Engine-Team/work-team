DROP FUNCTION reconcile_team_mcp_confirmations();
DROP FUNCTION team_mcp_abort_confirmation(uuid,text,uuid);
DROP FUNCTION team_mcp_approve_confirmation(uuid,uuid,uuid);
DROP FUNCTION team_mcp_release_claim(uuid,timestamptz);
DROP FUNCTION team_mcp_request_confirmation(uuid,uuid,uuid,uuid,jsonb,text,text,text,jsonb,text,text,text);
DROP TABLE team_mcp_confirmation;
UPDATE agent_task_queue SET status='cancelled',completed_at=now() WHERE status='waiting_mcp_confirmation';
ALTER TABLE agent_task_queue DROP CONSTRAINT agent_task_queue_status_check;
ALTER TABLE agent_task_queue ADD CONSTRAINT agent_task_queue_status_check CHECK (
    status IN ('queued','dispatched','running','completed','failed','cancelled','waiting_local_directory','deferred')
);
