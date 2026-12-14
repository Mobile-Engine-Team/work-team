DROP FUNCTION reserve_work_patrol_charge(uuid,text,text,uuid,uuid,integer);
DELETE FROM inbox_item WHERE type='work_patrol_budget';
DROP TABLE work_patrol_budget_notice;
DROP TABLE work_patrol_charge;
ALTER TABLE work_patrol_policy DROP COLUMN team_daily_tokens, DROP COLUMN scope_daily_tokens, DROP COLUMN scope_daily_cards;
