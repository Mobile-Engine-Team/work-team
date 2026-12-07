package handler

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/relay"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func (h *Handler) relayStore() *relay.Store {
	return &relay.Store{DB: h.DB}
}

func (h *Handler) relayEngine() *relay.Engine {
	return &relay.Engine{Store: h.relayStore(), DB: h.DB}
}

func (h *Handler) RunRelayWorker(ctx context.Context) {
	h.relayEngine().RunLoop(ctx)
}

// relayReadAccess allows human members and Work CLI task tokens to GET
// automations. Writes still go through benchAccess (human-only).
func (h *Handler) relayReadAccess(w http.ResponseWriter, r *http.Request) (db.Member, bool) {
	ws := h.resolveWorkspaceID(r)
	m, ok := h.requireWorkspaceMember(w, r, ws, "workspace not found")
	if !ok {
		return m, false
	}
	if m.Role == "guest" {
		writeError(w, 403, "工作台仅对工作区成员开放")
		return m, false
	}
	actor, _ := h.resolveActor(r, requestUserID(r), ws)
	if actor == "member" {
		return m, true
	}
	if r.Method != http.MethodGet || r.Header.Get("X-Actor-Source") != "task_token" {
		writeError(w, 403, "自动任务只读访问需要有效任务身份")
		return m, false
	}
	agent, ok := parseUUIDOrBadRequest(w, r.Header.Get("X-Agent-ID"), "agent")
	if !ok {
		return m, false
	}
	if _, ok := parseUUIDOrBadRequest(w, r.Header.Get("X-Task-ID"), "task"); !ok {
		return m, false
	}
	a, err := h.Queries.GetAgent(r.Context(), agent)
	if err != nil || uuidToString(a.WorkspaceID) != uuidToString(m.WorkspaceID) || a.ArchivedAt.Valid {
		writeError(w, 403, "智能体已无自动任务读取权限")
		return m, false
	}
	return m, true
}

// RelayAutomations handles list/create under /api/workbench/relay/automations
// and get/update/delete/trigger/runs under /api/workbench/relay/automations/{id}.
func (h *Handler) RelayAutomations(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	read := r.Method == http.MethodGet
	var m db.Member
	var ok bool
	if read {
		m, ok = h.relayReadAccess(w, r)
	} else {
		m, ok = h.benchAccess(w, r)
	}
	if !ok {
		return
	}
	switch {
	case id == "" && r.Method == http.MethodGet:
		h.listRelay(w, r, m)
	case id == "" && r.Method == http.MethodPost:
		h.createRelay(w, r, m)
	case id != "" && r.Method == http.MethodGet:
		h.getRelay(w, r, m, id)
	case id != "" && (r.Method == http.MethodPut || r.Method == http.MethodPatch):
		h.updateRelay(w, r, m, id)
	case id != "" && r.Method == http.MethodDelete:
		h.deleteRelay(w, r, m, id)
	default:
		writeError(w, 405, "method not allowed")
	}
}

func (h *Handler) RelayAutomationTrigger(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "id")
	a, err := h.relayStore().Get(r.Context(), uuidToString(m.WorkspaceID), id)
	if err != nil {
		roomError(w, err)
		return
	}
	if !h.canWriteRelay(r.Context(), m, a.SquadID, a.CreatedBy) {
		writeError(w, 403, "无权试跑该自动任务")
		return
	}
	var body struct {
		Fact relay.Fact `json:"fact"`
	}
	_ = decodePlan(w, r, &body)
	if body.Fact.Type == "" {
		body.Fact.Type = relay.FactRoomMessage
	}
	body.Fact.WorkspaceID = a.WorkspaceID
	run, err := h.relayEngine().ManualTrigger(r.Context(), a, body.Fact)
	if err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 200, run)
}

func (h *Handler) RelayAutomationRuns(w http.ResponseWriter, r *http.Request) {
	m, ok := h.relayReadAccess(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "id")
	if _, err := h.relayStore().Get(r.Context(), uuidToString(m.WorkspaceID), id); err != nil {
		roomError(w, err)
		return
	}
	runs, err := h.relayStore().ListRuns(r.Context(), id, 50)
	if err != nil {
		roomError(w, err)
		return
	}
	if runs == nil {
		runs = []relay.Run{}
	}
	writeJSON(w, 200, map[string]any{"runs": runs})
}

func (h *Handler) listRelay(w http.ResponseWriter, r *http.Request, m db.Member) {
	squad := r.URL.Query().Get("squad")
	items, err := h.relayStore().List(r.Context(), uuidToString(m.WorkspaceID), squad)
	if err != nil {
		roomError(w, err)
		return
	}
	if items == nil {
		items = []relay.Automation{}
	}
	writeJSON(w, 200, map[string]any{"automations": items})
}

