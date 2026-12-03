ALTER TABLE collaboration_room_agent DROP COLUMN IF EXISTS nickname;
ALTER TABLE member DROP COLUMN IF EXISTS last_seen_at, DROP COLUMN IF EXISTS real_name;
DROP INDEX IF EXISTS workspace_join_link_code;
ALTER TABLE workspace_join_link DROP COLUMN IF EXISTS use_count, DROP COLUMN IF EXISTS max_uses, DROP COLUMN IF EXISTS code;
DROP INDEX IF EXISTS collaboration_message_reply;
ALTER TABLE collaboration_message DROP COLUMN IF EXISTS reply_to;
