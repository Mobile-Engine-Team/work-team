DROP TRIGGER mobilework_guard_blueprint_agent_start ON agent_task_queue;
DROP FUNCTION guard_blueprint_agent_start();
DROP FUNCTION blueprint_run_can_start(uuid);
DROP TRIGGER mobilework_schedule_blueprint_dispatch ON project_blueprint_version;
DROP FUNCTION schedule_blueprint_dispatch();
DROP TABLE blueprint_dispatch_schedule;
