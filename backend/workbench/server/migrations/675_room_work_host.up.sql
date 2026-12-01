-- Per-member Work presence in a group room. The workspace still has one
-- mobilework agent; each participant can bring their own assistant persona.
CREATE TABLE collaboration_room_work_host (
    room_id uuid NOT NULL REFERENCES collaboration_room(id) ON DELETE CASCADE,
    member_id uuid NOT NULL REFERENCES member(id) ON DELETE CASCADE,
    PRIMARY KEY (room_id, member_id)
);
CREATE INDEX collaboration_room_work_host_member ON collaboration_room_work_host(member_id);

INSERT INTO collaboration_room_work_host(room_id, member_id)
SELECT DISTINCT ra.room_id, owner_m.id
FROM collaboration_room_agent ra
JOIN collaboration_room r ON r.id = ra.room_id
JOIN agent a ON a.id = ra.agent_id AND a.system_key = 'mobilework' AND a.archived_at IS NULL
JOIN member owner_m ON owner_m.workspace_id = r.workspace_id AND owner_m.user_id = r.owner_id
ON CONFLICT DO NOTHING;
