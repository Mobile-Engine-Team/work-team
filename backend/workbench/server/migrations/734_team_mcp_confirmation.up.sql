ALTER TABLE agent_task_queue DROP CONSTRAINT agent_task_queue_status_check;
ALTER TABLE agent_task_queue ADD CONSTRAINT agent_task_queue_status_check CHECK (
    status IN ('queued','dispatched','running','completed','failed','cancelled',
               'waiting_local_directory','deferred','waiting_mcp_confirmation')
);

CREATE TABLE team_mcp_confirmation (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id uuid NOT NULL REFERENCES agent_task_queue(id) ON DELETE CASCADE,
    workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    issue_id uuid REFERENCES issue(id) ON DELETE CASCADE,
    server_id uuid NOT NULL,
    requester_id uuid NOT NULL,
    tool_name text NOT NULL,
    schema_digest text NOT NULL,
    config_digest text NOT NULL,
    arguments jsonb NOT NULL CHECK (jsonb_typeof(arguments)='object'),
    destination text NOT NULL,
    summary text NOT NULL,
    service_account text NOT NULL,
    requested_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL DEFAULT now()+interval '24 hours',
    claim_time timestamptz NOT NULL,
    released_at timestamptz,
    decided_at timestamptz,
    approver_id uuid,
    state text NOT NULL DEFAULT 'pending' CHECK (
        state IN ('pending','approved','rejected','expired','withdrawn','executing','sent','failed'))
);

CREATE UNIQUE INDEX team_mcp_confirmation_one_open
    ON team_mcp_confirmation(run_id) WHERE state IN ('pending','approved');

CREATE INDEX team_mcp_confirmation_expirations
    ON team_mcp_confirmation(expires_at) WHERE state='pending';

CREATE FUNCTION team_mcp_request_confirmation(
    run uuid, space uuid, executor uuid, connector uuid, expected_config jsonb,
    tool text, schema_hash text, config_hash text, call_arguments jsonb,
    target text, preview text, account text
) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE item agent_task_queue%ROWTYPE;
DECLARE request_id uuid;
DECLARE task_owner uuid;
DECLARE requester uuid;
BEGIN
    SELECT q.* INTO item FROM agent_task_queue q
    WHERE q.id=$1 AND q.agent_id=$3 AND q.status='running' AND q.dispatched_at IS NOT NULL
    FOR UPDATE;
    IF NOT FOUND THEN RETURN NULL; END IF;

    PERFORM 1 FROM team_mcp_run_bindings($1,$2,$3) binding
    JOIN workspace_mcp_server server ON server.id=binding.server_id AND server.workspace_id=$2
    WHERE server.id=$4 AND server.config=$5 FOR SHARE OF server;
    IF NOT FOUND THEN RETURN NULL; END IF;

    SELECT i.owner_member_id INTO task_owner FROM issue i WHERE i.id=item.issue_id AND i.workspace_id=$2;
    IF item.trigger_comment_id IS NOT NULL THEN
        SELECT c.author_id INTO requester FROM comment c WHERE c.id=item.trigger_comment_id
            AND c.issue_id=item.issue_id AND c.workspace_id=$2 AND c.author_type='member' AND c.deleted_at IS NULL;
    ELSIF item.issue_id IS NOT NULL THEN
        requester := task_owner;
    ELSE
        SELECT chat.creator_id INTO requester FROM chat_session chat
        WHERE chat.id=item.chat_session_id AND chat.workspace_id=$2 AND chat.agent_id=$3;
    END IF;
    IF requester IS NULL OR NOT EXISTS (SELECT 1 FROM team_mcp_approval_recipients($4,$2,item.issue_id))
        THEN RETURN NULL; END IF;

    INSERT INTO team_mcp_confirmation(run_id,workspace_id,issue_id,server_id,requester_id,tool_name,schema_digest,
        config_digest,arguments,destination,summary,service_account,claim_time)
    VALUES($1,$2,item.issue_id,$4,requester,$6,$7,$8,$9,$10,$11,$12,item.dispatched_at)
    ON CONFLICT (run_id) WHERE state IN ('pending','approved') DO NOTHING
    RETURNING id INTO request_id;
    IF request_id IS NULL THEN RETURN NULL; END IF;

    UPDATE agent_task_queue SET status='waiting_mcp_confirmation' WHERE id=$1;
    DELETE FROM task_token WHERE task_id=$1;
    INSERT INTO inbox_item(workspace_id,recipient_type,recipient_id,type,severity,issue_id,title,body,details)
    SELECT $2, 'member', recipient.user_id, 'team_mcp_confirmation', 'action_required',
        item.issue_id, '外部操作待确认', '待人工确认后才执行外发。',
        jsonb_build_object('confirmation_id',request_id)
    FROM (
        SELECT user_id FROM team_mcp_approval_recipients($4,$2,item.issue_id)
        UNION SELECT m.user_id FROM member m WHERE m.workspace_id=$2 AND m.user_id=task_owner AND m.role<>'guest'
    ) recipient;
    RETURN request_id;
END;
$$;

