CREATE FUNCTION apply_issue_block_reason() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE reason text := nullif(current_setting('mobilework.issue_block_reason',true),'');
BEGIN
    IF NEW.status <> 'blocked' THEN
        IF TG_OP = 'UPDATE' AND OLD.status = 'blocked' THEN
            NEW.metadata := NEW.metadata - 'block_reason';
        END IF;
        RETURN NEW;
    END IF;
    IF reason IS NOT NULL THEN
        NEW.metadata := jsonb_set(coalesce(NEW.metadata,'{}'::jsonb),'{block_reason}',to_jsonb(reason));
    ELSIF TG_OP = 'UPDATE'
        AND OLD.status <> 'blocked'
        AND current_setting('multica.actor_type',true) IN ('member','agent')
        AND coalesce(NEW.metadata->>'departure_reason','') = coalesce(OLD.metadata->>'departure_reason','')
    THEN
        RAISE EXCEPTION '请填写阻塞原因' USING ERRCODE='23514', CONSTRAINT='mobilework_issue_block_reason';
    END IF;
    RETURN NEW;
END; $$;
CREATE TRIGGER mobilework_issue_block_reason BEFORE INSERT OR UPDATE OF status ON issue
FOR EACH ROW EXECUTE FUNCTION apply_issue_block_reason();
