CREATE OR REPLACE FUNCTION guard_agent_archive_assignments() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM issue WHERE workspace_id=NEW.workspace_id
            AND assignee_type='agent' AND assignee_id=NEW.id
            AND status NOT IN ('done','cancelled')
            AND NOT (
                status='blocked'
                AND current_setting('mobilework.departing_member',true) IS NOT DISTINCT FROM NEW.owner_id::text
                AND metadata->>'departed_executor' IS NOT DISTINCT FROM NEW.id::text
            )
    ) THEN
        RAISE EXCEPTION '请先处理该智能体的未完结任务'
            USING ERRCODE='23514', CONSTRAINT='mobilework_issue_review_guard';
    END IF;
    RETURN NEW;
END; $$;

CREATE FUNCTION guard_departed_issue_executor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.status='blocked' AND NEW.status NOT IN ('blocked','cancelled')
        AND NEW.assignee_type='agent'
        AND (NEW.assignee_type,NEW.assignee_id) IS NOT DISTINCT FROM (OLD.assignee_type,OLD.assignee_id)
        AND EXISTS (SELECT 1 FROM agent WHERE id=NEW.assignee_id AND archived_at IS NOT NULL)
    THEN
        RAISE EXCEPTION '请先为任务改派可用执行者'
            USING ERRCODE='23514', CONSTRAINT='mobilework_issue_review_guard';
    END IF;
    RETURN NEW;
END; $$;
CREATE TRIGGER mobilework_departed_issue_executor BEFORE UPDATE OF status ON issue
FOR EACH ROW EXECUTE FUNCTION guard_departed_issue_executor();
