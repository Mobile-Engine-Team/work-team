ALTER TABLE work_patrol_policy
    ADD COLUMN team_daily_tokens integer NOT NULL DEFAULT 128000 CHECK (team_daily_tokens >= 0),
    ADD COLUMN scope_daily_tokens integer NOT NULL DEFAULT 16000 CHECK (scope_daily_tokens >= 0),
    ADD COLUMN scope_daily_cards integer NOT NULL DEFAULT 2 CHECK (scope_daily_cards >= 0);

CREATE TABLE work_patrol_charge (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    day date NOT NULL,
    scope_kind text NOT NULL CHECK (scope_kind IN ('room', 'issue', 'team')),
    scope_id uuid NOT NULL,
    tokens integer NOT NULL CHECK (tokens >= 0),
    card boolean NOT NULL DEFAULT true
);
CREATE INDEX work_patrol_charge_daily ON work_patrol_charge(workspace_id, day, scope_kind, scope_id);

CREATE TABLE work_patrol_budget_notice (
    workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    day date NOT NULL,
    PRIMARY KEY (workspace_id, day)
);

CREATE FUNCTION reserve_work_patrol_charge(ws uuid, patrol text, kind text, scope uuid, linked_issue uuid, budget integer)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
    policy work_patrol_policy%ROWTYPE;
    budget_day date := (statement_timestamp() AT TIME ZONE 'UTC')::date;
    team_tokens bigint;
    scope_tokens bigint;
    scope_cards bigint;
    charge_id uuid;
BEGIN
    SELECT * INTO policy FROM work_patrol_policy WHERE workspace_id=ws FOR UPDATE;
    IF NOT FOUND OR NOT policy.enabled OR NOT (CASE patrol
        WHEN 'help' THEN policy.help WHEN 'sync' THEN policy.sync WHEN 'digest' THEN policy.digest ELSE false END)
        OR EXISTS (SELECT 1 FROM work_patrol_mute
            WHERE workspace_id=ws AND ((scope_kind,scope_id)=(kind,scope)
                OR (scope_kind='issue' AND scope_id=linked_issue)))
    THEN
        RETURN NULL;
    END IF;

    SELECT coalesce(sum(tokens),0),
           coalesce(sum(tokens) FILTER (WHERE (scope_kind,scope_id)=(kind,scope)),0),
           count(*) FILTER (WHERE (scope_kind,scope_id)=(kind,scope) AND card)
    INTO team_tokens,scope_tokens,scope_cards
    FROM work_patrol_charge WHERE workspace_id=ws AND day=budget_day;

    IF team_tokens+budget>policy.team_daily_tokens THEN
        WITH notified AS (
            INSERT INTO work_patrol_budget_notice VALUES (ws,budget_day)
            ON CONFLICT DO NOTHING RETURNING workspace_id
        )
        INSERT INTO inbox_item(workspace_id,recipient_type,recipient_id,type,severity,title,body)
        SELECT ws,'member',m.user_id,'work_patrol_budget','attention',
            '团队 Work 巡检预算用尽','今日剩余 Token 不足以执行新的巡检，额度将在北京时间 08:00 更新。'
        FROM notified n JOIN member m ON m.workspace_id=n.workspace_id AND m.role IN ('owner','admin');
        RETURN NULL;
    END IF;
    IF kind<>'team' AND (scope_tokens+budget>policy.scope_daily_tokens OR scope_cards>=policy.scope_daily_cards) THEN
        RETURN NULL;
    END IF;

    INSERT INTO work_patrol_charge(workspace_id,day,scope_kind,scope_id,tokens)
    VALUES (ws,budget_day,kind,scope,budget) RETURNING id INTO charge_id;
    RETURN charge_id;
END;
$$;
