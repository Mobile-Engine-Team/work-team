-- Human owner (负责人) is distinct from assignee/executor (执行人).
-- Owner must be a workspace member user id; agent exceptions alert this person.
ALTER TABLE issue
  ADD COLUMN IF NOT EXISTS owner_member_id UUID;

UPDATE issue
SET owner_member_id = creator_id
WHERE owner_member_id IS NULL
  AND creator_type = 'member';

UPDATE issue i
SET owner_member_id = i.assignee_id
WHERE i.owner_member_id IS NULL
  AND i.assignee_type = 'member'
  AND i.assignee_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS issue_owner_member_id_idx
  ON issue (workspace_id, owner_member_id)
  WHERE owner_member_id IS NOT NULL;

COMMENT ON COLUMN issue.owner_member_id IS
  'Human accountable owner (负责人). Executor remains assignee_*; agent failures alert this member.';
