-- Reply/quote targets for collaboration messages.
ALTER TABLE collaboration_message
  ADD COLUMN IF NOT EXISTS reply_to uuid REFERENCES collaboration_message(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS collaboration_message_reply ON collaboration_message(reply_to) WHERE reply_to IS NOT NULL;

-- Invite codes on join links: optional short code, use caps, and usage tally.
ALTER TABLE workspace_join_link
  ADD COLUMN IF NOT EXISTS code text,
  ADD COLUMN IF NOT EXISTS max_uses integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS use_count integer NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX IF NOT EXISTS workspace_join_link_code ON workspace_join_link (lower(code))
  WHERE code IS NOT NULL AND btrim(code) <> '';

-- Workspace-scoped real name for collaboration display.
ALTER TABLE member
  ADD COLUMN IF NOT EXISTS real_name text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS last_seen_at timestamptz;

-- Per-room agent nickname.
ALTER TABLE collaboration_room_agent
  ADD COLUMN IF NOT EXISTS nickname text NOT NULL DEFAULT '';
