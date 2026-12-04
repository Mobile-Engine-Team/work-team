DROP INDEX IF EXISTS workbench_conversation_archived;
ALTER TABLE workbench_conversation DROP COLUMN IF EXISTS archived_at;
DROP INDEX IF EXISTS navigation_archives_by_user;
DROP TABLE IF EXISTS navigation_archive;
