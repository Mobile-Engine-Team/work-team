CREATE TABLE work_proposal (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES workspace ON DELETE CASCADE,
 actor uuid NOT NULL REFERENCES member ON DELETE CASCADE,
 source text NOT NULL, operation text NOT NULL, target uuid, revision text NOT NULL,
 payload jsonb NOT NULL, state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','executing','rejected','done','failed','stale')),
 created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL DEFAULT now()+interval '24 hours', decided_at timestamptz
);
CREATE INDEX work_proposal_inbox ON work_proposal(workspace_id,actor,created_at) WHERE state='pending';
