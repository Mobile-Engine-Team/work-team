-- Pending invitations are listed directly by account through GET /api/invitations.
DROP TRIGGER personal_invitation_inbox ON workspace;
DROP FUNCTION deliver_personal_invitations();
DROP TRIGGER invitation_status_inbox ON workspace_invitation;
DROP FUNCTION deliver_pending_invitation(uuid,uuid);

CREATE OR REPLACE FUNCTION deliver_invitation_status() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target workspace_invitation%ROWTYPE; outcome text; recipient uuid; note text;
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.status<>'pending' THEN RETURN OLD; END IF;
    target:=OLD; outcome:='revoked';
  ELSE
    IF OLD.status<>'pending' OR NEW.status=OLD.status THEN RETURN NEW; END IF;
    target:=NEW; outcome:=NEW.status;
  END IF;
  UPDATE inbox_item SET read=true,details=details||jsonb_build_object('invitation_status',outcome)
    WHERE type='invitation_pending' AND details->>'invitation_id'=target.id::text;
  IF outcome NOT IN ('accepted','declined','revoked') THEN RETURN target; END IF;
  note:=CASE outcome WHEN 'accepted' THEN '团队邀请已接受' WHEN 'declined' THEN '团队邀请已拒绝' ELSE '团队邀请已撤销' END;
  INSERT INTO inbox_item(workspace_id,recipient_type,recipient_id,type,title,body,details)
    SELECT target.workspace_id,'member',m.user_id,'invitation_'||outcome,note,target.invitee_email,jsonb_build_object('invitation_id',target.id,'invitation_status',outcome)
    FROM member m JOIN workspace w ON w.id=m.workspace_id WHERE m.workspace_id=target.workspace_id AND m.user_id=target.inviter_id ON CONFLICT DO NOTHING;
  IF outcome='accepted' THEN
    SELECT id INTO recipient FROM "user" WHERE lower(email)=target.invitee_email;
    IF recipient IS NOT NULL THEN
      INSERT INTO inbox_item(workspace_id,recipient_type,recipient_id,type,title,details)
        VALUES(target.workspace_id,'member',recipient,'invitation_accepted','已加入团队',jsonb_build_object('invitation_id',target.id,'invitation_status',outcome))
        ON CONFLICT DO NOTHING;
    END IF;
  END IF;
  RETURN target;
END; $$;
CREATE TRIGGER invitation_status_inbox AFTER UPDATE OF status OR DELETE ON workspace_invitation FOR EACH ROW EXECUTE FUNCTION deliver_invitation_status();

-- Remove personal conversation turns and squads before cascading through their
-- workspaces. Their restrictive agent references can span personal workspaces.
DELETE FROM room_agent_turn turn
USING collaboration_message msg, collaboration_room room, workspace w
WHERE turn.message_id = msg.id AND msg.room_id = room.id
  AND room.workspace_id = w.id AND w.kind = 'personal';

DELETE FROM squad s
USING workspace w
WHERE s.workspace_id = w.id AND w.kind = 'personal';

DELETE FROM workspace WHERE kind = 'personal';

ALTER TABLE workspace ADD CONSTRAINT workspace_team_only CHECK (kind = 'team' AND personal_owner_id IS NULL);
