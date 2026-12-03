-- Online Work is per member: unbind the legacy ownerless workspace Work from
-- any shared MC runtime so the directory no longer shows one person's machine
-- as the space-wide Work. Personal Work agents are created on demand.
UPDATE agent AS a
SET runtime_id = NULL, updated_at = now()
FROM workspace_work w
WHERE a.id = w.id
  AND a.owner_id IS NULL
  AND a.system_key = 'mobilework'
  AND a.archived_at IS NULL
  AND a.runtime_id IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM agent_runtime r
    WHERE r.id = a.runtime_id AND r.provider = 'mc' AND r.runtime_mode = 'local'
  );
