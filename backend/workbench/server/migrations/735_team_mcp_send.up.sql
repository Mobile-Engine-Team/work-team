ALTER TABLE team_mcp_confirmation ADD COLUMN execution_started_at timestamptz;
ALTER TABLE team_mcp_confirmation ADD COLUMN execution_finished_at timestamptz;

CREATE FUNCTION team_mcp_take_approved(confirmation uuid, run uuid, space uuid, executor uuid, expected_config jsonb)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE item agent_task_queue%ROWTYPE;
DECLARE request team_mcp_confirmation%ROWTYPE;
DECLARE caller uuid;
BEGIN
    SELECT q.* INTO item FROM agent_task_queue q WHERE q.id=$2 AND q.agent_id=$4 AND q.status='running' FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;
    SELECT c.* INTO request FROM team_mcp_confirmation c
    WHERE c.id=$1 AND c.run_id=$2 AND c.workspace_id=$3 AND c.state='approved' AND c.released_at IS NOT NULL
        AND c.claim_time<item.dispatched_at AND c.expires_at>now() FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;

    IF item.trigger_comment_id IS NOT NULL THEN
        SELECT author_id INTO caller FROM comment WHERE id=item.trigger_comment_id
          AND issue_id=item.issue_id AND workspace_id=$3 AND author_type='member' AND deleted_at IS NULL;
    ELSIF item.issue_id IS NOT NULL THEN
        SELECT owner_member_id INTO caller FROM issue WHERE id=item.issue_id AND workspace_id=$3;
    ELSE
        SELECT creator_id INTO caller FROM chat_session WHERE id=item.chat_session_id AND workspace_id=$3 AND agent_id=$4;
    END IF;
    IF caller IS DISTINCT FROM request.requester_id THEN RETURN false; END IF;

    PERFORM 1 FROM team_mcp_run_bindings($2,$3,$4) binding
    JOIN workspace_mcp_server s ON s.id=binding.server_id AND s.workspace_id=$3
    WHERE s.id=request.server_id AND s.config=$5 FOR SHARE OF s;
    IF NOT FOUND OR NOT EXISTS(
        SELECT 1 FROM team_mcp_approval_recipients(request.server_id,$3,request.issue_id) a WHERE a.user_id=request.approver_id
    ) THEN RETURN false; END IF;

    UPDATE team_mcp_confirmation SET state='executing', execution_started_at=now() WHERE id=$1;
    RETURN true;
END;
$$;

-- An upstream timeout or process crash can leave the external outcome unknown.
-- Preserve that state as a consumed authorization and never retry the send.
CREATE FUNCTION reconcile_team_mcp_sends() RETURNS void LANGUAGE sql AS $$
    UPDATE team_mcp_confirmation SET state='failed',execution_finished_at=now()
    WHERE (state='executing' AND execution_started_at<now()-interval '2 minutes')
       OR (state='approved' AND expires_at<=now());
$$;
