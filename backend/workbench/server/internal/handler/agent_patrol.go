package handler

import (
	"context"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/relay"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type agentPatrolConfig struct {
	AgentID         string  `json:"agent_id"`
	Enabled         bool    `json:"enabled"`
	RulesPrompt     string  `json:"rules_prompt"`
	FocusPrompt     string  `json:"focus_prompt"`
	ScheduleKind    string  `json:"schedule_kind"`
	IntervalSeconds int     `json:"interval_seconds"`
	CronExpr        string  `json:"cron_expr"`
	Timezone        string  `json:"timezone"`
	NextRunAt       *string `json:"next_run_at,omitempty"`
	LastRunAt       *string `json:"last_run_at,omitempty"`
	UpdatedAt       string  `json:"updated_at,omitempty"`
}

func (h *Handler) AgentPatrol(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	agentID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "agent")
	if !ok {
		return
	}
	ctx := r.Context()
	var owner pgtype.UUID
	var archived pgtype.Timestamptz
	err := h.DB.QueryRow(ctx, `SELECT owner_id, archived_at FROM agent
		WHERE id=$1 AND workspace_id=$2`, agentID, m.WorkspaceID).Scan(&owner, &archived)
	if err != nil {
		if err == pgx.ErrNoRows {
			writeError(w, 404, "智能体不存在")
			return
		}
		roomError(w, err)
		return
	}
	if archived.Valid {
		writeError(w, 404, "智能体已归档")
		return
	}
	switch r.Method {
	case http.MethodGet:
		cfg, err := loadAgentPatrol(ctx, h.DB, m.WorkspaceID, agentID)
		if err != nil {
			roomError(w, err)
			return
		}
		writeJSON(w, 200, cfg)
	case http.MethodPut:
		manageable := uuidToString(owner) == uuidToString(m.UserID) || m.Role == "owner" || m.Role == "admin"
		if !manageable {
			writeError(w, 403, "无权编辑巡视配置")
			return
		}
		var body struct {
			Enabled         bool   `json:"enabled"`
			RulesPrompt     string `json:"rules_prompt"`
			FocusPrompt     string `json:"focus_prompt"`
			ScheduleKind    string `json:"schedule_kind"`
			IntervalSeconds int    `json:"interval_seconds"`
			CronExpr        string `json:"cron_expr"`
			Timezone        string `json:"timezone"`
		}
		if !decodePlan(w, r, &body) {
			return
		}
		body.RulesPrompt = strings.TrimSpace(body.RulesPrompt)
		body.FocusPrompt = strings.TrimSpace(body.FocusPrompt)
		body.CronExpr = strings.TrimSpace(body.CronExpr)
		body.Timezone = strings.TrimSpace(body.Timezone)
		if body.Timezone == "" {
			body.Timezone = "Asia/Shanghai"
		}
		if body.ScheduleKind != "cron" {
			body.ScheduleKind = "interval"
		}
		if body.IntervalSeconds < 300 {
			body.IntervalSeconds = 3600
		}
		if utf8.RuneCountInString(body.RulesPrompt) > 4000 || utf8.RuneCountInString(body.FocusPrompt) > 2000 {
			writeError(w, 422, "巡视规则或关注点过长")
			return
		}
		if body.Enabled && body.RulesPrompt == "" && body.FocusPrompt == "" {
			writeError(w, 422, "开启巡视前请填写规则或关注点")
			return
		}
		if err := validatePatrolSchedule(body.ScheduleKind, body.IntervalSeconds, body.CronExpr, body.Timezone); err != nil {
			writeError(w, 422, err.Error())
			return
		}
		var next pgtype.Timestamptz
		if body.Enabled {
			at, err := patrolNextRun(body.ScheduleKind, body.IntervalSeconds, body.CronExpr, body.Timezone, time.Now())
			if err != nil {
				writeError(w, 422, err.Error())
				return
			}
			next = pgtype.Timestamptz{Time: at, Valid: !at.IsZero()}
		}
		var updatedAt pgtype.Timestamptz
		var nextOut, lastOut pgtype.Timestamptz
		err = h.DB.QueryRow(ctx, `INSERT INTO agent_patrol(
				agent_id,workspace_id,enabled,rules_prompt,focus_prompt,
				schedule_kind,interval_seconds,cron_expr,timezone,next_run_at,updated_by)
			VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
			ON CONFLICT(agent_id) DO UPDATE SET
				enabled=EXCLUDED.enabled,
				rules_prompt=EXCLUDED.rules_prompt,
				focus_prompt=EXCLUDED.focus_prompt,
				schedule_kind=EXCLUDED.schedule_kind,
				interval_seconds=EXCLUDED.interval_seconds,
				cron_expr=EXCLUDED.cron_expr,
				timezone=EXCLUDED.timezone,
				next_run_at=EXCLUDED.next_run_at,
				updated_by=EXCLUDED.updated_by,
				updated_at=now()
			RETURNING updated_at,next_run_at,last_run_at`,
			agentID, m.WorkspaceID, body.Enabled, body.RulesPrompt, body.FocusPrompt,
			body.ScheduleKind, body.IntervalSeconds, body.CronExpr, body.Timezone, next, m.UserID,
		).Scan(&updatedAt, &nextOut, &lastOut)
		if err != nil {
			roomError(w, err)
			return
		}
		writeJSON(w, 200, patrolConfigJSON(uuidToString(agentID), body.Enabled, body.RulesPrompt, body.FocusPrompt,
			body.ScheduleKind, body.IntervalSeconds, body.CronExpr, body.Timezone, updatedAt, nextOut, lastOut))
	default:
		writeError(w, 405, "方法不允许")
	}
}

