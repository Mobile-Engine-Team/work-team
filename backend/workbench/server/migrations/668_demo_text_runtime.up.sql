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
-- Upgrade only untouched samples from workspaces with the original synthetic demo members.
SELECT mobilework_enable_demo_agent(a.workspace_id,a.id,a.owner_id)
FROM agent a WHERE a.runtime_id IS NULL AND a.runtime_mode='local' AND a.archived_at IS NULL
    AND a.owner_id IS NOT NULL AND a.name IN ('交付整理助手','质量验收助手','个人速记助手')
    AND a.description='本地样例：整理交付要求与验收结果。' AND a.instructions='根据当前讨论整理交付清单。'
    AND (SELECT count(DISTINCT u.name) FROM member m JOIN "user" u ON u.id=m.user_id
         WHERE m.workspace_id=a.workspace_id AND u.email LIKE '%@demo.invalid' AND u.name IN ('杨陈皓','林知夏'))=2;
