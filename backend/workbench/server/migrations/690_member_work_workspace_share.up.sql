-- Personal Work cards should appear for every workspace member in the agent
-- directory (not only the owner/admin). Match the product label「整个工作区」.
UPDATE agent
SET permission_mode = 'public_to',
    visibility = 'workspace',
    updated_at = now()
WHERE system_key = 'mobilework'
  AND owner_id IS NOT NULL
  AND archived_at IS NULL;

INSERT INTO agent_invocation_target(agent_id, target_type, target_id)
SELECT a.id, 'workspace', a.workspace_id
FROM agent a
WHERE a.system_key = 'mobilework'
  AND a.owner_id IS NOT NULL
  AND a.archived_at IS NULL
ON CONFLICT DO NOTHING;
