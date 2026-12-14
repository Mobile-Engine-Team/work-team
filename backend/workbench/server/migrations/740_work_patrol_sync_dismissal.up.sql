CREATE TABLE work_patrol_sync_dismissal (
    suggestion_id uuid NOT NULL REFERENCES work_patrol_sync(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    PRIMARY KEY (suggestion_id, user_id)
);
