package relay

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/pkg/dbid"
)

// DB is the subset of pgxpool.Pool / handler dbExecutor used by relay.
type DB interface {
	Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag, error)
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

type Automation struct {
	ID          string          `json:"id"`
	WorkspaceID string          `json:"workspace_id"`
	SquadID     string          `json:"squad_id,omitempty"` // optional; only needed for squad_leader runs
	Title       string          `json:"title"`
	Enabled     bool            `json:"enabled"`
	GraphJSON   json.RawMessage `json:"graph_json"`
	CreatedBy   string          `json:"created_by"`
	Revision    int             `json:"revision"`
	CreatedAt   time.Time       `json:"created_at"`
	UpdatedAt   time.Time       `json:"updated_at"`
}

type Run struct {
	ID           string          `json:"id"`
	AutomationID string          `json:"automation_id"`
	WorkspaceID  string          `json:"workspace_id"`
	TriggerFact  json.RawMessage `json:"trigger_fact"`
	Status       string          `json:"status"`
	SkipReason   string          `json:"skip_reason"`
	StartedAt    *time.Time      `json:"started_at,omitempty"`
	FinishedAt   *time.Time      `json:"finished_at,omitempty"`
	CreatedAt    time.Time       `json:"created_at"`
}

type Store struct {
	DB DB
}

