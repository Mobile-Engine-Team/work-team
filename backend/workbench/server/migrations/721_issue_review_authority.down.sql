DROP TRIGGER mobilework_issue_review_guard ON issue;
CREATE OR REPLACE FUNCTION issue_requires_review(task issue) RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT task.review_required OR coalesce(task.assignee_type IN ('agent','squad'),false)
        OR EXISTS(SELECT 1 FROM issue_delivery_review d WHERE d.issue_id=task.id AND d.executor_type IN ('agent','squad'))
        OR EXISTS(SELECT 1 FROM agent_task_queue r WHERE r.issue_id=task.id AND r.started_at IS NOT NULL
            AND r.trigger_comment_id IS NULL);
$$;

CREATE OR REPLACE FUNCTION guard_issue_review() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP='INSERT' THEN
        IF NEW.status='done' AND (NEW.review_required OR NEW.assignee_type IN ('agent','squad')) THEN
            RAISE EXCEPTION '请提交待验收，不能直接完成' USING ERRCODE='23514', CONSTRAINT='mobilework_issue_review_guard';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD.status IS NOT DISTINCT FROM NEW.status THEN
        RETURN NEW;
    END IF;
    IF current_setting('mobilework.review_issue',true)=NEW.id::text THEN
        RETURN NEW;
    END IF;
    IF (OLD.status='in_review' AND NEW.status IN ('done','in_progress'))
        OR (NEW.status='done' AND (issue_requires_review(OLD) OR NEW.review_required OR NEW.assignee_type IN ('agent','squad'))) THEN
        RAISE EXCEPTION '请通过任务详情提交或验收' USING ERRCODE='23514', CONSTRAINT='mobilework_issue_review_guard';
    END IF;
    RETURN NEW;
END; $$;
CREATE TRIGGER mobilework_issue_review_guard BEFORE INSERT OR UPDATE OF status ON issue
FOR EACH ROW EXECUTE FUNCTION guard_issue_review();

CREATE OR REPLACE FUNCTION record_issue_review_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    next_version integer;
BEGIN
    IF NEW.status<>'in_review' OR OLD.status='in_review' OR current_setting('mobilework.review_issue',true)=NEW.id::text THEN
        RETURN NEW;
    END IF;
    SELECT coalesce(max(version),0)+1 INTO next_version FROM issue_delivery_review WHERE issue_id=NEW.id;
    INSERT INTO issue_delivery_review(issue_id,version,executor_type,executor_id,attachments)
      VALUES(NEW.id,next_version,coalesce(NEW.assignee_type,'member'),NEW.assignee_id,issue_delivery_files(NEW.id));
    IF NEW.owner_member_id IS NOT NULL THEN
        INSERT INTO inbox_item(workspace_id,recipient_type,recipient_id,type,severity,issue_id,title,body)
        VALUES(NEW.workspace_id,'member',NEW.owner_member_id,'review_requested','action_required',NEW.id,'任务待验收',NEW.title);
    END IF;
    RETURN NEW;
END; $$;
ALTER TABLE issue_delivery_review DROP COLUMN review_configured_by, DROP COLUMN owner_member_id;
ALTER TABLE issue DROP COLUMN review_configured_by;
