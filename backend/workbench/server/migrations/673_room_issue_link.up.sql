CREATE TABLE room_issue_link (
    room_id uuid NOT NULL REFERENCES collaboration_room(id) ON DELETE CASCADE,
    issue_id uuid NOT NULL REFERENCES issue(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (room_id, issue_id)
);
CREATE INDEX room_issue_link_issue ON room_issue_link(issue_id, room_id);
CREATE INDEX room_task_receipt_issue ON room_task_receipt(issue_id, message_id);
