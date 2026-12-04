-- Creating a room inserts every founding member; that is not "someone joined".
-- Handlers set relay.skip_member_joined=1 (transaction-local) during founding inserts.
CREATE OR REPLACE FUNCTION relay_emit_room_member_joined() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    IF current_setting('relay.skip_member_joined', true) = '1' THEN
      RETURN NEW;
    END IF;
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
