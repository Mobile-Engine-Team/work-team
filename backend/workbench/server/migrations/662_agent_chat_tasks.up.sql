CREATE TABLE agent_chat_task (
    issue_id uuid PRIMARY KEY REFERENCES issue(id) ON DELETE CASCADE,
    session_id uuid NOT NULL REFERENCES chat_session(id) ON DELETE CASCADE,
    request_id uuid NOT NULL,
    title text NOT NULL,
    description text NOT NULL,
    UNIQUE (session_id, request_id)
);
