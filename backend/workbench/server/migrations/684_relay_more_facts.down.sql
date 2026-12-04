DROP TRIGGER IF EXISTS relay_issue_created_outbox ON issue;
DROP FUNCTION IF EXISTS relay_emit_issue_created();
DROP TRIGGER IF EXISTS relay_room_member_joined_outbox ON collaboration_participant;
DROP FUNCTION IF EXISTS relay_emit_room_member_joined();
