-- Keep the historical project ID after deletion. A missing project must never
-- silently broaden a scoped message or saved view to the entire workspace.
ALTER TABLE workbench_message
  ADD COLUMN scope_project_id uuid,
  ADD COLUMN work_permission text NOT NULL DEFAULT 'default' CHECK (work_permission IN ('default', 'full'));
ALTER TABLE saved_view
  ADD COLUMN scope_project_id uuid,
  ADD COLUMN work_permission text NOT NULL DEFAULT 'default' CHECK (work_permission IN ('default', 'full'));
CREATE INDEX workbench_message_scope_history ON workbench_message (conversation_id, scope_project_id, created_at DESC) WHERE status='completed';
ALTER TABLE work_pin_version ADD COLUMN scope_project_id uuid;
CREATE OR REPLACE FUNCTION capture_work_pin() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO work_pin_version(pin_id,revision,result,scope_project_id)
    VALUES(NEW.id,NEW.revision,NEW.result,NEW.scope_project_id) ON CONFLICT DO NOTHING;
    RETURN NEW;
END; $$;
