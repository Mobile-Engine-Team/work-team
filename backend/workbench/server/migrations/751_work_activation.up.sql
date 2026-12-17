CREATE TABLE work_activation (
 workspace_id uuid PRIMARY KEY REFERENCES workspace(id) ON DELETE CASCADE,
 runtime_id uuid NOT NULL REFERENCES agent_runtime(id) ON DELETE CASCADE,
 verified_by uuid REFERENCES "user"(id) ON DELETE SET NULL,
 verified_at timestamptz NOT NULL DEFAULT now()
);
-- Existing teams retain access. New teams must complete the live handshake.
INSERT INTO work_activation(workspace_id,runtime_id) SELECT workspace_id,id FROM team_platform_runtime;
