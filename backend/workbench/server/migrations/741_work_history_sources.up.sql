ALTER TABLE workbench_message ADD COLUMN source_room_ids uuid[] NOT NULL DEFAULT '{}';
