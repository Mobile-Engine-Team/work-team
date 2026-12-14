-- The workspace Work identity exists in both distributions. The online
-- distribution used to attach it to a private device or leave it unbound.
UPDATE agent a
SET runtime_id = p.id, runtime_mode = 'cloud', updated_at = now()
FROM team_platform_runtime p
WHERE a.id = p.work_agent_id AND a.workspace_id = p.workspace_id
  AND (a.runtime_id IS DISTINCT FROM p.id OR a.runtime_mode <> 'cloud');

CREATE FUNCTION enforce_team_work_cloud_binding() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.system_key = 'mobilework' AND EXISTS (
        SELECT 1 FROM team_platform_runtime p
        WHERE p.work_agent_id = NEW.id AND p.workspace_id = NEW.workspace_id
          AND (NEW.runtime_id IS DISTINCT FROM p.id OR NEW.runtime_mode <> 'cloud')
    ) THEN
        RAISE EXCEPTION USING ERRCODE = '23514',
            CONSTRAINT = 'team_work_cloud_binding',
            MESSAGE = 'team Work is bound to the platform runtime';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER team_work_cloud_binding
BEFORE UPDATE OF runtime_id, runtime_mode ON agent
FOR EACH ROW EXECUTE FUNCTION enforce_team_work_cloud_binding();

CREATE FUNCTION bind_new_team_work_to_cloud() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    UPDATE agent a SET runtime_id = p.id, runtime_mode = 'cloud'
    FROM team_platform_runtime p
    WHERE a.id = NEW.id AND p.work_agent_id = NEW.id
      AND a.workspace_id = p.workspace_id;
    RETURN NEW;
END;
$$;

-- PostgreSQL executes same-event triggers by name, after agent creation and
-- platform runtime provisioning.
CREATE TRIGGER team_work_z_cloud_binding AFTER INSERT ON workspace_work
FOR EACH ROW EXECUTE FUNCTION bind_new_team_work_to_cloud();

UPDATE agent_task_queue q
SET status = 'cancelled', completed_at = now(), error = '团队 Work 已切换到云端执行，请重试'
FROM agent a, workspace w
WHERE q.agent_id = a.id AND a.workspace_id = w.id AND w.kind = 'team'
  AND a.system_key = 'mobilework' AND q.status IN ('queued', 'running')
  AND EXISTS (SELECT 1 FROM work_daemon_input i WHERE i.task_id=q.id);

DELETE FROM work_daemon_input i
USING agent_task_queue q, agent a, workspace w
WHERE i.task_id = q.id AND q.agent_id = a.id AND a.workspace_id = w.id AND w.kind = 'team';
