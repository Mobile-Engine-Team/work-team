-- Managed Work's temporary dispatch packets must also exist on fresh installs.
-- Existing deployments may already have this table from early provisioning.
CREATE TABLE IF NOT EXISTS work_daemon_input (
    task_id uuid PRIMARY KEY REFERENCES agent_task_queue(id) ON DELETE CASCADE,
    body jsonb NOT NULL,
    expires_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes',
    seq integer NOT NULL DEFAULT 0,
    partial text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS work_daemon_input_expiry ON work_daemon_input(expires_at);
