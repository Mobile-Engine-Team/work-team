CREATE FUNCTION team_mcp_run_bindings(run uuid, space uuid, executor uuid)
RETURNS TABLE(server_id uuid, server_name text) LANGUAGE sql STABLE AS $$
    WITH run_context AS (
        SELECT a.id AS agent_id,a.workspace_id,a.permission_mode,a.owner_id,
            q.issue_id IS NOT NULL AND q.trigger_comment_id IS NULL AS task_execution,
            CASE WHEN q.trigger_comment_id IS NOT NULL THEN c.author_id
                 WHEN q.issue_id IS NOT NULL THEN i.owner_member_id
                 ELSE chat.creator_id END AS caller,
            coalesce(i.project_id,chat.project_id) AS project_id
        FROM agent_task_queue q
        JOIN agent a ON a.id=q.agent_id AND a.archived_at IS NULL
        JOIN workspace w ON w.id=a.workspace_id AND w.kind='team'
        LEFT JOIN issue i ON i.id=q.issue_id AND i.workspace_id=w.id
        LEFT JOIN comment c ON c.id=q.trigger_comment_id AND c.issue_id=i.id
            AND c.workspace_id=w.id AND c.author_type='member' AND c.deleted_at IS NULL
        LEFT JOIN chat_session chat ON chat.id=q.chat_session_id AND chat.workspace_id=w.id AND chat.agent_id=a.id
        WHERE q.id=$1 AND w.id=$2 AND a.id=$3 AND q.status IN ('dispatched','running')
          AND (q.issue_id IS NULL OR (i.id IS NOT NULL AND i.status NOT IN ('done','cancelled')))
    )
    SELECT s.id,s.name
    FROM run_context r
    JOIN agent_mcp_server binding ON binding.agent_id=r.agent_id AND binding.enabled
    JOIN workspace_mcp_server s ON s.id=binding.server_id AND s.workspace_id=r.workspace_id
    WHERE team_mcp_user_allowed(s.id,r.workspace_id,r.caller,r.project_id)
        AND (NOT r.task_execution OR r.permission_mode<>'private' OR r.owner_id IS NULL
            OR team_mcp_user_allowed(s.id,r.workspace_id,r.owner_id,r.project_id));
$$;
