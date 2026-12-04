-- Auto-task dispatch messages stay in DB for room_agent_turn, but must not
-- create inbox noise or look like a member spoke.
CREATE OR REPLACE FUNCTION deliver_collaboration_message() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF left(coalesce(NEW.content,''), 6) = '【自动任务】' THEN
    RETURN NEW;
  END IF;
  INSERT INTO inbox_item(workspace_id,recipient_type,recipient_id,type,title,details)
    SELECT r.workspace_id,'member',m.user_id,'room_message','收到新会话消息',
      jsonb_build_object('room_id',r.id,'message_id',NEW.id,'participant_id',m.id)
    FROM collaboration_room r JOIN collaboration_participant p ON p.room_id=r.id JOIN member m ON m.id=p.member_id AND m.workspace_id=r.workspace_id
    WHERE r.id=NEW.room_id AND m.user_id<>NEW.sender_id;
  RETURN NEW;
END; $$;
