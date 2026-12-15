CREATE TABLE work_patrol_policy (
    workspace_id uuid PRIMARY KEY REFERENCES workspace(id) ON DELETE CASCADE,
    enabled boolean NOT NULL DEFAULT false,
    help boolean NOT NULL DEFAULT true,
    sync boolean NOT NULL DEFAULT true,
    digest boolean NOT NULL DEFAULT true
);

CREATE TABLE work_patrol_mute (
    workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    scope_kind text NOT NULL CHECK (scope_kind IN ('room', 'issue')),
    scope_id uuid NOT NULL,
    PRIMARY KEY (workspace_id, scope_kind, scope_id)
);

CREATE TABLE work_patrol_review (
    workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    scope_kind text NOT NULL CHECK (scope_kind IN ('room', 'issue')),
    scope_id uuid NOT NULL,
    source_id uuid NOT NULL,
    started_at timestamptz NOT NULL DEFAULT now(),
    analysis text NOT NULL DEFAULT '',
    dismissed_at timestamptz,
    PRIMARY KEY (workspace_id, scope_kind, scope_id, source_id)
);
CREATE INDEX work_patrol_review_quota ON work_patrol_review(workspace_id, started_at);

ALTER TABLE collaboration_message DISABLE TRIGGER agent_response_room;
ALTER TABLE comment DISABLE TRIGGER agent_response_comment;
ALTER TABLE issue DISABLE TRIGGER agent_response_status;
