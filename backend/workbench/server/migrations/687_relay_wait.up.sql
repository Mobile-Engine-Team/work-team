-- Pause a run on a wait node; resume when a later fact matches.
ALTER TABLE relay_automation_run DROP CONSTRAINT IF EXISTS relay_automation_run_status_check;
ALTER TABLE relay_automation_run
  ADD CONSTRAINT relay_automation_run_status_check
  CHECK (status IN ('queued','running','waiting','completed','skipped','failed'));

CREATE TABLE IF NOT EXISTS relay_wait (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    automation_id uuid NOT NULL REFERENCES relay_automation(id) ON DELETE CASCADE,
    workspace_id uuid NOT NULL,
    run_id uuid NOT NULL REFERENCES relay_automation_run(id) ON DELETE CASCADE,
    node_id text NOT NULL,
    match_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    bag_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    consumed_at timestamptz
);
CREATE INDEX IF NOT EXISTS relay_wait_open ON relay_wait(workspace_id, created_at) WHERE consumed_at IS NULL;
CREATE INDEX IF NOT EXISTS relay_wait_automation ON relay_wait(automation_id) WHERE consumed_at IS NULL;