func (s *Store) List(ctx context.Context, workspace, squad string) ([]Automation, error) {
	var (
		rows pgx.Rows
		err  error
	)
	if squad == "" {
		rows, err = s.DB.Query(ctx, `SELECT id,workspace_id,squad_id,title,enabled,graph_json,created_by,revision,created_at,updated_at
			FROM relay_automation WHERE workspace_id=$1 ORDER BY updated_at DESC`, workspace)
	} else {
		rows, err = s.DB.Query(ctx, `SELECT id,workspace_id,squad_id,title,enabled,graph_json,created_by,revision,created_at,updated_at
			FROM relay_automation WHERE workspace_id=$1 AND squad_id=$2 ORDER BY updated_at DESC`, workspace, squad)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Automation
	for rows.Next() {
		a, err := scanAuto(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

func (s *Store) Get(ctx context.Context, workspace, id string) (Automation, error) {
	row := s.DB.QueryRow(ctx, `SELECT id,workspace_id,squad_id,title,enabled,graph_json,created_by,revision,created_at,updated_at
		FROM relay_automation WHERE workspace_id=$1 AND id=$2`, workspace, id)
	return scanAuto(row)
}

func (s *Store) Create(ctx context.Context, a Automation) (Automation, error) {
	if a.ID == "" {
		a.ID = uuidToString(dbid.NewV7())
	}
	// Global automations pass empty squad_id; NULLIF keeps NULL but stays text unless cast to uuid.
	return scanAuto(s.DB.QueryRow(ctx, `INSERT INTO relay_automation(id,workspace_id,squad_id,title,enabled,graph_json,created_by)
		VALUES($1,$2,NULLIF($3,'')::uuid,$4,$5,$6,$7)
		RETURNING id,workspace_id,squad_id,title,enabled,graph_json,created_by,revision,created_at,updated_at`,
		a.ID, a.WorkspaceID, a.SquadID, a.Title, a.Enabled, a.GraphJSON, a.CreatedBy))
}

func (s *Store) Update(ctx context.Context, workspace, id string, title string, enabled *bool, graph json.RawMessage, revision int) (Automation, error) {
	row := s.DB.QueryRow(ctx, `UPDATE relay_automation SET
		title=COALESCE(NULLIF($3,''),title),
		enabled=COALESCE($4,enabled),
		graph_json=COALESCE($5,graph_json),
		revision=revision+1,
		updated_at=now()
		WHERE workspace_id=$1 AND id=$2 AND revision=$6
		RETURNING id,workspace_id,squad_id,title,enabled,graph_json,created_by,revision,created_at,updated_at`,
		workspace, id, title, enabled, nullJSON(graph), revision)
	return scanAuto(row)
}

func (s *Store) Delete(ctx context.Context, workspace, id string) error {
	tag, err := s.DB.Exec(ctx, `DELETE FROM relay_automation WHERE workspace_id=$1 AND id=$2`, workspace, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return pgx.ErrNoRows
	}
	return nil
}

func (s *Store) ListEnabled(ctx context.Context, workspace string) ([]Automation, error) {
	rows, err := s.DB.Query(ctx, `SELECT id,workspace_id,squad_id,title,enabled,graph_json,created_by,revision,created_at,updated_at
		FROM relay_automation WHERE workspace_id=$1 AND enabled ORDER BY updated_at DESC`, workspace)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Automation
	for rows.Next() {
		a, err := scanAuto(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

func (s *Store) InsertOutbox(ctx context.Context, workspace, factType string, payload any) error {
	raw, _ := json.Marshal(payload)
	_, err := s.DB.Exec(ctx, `INSERT INTO relay_outbox(workspace_id,fact_type,payload) VALUES($1,$2,$3)`, workspace, factType, raw)
	return err
}

func (s *Store) ClaimOutbox(ctx context.Context, limit int) ([]struct {
	ID          string
	WorkspaceID string
	FactType    string
	Payload     json.RawMessage
}, error) {
	rows, err := s.DB.Query(ctx, `WITH due AS (
		SELECT id FROM relay_outbox WHERE processed_at IS NULL ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT $1
	), done AS (
		UPDATE relay_outbox o SET processed_at=now() FROM due WHERE o.id=due.id
		RETURNING o.id,o.workspace_id,o.fact_type,o.payload
	) SELECT id,workspace_id,fact_type,payload FROM done`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []struct {
		ID          string
		WorkspaceID string
		FactType    string
		Payload     json.RawMessage
	}
	for rows.Next() {
		var row struct {
			ID          string
			WorkspaceID string
			FactType    string
			Payload     json.RawMessage
		}
		if err := rows.Scan(&row.ID, &row.WorkspaceID, &row.FactType, &row.Payload); err != nil {
			return nil, err
		}
		out = append(out, row)
	}
	return out, rows.Err()
}

func (s *Store) CreateRun(ctx context.Context, automationID, workspace string, fact Fact, status, reason string) (Run, error) {
	raw, _ := json.Marshal(fact)
	var r Run
	now := time.Now().UTC()
	var finished any
	if status != "running" && status != "queued" {
		finished = now
	}
	err := s.DB.QueryRow(ctx, `INSERT INTO relay_automation_run(automation_id,workspace_id,trigger_fact,status,skip_reason,started_at,finished_at)
		VALUES($1,$2,$3,$4,$5,$6,$7)
		RETURNING id,automation_id,workspace_id,trigger_fact,status,skip_reason,started_at,finished_at,created_at`,
		automationID, workspace, raw, status, reason, now, finished).Scan(
		&r.ID, &r.AutomationID, &r.WorkspaceID, &r.TriggerFact, &r.Status, &r.SkipReason, &r.StartedAt, &r.FinishedAt, &r.CreatedAt)
	return r, err
}

func (s *Store) FinishRun(ctx context.Context, id, status, reason string) error {
	_, err := s.DB.Exec(ctx, `UPDATE relay_automation_run SET status=$2,skip_reason=$3,finished_at=now() WHERE id=$1`, id, status, reason)
	return err
}

func (s *Store) PauseRun(ctx context.Context, id string) error {
	_, err := s.DB.Exec(ctx, `UPDATE relay_automation_run SET status='waiting', skip_reason='', finished_at=NULL WHERE id=$1`, id)
	return err
}

func (s *Store) ResumeRun(ctx context.Context, id string) error {
	_, err := s.DB.Exec(ctx, `UPDATE relay_automation_run SET status='running', skip_reason='', finished_at=NULL, started_at=COALESCE(started_at, now()) WHERE id=$1`, id)
	return err
}

// WaitRow is an open pause point for a later fact to resume.
type WaitRow struct {
	ID           string
	AutomationID string
	WorkspaceID  string
	RunID        string
	NodeID       string
	Match        map[string]any
	Bag          map[string]string
	PrevRuns     []string
	History      string
}

type bagSnapshot struct {
	Vars     map[string]string `json:"vars"`
	PrevRuns []string          `json:"prev_runs,omitempty"`
	History  string            `json:"history,omitempty"`
}

func (s *Store) CreateWait(ctx context.Context, automationID, workspace, runID, nodeID string, match map[string]any, bag *ContextBag) error {
	matchRaw, _ := json.Marshal(match)
	snap := bagSnapshot{Vars: map[string]string{}}
	if bag != nil {
		snap.Vars = bag.Vars
		snap.PrevRuns = bag.PrevRuns
		snap.History = bag.History
	}
	bagRaw, _ := json.Marshal(snap)
	_, err := s.DB.Exec(ctx, `INSERT INTO relay_wait(automation_id,workspace_id,run_id,node_id,match_json,bag_json)
		VALUES($1::uuid,$2::uuid,$3::uuid,$4,$5::jsonb,$6::jsonb)`,
		automationID, workspace, runID, nodeID, matchRaw, bagRaw)
	return err
}

func (s *Store) ListOpenWaits(ctx context.Context, workspace string) ([]WaitRow, error) {
	rows, err := s.DB.Query(ctx, `SELECT id::text,automation_id::text,workspace_id::text,run_id::text,node_id,match_json,bag_json
		FROM relay_wait WHERE workspace_id=$1::uuid AND consumed_at IS NULL ORDER BY created_at`, workspace)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []WaitRow
	for rows.Next() {
		var w WaitRow
		var matchRaw, bagRaw []byte
		if err := rows.Scan(&w.ID, &w.AutomationID, &w.WorkspaceID, &w.RunID, &w.NodeID, &matchRaw, &bagRaw); err != nil {
			return nil, err
		}
		_ = json.Unmarshal(matchRaw, &w.Match)
		var snap bagSnapshot
		_ = json.Unmarshal(bagRaw, &snap)
		w.Bag = snap.Vars
		w.PrevRuns = snap.PrevRuns
		w.History = snap.History
		if w.Match == nil {
			w.Match = map[string]any{}
		}
		if w.Bag == nil {
			w.Bag = map[string]string{}
		}
		out = append(out, w)
	}
	return out, rows.Err()
}

func (s *Store) TryConsumeWait(ctx context.Context, id string) (bool, error) {
	tag, err := s.DB.Exec(ctx, `UPDATE relay_wait SET consumed_at=now() WHERE id=$1::uuid AND consumed_at IS NULL`, id)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

func (s *Store) CountOpenWaits(ctx context.Context, runID string) (int, error) {
	var n int
	err := s.DB.QueryRow(ctx, `SELECT count(*)::int FROM relay_wait WHERE run_id=$1::uuid AND consumed_at IS NULL`, runID).Scan(&n)
	return n, err
}

type ScheduleDue struct {
	AutomationID string
	NodeID       string
}

func (s *Store) ClaimDueSchedules(ctx context.Context, limit int) ([]ScheduleDue, error) {
	rows, err := s.DB.Query(ctx, `WITH due AS (
		SELECT automation_id, node_id FROM relay_schedule_state
		WHERE next_fire_at IS NOT NULL AND next_fire_at <= now()
		ORDER BY next_fire_at FOR UPDATE SKIP LOCKED LIMIT $1
	)
	UPDATE relay_schedule_state st
	SET next_fire_at = NULL
	FROM due WHERE st.automation_id = due.automation_id AND st.node_id = due.node_id
	RETURNING st.automation_id::text, st.node_id`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ScheduleDue
	for rows.Next() {
		var d ScheduleDue
		if err := rows.Scan(&d.AutomationID, &d.NodeID); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

func (s *Store) SetScheduleNext(ctx context.Context, automationID, nodeID string, next *time.Time, firedAt time.Time) error {
	var fired any
	if !firedAt.IsZero() {
		fired = firedAt
	}
	_, err := s.DB.Exec(ctx, `INSERT INTO relay_schedule_state(automation_id,node_id,next_fire_at,last_fired_at)
		VALUES($1,$2,$3,$4)
		ON CONFLICT (automation_id, node_id) DO UPDATE
		SET next_fire_at=EXCLUDED.next_fire_at,
		    last_fired_at=COALESCE(EXCLUDED.last_fired_at, relay_schedule_state.last_fired_at)`,
		automationID, nodeID, next, fired)
	return err
}

// SyncSchedules rebuilds schedule rows from the automation graph.
func (s *Store) SyncSchedules(ctx context.Context, a Automation) error {
	g, err := ParseGraph(a.GraphJSON)
	if err != nil {
		return err
	}
	_, _ = s.DB.Exec(ctx, `DELETE FROM relay_schedule_state WHERE automation_id=$1`, a.ID)
	if !a.Enabled {
		return nil
	}
	now := time.Now().UTC()
	for _, n := range TriggerNodes(g) {
		if !IsScheduleEvent(str(n.Config["event"])) {
			continue
		}
		next, err := NextFire(n.Config, now.Add(-time.Second))
		if err != nil {
			return err
		}
		// One-shot already past: fire ASAP once.
		if str(n.Config["event"]) == FactScheduleAt && next.IsZero() {
			at, _ := time.Parse(time.RFC3339, strings.TrimSpace(str(n.Config["at"])))
			if !at.IsZero() && !at.After(now) {
				next = now
			}
		}
		if next.IsZero() {
			continue
		}
		if err := s.SetScheduleNext(ctx, a.ID, n.ID, &next, time.Time{}); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) GetByID(ctx context.Context, id string) (Automation, error) {
	row := s.DB.QueryRow(ctx, `SELECT id,workspace_id,squad_id,title,enabled,graph_json,created_by,revision,created_at,updated_at
		FROM relay_automation WHERE id=$1`, id)
	return scanAuto(row)
}

func (s *Store) ListRuns(ctx context.Context, automationID string, limit int) ([]Run, error) {
	if limit <= 0 {
		limit = 50
	}
	rows, err := s.DB.Query(ctx, `SELECT id,automation_id,workspace_id,trigger_fact,status,skip_reason,started_at,finished_at,created_at
		FROM relay_automation_run WHERE automation_id=$1 ORDER BY created_at DESC LIMIT $2`, automationID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Run
	for rows.Next() {
		var r Run
		if err := rows.Scan(&r.ID, &r.AutomationID, &r.WorkspaceID, &r.TriggerFact, &r.Status, &r.SkipReason, &r.StartedAt, &r.FinishedAt, &r.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

type scannable interface {
	Scan(dest ...any) error
}

func scanAuto(row scannable) (Automation, error) {
	var a Automation
	var squad pgtype.Text
	err := row.Scan(&a.ID, &a.WorkspaceID, &squad, &a.Title, &a.Enabled, &a.GraphJSON, &a.CreatedBy, &a.Revision, &a.CreatedAt, &a.UpdatedAt)
	if err != nil {
		return a, err
	}
	if squad.Valid {
		a.SquadID = squad.String
	}
	return a, nil
}

func nullJSON(raw json.RawMessage) any {
	if len(raw) == 0 {
		return nil
	}
	return raw
}

func uuidToString(id pgtype.UUID) string {
	if !id.Valid {
		return ""
	}
	b := id.Bytes
	return formatUUID(b)
}

func formatUUID(b [16]byte) string {
	const hex = "0123456789abcdef"
	out := make([]byte, 36)
	i := 0
	for idx, v := range b {
		if idx == 4 || idx == 6 || idx == 8 || idx == 10 {
			out[i] = '-'
			i++
		}
		out[i] = hex[v>>4]
		out[i+1] = hex[v&0x0f]
		i += 2
	}
	return string(out)
}
