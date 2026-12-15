DROP FUNCTION reconcile_issue_review_reminders(interval,interval);
DROP INDEX issue_review_reminder_once;
DROP INDEX issue_delivery_pending_age;
DELETE FROM inbox_item WHERE type='review_overdue';
