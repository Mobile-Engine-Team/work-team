-- Automations are workspace-global; squad_id is optional (only for squad_leader runs).
ALTER TABLE relay_automation ALTER COLUMN squad_id DROP NOT NULL;
