-- Per-user pins for sidebar "最近会话" (rooms / personal Work / agent chats).
CREATE TABLE IF NOT EXISTS navigation_pin (
    workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    item_kind text NOT NULL CHECK (item_kind IN ('room', 'work', 'agent')),
    item_id uuid NOT NULL,
    pinned_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, user_id, item_kind, item_id)
);

CREATE INDEX IF NOT EXISTS navigation_pins_by_user
    ON navigation_pin (workspace_id, user_id, pinned_at DESC);
