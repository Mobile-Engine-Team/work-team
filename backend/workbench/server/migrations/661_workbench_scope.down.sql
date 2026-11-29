DROP INDEX workbench_message_scope_history;
ALTER TABLE saved_view DROP COLUMN scope_project_id, DROP COLUMN work_permission;
ALTER TABLE workbench_message DROP COLUMN scope_project_id, DROP COLUMN work_permission;
CREATE OR REPLACE FUNCTION capture_work_pin() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO work_pin_version(pin_id,revision,result) VALUES(NEW.id,NEW.revision,NEW.result)
    ON CONFLICT DO NOTHING;
    RETURN NEW;
END; $$;
ALTER TABLE work_pin_version DROP COLUMN scope_project_id;
