-- Only the online distribution uses this provisioning function. Real runtime
-- selection uses the normal agent runtime binding; never invent a daemon.
CREATE OR REPLACE FUNCTION mobilework_install_agent(w uuid,a uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE n text := 'Work'; i integer := 0;
BEGIN
 WHILE EXISTS(SELECT 1 FROM agent WHERE workspace_id=w AND id<>a AND archived_at IS NULL AND name=n) LOOP i:=i+1;n:=format('Work（内置 %s）',i); END LOOP;
 INSERT INTO agent(id,workspace_id,name,description,instructions,runtime_mode,runtime_id,system_key,visibility,permission_mode) VALUES(a,w,n,'内置智能体','根据可见材料完成工作并提供有依据的交付。','local',NULL,'mobilework','workspace','public_to') ON CONFLICT(id) DO NOTHING;
 INSERT INTO agent_invocation_target(agent_id,target_type,target_id) VALUES(a,'workspace',w) ON CONFLICT DO NOTHING;
END;$$;
CREATE TABLE work_daemon_input(task_id uuid PRIMARY KEY REFERENCES agent_task_queue(id) ON DELETE CASCADE,body jsonb NOT NULL,expires_at timestamptz NOT NULL DEFAULT (now()+interval '3 minutes'),seq integer NOT NULL DEFAULT 0,partial text NOT NULL DEFAULT '');
