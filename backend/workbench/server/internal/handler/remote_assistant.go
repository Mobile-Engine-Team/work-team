package handler

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/remoteassistant"
	"github.com/multica-ai/multica/server/internal/service"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/dbid"
)

type remoteAssistantConfig struct {
	Name               string   `json:"name"`
	Description        string   `json:"description"`
	AccessScope        string   `json:"access_scope"`
	MemberIDs          []string `json:"member_ids,omitempty"`
	MaxConcurrentTasks int      `json:"max_concurrent_tasks"`
	Enabled            *bool    `json:"enabled,omitempty"`
}

type remoteAssistantRow struct {
	ID           string                       `json:"id"`
	Name         string                       `json:"name"`
	Description  string                       `json:"description,omitempty"`
	Status       string                       `json:"status"`
	Capabilities remoteassistant.Capabilities `json:"capabilities"`
	Config       *remoteAssistantConfig       `json:"config,omitempty"`
}

func remoteAssistantToken() (string, error) {
	var entropy [32]byte
	if _, err := rand.Read(entropy[:]); err != nil {
		return "", err
	}
	return remoteassistant.TokenPrefix + hex.EncodeToString(entropy[:]), nil
}

const remoteAssistantFields = `n.id::text,n.name,n.description,
	CASE WHEN NOT n.enabled THEN 'disabled'
	     WHEN n.last_heartbeat_at IS NULL THEN 'pending'
	     WHEN n.last_heartbeat_at > now()-make_interval(secs => $2) THEN 'online'
	     ELSE 'offline' END,
	n.capabilities,n.access_scope,n.enabled,n.max_concurrent_tasks,
	ARRAY(SELECT a.user_id::text FROM remote_assistant_member a WHERE a.node_id=n.id ORDER BY a.user_id)`

func scanRemoteAssistant(scanner interface{ Scan(...any) error }, admin bool) (remoteAssistantRow, error) {
	var row remoteAssistantRow
	var cfg remoteAssistantConfig
	var enabled bool
	var raw []byte
	err := scanner.Scan(&row.ID, &row.Name, &row.Description, &row.Status, &raw, &cfg.AccessScope, &enabled, &cfg.MaxConcurrentTasks, &cfg.MemberIDs)
	if err != nil {
		return row, err
	}
	if err = json.Unmarshal(raw, &row.Capabilities); err != nil {
		return row, err
	}
	if admin {
		cfg.Name, cfg.Description, cfg.Enabled = row.Name, row.Description, &enabled
		row.Config = &cfg
	}
	return row, nil
}

// The workspace membership and actor are checked independently of the node token.
func (h *Handler) remoteAssistantMember(w http.ResponseWriter, r *http.Request, requireAdmin bool) (db.Member, bool) {
	ws := chi.URLParam(r, "id")
	member, ok := h.workspaceMember(w, r, ws)
	if !ok {
		return member, false
	}
	actor, _ := h.resolveActor(r, requestUserID(r), ws)
	if actor != "member" || member.Role == "guest" || (requireAdmin && !roleAllowed(member.Role, "owner", "admin")) {
		writeError(w, http.StatusForbidden, "无权访问远程助手配置")
		return member, false
	}
	return member, true
}

func (h *Handler) ListRemoteAssistants(w http.ResponseWriter, r *http.Request) {
	m, ok := h.remoteAssistantMember(w, r, false)
	if !ok {
		return
	}
	admin := roleAllowed(m.Role, "owner", "admin")
	rows, err := h.DB.Query(r.Context(), `SELECT `+remoteAssistantFields+` FROM remote_assistant_node n
		WHERE n.workspace_id=$1 AND ($3 OR (n.enabled AND n.last_heartbeat_at>now()-make_interval(secs => $2)
		AND remote_assistant_user_allowed(n.id,$4))) ORDER BY n.name,n.id`, m.WorkspaceID, remoteassistant.LeaseSeconds, admin, m.UserID)
	if err != nil {
		writeError(w, 500, "无法读取远程助手")
		return
	}
	defer rows.Close()
	out := make([]remoteAssistantRow, 0)
	for rows.Next() {
		row, err := scanRemoteAssistant(rows, admin)
		if err != nil {
			writeError(w, 500, "无法读取远程助手")
			return
		}
		out = append(out, row)
	}
	if rows.Err() != nil {
		writeError(w, 500, "无法读取远程助手")
		return
	}
	writeJSON(w, 200, out)
}