func validatePatrolSchedule(kind string, interval int, cronExpr, tz string) error {
	if strings.TrimSpace(tz) == "" {
		tz = "Asia/Shanghai"
	}
	if _, err := time.LoadLocation(tz); err != nil {
		return errInvalid("时区无效")
	}
	cfg := map[string]any{"timezone": tz}
	if kind == "cron" {
		if strings.TrimSpace(cronExpr) == "" {
			return errInvalid("请填写 Cron 表达式")
		}
		cfg["event"] = relay.FactScheduleCron
		cfg["cron"] = cronExpr
		if _, err := relay.NextFire(cfg, time.Now()); err != nil {
			return errInvalid("Cron 表达式无效（需五段，如 0 9 * * 1-5）")
		}
		return nil
	}
	if interval < 300 {
		return errInvalid("巡视周期至少 5 分钟")
	}
	cfg["event"] = relay.FactScheduleEvery
	cfg["every_seconds"] = interval
	if _, err := relay.NextFire(cfg, time.Now()); err != nil {
		return errInvalid("周期设置无效")
	}
	return nil
}

type patrolErr string

func (e patrolErr) Error() string { return string(e) }
func errInvalid(msg string) error { return patrolErr(msg) }

func patrolNextRun(kind string, interval int, cronExpr, tz string, after time.Time) (time.Time, error) {
	cfg := map[string]any{"timezone": tz}
	if kind == "cron" {
		cfg["event"] = relay.FactScheduleCron
		cfg["cron"] = cronExpr
	} else {
		cfg["event"] = relay.FactScheduleEvery
		cfg["every_seconds"] = interval
	}
	return relay.NextFire(cfg, after)
}

