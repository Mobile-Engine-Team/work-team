DROP FUNCTION reconcile_blueprint_start_reminders(interval);
DROP VIEW blueprint_pending_human_start;
DROP INDEX blueprint_start_reminder_once;
DROP INDEX blueprint_ready_latest;
DELETE FROM inbox_item WHERE type='blueprint_start_overdue';