func decodeRemoteAssistant(w http.ResponseWriter, r *http.Request, cfg *remoteAssistantConfig) bool {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<10))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(cfg); err != nil {
		writeError(w, 400, "远程助手配置格式无效")
		return false
	}
	cfg.Name, cfg.Description = strings.TrimSpace(cfg.Name), strings.TrimSpace(cfg.Description)
	if cfg.Name == "" || len([]rune(cfg.Name)) > 100 || len([]rune(cfg.Description)) > 1000 ||
		cfg.MaxConcurrentTasks < 1 || cfg.MaxConcurrentTasks > 50 ||
		(cfg.AccessScope != "workspace" && cfg.AccessScope != "members") ||
		(cfg.AccessScope == "members" && (len(cfg.MemberIDs) == 0 || len(cfg.MemberIDs) > 200)) ||
		(cfg.AccessScope == "workspace" && len(cfg.MemberIDs) != 0) {
		writeError(w, 422, "请输入有效名称、并发上限和成员授权")
		return false
	}
	return true
}

var errRemoteAssistantGrant = errors.New("授权成员必须是当前团队的有效成员")

func saveRemoteAssistantGrants(ctx context.Context, tx pgx.Tx, ws, id pgtype.UUID, ids []string) error {
	if _, err := tx.Exec(ctx, `DELETE FROM remote_assistant_member WHERE node_id=$1`, id); err != nil {
		return err
	}
	for _, value := range ids {
		user := parseUUID(value)
		if !user.Valid {
			return errRemoteAssistantGrant
		}
		var member pgtype.UUID
		err := tx.QueryRow(ctx, `SELECT user_id FROM member WHERE workspace_id=$1 AND user_id=$2 AND role<>'guest' FOR KEY SHARE`, ws, user).Scan(&member)
		if errors.Is(err, pgx.ErrNoRows) {
			return errRemoteAssistantGrant
		}
		if err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, `INSERT INTO remote_assistant_member(workspace_id,node_id,user_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`, ws, id, user); err != nil {
			return err
		}
	}
	return nil
}

func writeRemoteAssistantSaveError(w http.ResponseWriter, err error) {
	if errors.Is(err, errRemoteAssistantGrant) {
		writeError(w, 422, err.Error())
		return
	}
	writeError(w, 500, "无法保存远程助手配置")
}

