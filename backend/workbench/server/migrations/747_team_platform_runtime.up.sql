-- The runtime identity comes from the server-created workspace Work record,
-- never from daemon registration metadata.
CREATE VIEW team_platform_runtime AS
SELECT r.id, r.workspace_id, w.id AS work_agent_id
FROM workspace_work w
JOIN workspace s ON s.id=w.workspace_id AND s.kind='team'
JOIN agent_runtime r ON r.id=w.id AND r.workspace_id=w.workspace_id
WHERE r.provider='mobilework' AND r.runtime_mode='cloud'
  AND r.owner_id IS NULL AND r.daemon_id IS NULL AND r.profile_id IS NULL;

CREATE FUNCTION provision_team_platform_runtime(w uuid, runtime uuid) RETURNS void
LANGUAGE sql AS $$
    INSERT INTO agent_runtime(id,workspace_id,name,runtime_mode,provider,visibility)
    SELECT runtime,w,'团队云端执行节点','cloud','mobilework','private'
    FROM workspace WHERE id=w AND kind='team'
    ON CONFLICT(id) DO NOTHING;
$$;

SELECT provision_team_platform_runtime(workspace_id,id) FROM workspace_work;

CREATE FUNCTION team_platform_runtime_created() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM provision_team_platform_runtime(NEW.workspace_id,NEW.id);
    RETURN NEW;
END;
$$;

CREATE TRIGGER team_platform_runtime_created AFTER INSERT ON workspace_work
FOR EACH ROW EXECUTE FUNCTION team_platform_runtime_created();
