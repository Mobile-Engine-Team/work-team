ALTER TABLE archived_issue ADD COLUMN label_names text[] NOT NULL DEFAULT '{}' CHECK (cardinality(label_names) <= 50);

-- Issue metadata is transported as string/number/boolean scalars. Keep the label list
-- lossless (including punctuation) by serializing it before adding it to metadata.
CREATE OR REPLACE VIEW workbench_task_collection AS
SELECT id,workspace_id,title,description,status,priority,assignee_type,assignee_id,creator_type,creator_id,
       parent_issue_id,position,start_date,due_date,created_at,updated_at,last_activity_at,number,project_id,
       metadata - 'workbench_archived_at'::text AS metadata,stage,properties,revision,duplicate_of_issue_id
FROM issue
UNION ALL
SELECT id,workspace_id,title,description,status,priority,assignee_type,assignee_id,'member',COALESCE(archived_by,'00000000-0000-0000-0000-000000000000'),
       NULL,number::double precision,start_date,due_date,archived_at,updated_at,updated_at,number,project_id,
       jsonb_build_object('workbench_archived_at',archived_at,'workbench_archive_labels',to_jsonb(label_names)::text),NULL,'{}'::jsonb,revision,NULL
FROM archived_issue;
