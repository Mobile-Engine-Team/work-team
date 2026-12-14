DROP TRIGGER mobilework_frozen_blueprint_attachment ON attachment;
DROP FUNCTION protect_frozen_blueprint_attachment();
DROP TRIGGER mobilework_blueprint_run_contract_change ON issue;
DROP FUNCTION record_blueprint_run_contract_change();
DROP TRIGGER mobilework_freeze_blueprint_run ON agent_task_queue;
DROP FUNCTION freeze_blueprint_run_input();
DROP FUNCTION blueprint_current_run_input(uuid,uuid);
DROP TABLE blueprint_run_input;
