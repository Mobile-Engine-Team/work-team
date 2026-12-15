CREATE TABLE work_patrol_digest (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    day date NOT NULL,
    UNIQUE (workspace_id, day)
);

CREATE TABLE work_patrol_sync (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    room_id uuid NOT NULL REFERENCES collaboration_room(id) ON DELETE CASCADE,
    source_id uuid NOT NULL REFERENCES collaboration_message(id) ON DELETE CASCADE,
    issue_id uuid NOT NULL REFERENCES issue(id) ON DELETE CASCADE,
    issue_revision timestamptz NOT NULL,
    started_at timestamptz NOT NULL DEFAULT now(),
    conclusion text NOT NULL DEFAULT '',
    applied_at timestamptz,
    UNIQUE (source_id)
);
CREATE INDEX work_patrol_sync_room ON work_patrol_sync(room_id, started_at DESC);
CREATE INDEX work_patrol_sync_quota ON work_patrol_sync(workspace_id, started_at DESC);

CREATE FUNCTION revoke_work_patrol_room_notices() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM inbox_item
  WHERE type IN ('work_patrol_help','work_patrol_sync')
    AND details->>'room_id'=OLD.room_id::text AND details->>'participant_id'=OLD.member_id::text;
  RETURN OLD;
END; $$;
CREATE TRIGGER work_patrol_revoke_room_notices AFTER DELETE ON collaboration_participant
FOR EACH ROW EXECUTE FUNCTION revoke_work_patrol_room_notices();

CREATE VIEW work_patrol_linked_issues AS
  SELECT room_id,issue_id FROM room_issue_link
  UNION
  SELECT cm.room_id,src.issue_id FROM issue_message_source src
  JOIN collaboration_message cm ON cm.id=src.message_id;
