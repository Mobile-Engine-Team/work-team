-- Only agents explicitly registered by the demo seeder can use the platform text worker.
CREATE TABLE demo_text_agent (
    id uuid PRIMARY KEY REFERENCES agent(id) ON DELETE CASCADE,
    workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE
);
CREATE FUNCTION mobilework_enable_demo_agent(w uuid,a uuid,owner_id uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO agent_runtime(id,workspace_id,name,runtime_mode,provider,status,visibility,owner_id)
    VALUES(a,w,'演示文本模型','cloud','mobilework','online','private',owner_id);
    INSERT INTO demo_text_agent(id,workspace_id) VALUES(a,w);
    UPDATE agent SET runtime_id=a,runtime_mode='cloud' WHERE id=a AND workspace_id=w AND runtime_id IS NULL;
END; $$;
