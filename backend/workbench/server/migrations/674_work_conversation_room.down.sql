DROP INDEX IF EXISTS workbench_conversation_room;
ALTER TABLE workbench_conversation DROP COLUMN IF EXISTS room_id;
