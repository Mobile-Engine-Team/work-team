ALTER TABLE work_proposal ADD COLUMN source_room_ids uuid[] NOT NULL DEFAULT '{}';
-- Cards created before provenance was recorded cannot be safely re-authorized.
UPDATE work_proposal SET state='stale' WHERE state='pending' AND (source='私密对话' OR source LIKE '伴随助手%');