-- The claim that created the confirmation must finish draining its process
-- before an approved run can be reclaimed, even when approval comes immediately.
CREATE FUNCTION team_mcp_release_claim(run uuid, claim timestamptz) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE request team_mcp_confirmation%ROWTYPE;
BEGIN
    PERFORM 1 FROM agent_task_queue WHERE id=$1 FOR UPDATE;
    UPDATE team_mcp_confirmation SET released_at=now()
    WHERE run_id=$1 AND claim_time=$2 AND released_at IS NULL AND state IN ('pending','approved')
    RETURNING * INTO request;
    IF NOT FOUND THEN RETURN false; END IF;
    IF request.state='approved' THEN
        UPDATE agent_task_queue SET status='queued',dispatched_at=NULL,started_at=NULL,prepare_lease_expires_at=NULL
        WHERE id=request.run_id AND status='waiting_mcp_confirmation';
    END IF;
    RETURN true;
END;
$$;

CREATE FUNCTION team_mcp_approve_confirmation(confirmation uuid, space uuid, reviewer uuid)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE item agent_task_queue%ROWTYPE;
DECLARE request team_mcp_confirmation%ROWTYPE;
BEGIN
    SELECT q.* INTO item FROM agent_task_queue q JOIN team_mcp_confirmation c ON c.run_id=q.id
    WHERE c.id=$1 AND c.workspace_id=$2 FOR UPDATE OF q;
    IF NOT FOUND OR item.status<>'waiting_mcp_confirmation' THEN RETURN false; END IF;
    UPDATE team_mcp_confirmation c SET state='approved',approver_id=$3,decided_at=now()
    WHERE c.id=$1 AND c.workspace_id=$2 AND c.state='pending' AND c.expires_at>now()
        AND EXISTS(SELECT 1 FROM team_mcp_approval_recipients(c.server_id,$2,c.issue_id) eligible WHERE eligible.user_id=$3)
    RETURNING * INTO request;
    IF NOT FOUND THEN RETURN false; END IF;

    IF request.released_at IS NOT NULL THEN
        UPDATE agent_task_queue SET status='queued',dispatched_at=NULL,started_at=NULL,prepare_lease_expires_at=NULL
        WHERE id=request.run_id;
    END IF;
    UPDATE inbox_item SET archived=true WHERE workspace_id=$2
        AND type='team_mcp_confirmation' AND details->>'confirmation_id'=$1::text;
    RETURN true;
END;
$$;

CREATE FUNCTION team_mcp_abort_confirmation(confirmation uuid, final_state text, approver uuid) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE request team_mcp_confirmation%ROWTYPE;
DECLARE task_owner uuid;
DECLARE reason text;
BEGIN
    IF $2 NOT IN ('rejected','expired','withdrawn') THEN
        RAISE EXCEPTION 'invalid MCP termination';
    END IF;
    PERFORM 1 FROM agent_task_queue q JOIN team_mcp_confirmation c ON c.run_id=q.id
    WHERE c.id=$1 FOR UPDATE OF q;
    UPDATE team_mcp_confirmation c SET state=$2, approver_id=$3, decided_at=now()
    WHERE c.id=$1 AND c.state='pending'
        AND ($2<>'rejected' OR (c.expires_at>now() AND EXISTS(
            SELECT 1 FROM team_mcp_approval_recipients(c.server_id,c.workspace_id,c.issue_id) eligible
            WHERE eligible.user_id=$3)))
    RETURNING * INTO request;
    IF NOT FOUND THEN RETURN false; END IF;

    UPDATE inbox_item SET archived=true WHERE workspace_id=request.workspace_id
        AND type='team_mcp_confirmation' AND details->>'confirmation_id'=request.id::text;
    IF $2='withdrawn' THEN RETURN true; END IF;

    reason := CASE WHEN $2='rejected' THEN '外发被审批人拒绝' ELSE '外发审批已超时' END;
    UPDATE agent_task_queue SET status='cancelled', completed_at=now(), error=reason
    WHERE id=request.run_id AND status='waiting_mcp_confirmation';
    IF NOT FOUND THEN RETURN true; END IF;
    DELETE FROM task_token WHERE task_id=request.run_id;
    UPDATE issue SET status='blocked', updated_at=now()
    WHERE id=request.issue_id AND workspace_id=request.workspace_id AND status IN ('todo','in_progress','blocked')
    RETURNING owner_member_id INTO task_owner;
    INSERT INTO inbox_item(workspace_id,recipient_type,recipient_id,type,severity,issue_id,title,body,details)
    SELECT request.workspace_id, 'member', m.user_id, 'team_mcp_confirmation_aborted', 'attention',
        request.issue_id, '外发运行已中止', reason, jsonb_build_object('confirmation_id', request.id)
    FROM member m WHERE m.workspace_id=request.workspace_id AND m.user_id=coalesce(task_owner,request.requester_id);
    RETURN true;
END;
$$;

CREATE FUNCTION reconcile_team_mcp_confirmations() RETURNS void LANGUAGE plpgsql AS $$
DECLARE request record;
BEGIN
    FOR request IN
        SELECT c.id,q.status,c.expires_at FROM team_mcp_confirmation c
        JOIN agent_task_queue q ON q.id=c.run_id
        WHERE c.state='pending' AND (c.expires_at<=now() OR q.status<>'waiting_mcp_confirmation')
        ORDER BY c.expires_at LIMIT 100 FOR UPDATE OF q SKIP LOCKED
    LOOP
        PERFORM team_mcp_abort_confirmation(request.id,
            CASE WHEN request.status='waiting_mcp_confirmation' THEN 'expired' ELSE 'withdrawn' END,NULL);
    END LOOP;
END;
$$;
