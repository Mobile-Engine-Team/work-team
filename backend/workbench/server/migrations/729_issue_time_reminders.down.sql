DROP FUNCTION reconcile_issue_time_reminders();
DROP VIEW issue_time_reminder_conditions;
DROP INDEX issue_time_reminder_once;
DELETE FROM inbox_item WHERE details ? 'time_reminder_cycle';
