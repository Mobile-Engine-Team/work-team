-- Explicit view edits/refreshes belong to the chosen board, not the last answer.
-- IDs survive message removal so other versions do not lose their lineage.
ALTER TABLE workbench_message ADD COLUMN source_view_id uuid, ADD COLUMN view_id uuid;
