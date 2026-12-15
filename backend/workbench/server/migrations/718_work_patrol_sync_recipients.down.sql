DROP INDEX work_patrol_sync_recipient;
DROP VIEW work_patrol_active_sync;
ALTER TABLE work_patrol_sync DROP COLUMN issue_signature;
DROP FUNCTION work_patrol_issue_signature(issue);
