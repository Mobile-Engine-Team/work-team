-- Existing memberships are deliberately not attributed to a guessed inviter.
ALTER TABLE collaboration_participant ADD COLUMN invited_by_member uuid, ADD COLUMN invited_at timestamptz;
ALTER TABLE collaboration_room_agent ADD COLUMN invited_by_member uuid, ADD COLUMN invited_at timestamptz;
ALTER TABLE collaboration_participant ALTER COLUMN invited_by_member SET DEFAULT nullif(current_setting('workbench.inviter',true),'')::uuid, ALTER COLUMN invited_at SET DEFAULT now();
ALTER TABLE collaboration_room_agent ALTER COLUMN invited_by_member SET DEFAULT nullif(current_setting('workbench.inviter',true),'')::uuid, ALTER COLUMN invited_at SET DEFAULT now();
CREATE FUNCTION room_removable(room uuid, actor uuid) RETURNS SETOF uuid LANGUAGE sql STABLE AS $$
 SELECT target.user_id FROM collaboration_participant p JOIN member target ON target.id=p.member_id
 JOIN member me ON me.id=actor AND me.workspace_id=target.workspace_id
 WHERE p.room_id=room AND target.id<>actor AND (me.role IN ('owner','admin') OR (p.invited_by_member=actor AND p.invited_at>now()-interval '24 hours'))
 UNION ALL SELECT ra.agent_id FROM collaboration_room_agent ra JOIN member me ON me.id=actor
 WHERE ra.room_id=room AND (me.role IN ('owner','admin') OR (ra.invited_by_member=actor AND ra.invited_at>now()-interval '24 hours'))
$$;
