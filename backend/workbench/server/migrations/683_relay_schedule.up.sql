-- Schedule trigger state for relay automations (at / every / cron).
CREATE TABLE IF NOT EXISTS relay_schedule_state (
    automation_id uuid NOT NULL REFERENCES relay_automation(id) ON DELETE CASCADE,
    node_id text NOT NULL,
    next_fire_at timestamptz,
    last_fired_at timestamptz,
    PRIMARY KEY (automation_id, node_id)
);
CREATE INDEX IF NOT EXISTS relay_schedule_due
    ON relay_schedule_state(next_fire_at)
    WHERE next_fire_at IS NOT NULL;
