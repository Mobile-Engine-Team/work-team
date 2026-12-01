-- Personal Work conversations can open into a collaboration room in place.
-- The same Work thread keeps its history; later @ invites join that room.
ALTER TABLE workbench_conversation
  ADD COLUMN room_id uuid UNIQUE REFERENCES collaboration_room(id) ON DELETE SET NULL;
CREATE INDEX workbench_conversation_room ON workbench_conversation(room_id)
  WHERE room_id IS NOT NULL;
