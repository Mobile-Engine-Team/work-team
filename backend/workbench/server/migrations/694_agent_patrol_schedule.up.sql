-- Idempotent: add schedule columns if an older 693 created agent_patrol without them.
ALTER TABLE agent_patrol
  ADD COLUMN IF NOT EXISTS schedule_kind text NOT NULL DEFAULT 'interval',
  ADD COLUMN IF NOT EXISTS interval_seconds integer NOT NULL DEFAULT 3600,
  ADD COLUMN IF NOT EXISTS cron_expr text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT 'Asia/Shanghai',
  ADD COLUMN IF NOT EXISTS next_run_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_run_at timestamptz;

UPDATE agent_patrol
SET next_run_at = coalesce(next_run_at, now() + make_interval(secs => greatest(interval_seconds, 300)))
WHERE enabled AND next_run_at IS NULL;

CREATE INDEX IF NOT EXISTS agent_patrol_due
  ON agent_patrol(next_run_at)
  WHERE enabled AND next_run_at IS NOT NULL;
