CREATE TABLE work_project_insight (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    member_id uuid NOT NULL REFERENCES member(id) ON DELETE CASCADE,
    candidate_key text NOT NULL,
    shown_at timestamptz NOT NULL DEFAULT now(),
    dismissed_at timestamptz,
    quiet_until timestamptz,
    conversation_id uuid REFERENCES workbench_conversation(id) ON DELETE SET NULL,
    request_id uuid,
    prompt text
);
CREATE UNIQUE INDEX work_project_insight_pending ON work_project_insight(member_id) WHERE dismissed_at IS NULL;
CREATE INDEX work_project_insight_schedule ON work_project_insight(member_id,shown_at DESC);
