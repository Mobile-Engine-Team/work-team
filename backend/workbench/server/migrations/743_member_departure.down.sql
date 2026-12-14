DROP TRIGGER mobilework_departed_issue_executor ON issue;
DROP FUNCTION guard_departed_issue_executor();

CREATE OR REPLACE FUNCTION guard_agent_archive_assignments() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM issue WHERE workspace_id=NEW.workspace_id
            AND assignee_type='agent' AND assignee_id=NEW.id
            AND status NOT IN ('done','cancelled')
    ) THEN
        RAISE EXCEPTION '请先处理该智能体的未完结任务'
            USING ERRCODE='23514', CONSTRAINT='mobilework_issue_review_guard';
    END IF;
    RETURN NEW;
END; $$;
