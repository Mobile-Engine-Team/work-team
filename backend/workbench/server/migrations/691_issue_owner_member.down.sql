DROP INDEX IF EXISTS issue_owner_member_id_idx;
ALTER TABLE issue DROP COLUMN IF EXISTS owner_member_id;
