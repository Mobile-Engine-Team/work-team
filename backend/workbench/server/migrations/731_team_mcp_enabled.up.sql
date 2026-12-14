ALTER TABLE workspace_mcp_server ADD COLUMN team_enabled boolean NOT NULL DEFAULT true;

ALTER FUNCTION team_mcp_user_allowed(uuid,uuid,uuid,uuid) RENAME TO team_mcp_scope_allows_user;

CREATE FUNCTION team_mcp_user_allowed(server uuid, space uuid, account uuid, context_project uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS(SELECT 1 FROM workspace_mcp_server s
        WHERE s.id=$1 AND s.workspace_id=$2 AND s.team_enabled)
        AND team_mcp_scope_allows_user($1,$2,$3,$4);
$$;
