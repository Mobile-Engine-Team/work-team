-- The reminder receipt survives archival of the inbox item. Concurrent
-- confirmations cannot evade the daily per-recipient, per-object budget.
CREATE TABLE work_reminder_receipt (
  proposal_id uuid PRIMARY KEY REFERENCES work_proposal ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspace ON DELETE CASCADE,
  sender uuid NOT NULL REFERENCES "user" ON DELETE CASCADE,
  recipient uuid NOT NULL REFERENCES "user" ON DELETE CASCADE,
  scope_id uuid NOT NULL,
  sent_day date NOT NULL DEFAULT ((now() AT TIME ZONE 'UTC')::date),
  UNIQUE (workspace_id,sender,recipient,scope_id,sent_day)
);
