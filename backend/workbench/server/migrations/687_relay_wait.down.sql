DROP TABLE IF EXISTS relay_wait;
ALTER TABLE relay_automation_run DROP CONSTRAINT IF EXISTS relay_automation_run_status_check;
ALTER TABLE relay_automation_run
  ADD CONSTRAINT relay_automation_run_status_check
  CHECK (status IN ('queued','running','completed','skipped','failed'));
UPDATE relay_automation_run SET status='failed', skip_reason='wait removed', finished_at=COALESCE(finished_at, now())
WHERE status='waiting';
