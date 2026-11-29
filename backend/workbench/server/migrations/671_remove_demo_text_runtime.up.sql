-- Drop only the synthetic executor. Terminal jobs, chat turns and agents survive.
CREATE TEMP TABLE retired_demo_runtime ON COMMIT DROP AS
SELECT r.id FROM agent_runtime r JOIN demo_text_agent d USING (id, workspace_id)
WHERE r.runtime_mode='cloud' AND r.provider='mobilework' AND r.name='演示文本模型';

UPDATE agent_task_queue q SET completed_at=CASE WHEN q.completed_at IS NULL AND q.status NOT IN ('completed','failed','cancelled','timeout','aborted') THEN now() ELSE q.completed_at END,
    status=CASE WHEN q.completed_at IS NULL AND q.status NOT IN ('completed','failed','cancelled','timeout','aborted') THEN 'failed' ELSE q.status END,
    error=CASE WHEN q.completed_at IS NULL AND q.status NOT IN ('completed','failed','cancelled','timeout','aborted') THEN '演示执行端已移除，请绑定真实执行端后重试' ELSE q.error END,
    runtime_id=NULL
FROM retired_demo_runtime r WHERE q.runtime_id=r.id;
UPDATE agent a SET runtime_id=NULL,runtime_mode='local'
FROM retired_demo_runtime r WHERE a.runtime_id=r.id;
DELETE FROM agent_runtime r USING retired_demo_runtime d WHERE r.id=d.id;
DROP FUNCTION mobilework_enable_demo_agent(uuid,uuid,uuid);
DROP TABLE demo_text_agent;
