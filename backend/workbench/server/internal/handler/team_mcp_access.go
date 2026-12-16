package handler

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type teamMcpAccessPolicy struct {
	Scope             string          `json:"scope"`
	AllowedUsers      []string        `json:"allowedUsers"`
	AllowProjectLeads bool            `json:"allowProjectLeads"`
	TeamEnabled       *bool           `json:"teamEnabled"`
	ApprovalUsers     json.RawMessage `json:"approvalUsers"`
}

// RunTeamMcpBindings returns the safe inventory for an authenticated run.
// Task authentication supplies all three IDs. The daemon operator is never
// used as the MCP caller because their permissions may exceed the run's.
func (h *Handler) RunTeamMcpBindings(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("X-Actor-Source") != "task_token" {
		writeError(w, http.StatusForbidden, "仅运行令牌可查询运行能力")
		return
	}
	var bindings json.RawMessage
	err := h.DB.QueryRow(r.Context(), `SELECT coalesce(jsonb_agg(
			jsonb_build_object('id',server_id,'name',server_name) ORDER BY server_name,server_id),'[]')
		FROM team_mcp_run_bindings($1,$2,$3)`,
		r.Header.Get("X-Task-ID"), r.Header.Get("X-Workspace-ID"), r.Header.Get("X-Agent-ID")).Scan(&bindings)
	if err != nil {
		roomError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	writeJSON(w, http.StatusOK, bindings)
}

func (h *Handler) TeamMcpAccess(w http.ResponseWriter, r *http.Request) {
	member, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	if !h.requireWorkspaceMcpWriter(w, r, uuidToString(member.WorkspaceID)) {
		return
	}
	server, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "MCP")
	if !ok {
		return
	}
	ctx := r.Context()
	const policyColumns = `jsonb_build_object('scope',access_scope,
		'allowedUsers',allowed_users,'allowProjectLeads',allow_project_leads,'teamEnabled',team_enabled,
		'approvalUsers',approval_users)`
	var policy json.RawMessage
	var err error
	if r.Method == http.MethodGet {
		err = h.DB.QueryRow(ctx, `SELECT `+policyColumns+` FROM workspace_mcp_server
			WHERE id=$1 AND workspace_id=$2`, server, member.WorkspaceID).Scan(&policy)
	} else {
		var change teamMcpAccessPolicy
		if !decodePlan(w, r, &change) {
			return
		}
		if len(change.AllowedUsers) > 500 || (change.Scope != "all" && change.Scope != "admins" && change.Scope != "restricted") ||
			(change.Scope != "restricted" && (len(change.AllowedUsers) > 0 || change.AllowProjectLeads)) {
			writeError(w, http.StatusUnprocessableEntity, "可调用范围或成员名单无效")
			return
		}
		users := make([]pgtype.UUID, 0, len(change.AllowedUsers))
		for _, raw := range change.AllowedUsers {
			user, ok := parseUUIDOrBadRequest(w, raw, "member")
			if !ok {
				return
			}
			users = append(users, user)
		}
		var approvers []pgtype.UUID
		if len(change.ApprovalUsers) > 0 {
			var accounts []string
			if err := json.Unmarshal(change.ApprovalUsers, &accounts); err != nil || len(accounts) > 500 || (accounts != nil && len(accounts) == 0) {
				writeError(w, http.StatusUnprocessableEntity, "请指定至少一位审批人或使用默认审批人")
				return
			}
			for _, raw := range accounts {
				user, ok := parseUUIDOrBadRequest(w, raw, "approver")
				if !ok {
					return
				}
				approvers = append(approvers, user)
			}
		}
		err = h.DB.QueryRow(ctx, `WITH authorized AS (
				SELECT id FROM member WHERE id=$6 AND workspace_id=$2 AND role IN ('owner','admin') FOR SHARE
			), allowed AS (
				SELECT DISTINCT input.user_id FROM unnest($4::uuid[]) input(user_id)
			), invalid AS (
				(SELECT user_id FROM allowed UNION SELECT unnest($8::uuid[])) EXCEPT
				SELECT user_id FROM member WHERE workspace_id=$2 AND role<>'guest'
			)
			UPDATE workspace_mcp_server SET access_scope=$3,
				allowed_users=ARRAY(SELECT user_id FROM allowed ORDER BY user_id), allow_project_leads=$5,
				team_enabled=coalesce($7,team_enabled),
				approval_users=CASE WHEN NOT $9 THEN approval_users WHEN $8 IS NULL THEN NULL
					ELSE ARRAY(SELECT DISTINCT user_id FROM unnest($8::uuid[]) AS users(user_id) ORDER BY user_id) END,
				updated_at=now()
			WHERE id=$1 AND workspace_id=$2 AND EXISTS(SELECT 1 FROM authorized) AND NOT EXISTS(SELECT 1 FROM invalid)
			RETURNING `+policyColumns, server, member.WorkspaceID, change.Scope, users, change.AllowProjectLeads, member.ID, change.TeamEnabled, approvers, len(change.ApprovalUsers) > 0).Scan(&policy)
	}
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "MCP 实例或团队成员不可用")
		return
	}
	if err != nil {
		roomError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	writeJSON(w, http.StatusOK, policy)
}

