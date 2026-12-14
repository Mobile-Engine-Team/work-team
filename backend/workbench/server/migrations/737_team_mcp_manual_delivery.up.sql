ALTER TABLE team_mcp_confirmation
    ADD COLUMN manual_sender_id uuid,
    ADD COLUMN manual_draft text,
    ADD COLUMN receipt_url text,
    ADD COLUMN receipt_attachment_id uuid REFERENCES attachment(id) ON DELETE SET NULL,
    ADD COLUMN receipt_at timestamptz;

-- Retain the original request function for existing callers and migrations.
CREATE FUNCTION team_mcp_request_confirmation(
    run uuid, space uuid, executor uuid, connector uuid, expected_config jsonb,
    tool text, schema_hash text, config_hash text, call_arguments jsonb,
    target text, preview text, account text, draft text
) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE request_id uuid;
BEGIN
    request_id := team_mcp_request_confirmation($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12);
    UPDATE team_mcp_confirmation SET manual_draft=$13 WHERE id=request_id AND issue_id IS NOT NULL;
    RETURN request_id;
END;
$$;

CREATE FUNCTION team_mcp_begin_manual(confirmation uuid, space uuid, sender uuid)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
    PERFORM 1 FROM agent_task_queue q JOIN team_mcp_confirmation c ON c.run_id=q.id
    WHERE c.id=$1 AND c.workspace_id=$2 AND q.status='waiting_mcp_confirmation' FOR UPDATE OF q;
    IF NOT FOUND THEN RETURN false; END IF;
    UPDATE team_mcp_confirmation c SET manual_sender_id=$3
    FROM issue i
    WHERE c.id=$1 AND c.workspace_id=$2 AND c.state='pending' AND c.expires_at>now()
        AND c.manual_draft IS NOT NULL
        AND (c.manual_sender_id IS NULL OR c.manual_sender_id=$3)
        AND i.id=c.issue_id AND i.owner_member_id=$3 AND i.workspace_id=$2
        AND i.status NOT IN ('done','cancelled','in_review')
        AND EXISTS (SELECT 1 FROM member m WHERE m.workspace_id=$2 AND m.user_id=$3 AND m.role<>'guest');
    RETURN FOUND;
END;
$$;

CREATE FUNCTION team_mcp_record_receipt(confirmation uuid, space uuid, sender uuid, receipt_link text, screenshot uuid)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE request team_mcp_confirmation%ROWTYPE;
BEGIN
    IF ($4 IS NULL)=($5 IS NULL) THEN RETURN false; END IF;
    IF EXISTS (SELECT 1 FROM team_mcp_confirmation c JOIN issue i ON i.id=c.issue_id
        WHERE c.id=$1 AND c.workspace_id=$2 AND c.manual_sender_id=$3 AND i.owner_member_id=$3
            AND c.receipt_at IS NOT NULL AND c.receipt_url IS NOT DISTINCT FROM $4
            AND c.receipt_attachment_id IS NOT DISTINCT FROM $5) THEN RETURN true; END IF;
    PERFORM 1 FROM agent_task_queue q JOIN team_mcp_confirmation c ON c.run_id=q.id
    WHERE c.id=$1 AND c.workspace_id=$2 AND q.status='waiting_mcp_confirmation' FOR UPDATE OF q;
    IF NOT FOUND THEN RETURN false; END IF;
    SELECT c.* INTO request FROM team_mcp_confirmation c
    JOIN issue i ON i.id=c.issue_id AND i.owner_member_id=$3 AND i.workspace_id=$2
    WHERE c.id=$1 AND c.workspace_id=$2 AND c.state='pending' AND c.manual_sender_id=$3 AND c.expires_at>now()
        AND i.status NOT IN ('done','cancelled','in_review')
        AND EXISTS (SELECT 1 FROM member m WHERE m.workspace_id=$2 AND m.user_id=$3 AND m.role<>'guest')
    FOR UPDATE OF c;
    IF NOT FOUND THEN RETURN false; END IF;
    IF $5 IS NOT NULL THEN
        UPDATE attachment SET issue_id=request.issue_id WHERE id=$5 AND workspace_id=$2
            AND uploader_type='member' AND uploader_id=$3 AND issue_id IS NULL AND comment_id IS NULL
            AND chat_session_id IS NULL AND task_id IS NULL AND source_context_id IS NULL
            AND content_type IN ('image/png','image/jpeg','image/webp') AND size_bytes>0 AND btrim(url)<>'';
        IF NOT FOUND THEN RETURN false; END IF;
    END IF;
    PERFORM 1 FROM issue i WHERE i.id=request.issue_id AND i.workspace_id=$2 AND i.owner_member_id=$3
        AND i.status NOT IN ('done','cancelled','in_review') FOR UPDATE;
    IF NOT FOUND THEN
        IF $5 IS NOT NULL THEN
            UPDATE attachment SET issue_id=NULL WHERE id=$5;
        END IF;
        RETURN false;
    END IF;
    UPDATE team_mcp_confirmation SET state='sent',decided_at=now(),receipt_url=$4,receipt_attachment_id=$5,receipt_at=now()
    WHERE id=$1;
    UPDATE issue SET revision=revision+1 WHERE id=request.issue_id;
    UPDATE inbox_item SET archived=true WHERE workspace_id=$2 AND type='team_mcp_confirmation'
        AND details->>'confirmation_id'=$1::text;
    IF request.released_at IS NOT NULL THEN
        UPDATE agent_task_queue SET status='queued',dispatched_at=NULL,started_at=NULL,prepare_lease_expires_at=NULL
        WHERE id=request.run_id;
    END IF;
    RETURN true;
END;
$$;

-- Any approval path must honor a human's prior selection of manual delivery.
CREATE FUNCTION team_mcp_protect_manual() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.manual_sender_id IS NOT NULL AND NEW.state='approved' THEN RETURN NULL; END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER team_mcp_protect_manual BEFORE UPDATE OF state ON team_mcp_confirmation
    FOR EACH ROW EXECUTE FUNCTION team_mcp_protect_manual();

CREATE OR REPLACE FUNCTION team_mcp_release_claim(run uuid, claim timestamptz) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE request team_mcp_confirmation%ROWTYPE;
BEGIN
    PERFORM 1 FROM agent_task_queue WHERE id=$1 FOR UPDATE;
    UPDATE team_mcp_confirmation SET released_at=now()
    WHERE run_id=$1 AND claim_time=$2 AND released_at IS NULL AND (state IN ('pending','approved') OR (state='sent' AND receipt_at IS NOT NULL))
    RETURNING * INTO request;
    IF NOT FOUND THEN RETURN false; END IF;
    IF request.state='approved' OR request.receipt_at IS NOT NULL THEN
        UPDATE agent_task_queue SET status='queued',dispatched_at=NULL,started_at=NULL,prepare_lease_expires_at=NULL
        WHERE id=request.run_id AND status='waiting_mcp_confirmation';
    END IF;
    RETURN true;
END;
$$;

