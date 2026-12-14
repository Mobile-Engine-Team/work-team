DROP FUNCTION reconcile_team_mcp_sends();
DROP FUNCTION team_mcp_take_approved(uuid,uuid,uuid,uuid,jsonb);
ALTER TABLE team_mcp_confirmation DROP COLUMN execution_finished_at,DROP COLUMN execution_started_at;