func (h *Handler) CreateRemoteAssistant(w http.ResponseWriter, r *http.Request) {
	m, ok := h.remoteAssistantMember(w, r, true)
	if !ok {
		return
	}
	var cfg remoteAssistantConfig
	if !decodeRemoteAssistant(w, r, &cfg) {
		return
	}
	token, err := remoteAssistantToken()
	if err != nil {
		writeRemoteAssistantSaveError(w, err)
		return
	}
	id := dbid.NewV7()
	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeRemoteAssistantSaveError(w, err)
		return
	}
	defer tx.Rollback(ctx)
	enabled := cfg.Enabled == nil || *cfg.Enabled
	_, err = tx.Exec(ctx, `INSERT INTO agent_runtime(id,workspace_id,daemon_id,name,runtime_mode,provider,visibility)
		VALUES($1,$2,$3,$4,'cloud',$5,'private')`, id, m.WorkspaceID, uuidToString(id), cfg.Name, remoteassistant.Provider)
	if err == nil {
		_, err = tx.Exec(ctx, `INSERT INTO remote_assistant_node(id,workspace_id,name,description,created_by,token_hash,access_scope,max_concurrent_tasks,enabled)
		VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, id, m.WorkspaceID, cfg.Name, cfg.Description, m.UserID, auth.HashToken(token), cfg.AccessScope, cfg.MaxConcurrentTasks, enabled)
	}
	if err == nil {
		err = saveRemoteAssistantGrants(ctx, tx, m.WorkspaceID, id, cfg.MemberIDs)
	}
	if err == nil {
		err = tx.Commit(ctx)
	}
	if err != nil {
		writeRemoteAssistantSaveError(w, err)
		return
	}
	writeRemoteAssistantCredential(w, http.StatusCreated, m.WorkspaceID, id, cfg.Name, cfg.MaxConcurrentTasks, token)
}

func writeRemoteAssistantCredential(w http.ResponseWriter, status int, ws, id pgtype.UUID, name string, limit int, token string) {
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, status, map[string]any{"id": uuidToString(id), "enrollment_token": token,
		"workspace_id": uuidToString(ws), "instance_name": name, "max_concurrency": limit})
}

func (h *Handler) UpdateRemoteAssistant(w http.ResponseWriter, r *http.Request) {
	m, ok := h.remoteAssistantMember(w, r, true)
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "node"), "node")
	if !ok {
		return
	}
	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeRemoteAssistantSaveError(w, err)
		return
	}
	defer tx.Rollback(ctx)
	current, err := scanRemoteAssistant(tx.QueryRow(ctx, `SELECT `+remoteAssistantFields+` FROM remote_assistant_node n
		WHERE n.workspace_id=$1 AND n.id=$3 FOR UPDATE`, m.WorkspaceID, remoteassistant.LeaseSeconds, id), true)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 404, "远程助手不存在")
		return
	}
	if err != nil {
		writeRemoteAssistantSaveError(w, err)
		return
	}
	switch r.Method {
	case http.MethodDelete:
		removed, err := service.TeardownRuntime(ctx, h.Queries.WithTx(tx), id, service.RuntimeTeardownOptions{CancelNonTerminalTasks: true})
		if err == nil {
			_, err = tx.Exec(ctx, `DELETE FROM agent_runtime WHERE id=$1 AND workspace_id=$2`, id, m.WorkspaceID)
		}
		if err == nil {
			err = tx.Commit(ctx)
		}
		if err != nil {
			writeRemoteAssistantSaveError(w, err)
			return
		}
		h.PublishRuntimeTeardown(ctx, removed, uuidToString(m.WorkspaceID), "member", uuidToString(m.UserID), "deleted", true)
		writeJSON(w, 200, map[string]string{"status": "ok"})
	case http.MethodPost:
		token, err := remoteAssistantToken()
		if err == nil {
			_, err = tx.Exec(ctx, `UPDATE remote_assistant_node SET token_hash=$2,active_instance=NULL,last_heartbeat_at=NULL WHERE id=$1`, id, auth.HashToken(token))
		}
		if err == nil {
			err = remoteAssistantOffline(ctx, tx, id)
		}
		if err == nil {
			err = tx.Commit(ctx)
		}
		if err != nil {
			writeRemoteAssistantSaveError(w, err)
			return
		}
		writeRemoteAssistantCredential(w, 200, m.WorkspaceID, id, current.Name, current.Config.MaxConcurrentTasks, token)
	case http.MethodPatch:
		cfg := *current.Config
		if !decodeRemoteAssistant(w, r, &cfg) {
			return
		}
		enabled := cfg.Enabled != nil && *cfg.Enabled
		_, err = tx.Exec(ctx, `UPDATE remote_assistant_node SET name=$2,description=$3,access_scope=$4,max_concurrent_tasks=$5,enabled=$6,
			active_instance=CASE WHEN $6 THEN active_instance END,
			last_heartbeat_at=CASE WHEN $6 THEN last_heartbeat_at END
			WHERE id=$1`, id, cfg.Name, cfg.Description, cfg.AccessScope, cfg.MaxConcurrentTasks, enabled)
		if err == nil {
			_, err = tx.Exec(ctx, `UPDATE agent_runtime SET name=$2,updated_at=now() WHERE id=$1`, id, cfg.Name)
		}
		if err == nil {
			err = saveRemoteAssistantGrants(ctx, tx, m.WorkspaceID, id, cfg.MemberIDs)
		}
		if err == nil && !enabled {
			err = remoteAssistantOffline(ctx, tx, id)
		}
		if err == nil {
			err = tx.Commit(ctx)
		}
		if err != nil {
			writeRemoteAssistantSaveError(w, err)
			return
		}
		writeJSON(w, 200, map[string]string{"status": "ok"})
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

func remoteAssistantOffline(ctx context.Context, tx pgx.Tx, id pgtype.UUID) error {
	q := db.New(tx)
	if _, err := q.CancelAgentTasksByRuntimeOrAgent(ctx, db.CancelAgentTasksByRuntimeOrAgentParams{RuntimeIds: []pgtype.UUID{id}, AgentIds: []pgtype.UUID{}}); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `UPDATE agent_runtime SET status='offline',last_seen_at=NULL,updated_at=now() WHERE id=$1`, id)
	return err
}

// Non-remote runtimes retain the existing runtime, invocation, and view checks.
func (h *Handler) remoteRuntimeAllows(ctx context.Context, runtimeID, ws, user pgtype.UUID) bool {
	if !runtimeID.Valid {
		return true
	}
	var allowed bool
	err := h.DB.QueryRow(ctx, `SELECT NOT EXISTS (SELECT 1 FROM remote_assistant_node WHERE id=$1)
		OR EXISTS (SELECT 1 FROM remote_assistant_node WHERE id=$1 AND workspace_id=$2 AND remote_assistant_user_allowed(id,$3))`, runtimeID, ws, user).Scan(&allowed)
	return err == nil && allowed
}

func (h *Handler) remoteRuntimeAllowsBinding(ctx context.Context, rt db.AgentRuntime, member db.Member) bool {
	if rt.Provider != remoteassistant.Provider {
		return false
	}
	var allowed bool
	err := h.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM remote_assistant_node n WHERE n.id=$1 AND n.workspace_id=$2 AND n.enabled
		AND n.last_heartbeat_at>now()-make_interval(secs => $4)
		AND ($5 OR remote_assistant_user_allowed(n.id,$3)))`, rt.ID, member.WorkspaceID, member.UserID,
		remoteassistant.LeaseSeconds, roleAllowed(member.Role, "owner", "admin")).Scan(&allowed)
	return err == nil && allowed
}

func remoteAssistantRunAllowed(a db.Agent, t db.AgentTaskQueue, ws, id pgtype.UUID) error {
	if a.WorkspaceID != ws || a.RuntimeID != id || t.RuntimeID != id || a.ArchivedAt.Valid {
		return fmt.Errorf("智能体的远程执行节点已变更")
	}
	return nil
}
