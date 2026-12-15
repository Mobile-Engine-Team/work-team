CREATE TABLE resource_knowledge (
    workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    owner_id uuid NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    collections jsonb NOT NULL DEFAULT '[]'::jsonb,
    version integer NOT NULL DEFAULT 1,
    PRIMARY KEY (workspace_id, owner_id)
);
