package handler

import (
	"context"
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

func (h *Handler) validateTeamModel(w http.ResponseWriter, r *http.Request, ws pgtype.UUID, hosted bool, ref string) bool {
	if ref == "" || (!hosted && !strings.HasPrefix(ref, teamModelPrefix)) {
		return true
	}
	var available bool
	if hosted && strings.HasPrefix(ref, teamModelPrefix) && h.VCSSecretBox != nil {
		err := h.DB.QueryRow(r.Context(), `SELECT EXISTS(SELECT 1 FROM workspace_model m JOIN workspace_model_provider p ON p.id=m.provider_id AND p.workspace_id=m.workspace_id WHERE m.workspace_id=$1 AND m.id::text=$2 AND m.enabled AND p.api_key_encrypted<>'' AND p.api_key_encrypted NOT LIKE 'plain:%' AND p.base_url LIKE 'https://%')`, ws, strings.TrimPrefix(ref, teamModelPrefix)).Scan(&available)
		if err != nil {
			writeError(w, 503, "无法校验团队模型")
			return false
		}
	}
	if !available {
		writeError(w, 422, "请选择当前团队已配置密钥且已启用的云端模型")
	}
	return available
}

func (h *Handler) hostedModelClient(ctx context.Context, run hostedMcpRun) (*llm.Client, error) {
	var ref, model, base, sealed string
	err := h.DB.QueryRow(ctx, `SELECT coalesce(a.model,''),coalesce(m.model_id,''),coalesce(p.base_url,''),coalesce(p.api_key_encrypted,'')
 FROM agent a JOIN team_platform_runtime rt ON rt.id=a.runtime_id AND rt.workspace_id=a.workspace_id
 LEFT JOIN workspace_model m ON a.model='team-model:'||m.id::text AND m.workspace_id=a.workspace_id AND m.enabled
 LEFT JOIN workspace_model_provider p ON p.id=m.provider_id AND p.workspace_id=m.workspace_id
 WHERE a.id=$1 AND a.workspace_id=$2 AND a.archived_at IS NULL`, run.agent, run.workspace).Scan(&ref, &model, &base, &sealed)
	if err != nil {
		return nil, errors.New("无法读取智能体模型配置")
	}
	if ref == "" {
		return nil, nil
	}
	return h.providerClient(ctx, model, base, sealed)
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
