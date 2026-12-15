-- Committed events and per-agent deliveries survive restarts. Defaults remain passive.
CREATE TABLE agent_response_mode (
 workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
 scope_kind text NOT NULL CHECK(scope_kind IN ('room','issue')),
 scope_id uuid NOT NULL,
 active boolean NOT NULL DEFAULT false,
 enabled_by uuid NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(workspace_id,scope_kind,scope_id)
);
CREATE TABLE agent_response_event (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
 scope_kind text NOT NULL,
 scope_id uuid NOT NULL,
 source_id uuid NOT NULL,
 event_kind text NOT NULL,
 actor_id uuid NOT NULL,
 author_agent_id uuid,
 payload text NOT NULL,
 mode_revision timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expanded boolean NOT NULL DEFAULT false,
 UNIQUE(scope_kind,scope_id,source_id,event_kind)
);
CREATE TABLE agent_response_delivery (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 event_id uuid NOT NULL REFERENCES agent_response_event(id) ON DELETE CASCADE,
 agent_id uuid NOT NULL REFERENCES agent(id) ON DELETE CASCADE,
 status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','dispatched','skipped','failed')),
 attempts integer NOT NULL DEFAULT 0,
 reason text NOT NULL DEFAULT '',
 owns_task boolean NOT NULL DEFAULT false,
 updated_at timestamptz NOT NULL DEFAULT now(),
 task_id uuid REFERENCES agent_task_queue(id) ON DELETE SET NULL,
 UNIQUE(event_id,agent_id)
);
CREATE INDEX agent_response_pending ON agent_response_delivery(updated_at) WHERE status IN ('queued','running');
CREATE INDEX agent_response_unexpanded ON agent_response_event(created_at) WHERE NOT expanded;
CREATE FUNCTION capture_agent_response_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cfg agent_response_mode; ws uuid; kind text; scope uuid; actor uuid; source uuid; author_agent uuid; body text; event text;
BEGIN
 IF TG_TABLE_NAME='collaboration_message' THEN
  IF left(NEW.content,6)='【自动任务】' OR btrim(NEW.content)='' THEN RETURN NEW; END IF;
  SELECT workspace_id INTO ws FROM collaboration_room room WHERE room.id=NEW.room_id AND room.kind='group';
  kind:='room'; scope:=NEW.room_id; source:=NEW.id; actor:=NEW.sender_id; body:=NEW.content; event:='room.message';
 ELSIF TG_TABLE_NAME='comment' THEN
  IF NEW.type <> 'comment' OR btrim(NEW.content)='' THEN RETURN NEW; END IF;
  -- An automatic answer cannot recursively trigger more automatic answers.
  IF NEW.author_type='agent' AND EXISTS(SELECT 1 FROM agent_response_delivery d JOIN agent_task_queue q ON q.id=d.task_id WHERE q.id=NEW.source_task_id) THEN RETURN NEW; END IF;
  SELECT workspace_id INTO ws FROM issue WHERE id=NEW.issue_id;
  kind:='issue'; scope:=NEW.issue_id; source:=NEW.id; body:=NEW.content; event:='issue.comment';
  IF NEW.author_type='member' THEN actor:=NEW.author_id; ELSE author_agent:=NEW.author_id; END IF;
 ELSE
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NEW; END IF;
  ws:=NEW.workspace_id; kind:='issue'; scope:=NEW.id; source:=gen_random_uuid();
  event:='issue.status'; body:=concat('任务状态变更：',OLD.status,' → ',NEW.status,E'\n',NEW.title);
  -- Status writes do not carry a trusted human principal; use the enabling member, reauthorized at dispatch.
  IF EXISTS(SELECT 1 FROM agent_response_delivery d JOIN agent_response_event e ON e.id=d.event_id WHERE e.scope_id=scope AND d.status='dispatched' AND d.updated_at>now()-interval '2 minutes') THEN RETURN NEW; END IF;
 END IF;
 SELECT * INTO cfg FROM agent_response_mode WHERE workspace_id=ws AND scope_kind=kind AND scope_id=scope AND active;
 IF NOT FOUND THEN RETURN NEW; END IF;
 actor:=coalesce(actor,cfg.enabled_by);
 INSERT INTO agent_response_event(workspace_id,scope_kind,scope_id,source_id,event_kind,actor_id,author_agent_id,payload,mode_revision)
 VALUES(ws,kind,scope,source,event,actor,author_agent,left(body,20000),cfg.updated_at) ON CONFLICT DO NOTHING;
 RETURN NEW;
END; $$;
CREATE TRIGGER agent_response_room AFTER INSERT ON collaboration_message FOR EACH ROW EXECUTE FUNCTION capture_agent_response_event();
CREATE TRIGGER agent_response_comment AFTER INSERT ON comment FOR EACH ROW EXECUTE FUNCTION capture_agent_response_event();
CREATE TRIGGER agent_response_status AFTER UPDATE OF status ON issue FOR EACH ROW EXECUTE FUNCTION capture_agent_response_event();
ALTER TABLE agent_patrol ADD COLUMN last_error text NOT NULL DEFAULT '';
ALTER TABLE agent_patrol ADD COLUMN run_token uuid;
ALTER TABLE agent_patrol ADD COLUMN lease_until timestamptz;
ALTER TABLE agent_patrol_finding ADD COLUMN owner_id uuid REFERENCES "user"(id) ON DELETE CASCADE;
CREATE TABLE agent_patrol_review (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
 owner_id uuid NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
 fingerprint text NOT NULL,
 title text NOT NULL,
 summary text NOT NULL,
 evidence text[] NOT NULL,
 query text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(workspace_id,owner_id,fingerprint)
);
