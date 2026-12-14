CREATE TABLE blueprint_dispatch_schedule (
    project_id uuid PRIMARY KEY REFERENCES project(id) ON DELETE CASCADE,
    next_check_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX blueprint_dispatch_due ON blueprint_dispatch_schedule(next_check_at,project_id);

-- A published version enables automatic dispatch for its project. Draft
-- writes produce no schedule entry, and existing plans are left as published.
CREATE FUNCTION schedule_blueprint_dispatch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO blueprint_dispatch_schedule(project_id) VALUES(NEW.project_id)
    ON CONFLICT(project_id) DO UPDATE SET next_check_at=excluded.next_check_at;
    RETURN NEW;
END; $$;
CREATE TRIGGER mobilework_schedule_blueprint_dispatch AFTER INSERT ON project_blueprint_version
FOR EACH ROW EXECUTE FUNCTION schedule_blueprint_dispatch();

CREATE FUNCTION blueprint_run_can_start(task uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT NOT EXISTS(
        SELECT 1 FROM issue i WHERE i.id=$1 AND i.project_id IS NOT NULL
        AND (i.status IN ('done','cancelled') OR (
            i.status IN ('backlog','todo','blocked')
            AND (blueprint_prerequisite_reason(i.id,i.workspace_id,i.project_id)<>''
                OR EXISTS(SELECT 1 FROM blueprint_prerequisite_review review WHERE review.issue_id=i.id))
        ))
    );
$$;

-- The claim and start endpoints are separate. Check again at the write
-- boundary because a prerequisite can reopen between those two requests.
CREATE FUNCTION guard_blueprint_agent_start() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    task issue%ROWTYPE;
BEGIN
    IF NEW.issue_id IS NULL OR NEW.trigger_comment_id IS NOT NULL
        OR NEW.status NOT IN ('dispatched','running') OR OLD.status=NEW.status
        OR OLD.started_at IS NOT NULL THEN RETURN NEW; END IF;
    SELECT * INTO task FROM issue WHERE id=NEW.issue_id;
    IF task.project_id IS NULL THEN RETURN NEW; END IF;
    PERFORM 1 FROM project WHERE id=task.project_id FOR SHARE NOWAIT;
    PERFORM lock_blueprint_prerequisites(task.id,task.workspace_id,task.project_id);
    IF NOT blueprint_run_can_start(task.id) THEN
        IF OLD.status='queued' THEN RETURN NULL; END IF;
        RAISE EXCEPTION '前置交付已变更，当前运行尚不能开工'
            USING ERRCODE='23514', CONSTRAINT='mobilework_issue_review_guard';
    END IF;
    RETURN NEW;
EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION '施工蓝图正在更新，请重试'
        USING ERRCODE='23514', CONSTRAINT='mobilework_issue_review_guard';
END; $$;
CREATE TRIGGER mobilework_guard_blueprint_agent_start BEFORE UPDATE OF status ON agent_task_queue
FOR EACH ROW EXECUTE FUNCTION guard_blueprint_agent_start();
