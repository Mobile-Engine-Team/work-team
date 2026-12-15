CREATE OR REPLACE FUNCTION team_mcp_release_claim(run uuid, claim timestamptz) RETURNS boolean LANGUAGE plpgsql AS $$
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

DROP TRIGGER team_mcp_protect_manual ON team_mcp_confirmation;
DROP FUNCTION team_mcp_protect_manual();
DROP FUNCTION team_mcp_record_receipt(uuid,uuid,uuid,text,uuid);
DROP FUNCTION team_mcp_begin_manual(uuid,uuid,uuid);
DROP FUNCTION team_mcp_request_confirmation(uuid,uuid,uuid,uuid,jsonb,text,text,text,jsonb,text,text,text,text);
ALTER TABLE team_mcp_confirmation DROP COLUMN manual_draft,DROP COLUMN receipt_at,DROP COLUMN receipt_attachment_id,
    DROP COLUMN receipt_url,DROP COLUMN manual_sender_id;
