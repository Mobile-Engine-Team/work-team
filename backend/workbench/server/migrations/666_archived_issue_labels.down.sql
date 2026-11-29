CREATE OR REPLACE VIEW workbench_task_collection AS
SELECT id,workspace_id,title,description,status,priority,assignee_type,assignee_id,creator_type,creator_id,
       parent_issue_id,position,start_date,due_date,created_at,updated_at,last_activity_at,number,project_id,
       metadata - 'workbench_archived_at'::text AS metadata,stage,properties,revision,duplicate_of_issue_id
FROM issue
UNION ALL
SELECT id,workspace_id,title,description,status,priority,assignee_type,assignee_id,'member',COALESCE(archived_by,'00000000-0000-0000-0000-000000000000'),
       NULL,number::double precision,start_date,due_date,archived_at,updated_at,updated_at,number,project_id,
       jsonb_build_object('workbench_archived_at',archived_at),NULL,'{}'::jsonb,revision,NULL
FROM archived_issue;

ALTER TABLE archived_issue DROP COLUMN label_names;
