CREATE TABLE issue_delivery_supplement (
    id uuid PRIMARY KEY,
    issue_id uuid NOT NULL REFERENCES issue(id) ON DELETE CASCADE,
    submitted_by uuid NOT NULL,
    submitted_at timestamptz NOT NULL DEFAULT now(),
    attachment_ids uuid[] NOT NULL CHECK (cardinality(attachment_ids) BETWEEN 1 AND 12),
    attachments jsonb NOT NULL,
    confirmed_by uuid,
    confirmed_at timestamptz,
    withdrawn_at timestamptz
);

CREATE UNIQUE INDEX issue_delivery_supplement_pending_idx ON issue_delivery_supplement(issue_id)
    WHERE confirmed_at IS NULL AND withdrawn_at IS NULL;

CREATE FUNCTION close_issue_delivery_supplement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE issue_delivery_supplement SET withdrawn_at=now()
    WHERE issue_id=NEW.id AND confirmed_at IS NULL AND withdrawn_at IS NULL;
    UPDATE inbox_item SET archived=true WHERE issue_id=NEW.id AND type='delivery_supplement' AND NOT archived;
    RETURN NEW;
END; $$;
CREATE TRIGGER mobilework_close_delivery_supplement AFTER UPDATE OF status ON issue
FOR EACH ROW WHEN (OLD.status='done' AND NEW.status<>'done') EXECUTE FUNCTION close_issue_delivery_supplement();

CREATE FUNCTION guard_completed_delivery_upload() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    task_status text;
BEGIN
    IF NEW.issue_id IS NULL OR NEW.comment_id IS NOT NULL OR NEW.source_context_id IS NOT NULL
        OR (TG_OP='UPDATE' AND OLD.issue_id IS NOT DISTINCT FROM NEW.issue_id)
        OR current_setting('mobilework.delivery_supplement',true)=NEW.issue_id::text THEN
        RETURN NEW;
    END IF;
    SELECT status INTO task_status FROM issue WHERE id=NEW.issue_id FOR NO KEY UPDATE;
    IF task_status='done' THEN
        RAISE EXCEPTION '已完成的任务请通过补件申请提交文件'
            USING ERRCODE='23514', CONSTRAINT='mobilework_issue_review_guard';
    END IF;
    RETURN NEW;
END; $$;
CREATE TRIGGER mobilework_completed_delivery_upload BEFORE INSERT OR UPDATE OF issue_id ON attachment
FOR EACH ROW EXECUTE FUNCTION guard_completed_delivery_upload();


CREATE FUNCTION reroute_issue_delivery_supplement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE inbox_item SET archived=true WHERE issue_id=NEW.id AND type='delivery_supplement' AND NOT archived;
    IF NEW.owner_member_id IS NOT NULL THEN
        INSERT INTO inbox_item(workspace_id,recipient_type,recipient_id,type,severity,issue_id,title,body,details)
        SELECT NEW.workspace_id,'member',NEW.owner_member_id,'delivery_supplement','action_required',
            NEW.id,'交付补件待确认',NEW.title,jsonb_build_object('request_id',s.id)
        FROM issue_delivery_supplement s WHERE s.issue_id=NEW.id AND s.confirmed_at IS NULL AND s.withdrawn_at IS NULL;
    END IF;
    RETURN NEW;
END; $$;
CREATE TRIGGER mobilework_reroute_delivery_supplement AFTER UPDATE OF owner_member_id ON issue
FOR EACH ROW WHEN (OLD.owner_member_id IS DISTINCT FROM NEW.owner_member_id AND NEW.status='done')
EXECUTE FUNCTION reroute_issue_delivery_supplement();
