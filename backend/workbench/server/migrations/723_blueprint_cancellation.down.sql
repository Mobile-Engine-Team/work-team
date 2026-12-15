DROP FUNCTION adjudicate_blueprint_graph(jsonb,uuid,uuid[],text);
DROP TRIGGER mobilework_blueprint_cancelled_source ON project_blueprint_version;
DROP FUNCTION guard_blueprint_cancelled_source();
DROP TRIGGER mobilework_blueprint_cancellation_guard ON issue;
DROP FUNCTION guard_blueprint_cancellation();
DROP TABLE blueprint_cancellation;
