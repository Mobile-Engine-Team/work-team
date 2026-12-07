-- Per-member Work must appear in ListAgents / GetAgent (both filter kind='user').
-- Historical ensureMemberWorkAgent rows used kind='system', which hid them from
-- the agent directory and blocked the Work settings page.

UPDATE agent
SET kind = 'user', updated_at = now()
WHERE system_key = 'mobilework'
  AND owner_id IS NOT NULL
  AND kind = 'system'
  AND archived_at IS NULL;

-- Provision a personal Work for every workspace member that still lacks one.
DO $$
DECLARE
  m RECORD;
  uname TEXT;
  base TEXT;
  display TEXT;
  taken BOOLEAN;
  new_id UUID;
  i INT;
BEGIN
  FOR m IN
    SELECT mem.workspace_id, mem.user_id, u.name, u.email
    FROM member mem
    JOIN "user" u ON u.id = mem.user_id
    WHERE NOT EXISTS (
      SELECT 1 FROM agent a
      WHERE a.workspace_id = mem.workspace_id
        AND a.owner_id = mem.user_id
        AND a.system_key = 'mobilework'
        AND a.archived_at IS NULL
    )
  LOOP
    uname := coalesce(nullif(btrim(m.name), ''), split_part(m.email, '@', 1), '成员');
    base := 'Work · ' || uname;
    display := base;
    FOR i IN 0..19 LOOP
      SELECT EXISTS(
        SELECT 1 FROM agent
        WHERE workspace_id = m.workspace_id AND archived_at IS NULL AND name = display
      ) INTO taken;
      EXIT WHEN NOT taken;
      display := base || '（' || (i + 1)::text || '）';
    END LOOP;
    INSERT INTO agent (
      workspace_id, owner_id, name, description, instructions,
      runtime_mode, runtime_id, system_key, visibility, permission_mode, kind
    ) VALUES (
      m.workspace_id, m.user_id, display, '内置智能体',
      '根据可见材料完成工作并提供有依据的交付。',
      'local', NULL, 'mobilework', 'workspace', 'public_to', 'user'
    ) RETURNING id INTO new_id;
    INSERT INTO agent_invocation_target(agent_id, target_type, target_id)
    VALUES (new_id, 'workspace', m.workspace_id), (new_id, 'member', m.user_id)
    ON CONFLICT DO NOTHING;
  END LOOP;
END $$;

INSERT INTO agent_invocation_target(agent_id, target_type, target_id)
SELECT a.id, 'member', a.owner_id
FROM agent a
WHERE a.system_key = 'mobilework'
  AND a.owner_id IS NOT NULL
  AND a.archived_at IS NULL
ON CONFLICT DO NOTHING;
