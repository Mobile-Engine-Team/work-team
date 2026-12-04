-- Squad-scoped auto-relay automations (decoupled from issue_wakeup / autopilot).
CREATE TABLE IF NOT EXISTS relay_automation (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    squad_id uuid NOT NULL REFERENCES squad(id) ON DELETE CASCADE,
    title text NOT NULL,
    enabled boolean NOT NULL DEFAULT true,
    graph_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_by uuid NOT NULL,
    revision integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS relay_automation_workspace ON relay_automation(workspace_id);
CREATE INDEX IF NOT EXISTS relay_automation_squad ON relay_automation(squad_id);
CREATE INDEX IF NOT EXISTS relay_automation_enabled ON relay_automation(workspace_id) WHERE enabled;

CREATE TABLE IF NOT EXISTS relay_automation_run (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    automation_id uuid NOT NULL REFERENCES relay_automation(id) ON DELETE CASCADE,
    workspace_id uuid NOT NULL,
    trigger_fact jsonb NOT NULL DEFAULT '{}'::jsonb,
    status text NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued','running','completed','skipped','failed')),
    skip_reason text NOT NULL DEFAULT '',
    started_at timestamptz,
    finished_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS relay_automation_run_auto ON relay_automation_run(automation_id, created_at DESC);

CREATE TABLE IF NOT EXISTS relay_outbox (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL,
    fact_type text NOT NULL,
    payload jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    processed_at timestamptz
);
CREATE INDEX IF NOT EXISTS relay_outbox_due ON relay_outbox(created_at) WHERE processed_at IS NULL;

-- Side-channel capture: never fails the original write (EXCEPTION handlers).
CREATE OR REPLACE FUNCTION relay_emit_room_message() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    -- Skip relay-dispatched messages (prefix) to avoid self-trigger loops.
    IF left(coalesce(NEW.content,''), 6) = '【自动任务】' THEN
      RETURN NEW;
    END IF;
    INSERT INTO relay_outbox(workspace_id, fact_type, payload)
    SELECT r.workspace_id, 'room.message_created',
      jsonb_build_object(
        'type', 'room.message_created',
        'workspace_id', r.workspace_id,
        'room_id', NEW.room_id,
        'message_id', NEW.id,
        'actor_type', 'member',
        'actor_id', NEW.sender_id,
        'payload', jsonb_build_object('content', left(coalesce(NEW.content,''), 4000), 'message_id', NEW.id)
      )
    FROM collaboration_room r WHERE r.id = NEW.room_id;
  EXCEPTION WHEN OTHERS THEN
    NULL; -- never block chat
  END;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS relay_room_message_outbox ON collaboration_message;
CREATE TRIGGER relay_room_message_outbox
  AFTER INSERT ON collaboration_message
  FOR EACH ROW EXECUTE FUNCTION relay_emit_room_message();

CREATE OR REPLACE FUNCTION relay_emit_comment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    INSERT INTO relay_outbox(workspace_id, fact_type, payload)
    SELECT i.workspace_id, 'comment.created',
      jsonb_build_object(
        'type', 'comment.created',
        'workspace_id', i.workspace_id,
        'issue_id', NEW.issue_id,
        'actor_type', coalesce(NEW.author_type, 'member'),
        'actor_id', NEW.author_id,
        'payload', jsonb_build_object('content', left(coalesce(NEW.content,''), 4000), 'comment_id', NEW.id)
      )
    FROM issue i WHERE i.id = NEW.issue_id AND NEW.deleted_at IS NULL;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS relay_comment_outbox ON comment;
CREATE TRIGGER relay_comment_outbox
  AFTER INSERT ON comment
  FOR EACH ROW EXECUTE FUNCTION relay_emit_comment();

CREATE OR REPLACE FUNCTION relay_emit_issue_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      INSERT INTO relay_outbox(workspace_id, fact_type, payload)
      VALUES (NEW.workspace_id, 'issue.status_changed',
        jsonb_build_object(
          'type', 'issue.status_changed',
          'workspace_id', NEW.workspace_id,
          'issue_id', NEW.id,
          'payload', jsonb_build_object('status', NEW.status, 'previous_status', OLD.status)
        ));
    END IF;
    IF NEW.assignee_type IS DISTINCT FROM OLD.assignee_type OR NEW.assignee_id IS DISTINCT FROM OLD.assignee_id THEN
      INSERT INTO relay_outbox(workspace_id, fact_type, payload)
      VALUES (NEW.workspace_id, 'issue.assignee_changed',
        jsonb_build_object(
          'type', 'issue.assignee_changed',
          'workspace_id', NEW.workspace_id,
          'issue_id', NEW.id,
          'payload', jsonb_build_object(
            'assignee_type', coalesce(NEW.assignee_type,''),
            'assignee_id', NEW.assignee_id,
            'previous_assignee_type', coalesce(OLD.assignee_type,''),
            'previous_assignee_id', OLD.assignee_id
          )
        ));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS relay_issue_outbox ON issue;
CREATE TRIGGER relay_issue_outbox
  AFTER UPDATE ON issue
  FOR EACH ROW EXECUTE FUNCTION relay_emit_issue_change();

CREATE OR REPLACE FUNCTION relay_emit_task_status() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  fact text;
  ws uuid;
BEGIN
  BEGIN
    IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
      RETURN NEW;
    END IF;
    IF NEW.status = 'completed' THEN
      fact := 'task.completed';
    ELSIF NEW.status = 'failed' THEN
      fact := 'task.failed';
    ELSE
      RETURN NEW;
    END IF;
    SELECT a.workspace_id INTO ws FROM agent a WHERE a.id = NEW.agent_id;
    IF ws IS NULL THEN
      RETURN NEW;
    END IF;
    INSERT INTO relay_outbox(workspace_id, fact_type, payload)
    VALUES (ws, fact,
      jsonb_build_object(
        'type', fact,
        'workspace_id', ws,
        'issue_id', NEW.issue_id,
        'actor_type', 'agent',
        'actor_id', NEW.agent_id,
        'payload', jsonb_build_object(
          'task_id', NEW.id,
          'status', NEW.status,
          'error', coalesce(NEW.error, '')
        )
      ));
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS relay_task_outbox ON agent_task_queue;
CREATE TRIGGER relay_task_outbox
  AFTER UPDATE OF status ON agent_task_queue
  FOR EACH ROW EXECUTE FUNCTION relay_emit_task_status();
