-- Reply/quote targets for collaboration messages.
ALTER TABLE collaboration_message
  ADD COLUMN reply_to uuid REFERENCES collaboration_message(id) ON DELETE SET NULL;
CREATE INDEX collaboration_message_reply ON collaboration_message(reply_to) WHERE reply_to IS NOT NULL;

-- Invite codes on join links: optional short code, use caps, and usage tally.
ALTER TABLE workspace_join_link
  ADD COLUMN code text,
  ADD COLUMN max_uses integer NOT NULL DEFAULT 0 CHECK (max_uses >= 0),
  ADD COLUMN use_count integer NOT NULL DEFAULT 0 CHECK (use_count >= 0);
CREATE UNIQUE INDEX workspace_join_link_code ON workspace_join_link (lower(code))
  WHERE code IS NOT NULL AND btrim(code) <> '';

-- Workspace-scoped real name for collaboration display.
ALTER TABLE member
  ADD COLUMN real_name text NOT NULL DEFAULT '',
  ADD COLUMN last_seen_at timestamptz;

-- Per-room agent nickname.
ALTER TABLE collaboration_room_agent
  ADD COLUMN nickname text NOT NULL DEFAULT '';
