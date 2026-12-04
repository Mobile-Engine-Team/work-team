-- Extra relay facts: member joined room + issue created (side-channel only).

CREATE OR REPLACE FUNCTION relay_emit_room_member_joined() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    INSERT INTO relay_outbox(workspace_id, fact_type, payload)
    SELECT r.workspace_id, 'room.member_joined',
      jsonb_build_object(
        'type', 'room.member_joined',
        'workspace_id', r.workspace_id,
        'room_id', NEW.room_id,
        'actor_type', 'member',
        'actor_id', m.user_id,
        'payload', jsonb_build_object(
          'member_id', NEW.member_id,
          'user_id', m.user_id,
          'room_title', coalesce(r.title, '')
        )
      )
    FROM collaboration_room r
    JOIN member m ON m.id = NEW.member_id
    WHERE r.id = NEW.room_id;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS relay_room_member_joined_outbox ON collaboration_participant;
CREATE TRIGGER relay_room_member_joined_outbox
  AFTER INSERT ON collaboration_participant
  FOR EACH ROW EXECUTE FUNCTION relay_emit_room_member_joined();

CREATE OR REPLACE FUNCTION relay_emit_issue_created() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    INSERT INTO relay_outbox(workspace_id, fact_type, payload)
    VALUES (NEW.workspace_id, 'issue.created',
      jsonb_build_object(
        'type', 'issue.created',
        'workspace_id', NEW.workspace_id,
        'issue_id', NEW.id,
        'actor_type', coalesce(NEW.creator_type, 'member'),
        'actor_id', NEW.creator_id,
        'payload', jsonb_build_object(
          'title', coalesce(NEW.title, ''),
          'status', coalesce(NEW.status, ''),
          'priority', coalesce(NEW.priority, ''),
          'project_id', NEW.project_id,
          'assignee_type', coalesce(NEW.assignee_type, ''),
          'assignee_id', NEW.assignee_id
        )
      ));
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS relay_issue_created_outbox ON issue;
CREATE TRIGGER relay_issue_created_outbox
  AFTER INSERT ON issue
  FOR EACH ROW EXECUTE FUNCTION relay_emit_issue_created();
