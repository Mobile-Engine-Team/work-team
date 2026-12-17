package handler

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/mobilework"
	"github.com/multica-ai/multica/server/pkg/llm"
	"github.com/multica-ai/multica/server/pkg/remotemcp"
)

// The agent stores a workspace catalog reference, never a provider credential
// or a display name (two providers may offer the same upstream model ID).
const teamModelPrefix = "team-model:"

// validateTeamModel allows ANY runtime (hosted, remote, or local) to bind a
// real, enabled workspace catalog model backed by an encrypted provider key.
func (h *Handler) validateTeamModel(w http.ResponseWriter, r *http.Request, ws pgtype.UUID, hosted bool, ref string) bool {
	if ref == "" {
		return true
	}
	if !strings.HasPrefix(ref, teamModelPrefix) {
		if hosted {
			writeError(w, 422, "请选择当前团队已配置密钥且已启用的能力库模型")
			return false
		}
		return true
	}
	var available bool
	if h.VCSSecretBox != nil {
		err := h.DB.QueryRow(r.Context(), `SELECT EXISTS(SELECT 1 FROM workspace_model m JOIN workspace_model_provider p ON p.id=m.provider_id AND p.workspace_id=m.workspace_id WHERE m.workspace_id=$1 AND m.id::text=$2 AND m.enabled AND p.api_key_encrypted<>'' AND p.api_key_encrypted NOT LIKE 'plain:%' AND p.base_url LIKE 'https://%')`, ws, strings.TrimPrefix(ref, teamModelPrefix)).Scan(&available)
		if err != nil {
			writeError(w, 503, "无法校验团队模型")
			return false
		}
	}
	if !available {
		writeError(w, 422, "请选择当前团队已配置密钥且已启用的能力库模型")
	}
	return available
}

func (h *Handler) hostedModelClient(ctx context.Context, run hostedMcpRun) (*llm.Client, error) {
	var ref, model, base, sealed string
	err := h.DB.QueryRow(ctx, `SELECT coalesce(a.model,''),coalesce(m.model_id,''),coalesce(p.base_url,''),coalesce(p.api_key_encrypted,'')
 FROM agent a
 LEFT JOIN workspace_model m ON a.model='team-model:'||m.id::text AND m.workspace_id=a.workspace_id AND m.enabled
 LEFT JOIN workspace_model_provider p ON p.id=m.provider_id AND p.workspace_id=m.workspace_id
 WHERE a.id=$1 AND a.workspace_id=$2 AND a.archived_at IS NULL`, run.agent, run.workspace).Scan(&ref, &model, &base, &sealed)
	if err != nil {
		return nil, errors.New("无法读取智能体模型配置")
	}
	if ref == "" || !strings.HasPrefix(ref, teamModelPrefix) {
		return nil, nil
	}
	return h.providerClient(ctx, model, base, sealed)
}

// resolveWorkspaceDefaultModelClient returns the first enabled & encrypted
// workspace catalog model client so orchestrator features (e.g. smart context
// summarization) reuse real team models without hardcoded env-only bindings.
func (h *Handler) resolveWorkspaceDefaultModelClient(ctx context.Context, ws pgtype.UUID) (*llm.Client, error) {
	if h.VCSSecretBox == nil {
		return nil, nil
	}
	var model, base, sealed string
	err := h.DB.QueryRow(ctx, `SELECT m.model_id,p.base_url,p.api_key_encrypted
 FROM workspace_model m
 JOIN workspace_model_provider p ON p.id=m.provider_id AND p.workspace_id=m.workspace_id
 WHERE m.workspace_id=$1 AND m.enabled AND p.api_key_encrypted<>'' AND p.api_key_encrypted NOT LIKE 'plain:%' AND p.base_url LIKE 'https://%'
 ORDER BY m.created_at ASC LIMIT 1`, ws).Scan(&model, &base, &sealed)
	if err != nil {
		return nil, nil
	}
	return h.providerClient(ctx, model, base, sealed)
}

