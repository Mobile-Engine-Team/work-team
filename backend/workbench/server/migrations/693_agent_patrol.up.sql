-- Per-agent timed patrol (巡视): prompt-driven rules/focus on a schedule.
-- Findings stay internal and only feed Work · 多想一步 — never inbox notifications.
CREATE TABLE agent_patrol (
    agent_id uuid PRIMARY KEY REFERENCES agent(id) ON DELETE CASCADE,
    workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    enabled boolean NOT NULL DEFAULT false,
    rules_prompt text NOT NULL DEFAULT '',
    focus_prompt text NOT NULL DEFAULT '',
    schedule_kind text NOT NULL DEFAULT 'interval'
      CHECK (schedule_kind IN ('interval', 'cron')),
    interval_seconds integer NOT NULL DEFAULT 3600
      CHECK (interval_seconds >= 300),
    cron_expr text NOT NULL DEFAULT '',
    timezone text NOT NULL DEFAULT 'Asia/Shanghai',
    next_run_at timestamptz,
    last_run_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid REFERENCES "user"(id) ON DELETE SET NULL
);

CREATE INDEX agent_patrol_due
  ON agent_patrol(next_run_at)
  WHERE enabled AND next_run_at IS NOT NULL;

CREATE TABLE agent_patrol_finding (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    agent_id uuid NOT NULL REFERENCES agent(id) ON DELETE CASCADE,
    workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('issue', 'suggestion')),
    title text NOT NULL,
    summary text NOT NULL,
    evidence text[] NOT NULL DEFAULT '{}',
    query text NOT NULL DEFAULT '',
    fingerprint text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    consumed_at timestamptz,
    UNIQUE (agent_id, fingerprint)
);

CREATE INDEX agent_patrol_finding_open
  ON agent_patrol_finding(workspace_id, created_at DESC)
  WHERE consumed_at IS NULL;
