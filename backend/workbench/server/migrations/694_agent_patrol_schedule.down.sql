DROP INDEX IF EXISTS agent_patrol_due;
ALTER TABLE agent_patrol
  DROP COLUMN IF EXISTS schedule_kind,
  DROP COLUMN IF EXISTS interval_seconds,
  DROP COLUMN IF EXISTS cron_expr,
  DROP COLUMN IF EXISTS timezone,
  DROP COLUMN IF EXISTS next_run_at,
  DROP COLUMN IF EXISTS last_run_at;