ALTER TABLE side_work_turn ADD COLUMN source_room_ids uuid[] NOT NULL DEFAULT '{}';
