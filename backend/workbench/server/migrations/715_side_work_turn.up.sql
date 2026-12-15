CREATE TABLE side_work_turn (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    member_id uuid NOT NULL REFERENCES member(id) ON DELETE CASCADE,
    scope_kind text NOT NULL,
    scope_id uuid NOT NULL,
    question text NOT NULL,
    answer text NOT NULL,
    result jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX side_work_turn_scope ON side_work_turn(workspace_id,member_id,scope_kind,scope_id,created_at DESC,id DESC);