func (h *Handler) createRelay(w http.ResponseWriter, r *http.Request, m db.Member) {
	var req struct {
		SquadID string          `json:"squad_id"`
		Title   string          `json:"title"`
		Enabled *bool           `json:"enabled"`
		Graph   json.RawMessage `json:"graph_json"`
		// Convenience flat create used by CLI / skill
		Trigger       string `json:"trigger"`
		Keyword       string `json:"keyword"`
		RoomID        string `json:"room_id"`
		IssueID       string `json:"issue_id"`
		Action        string `json:"action"` // notify | run
		MemberID      string `json:"member_id"`
		AgentID       string `json:"agent_id"`
		SubjectType   string `json:"subject_type"`
		Prompt        string `json:"prompt"`
		Message       string `json:"message"`
		At            string `json:"at"`
		EverySeconds  int    `json:"every_seconds"`
		Cron          string `json:"cron"`
		Timezone      string `json:"timezone"`
	}
	if !decodePlan(w, r, &req) {
		return
	}
	req.Title = strings.TrimSpace(req.Title)
	req.SquadID = strings.TrimSpace(req.SquadID)
	if req.Title == "" {
		writeError(w, 422, "需要 title")
		return
	}
	if !h.canWriteRelay(r.Context(), m, req.SquadID, "") {
		writeError(w, 403, "无权创建自动任务")
		return
	}
	graph := req.Graph
	if len(graph) == 0 {
		built, err := buildGraphFromFlat(flatRelay{
			Trigger: req.Trigger, Keyword: req.Keyword, RoomID: req.RoomID, IssueID: req.IssueID,
			Action: req.Action, MemberID: req.MemberID, AgentID: req.AgentID, SubjectType: req.SubjectType,
			Prompt: req.Prompt, Message: req.Message, At: req.At, EverySeconds: req.EverySeconds,
			Cron: req.Cron, Timezone: req.Timezone,
		})
		if err != nil {
			writeError(w, 422, err.Error())
			return
		}
		graph = built
	}
	g, err := relay.ParseGraph(graph)
	if err != nil || relay.ValidateGraph(g) != nil {
		if err == nil {
			err = relay.ValidateGraph(g)
		}
		writeError(w, 422, err.Error())
		return
	}
	if req.SquadID == "" && graphUsesSquadLeader(g) {
		writeError(w, 422, "使用小队队长执行时需要 squad_id，全局任务请指定智能体")
		return
	}
	enabled := true
	if req.Enabled != nil {
		enabled = *req.Enabled
	}
	a, err := h.relayStore().Create(r.Context(), relay.Automation{
		WorkspaceID: uuidToString(m.WorkspaceID),
		SquadID:     req.SquadID,
		Title:       req.Title,
		Enabled:     enabled,
		GraphJSON:   graph,
		CreatedBy:   uuidToString(m.UserID),
	})
	if err != nil {
		roomError(w, err)
		return
	}
	if err := h.relayStore().SyncSchedules(r.Context(), a); err != nil {
		writeError(w, 422, "定时触发配置无效: "+err.Error())
		return
	}
	writeJSON(w, 201, a)
}

func (h *Handler) getRelay(w http.ResponseWriter, r *http.Request, m db.Member, id string) {
	a, err := h.relayStore().Get(r.Context(), uuidToString(m.WorkspaceID), id)
	if err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 200, a)
}

func (h *Handler) updateRelay(w http.ResponseWriter, r *http.Request, m db.Member, id string) {
	a, err := h.relayStore().Get(r.Context(), uuidToString(m.WorkspaceID), id)
	if err != nil {
		roomError(w, err)
		return
	}
	if !h.canWriteRelay(r.Context(), m, a.SquadID, a.CreatedBy) {
		writeError(w, 403, "无权编辑该自动任务")
		return
	}
	var req struct {
		Title    string          `json:"title"`
		Enabled  *bool           `json:"enabled"`
		Graph    json.RawMessage `json:"graph_json"`
		Revision int             `json:"revision"`
	}
	if !decodePlan(w, r, &req) {
		return
	}
	if req.Revision == 0 {
		req.Revision = a.Revision
	}
	if len(req.Graph) > 0 {
		g, err := relay.ParseGraph(req.Graph)
		if err != nil {
			writeError(w, 422, err.Error())
			return
		}
		if err := relay.ValidateGraph(g); err != nil {
			writeError(w, 422, err.Error())
			return
		}
		if a.SquadID == "" && graphUsesSquadLeader(g) {
			writeError(w, 422, "使用小队队长执行时需要 squad_id，全局任务请指定智能体")
			return
		}
	}
	updated, err := h.relayStore().Update(r.Context(), uuidToString(m.WorkspaceID), id, strings.TrimSpace(req.Title), req.Enabled, req.Graph, req.Revision)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 409, "自动任务已变更，请刷新后重试")
		return
	}
	if err != nil {
		roomError(w, err)
		return
	}
	if err := h.relayStore().SyncSchedules(r.Context(), updated); err != nil {
		writeError(w, 422, "定时触发配置无效: "+err.Error())
		return
	}
	writeJSON(w, 200, updated)
}

