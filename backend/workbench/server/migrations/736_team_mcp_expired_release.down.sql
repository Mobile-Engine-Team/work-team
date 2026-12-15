CREATE OR REPLACE FUNCTION reconcile_team_mcp_sends() RETURNS void LANGUAGE sql AS $$
    UPDATE team_mcp_confirmation SET state='failed',execution_finished_at=now()
    WHERE (state='executing' AND execution_started_at<now()-interval '2 minutes')
       OR (state='approved' AND expires_at<=now());
$$;
