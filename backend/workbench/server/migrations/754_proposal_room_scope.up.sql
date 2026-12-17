-- Direct threads can be a proposal's origin, but unlike groups they must
-- never become searchable history sources in other conversations.
CREATE FUNCTION proposal_sources_visible(ws uuid, requester uuid, sources uuid[])
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT NOT EXISTS (
    SELECT FROM unnest($3) source(room_id) WHERE NOT EXISTS (
      SELECT FROM collaboration_room r
      JOIN collaboration_participant p ON p.room_id=r.id
      JOIN member m ON m.id=p.member_id AND m.workspace_id=r.workspace_id
      WHERE r.id=source.room_id AND r.workspace_id=$1 AND m.user_id=$2 AND m.role<>'guest'
    )
  );
$$;
