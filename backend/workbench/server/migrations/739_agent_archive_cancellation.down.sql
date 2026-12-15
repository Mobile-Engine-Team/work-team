DROP TRIGGER mw_archive_agent_work ON agent;
DROP FUNCTION guard_agent_archive_assignments();
CREATE TRIGGER mw_archive_agent_work AFTER UPDATE OF archived_at ON agent
FOR EACH ROW WHEN (OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL)
EXECUTE FUNCTION mw_settle_archived_assignments();
