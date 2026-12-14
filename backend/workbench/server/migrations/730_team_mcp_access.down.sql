DROP FUNCTION team_mcp_user_allowed(uuid,uuid,uuid,uuid);
ALTER TABLE workspace_mcp_server DROP CONSTRAINT team_mcp_restricted_scope,
    DROP COLUMN access_scope,DROP COLUMN allowed_users,DROP COLUMN allow_project_leads;
