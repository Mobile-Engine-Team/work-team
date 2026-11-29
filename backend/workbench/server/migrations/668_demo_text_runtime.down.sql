UPDATE agent a SET runtime_id=NULL,runtime_mode='local' FROM demo_text_agent d WHERE a.id=d.id AND a.runtime_id=d.id;
DELETE FROM agent_runtime r USING demo_text_agent d WHERE r.id=d.id AND r.workspace_id=d.workspace_id;
DROP FUNCTION mobilework_enable_demo_agent(uuid,uuid,uuid);
DROP TABLE demo_text_agent;
