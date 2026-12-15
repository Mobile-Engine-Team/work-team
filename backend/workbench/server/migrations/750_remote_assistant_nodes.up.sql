CREATE TABLE remote_assistant_node (
    id uuid PRIMARY KEY REFERENCES agent_runtime(id) ON DELETE CASCADE,
    workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    deployment_kind text NOT NULL DEFAULT 'team_remote' CHECK (deployment_kind = 'team_remote'),
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
    description text NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
    managed_by_admin boolean NOT NULL DEFAULT true CHECK (managed_by_admin),
    created_by uuid REFERENCES "user"(id) ON DELETE SET NULL,
    token_hash text NOT NULL UNIQUE,
    access_scope text NOT NULL CHECK (access_scope IN ('workspace','members')),
    enabled boolean NOT NULL DEFAULT true,
    max_concurrent_tasks integer NOT NULL CHECK (max_concurrent_tasks BETWEEN 1 AND 50),
    active_instance text,
    last_heartbeat_at timestamptz,
    capabilities jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (workspace_id,id)
);

CREATE INDEX remote_assistant_node_workspace ON remote_assistant_node(workspace_id);

CREATE TABLE remote_assistant_member (
    workspace_id uuid NOT NULL,
    node_id uuid NOT NULL,
    user_id uuid NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    PRIMARY KEY (node_id,user_id),
    FOREIGN KEY (workspace_id,node_id) REFERENCES remote_assistant_node(workspace_id,id) ON DELETE CASCADE
);

CREATE FUNCTION remote_assistant_user_allowed(target uuid, actor uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
    SELECT EXISTS (
        SELECT 1 FROM remote_assistant_node n
        JOIN member m ON m.workspace_id=n.workspace_id AND m.user_id=actor AND m.role<>'guest'
        WHERE n.id=target AND (
            n.access_scope='workspace' OR EXISTS (
                SELECT 1 FROM remote_assistant_member a
                WHERE a.node_id=n.id AND a.user_id=actor
            )
        )
    )
$$;

-- Remove explicit grants when a member leaves, so rejoining cannot revive them.
CREATE FUNCTION revoke_remote_assistant_member() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM remote_assistant_member WHERE workspace_id=OLD.workspace_id AND user_id=OLD.user_id;
    RETURN OLD;
END $$;

CREATE TRIGGER remote_assistant_member_departure AFTER DELETE ON member
FOR EACH ROW EXECUTE FUNCTION revoke_remote_assistant_member();
