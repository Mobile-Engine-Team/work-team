DROP TABLE archived_issue_file;
DROP TABLE archived_issue_comment;

DROP VIEW workbench_task_collection;
ALTER TABLE archived_issue
    DROP COLUMN number, DROP COLUMN priority, DROP COLUMN assignee_type,
    DROP COLUMN assignee_id, DROP COLUMN start_date, DROP COLUMN due_date,
    DROP COLUMN updated_at, DROP COLUMN revision;