// RunTeamModelChat lets any authenticated runner (local or cloud) invoke the
// agent's bound workspace catalog model via short-lived task_token while
// keeping provider API keys strictly in the cloud security boundary.
func (h *Handler) RunTeamModelChat(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("X-Actor-Source") != "task_token" {
		writeError(w, http.StatusForbidden, "仅运行令牌可调用云端托管模型")
		return
	}
	wsID, ok := parseUUIDOrBadRequest(w, r.Header.Get("X-Workspace-ID"), "workspace")
	if !ok {
		return
	}
	agentID, ok := parseUUIDOrBadRequest(w, r.Header.Get("X-Agent-ID"), "agent")
	if !ok {
		return
	}
	var req struct {
		System string `json:"system"`
		Input  string `json:"input"`
		Prompt string `json:"prompt"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "模型请求体无效")
		return
	}
	client, err := h.hostedModelClient(r.Context(), hostedMcpRun{workspace: uuidToString(wsID), agent: uuidToString(agentID)})
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	if client == nil {
		writeError(w, http.StatusNotFound, "当前智能体未绑定团队能力库模型")
		return
	}
	reply, err := client.GenerateText(r.Context(), req.System, req.Input, req.Prompt)
	if err != nil {
		writeError(w, http.StatusBadGateway, "团队能力库模型调用失败："+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"content": reply})
}

func (h *Handler) providerClient(ctx context.Context, model, base, sealed string) (*llm.Client, error) {
	if model == "" || sealed == "" {
		return nil, errors.New("团队模型已停用、删除或缺少密钥，请重新配置")
	}
	endpoint, err := remotemcp.ValidatePublicHTTPSEndpoint(ctx, base, nil, nil)
	if err != nil || endpoint.Scheme != "https" {
		return nil, errors.New("模型供应商地址不可用，请检查公网 HTTPS 接口")
	}
	if h.VCSSecretBox == nil || strings.HasPrefix(sealed, "plain:") {
		return nil, errors.New("请先启用云端密钥托管并重新保存供应商密钥")
	}
	key, err := h.openVCSSecret(sealed)
	if err != nil || strings.TrimSpace(key) == "" {
		return nil, errors.New("供应商密钥不可用，请重新配置")
	}
	client := remotemcp.NewSecureHTTPClient(endpoint)
	client.Timeout = mobilework.PacketTTL()
	return llm.New(llm.Config{BaseURL: strings.TrimRight(base, "/") + "/", APIKey: key, DefaultModel: model, HTTPClient: client}), nil
}

// This check sends a fixed prompt, never an agent's instructions or workspace data.
func (h *Handler) CheckCatalogModel(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	if !roleAllowed(m.Role, "owner", "admin") {
		writeError(w, 403, "仅管理员可测试模型")
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "model")
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	var model, base, sealed string
	err := h.DB.QueryRow(ctx, `SELECT m.model_id,p.base_url,p.api_key_encrypted FROM workspace_model m
 JOIN workspace_model_provider p ON p.workspace_id=m.workspace_id AND p.id=m.provider_id
 WHERE m.id=$1 AND m.workspace_id=$2 AND m.enabled`, id, m.WorkspaceID).Scan(&model, &base, &sealed)
	if err != nil {
		writeError(w, 422, "模型不存在或已停用")
		return
	}
	client, err := h.providerClient(ctx, model, base, sealed)
	if err != nil {
		writeError(w, 422, err.Error())
		return
	}
	reply, err := client.GenerateText(ctx, "", "", "Reply only with OK.")
	if err != nil || strings.TrimSpace(reply) == "" {
		writeError(w, 502, "模型无响应，请检查兼容接口、密钥和模型 ID")
		return
	}
	writeJSON(w, 200, map[string]string{"status": "ok"})
}
