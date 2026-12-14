ALTER TABLE workspace_mcp_server ADD COLUMN approval_users uuid[];
ALTER TABLE workspace_mcp_server ADD CONSTRAINT team_mcp_approval_users_nonempty
    CHECK (approval_users IS NULL OR cardinality(approval_users)>0);

CREATE FUNCTION team_mcp_approval_recipients(server uuid, space uuid, task uuid)
RETURNS TABLE(user_id uuid) LANGUAGE sql STABLE AS $$
    SELECT m.user_id
    FROM workspace_mcp_server s
    JOIN member m ON m.workspace_id=s.workspace_id AND m.role<>'guest'
    LEFT JOIN issue i ON i.id=$3 AND i.workspace_id=s.workspace_id
    LEFT JOIN project p ON p.id=i.project_id AND p.workspace_id=s.workspace_id
    WHERE s.id=$1 AND s.workspace_id=$2 AND s.team_enabled
      AND ($3 IS NULL OR i.id IS NOT NULL)
      AND CASE WHEN s.approval_users IS NOT NULL THEN m.user_id=ANY(s.approval_users)
        ELSE m.role IN ('owner','admin') OR m.user_id=i.owner_member_id
          OR (p.lead_type='member' AND p.lead_id=m.user_id) END;
$$;
