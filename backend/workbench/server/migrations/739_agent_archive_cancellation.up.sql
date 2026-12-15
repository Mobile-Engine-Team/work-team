-- The agent archive endpoint now settles each task using the same authority,
-- blueprint gate and cleanup as a cancellation from task details.
DROP TRIGGER mw_archive_agent_work ON agent;

CREATE FUNCTION guard_agent_archive_assignments() RETURNS trigger LANGUAGE plpgsql AS $$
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
CREATE TRIGGER mw_archive_agent_work AFTER UPDATE OF archived_at ON agent
FOR EACH ROW WHEN (OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL)
EXECUTE FUNCTION guard_agent_archive_assignments();
