CREATE FUNCTION work_history_sources_visible(ws uuid, owner_id uuid, sources uuid[])
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT NOT EXISTS (
        SELECT 1 FROM unnest($3) source(room_id)
        WHERE NOT EXISTS (
            SELECT 1 FROM collaboration_room r
            JOIN collaboration_participant p ON p.room_id=r.id
            JOIN member m ON m.id=p.member_id AND m.workspace_id=r.workspace_id
            WHERE r.id=source.room_id AND r.workspace_id=$1 AND r.kind='group'
                AND m.user_id=$2 AND m.role<>'guest'
        )
    );
$$;
