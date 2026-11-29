ALTER TABLE archived_issue
    ADD COLUMN number integer,
    ADD COLUMN priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('none','low','medium','high','urgent')),
    ADD COLUMN assignee_type text CHECK (assignee_type IN ('member','agent','squad')),
    ADD COLUMN assignee_id uuid,
    ADD COLUMN start_date date,
    ADD COLUMN due_date date,
    ADD COLUMN updated_at timestamptz,
    ADD COLUMN revision bigint NOT NULL DEFAULT 1,
    ADD CONSTRAINT archived_issue_assignee_pair CHECK ((assignee_type IS NULL) = (assignee_id IS NULL)),
    ADD CONSTRAINT archived_issue_dates CHECK (due_date >= start_date);

-- Recover the number reserved by the original sample import, only for that sample.
UPDATE archived_issue a SET number=110
FROM workspace w
WHERE w.id=a.workspace_id AND w.issue_prefix='ANDR' AND lower(w.slug) LIKE 'team-%'
    AND a.title='已归档的旧排查记录'
    AND (SELECT count(*) FROM archived_issue b WHERE b.workspace_id=a.workspace_id AND b.title=a.title)=1
    AND EXISTS(SELECT 1 FROM issue i WHERE i.workspace_id=a.workspace_id AND i.number=111 AND i.title='评审本周我负责的临时事项')
    AND NOT EXISTS(SELECT 1 FROM issue i WHERE i.workspace_id=a.workspace_id AND i.number=110);
-- Other legacy rows have no recorded number. Allocate a fresh stable number.
WITH counts AS (
    SELECT workspace_id,count(*)::integer AS n FROM archived_issue WHERE number IS NULL GROUP BY workspace_id
), reserved AS (
    UPDATE workspace w SET issue_counter=w.issue_counter+counts.n
    FROM counts WHERE w.id=counts.workspace_id RETURNING w.id,w.issue_counter-counts.n AS base
), numbered AS (
    SELECT a.id, (r.base+row_number() OVER (PARTITION BY r.id ORDER BY a.archived_at,a.id))::integer AS number
    FROM archived_issue a JOIN reserved r ON r.id=a.workspace_id WHERE a.number IS NULL
)
UPDATE archived_issue a SET number=n.number FROM numbered n WHERE a.id=n.id;
UPDATE archived_issue SET updated_at=archived_at, assignee_type=CASE WHEN archived_by IS NOT NULL THEN 'member' END, assignee_id=archived_by;
ALTER TABLE archived_issue ALTER COLUMN number SET NOT NULL, ALTER COLUMN updated_at SET DEFAULT now(), ALTER COLUMN updated_at SET NOT NULL;
CREATE UNIQUE INDEX archived_issue_number ON archived_issue(workspace_id,number);

CREATE VIEW workbench_task_collection AS
SELECT id,workspace_id,title,description,status,priority,assignee_type,assignee_id,creator_type,creator_id,
       parent_issue_id,position,start_date,due_date,created_at,updated_at,last_activity_at,number,project_id,
       metadata - 'workbench_archived_at'::text AS metadata,stage,properties,revision,duplicate_of_issue_id
FROM issue
UNION ALL
SELECT id,workspace_id,title,description,status,priority,assignee_type,assignee_id,'member',COALESCE(archived_by,'00000000-0000-0000-0000-000000000000'),
       NULL,number::double precision,start_date,due_date,archived_at,updated_at,updated_at,number,project_id,
       jsonb_build_object('workbench_archived_at',archived_at),NULL,'{}'::jsonb,revision,NULL
FROM archived_issue;

CREATE TABLE archived_issue_comment (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    issue_id uuid NOT NULL REFERENCES archived_issue(id) ON DELETE CASCADE,
    author_id uuid REFERENCES "user"(id) ON DELETE SET NULL,
    parent_id uuid,
    request_id uuid NOT NULL,
    request_digest bytea NOT NULL,
    content text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (issue_id, id),
    UNIQUE (issue_id, author_id, request_id),
    FOREIGN KEY (issue_id,parent_id) REFERENCES archived_issue_comment (issue_id,id) ON DELETE CASCADE
);
CREATE INDEX archived_comments_timeline ON archived_issue_comment(issue_id,created_at,id);
CREATE TABLE archived_issue_file (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    comment_id uuid NOT NULL REFERENCES archived_issue_comment(id) ON DELETE CASCADE,
    filename text NOT NULL,
    ordinal integer NOT NULL,
    content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 3145728),
    UNIQUE (comment_id,ordinal)
);
