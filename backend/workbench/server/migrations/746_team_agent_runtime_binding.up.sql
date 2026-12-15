CREATE FUNCTION enforce_team_agent_runtime_binding() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    binding agent_runtime%ROWTYPE;
    new_binding boolean := true;
BEGIN
    IF NEW.runtime_id IS NULL OR COALESCE(NEW.system_key, '') <> ''
       OR NOT EXISTS (SELECT 1 FROM workspace WHERE id = NEW.workspace_id AND kind = 'team') THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        new_binding := NEW.runtime_id IS DISTINCT FROM OLD.runtime_id
            OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id;
        IF NOT new_binding AND NEW.owner_id IS NOT DISTINCT FROM OLD.owner_id
           AND NEW.permission_mode IS NOT DISTINCT FROM OLD.permission_mode THEN
            RETURN NEW;
        END IF;
    END IF;

    SELECT * INTO binding FROM agent_runtime
    WHERE id = NEW.runtime_id AND workspace_id = NEW.workspace_id;
    IF NOT FOUND THEN
        RETURN NEW;
    END IF;

    IF new_binding AND binding.provider = 'qoder_cloud' THEN
        RAISE EXCEPTION USING ERRCODE = '23514',
            CONSTRAINT = 'team_agent_third_party_runtime',
            MESSAGE = 'team agents cannot bind to a third-party cloud runtime';
    END IF;

    -- Runtime mode is supplied by the daemon. Ownership, not its claim to
    -- be a cloud runner or a workspace visibility grant, controls this check.
    IF NEW.permission_mode = 'private' AND binding.owner_id IS NOT NULL
       AND binding.owner_id IS DISTINCT FROM NEW.owner_id THEN
        RAISE EXCEPTION USING ERRCODE = '23514',
            CONSTRAINT = 'team_private_agent_runtime_owner',
            MESSAGE = 'private team agents cannot bind to another member runtime';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER team_agent_runtime_binding
BEFORE INSERT OR UPDATE OF runtime_id, workspace_id, owner_id, permission_mode
ON agent FOR EACH ROW EXECUTE FUNCTION enforce_team_agent_runtime_binding();
