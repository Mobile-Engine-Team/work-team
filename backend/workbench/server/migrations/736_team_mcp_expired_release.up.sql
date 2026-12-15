CREATE OR REPLACE FUNCTION reconcile_team_mcp_sends() RETURNS void LANGUAGE plpgsql AS $$
DECLARE request record;
DECLARE task_owner uuid;
BEGIN
    UPDATE team_mcp_confirmation SET state='failed',execution_finished_at=now()
    WHERE state='executing' AND execution_started_at<now()-interval '2 minutes';

    FOR request IN
        SELECT c.*,q.status AS run_status FROM team_mcp_confirmation c
        JOIN agent_task_queue q ON q.id=c.run_id
        WHERE c.state='approved' AND (c.expires_at<=now() OR q.status IN ('cancelled','failed','completed'))
        ORDER BY c.expires_at LIMIT 100 FOR UPDATE OF q SKIP LOCKED
    LOOP
        UPDATE team_mcp_confirmation SET state=CASE WHEN expires_at<=now() THEN 'expired' ELSE 'withdrawn' END,
            execution_finished_at=now() WHERE id=request.id AND state='approved';
        IF NOT FOUND OR request.run_status<>'waiting_mcp_confirmation' THEN CONTINUE; END IF;

        UPDATE agent_task_queue SET status='cancelled',completed_at=now(),error='外发审批授权已过期'
        WHERE id=request.run_id;
        DELETE FROM task_token WHERE task_id=request.run_id;
        UPDATE issue SET status='blocked',updated_at=now()
        WHERE id=request.issue_id AND workspace_id=request.workspace_id AND status IN ('todo','in_progress','blocked')
        RETURNING owner_member_id INTO task_owner;
        INSERT INTO inbox_item(workspace_id,recipient_type,recipient_id,type,severity,issue_id,title,body,details)
        SELECT request.workspace_id,'member',m.user_id,'team_mcp_confirmation_aborted','attention',request.issue_id,
            '外发运行已中止','外发审批授权已过期',jsonb_build_object('confirmation_id',request.id)
        FROM member m WHERE m.workspace_id=request.workspace_id AND m.user_id=coalesce(task_owner,request.requester_id);
    END LOOP;
END;
$$;
