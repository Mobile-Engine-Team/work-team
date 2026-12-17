package handler

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"sync"

	"github.com/go-chi/chi/v5"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/remoteassistant"
	"github.com/multica-ai/multica/server/internal/security"
	"github.com/multica-ai/multica/server/pkg/dbid"
)

var (
	defaultPairingStoreOnce sync.Once
	defaultPairingStore     *security.PairingStore
)

func runnerPairingStore() *security.PairingStore {
	defaultPairingStoreOnce.Do(func() {
		defaultPairingStore = security.NewPairingStore()
	})
	return defaultPairingStore
}

// RunnerPairingInit lets a freshly launched workteam-runner register a
// short-lived pairing session and print a pairing code/address for the user.
func (h *Handler) RunnerPairingInit(w http.ResponseWriter, r *http.Request) {
	var req struct {
		InstanceName   string                       `json:"instance_name"`
		MaxConcurrency int                          `json:"max_concurrency"`
		Capabilities   security.PairingCapabilities `json:"capabilities"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<10)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "配对请求格式无效")
		return
	}
	name := strings.TrimSpace(req.InstanceName)
	if name == "" {
		name = strings.TrimSpace(req.Capabilities.Hostname)
	}
	if name == "" {
		name = "workteam-runner"
	}
	if len([]rune(name)) > 100 {
		name = string([]rune(name)[:100])
	}
	if req.Capabilities.Harness == "" {
		req.Capabilities.Harness = "unified"
	}
	sess, err := runnerPairingStore().Init(name, req.MaxConcurrency, req.Capabilities)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "无法创建配对会话")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusCreated, map[string]any{
		"pair_id":      sess.PairID,
		"pair_code":    sess.PairCode,
		"pair_secret":  sess.PairSecret,
		"pair_address": "workteam://pair?code=" + sess.PairCode,
		"expires_at":   sess.ExpiresAt,
	})
}

// RunnerPairingPoll lets the waiting workteam-runner receive its scoped node
// credentials exactly once after a user claims the pairing code in the UI.
func (h *Handler) RunnerPairingPoll(w http.ResponseWriter, r *http.Request) {
	pairID := strings.TrimSpace(chi.URLParam(r, "pairId"))
	var req struct {
		PairSecret string `json:"pair_secret"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "轮询参数无效")
		return
	}
	creds, claimed, err := runnerPairingStore().Poll(pairID, req.PairSecret)
	if errors.Is(err, security.ErrPairingNotFound) {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	if errors.Is(err, security.ErrPairingSecret) {
		writeError(w, http.StatusForbidden, err.Error())
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "无法查询配对状态")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	if !claimed {
		writeJSON(w, http.StatusOK, map[string]any{"status": "pending"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"status":      "claimed",
		"credentials": creds,
	})
}

// ClaimRunnerPairing claims a waiting workteam-runner from the workspace UI
// (including the Create Agent dialog) with either:
//   - scope="workspace": shared 24h team runtime (admin/owner only)
//   - scope="member": personal member-bound runtime (any non-guest member)
func (h *Handler) ClaimRunnerPairing(w http.ResponseWriter, r *http.Request) {
	member, ok := h.remoteAssistantMember(w, r, false)
	if !ok {
		return
	}
	var req struct {
		PairingInput string `json:"pairing_input"`
		Scope        string `json:"scope"`
		Name         string `json:"name"`
		Description  string `json:"description"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "认领参数无效")
		return
	}
	scope := strings.TrimSpace(req.Scope)
	if scope == "" {
		scope = security.ScopeMember
	}
	if scope != security.ScopeWorkspace && scope != security.ScopeMember {
		writeError(w, http.StatusUnprocessableEntity, "作用域必须是 workspace（团队共享）或 member（个人专属）")
		return
	}
	if scope == security.ScopeWorkspace && !roleAllowed(member.Role, "owner", "admin") {
		writeError(w, http.StatusForbidden, "仅团队管理员可认领团队共享运行时")
		return
	}

	sess, err := runnerPairingStore().ReserveClaim(req.PairingInput)
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}

	defer runnerPairingStore().ReleaseClaim(sess.PairID)
	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = sess.InstanceName
	}
	if len([]rune(name)) > 100 {
		name = string([]rune(name)[:100])
	}
	desc := strings.TrimSpace(req.Description)
	if len([]rune(desc)) > 1000 {
		desc = string([]rune(desc)[:1000])
	}

	token, err := remoteAssistantToken()
	if err != nil {
		writeRemoteAssistantSaveError(w, err)
		return
	}
	id := dbid.NewV7()
	accessScope := "workspace"
	var grantMembers []string
	if scope == security.ScopeMember {
		accessScope = "members"
		grantMembers = []string{uuidToString(member.UserID)}
	}
	capsJSON, _ := json.Marshal(remoteassistant.Capabilities{
		Harness: sess.Capabilities.Harness,
		Model:   sess.Capabilities.Model,
	})

	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeRemoteAssistantSaveError(w, err)
		return
	}
	defer tx.Rollback(ctx)

	_, err = tx.Exec(ctx, `INSERT INTO agent_runtime(id,workspace_id,daemon_id,name,runtime_mode,provider,visibility)
		VALUES($1,$2,$3,$4,'cloud',$5,'private')`, id, member.WorkspaceID, uuidToString(id), name, remoteassistant.Provider)
	if err == nil {
		_, err = tx.Exec(ctx, `INSERT INTO remote_assistant_node(id,workspace_id,name,description,created_by,token_hash,access_scope,max_concurrent_tasks,enabled,capabilities)
			VALUES($1,$2,$3,$4,$5,$6,$7,$8,true,$9)`,
			id, member.WorkspaceID, name, desc, member.UserID, auth.HashToken(token), accessScope, sess.MaxConc, capsJSON)
	}
	if err == nil && len(grantMembers) > 0 {
		err = saveRemoteAssistantGrants(ctx, tx, member.WorkspaceID, id, grantMembers)
	}
	if err == nil {
		err = tx.Commit(ctx)
	}
	if err != nil {
		writeRemoteAssistantSaveError(w, err)
		return
	}

	creds := security.ClaimedCredentials{
		WorkspaceID:     uuidToString(member.WorkspaceID),
		NodeID:          uuidToString(id),
		EnrollmentToken: token,
		Scope:           scope,
		InstanceName:    name,
		MaxConcurrency:  sess.MaxConc,
	}
	if err := runnerPairingStore().CompleteClaim(sess.PairID, creds); err != nil {
		writeError(w, http.StatusConflict, err.Error())
		return
	}

	writeJSON(w, http.StatusCreated, map[string]any{
		"id":           uuidToString(id),
		"name":         name,
		"description":  desc,
		"status":       "pending",
		"scope":        scope,
		"capabilities": sess.Capabilities,
	})
}
