-- Re-require squad_id (rows with NULL must be fixed or deleted first).
DELETE FROM relay_automation WHERE squad_id IS NULL;
ALTER TABLE relay_automation ALTER COLUMN squad_id SET NOT NULL;
