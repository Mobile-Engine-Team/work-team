ALTER TABLE workspace_mcp_server
    ADD COLUMN access_scope text NOT NULL DEFAULT 'all' CHECK (access_scope IN ('all','restricted','admins')),
    ADD COLUMN allowed_users uuid[] NOT NULL DEFAULT '{}',
    ADD COLUMN allow_project_leads boolean NOT NULL DEFAULT false,
    ADD CONSTRAINT team_mcp_restricted_scope CHECK (
        access_scope='restricted' OR (cardinality(allowed_users)=0 AND NOT allow_project_leads)
    );

CREATE FUNCTION team_mcp_user_allowed(server uuid, space uuid, account uuid, context_project uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS(
        SELECT 1 FROM workspace_mcp_server s
        JOIN member m ON m.workspace_id=s.workspace_id AND m.user_id=$3 AND m.role<>'guest'
        WHERE s.id=$1 AND s.workspace_id=$2 AND (
            s.access_scope='all'
            OR (s.access_scope='admins' AND m.role IN ('owner','admin'))
            OR (s.access_scope='restricted' AND (
                m.user_id=ANY(s.allowed_users)
                OR (s.allow_project_leads AND EXISTS(
                    SELECT 1 FROM project p WHERE p.id=$4 AND p.workspace_id=s.workspace_id
                        AND p.lead_type='member' AND p.lead_id=m.user_id
                ))
            ))
        )
    );
$$;
