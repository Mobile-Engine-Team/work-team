DROP TRIGGER IF EXISTS team_work_z_cloud_binding ON workspace_work;
DROP FUNCTION IF EXISTS bind_new_team_work_to_cloud();
DROP TRIGGER IF EXISTS team_work_cloud_binding ON agent;
DROP FUNCTION IF EXISTS enforce_team_work_cloud_binding();
