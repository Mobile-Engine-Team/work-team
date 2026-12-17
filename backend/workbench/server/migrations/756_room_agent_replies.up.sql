-- The dispatch lease and receipt belong to one responder, not the whole message.
ALTER TABLE room_agent_turn DROP CONSTRAINT room_agent_turn_pkey,
    ADD PRIMARY KEY(message_id,agent_id);
ALTER TABLE collaboration_message ADD COLUMN mentioned_agents uuid[] NOT NULL DEFAULT '{}';
