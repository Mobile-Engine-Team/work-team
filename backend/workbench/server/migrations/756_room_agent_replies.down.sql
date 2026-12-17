-- Never discard delivered replies to make old code accept the database.
DO $$ BEGIN
 IF EXISTS(SELECT FROM room_agent_turn GROUP BY message_id HAVING count(*)>1) THEN
  RAISE EXCEPTION 'Cannot downgrade: messages with multiple agent replies exist';
 END IF;
END $$;
ALTER TABLE room_agent_turn DROP CONSTRAINT room_agent_turn_pkey, ADD PRIMARY KEY(message_id);
ALTER TABLE collaboration_message DROP COLUMN mentioned_agents;
