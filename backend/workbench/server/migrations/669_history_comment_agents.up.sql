ALTER TABLE archived_issue_comment ADD COLUMN agent_id uuid REFERENCES agent(id) ON DELETE SET NULL;
ALTER TABLE archived_issue_comment ADD COLUMN agent_name text;
CREATE TABLE archived_comment_agent_run (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    comment_id uuid NOT NULL REFERENCES archived_issue_comment(id) ON DELETE CASCADE,
    agent_id uuid NOT NULL REFERENCES agent(id) ON DELETE CASCADE,
    agent_name text NOT NULL,
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','completed','failed')),
    attempts integer NOT NULL DEFAULT 0,
    updated_at timestamptz NOT NULL DEFAULT now(),
    failure text NOT NULL DEFAULT '',
    UNIQUE(comment_id,agent_id)
);
CREATE INDEX archived_comment_agent_queue ON archived_comment_agent_run(updated_at,id) WHERE status IN ('queued','running');
