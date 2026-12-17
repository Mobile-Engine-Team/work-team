DROP FUNCTION room_removable(uuid,uuid);
ALTER TABLE collaboration_room_agent DROP COLUMN invited_by_member,DROP COLUMN invited_at;
ALTER TABLE collaboration_participant DROP COLUMN invited_by_member,DROP COLUMN invited_at;