func (h *Handler) deleteRelay(w http.ResponseWriter, r *http.Request, m db.Member, id string) {
	a, err := h.relayStore().Get(r.Context(), uuidToString(m.WorkspaceID), id)
	if err != nil {
		roomError(w, err)
		return
	}
	if !h.canWriteRelay(r.Context(), m, a.SquadID, a.CreatedBy) {
		writeError(w, 403, "无权删除该自动任务")
		return
	}
	if err := h.relayStore().Delete(r.Context(), uuidToString(m.WorkspaceID), id); err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 200, map[string]string{"id": id})
}

func (h *Handler) canWriteRelay(ctx context.Context, m db.Member, squadID, createdBy string) bool {
	if roleAllowed(m.Role, "owner", "admin") {
		return true
	}
	uid := uuidToString(m.UserID)
	if createdBy != "" && createdBy == uid {
		return true
	}
	// Workspace-global automation: any member may create; edits limited to creator/admin above.
	if strings.TrimSpace(squadID) == "" {
		return createdBy == "" || createdBy == uid
	}
	var creator pgtype.UUID
	err := h.DB.QueryRow(ctx, `SELECT creator_id FROM squad WHERE id=$1 AND workspace_id=$2 AND archived_at IS NULL`, squadID, m.WorkspaceID).Scan(&creator)
	if err != nil {
		return false
	}
	return uuidToString(creator) == uid
}

type flatRelay struct {
	Trigger, Keyword, RoomID, IssueID, Action, MemberID, AgentID, SubjectType, Prompt, Message string
	At, Cron, Timezone                                                                          string
	EverySeconds                                                                                int
}

func graphUsesSquadLeader(g relay.Graph) bool {
	for _, n := range g.Nodes {
		if n.Type == "run" && strings.TrimSpace(strAny(n.Config["subject_type"])) == "squad_leader" {
			return true
		}
	}
	return false
}

func strAny(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	return ""
}

func buildGraphFromFlat(f flatRelay) (json.RawMessage, error) {
	trigger := strings.TrimSpace(f.Trigger)
	if trigger == "" {
		trigger = relay.FactRoomMessage
	}
	action := strings.TrimSpace(f.Action)
	if action == "" {
		action = "run"
	}
	trigCfg := map[string]any{"event": trigger}
	if f.Keyword != "" {
		trigCfg["keyword"] = f.Keyword
	}
	if f.RoomID != "" {
		trigCfg["room_id"] = f.RoomID
	}
	if f.IssueID != "" {
		trigCfg["issue_id"] = f.IssueID
	}
	if relay.IsScheduleEvent(trigger) {
		tz := strings.TrimSpace(f.Timezone)
		if tz == "" {
			tz = "UTC"
		}
		trigCfg["timezone"] = tz
		switch trigger {
		case relay.FactScheduleAt:
			trigCfg["at"] = strings.TrimSpace(f.At)
		case relay.FactScheduleEvery:
			trigCfg["every_seconds"] = f.EverySeconds
		case relay.FactScheduleCron:
			trigCfg["cron"] = strings.TrimSpace(f.Cron)
		}
	}
	nodes := []relay.Node{{ID: "t1", Type: "trigger", Config: trigCfg}}
	switch action {
	case "notify":
		nodes = append(nodes, relay.Node{ID: "a1", Type: "notify", Config: map[string]any{
			"member_id": f.MemberID,
			"message":   f.Message,
		}})
	case "run":
		cfg := map[string]any{"prompt": f.Prompt, "agent_id": f.AgentID}
		if f.SubjectType != "" {
			cfg["subject_type"] = f.SubjectType
		}
		nodes = append(nodes, relay.Node{ID: "a1", Type: "run", Config: cfg})
	default:
		return nil, errors.New("action 仅支持 notify 或 run")
	}
	g := relay.Graph{Nodes: nodes, Edges: []relay.Edge{{From: "t1", To: "a1"}}}
	if err := relay.ValidateGraph(g); err != nil {
		return nil, err
	}
	return json.Marshal(g)
}
