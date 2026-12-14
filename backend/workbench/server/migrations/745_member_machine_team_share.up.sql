CREATE INDEX agent_runtime_shared_machine_idx ON agent_runtime (daemon_id, workspace_id)
WHERE runtime_mode = 'local' AND daemon_id IS NOT NULL
  AND (visibility = 'public' OR cardinality(shared_with) > 0);

CREATE FUNCTION enforce_member_machine_team_share() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.runtime_mode <> 'local' OR COALESCE(NEW.daemon_id, '') = ''
       OR (NEW.visibility <> 'public' AND cardinality(NEW.shared_with) = 0)
       OR NOT EXISTS (SELECT 1 FROM workspace WHERE id = NEW.workspace_id AND kind = 'team') THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.runtime_mode = OLD.runtime_mode
       AND NEW.daemon_id IS NOT DISTINCT FROM OLD.daemon_id
       AND NEW.workspace_id = OLD.workspace_id
       AND NEW.visibility = OLD.visibility AND NEW.shared_with = OLD.shared_with THEN
        RETURN NEW;
    END IF;

    -- Runtimes for different providers and teams have different row locks.
    -- Serialize grants on the persistent machine identity across those rows.
    PERFORM pg_advisory_xact_lock(hashtextextended('member-machine-team-share:' || NEW.daemon_id, 0));
    IF EXISTS (
        SELECT 1 FROM agent_runtime AS runtime
        JOIN workspace AS space ON space.id = runtime.workspace_id AND space.kind = 'team'
        WHERE runtime.daemon_id = NEW.daemon_id AND runtime.runtime_mode = 'local'
          AND runtime.workspace_id <> NEW.workspace_id AND runtime.id <> NEW.id
          AND (runtime.visibility = 'public' OR cardinality(runtime.shared_with) > 0)
    ) THEN
        RAISE EXCEPTION USING
            ERRCODE = '23514',
            CONSTRAINT = 'member_machine_already_shared',
            MESSAGE = 'member machine is already shared with another team';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER member_machine_team_share
BEFORE INSERT OR UPDATE OF workspace_id, daemon_id, runtime_mode, visibility, shared_with
ON agent_runtime FOR EACH ROW EXECUTE FUNCTION enforce_member_machine_team_share();
