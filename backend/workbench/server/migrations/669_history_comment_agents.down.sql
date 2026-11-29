DROP TABLE archived_comment_agent_run;
DELETE FROM archived_issue_comment WHERE agent_name IS NOT NULL;
ALTER TABLE archived_issue_comment DROP COLUMN agent_name, DROP COLUMN agent_id;
