ALTER TABLE issue ADD COLUMN review_configured_by uuid;
ALTER TABLE issue_delivery_review ADD COLUMN owner_member_id uuid,
    ADD COLUMN review_configured_by uuid;

CREATE OR REPLACE FUNCTION issue_requires_review(task issue) RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT task.review_required OR coalesce(task.assignee_type IN ('agent','squad'),false)
        OR EXISTS(SELECT 1 FROM issue_delivery_review d WHERE d.issue_id=task.id AND d.executor_type IN ('agent','squad'))
        OR EXISTS(SELECT 1 FROM agent_task_queue r WHERE r.issue_id=task.id AND r.started_at IS NOT NULL
            AND r.trigger_comment_id IS NULL)
        OR (coalesce(task.assignee_type='member' AND task.assignee_id=task.owner_member_id,false)
            AND EXISTS (
                SELECT 1 FROM attachment a
                JOIN LATERAL jsonb_array_elements(issue_delivery_files(task.id)) f ON f->>'id'=a.id::text
                WHERE a.issue_id=task.id AND a.uploader_type='member' AND a.uploader_id<>task.owner_member_id
            ));
$$;

CREATE OR REPLACE FUNCTION guard_issue_review() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    actor uuid := nullif(current_setting('multica.actor_id',true),'')::uuid;
    actor_type text := nullif(current_setting('multica.actor_type',true),'');
BEGIN
    IF TG_OP='INSERT' THEN
        IF NEW.status='done' AND (NEW.review_required OR NEW.assignee_type IN ('agent','squad')) THEN
            RAISE EXCEPTION '请提交待验收，不能直接完成' USING ERRCODE='23514', CONSTRAINT='mobilework_issue_review_guard';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD.status='in_review' AND (OLD.assignee_type,OLD.assignee_id) IS DISTINCT FROM (NEW.assignee_type,NEW.assignee_id) THEN
        RAISE EXCEPTION '请先打回当前交付，再改派执行者' USING ERRCODE='23514', CONSTRAINT='mobilework_issue_review_guard';
    END IF;
    IF OLD.status IS NOT DISTINCT FROM NEW.status OR current_setting('mobilework.review_issue',true)=NEW.id::text THEN
        RETURN NEW;
    END IF;
    IF (OLD.status='in_review' AND NEW.status<>'cancelled')
        OR (NEW.status='done' AND (issue_requires_review(OLD) OR issue_requires_review(NEW))) THEN
        RAISE EXCEPTION '请通过任务详情提交或验收' USING ERRCODE='23514', CONSTRAINT='mobilework_issue_review_guard';
    END IF;
    IF NEW.status='done' AND actor_type='member' AND actor IS DISTINCT FROM coalesce(OLD.assignee_id,OLD.owner_member_id) THEN
        RAISE EXCEPTION '只有当前任务执行者可提交交付' USING ERRCODE='23514', CONSTRAINT='mobilework_issue_review_guard';
    END IF;
    RETURN NEW;
END; $$;

DROP TRIGGER mobilework_issue_review_guard ON issue;
CREATE TRIGGER mobilework_issue_review_guard BEFORE INSERT OR UPDATE OF status,assignee_type,assignee_id ON issue
FOR EACH ROW EXECUTE FUNCTION guard_issue_review();

CREATE OR REPLACE FUNCTION record_issue_review_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    next_version integer;
    actor uuid := nullif(current_setting('multica.actor_id',true),'')::uuid;
BEGIN
    IF NEW.status NOT IN ('in_review','done') OR OLD.status=NEW.status
        OR current_setting('mobilework.review_issue',true)=NEW.id::text THEN
        RETURN NEW;
    END IF;
    SELECT coalesce(max(version),0)+1 INTO next_version FROM issue_delivery_review WHERE issue_id=NEW.id;
    INSERT INTO issue_delivery_review(issue_id,version,executor_type,executor_id,attachments,submitted_by,
        owner_member_id,review_configured_by,decision,decided_at,decided_by)
    VALUES(NEW.id,next_version,coalesce(NEW.assignee_type,'member'),NEW.assignee_id,issue_delivery_files(NEW.id),actor,
        NEW.owner_member_id,NEW.review_configured_by,CASE WHEN NEW.status='done' THEN 'completed' END,
        CASE WHEN NEW.status='done' THEN now() END, CASE WHEN NEW.status='done' THEN actor END);
    IF NEW.status='in_review' AND NEW.owner_member_id IS NOT NULL THEN
        INSERT INTO inbox_item(workspace_id,recipient_type,recipient_id,type,severity,issue_id,title,body)
        VALUES(NEW.workspace_id,'member',NEW.owner_member_id,'review_requested','action_required',NEW.id,'任务待验收',NEW.title);
    END IF;
    RETURN NEW;
END; $$;