func patrolConfigJSON(agentID string, enabled bool, rules, focus, kind string, interval int, cron, tz string,
	updated, next, last pgtype.Timestamptz) agentPatrolConfig {
	cfg := agentPatrolConfig{
		AgentID: agentID, Enabled: enabled, RulesPrompt: rules, FocusPrompt: focus,
		ScheduleKind: kind, IntervalSeconds: interval, CronExpr: cron, Timezone: tz,
	}
	if kind == "" {
		cfg.ScheduleKind = "interval"
	}
	if cfg.IntervalSeconds <= 0 {
		cfg.IntervalSeconds = 3600
	}
	if cfg.Timezone == "" {
		cfg.Timezone = "Asia/Shanghai"
	}
	if updated.Valid {
		cfg.UpdatedAt = updated.Time.UTC().Format(time.RFC3339)
	}
	if next.Valid {
		s := next.Time.UTC().Format(time.RFC3339)
		cfg.NextRunAt = &s
	}
	if last.Valid {
		s := last.Time.UTC().Format(time.RFC3339)
		cfg.LastRunAt = &s
	}
	return cfg
}

func loadAgentPatrol(ctx context.Context, dbc interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, workspace, agent pgtype.UUID) (agentPatrolConfig, error) {
	var enabled bool
	var rules, focus, kind, cron, tz string
	var interval int
	var updated, next, last pgtype.Timestamptz
	err := dbc.QueryRow(ctx, `SELECT enabled,rules_prompt,focus_prompt,
			coalesce(schedule_kind,'interval'),coalesce(interval_seconds,3600),coalesce(cron_expr,''),
			coalesce(timezone,'Asia/Shanghai'),updated_at,next_run_at,last_run_at
		FROM agent_patrol WHERE agent_id=$1 AND workspace_id=$2`, agent, workspace).
		Scan(&enabled, &rules, &focus, &kind, &interval, &cron, &tz, &updated, &next, &last)
	if err == pgx.ErrNoRows {
		return agentPatrolConfig{
			AgentID: uuidToString(agent), ScheduleKind: "interval",
			IntervalSeconds: 3600, Timezone: "Asia/Shanghai",
		}, nil
	}
	if err != nil {
		return agentPatrolConfig{}, err
	}
	return patrolConfigJSON(uuidToString(agent), enabled, rules, focus, kind, interval, cron, tz, updated, next, last), nil
}

// RunAgentPatrol ticks due agent patrols on a fixed timer and writes internal findings.
func (h *Handler) RunAgentPatrol(ctx context.Context) {
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			h.tickAgentPatrols(ctx)
		}
	}
}

func patrolFocusMatch(focus, blob string) bool {
	for _, part := range strings.FieldsFunc(focus, func(r rune) bool {
		return r == ',' || r == '，' || r == ';' || r == '；' || r == '\n' || r == ' '
	}) {
		part = strings.TrimSpace(part)
		if len(part) >= 2 && strings.Contains(blob, part) {
			return true
		}
	}
	return false
}

func truncateRunes(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	runes := []rune(s)
	return string(runes[:n]) + "…"
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b [12]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	return string(b[i:])
}

// loadPatrolInsights reads findings already produced by the patrol timer.
// It does not run inspections on demand — schedule owns the clock.
func loadPatrolInsights(ctx context.Context, tx pgx.Tx, m db.Member) ([]workInsight, error) {
	rows, err := tx.Query(ctx, `SELECT f.id,NULL::uuid,f.title,f.summary,f.evidence,f.query,f.fingerprint
        FROM agent_patrol_review f
        WHERE f.workspace_id=$1 AND f.owner_id=$2 AND f.created_at>now()-interval '7 days'
        ORDER BY f.created_at DESC LIMIT 8`, m.WorkspaceID, m.UserID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []workInsight
	for rows.Next() {
		var id, agent pgtype.UUID
		var title, summary, query, fp string
		var evidence []string
		if err := rows.Scan(&id, &agent, &title, &summary, &evidence, &query, &fp); err != nil {
			return nil, err
		}
		out = append(out, workInsight{
			key: "patrol:" + fp, score: 12, Tone: "risk",
			Title: title, Summary: summary, Evidence: evidence, Query: query,
		})
	}
	return out, rows.Err()
}
