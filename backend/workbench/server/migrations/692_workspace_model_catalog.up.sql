CREATE TABLE workspace_model_provider (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    owner_id uuid NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    name text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('openai', 'anthropic', 'dashscope', 'custom')),
    base_url text NOT NULL,
    api_key_encrypted text NOT NULL DEFAULT '',
    api_key_hint text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE workspace_model (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    provider_id uuid NOT NULL REFERENCES workspace_model_provider(id) ON DELETE CASCADE,
    name text NOT NULL,
    model_id text NOT NULL,
    enabled boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX workspace_model_provider_workspace_name_uidx
    ON workspace_model_provider (workspace_id, lower(name));
CREATE UNIQUE INDEX workspace_model_provider_model_uidx
    ON workspace_model (provider_id, lower(model_id));
CREATE INDEX workspace_model_provider_workspace_idx
    ON workspace_model_provider (workspace_id);
CREATE INDEX workspace_model_workspace_idx
    ON workspace_model (workspace_id);
CREATE INDEX workspace_model_provider_idx
    ON workspace_model (provider_id);
