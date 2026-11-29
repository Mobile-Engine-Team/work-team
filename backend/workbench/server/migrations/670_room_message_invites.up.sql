ALTER TABLE collaboration_message
    ADD COLUMN invited_names text[] NOT NULL DEFAULT '{}',
    ADD COLUMN invite_members uuid[] NOT NULL DEFAULT '{}',
    ADD COLUMN invite_squads uuid[] NOT NULL DEFAULT '{}';
