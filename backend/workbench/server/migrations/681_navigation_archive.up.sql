-- Per-user hide for shared rooms in the sidebar "最近会话".
CREATE TABLE IF NOT EXISTS navigation_archive (
    workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    item_kind text NOT NULL CHECK (item_kind IN ('room')),
    item_id uuid NOT NULL,
    archived_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, user_id, item_kind, item_id)
);

CREATE INDEX IF NOT EXISTS navigation_archives_by_user
    ON navigation_archive (workspace_id, user_id, archived_at DESC);

-- Owner-scoped archive for personal Work conversations.
ALTER TABLE workbench_conversation
    ADD COLUMN IF NOT EXISTS archived_at timestamptz;

CREATE INDEX IF NOT EXISTS workbench_conversation_archived
    ON workbench_conversation (workspace_id, owner_id, archived_at)
    WHERE archived_at IS NOT NULL;
