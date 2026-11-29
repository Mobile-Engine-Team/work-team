CREATE TABLE archived_issue_preference (
    issue_id uuid NOT NULL REFERENCES archived_issue(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('pin', 'subscription')),
    PRIMARY KEY (issue_id, user_id, kind)
);
CREATE INDEX archived_issue_preferences_by_user ON archived_issue_preference (user_id, kind, issue_id);
