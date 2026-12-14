DROP FUNCTION team_mcp_user_allowed(uuid,uuid,uuid,uuid);
ALTER FUNCTION team_mcp_scope_allows_user(uuid,uuid,uuid,uuid) RENAME TO team_mcp_user_allowed;
ALTER TABLE workspace_mcp_server DROP COLUMN team_enabled;
