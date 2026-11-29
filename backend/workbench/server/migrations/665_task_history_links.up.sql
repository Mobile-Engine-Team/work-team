CREATE TABLE archived_issue_link (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    issue_id uuid NOT NULL REFERENCES archived_issue(id) ON DELETE CASCADE,
    url text NOT NULL CHECK (length(url) <= 4000),
    title text NOT NULL CHECK (length(title) <= 240),
    UNIQUE(issue_id,url)
);