type teamMcpLibraryAvailability struct {
	TeamEnabled bool   `json:"team_enabled"`
	State       string `json:"state"`
}

func (h *Handler) teamMcpLibraryAccess(r *http.Request, member db.Member) (map[pgtype.UUID]teamMcpLibraryAvailability, error) {
	rows, err := h.DB.Query(r.Context(), `SELECT s.id, s.team_enabled,
		team_mcp_user_allowed(s.id,s.workspace_id,$2,NULL),
		s.allow_project_leads AND $3 <> 'guest'
		FROM workspace_mcp_server s JOIN workspace w ON w.id=s.workspace_id
		WHERE s.workspace_id=$1 AND w.kind='team'`, member.WorkspaceID, member.UserID, member.Role)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := map[pgtype.UUID]teamMcpLibraryAvailability{}
	for rows.Next() {
		var id pgtype.UUID
		var enabled, allowed, projectScoped bool
		if err := rows.Scan(&id, &enabled, &allowed, &projectScoped); err != nil {
			return nil, err
		}
		state := "restricted"
		switch {
		case !enabled:
			state = "disabled"
		case allowed:
			state = "allowed"
		case projectScoped:
			state = "project"
		}
		result[id] = teamMcpLibraryAvailability{TeamEnabled: enabled, State: state}
	}
	return result, rows.Err()
}

func teamMcpHasGatewayRules(raw json.RawMessage) bool {
	var config teamMcpGatewayConfig
	if mcpTransportOf(raw) != "http" || json.Unmarshal(raw, &config) != nil {
		return false
	}
	if _, valid := config.gatewayHeaders(); !valid {
		return false
	}
	for _, name := range config.ReadOnlyTools {
		if strings.TrimSpace(name) != "" {
			return true
		}
	}
	for name, tool := range config.WriteTools {
		if strings.TrimSpace(name) != "" && tool.valid() {
			return true
		}
	}
	return false
}

// Validate configuration at bind time. At execution, the gateway independently
// rechecks the actual caller, project and outbound approval policy.
func (h *Handler) validateToolBindings(w http.ResponseWriter, r *http.Request, member db.Member, ids []pgtype.UUID) bool {
	access, err := h.teamMcpLibraryAccess(r, member)
	if err != nil {
		roomError(w, err)
		return false
	}
	for _, id := range ids {
		item, found := access[id]
		if !found {
			writeError(w, 422, "所选工具不属于当前团队")
			return false
		}
		if item.State != "allowed" && item.State != "project" {
			writeError(w, 403, "团队工具已停用或不在可用范围")
			return false
		}
	}
	return true
}

func (h *Handler) allowToolEnable(w http.ResponseWriter, r *http.Request, a db.Agent, id pgtype.UUID) bool {
	space, err := h.Queries.GetWorkspace(r.Context(), a.WorkspaceID)
	if err != nil {
		roomError(w, err)
		return false
	}
	if space.Kind != "team" {
		return true
	}
	member, ok := h.workspaceMember(w, r, uuidToString(a.WorkspaceID))
	if !ok {
		return false
	}
	if !h.validateToolBindings(w, r, member, []pgtype.UUID{id}) {
		return false
	}
	server, err := h.Queries.GetWorkspaceMcpServer(r.Context(), db.GetWorkspaceMcpServerParams{ID: id, WorkspaceID: a.WorkspaceID})
	if err != nil || !teamMcpHasGatewayRules(server.Config) {
		writeError(w, 422, "该工具尚未配置网关规则")
		return false
	}
	var n int
	if err := h.DB.QueryRow(r.Context(), `SELECT count(*) FROM agent_mcp_server WHERE agent_id=$1 AND enabled AND server_id<>$2`, a.ID, id).Scan(&n); err != nil {
		roomError(w, err)
		return false
	}
	if n >= 16 {
		writeError(w, 422, "最多启用 16 个团队工具")
		return false
	}
	return true
}
