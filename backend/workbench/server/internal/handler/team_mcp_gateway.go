package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/pkg/remotemcp"
	"golang.org/x/net/http/httpguts"
)

type teamMcpGatewayConfig struct {
	URL           string                      `json:"url"`
	Headers       map[string]string           `json:"headers"`
	ReadOnlyTools []string                    `json:"readOnlyTools"`
	WriteTools    map[string]teamMcpWriteTool `json:"writeTools"`
}

type teamMcpToolInput struct {
	Name         string          `json:"name"`
	SchemaDigest string          `json:"schema_digest"`
	Arguments    json.RawMessage `json:"arguments"`
}

func (config teamMcpGatewayConfig) gatewayHeaders() (http.Header, bool) {
	endpoint, err := url.Parse(config.URL)
	if err != nil || endpoint.Scheme != "https" || endpoint.Hostname() == "" ||
		endpoint.User != nil || endpoint.RawQuery != "" || endpoint.Fragment != "" {
		return nil, false
	}
	headers := make(http.Header, len(config.Headers))
	for name, value := range config.Headers {
		if !httpguts.ValidHeaderFieldName(name) || !httpguts.ValidHeaderFieldValue(value) {
			return nil, false
		}
		switch strings.ToLower(name) {
		case "host", "content-length", "content-type", "accept", "connection", "cookie",
			"transfer-encoding", "upgrade", "mcp-session-id", "mcp-protocol-version",
			"proxy-authorization", "proxy-connection", "te", "trailer", "expect":
			return nil, false
		}
		headers.Set(name, value)
	}
	return headers, true
}

// A connector can accidentally echo request credentials in a tool schema or a
// result. Drop responses containing the configured endpoint or header values.
func (config teamMcpGatewayConfig) exposesConfig(raw []byte) bool {
	contains := func(secret string) bool {
		if secret == "" {
			return false
		}
		encoded, _ := json.Marshal(secret)
		return bytes.Contains(raw, encoded[1:len(encoded)-1])
	}
	if contains(config.URL) {
		return true
	}
	for _, value := range config.Headers {
		if contains(value) {
			return true
		}
		if scheme, secret, ok := strings.Cut(value, " "); ok &&
			(strings.EqualFold(scheme, "bearer") || strings.EqualFold(scheme, "basic")) && contains(secret) {
			return true
		}
	}
	return false
}

func (h *Handler) runTeamMcpConfig(r *http.Request, server pgtype.UUID) (json.RawMessage, error) {
	var raw json.RawMessage
	err := h.DB.QueryRow(r.Context(), `SELECT s.config
		FROM team_mcp_run_bindings($1,$2,$3) binding
		JOIN workspace_mcp_server s ON s.id=binding.server_id
		WHERE s.id=$4`, r.Header.Get("X-Task-ID"), r.Header.Get("X-Workspace-ID"),
		r.Header.Get("X-Agent-ID"), server).Scan(&raw)
	return raw, err
}

func (h *Handler) RunTeamMcpTools(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("X-Actor-Source") != "task_token" {
		writeError(w, http.StatusForbidden, "仅运行令牌可使用运行能力")
		return
	}
	server, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "MCP")
	if !ok {
		return
	}
	h.serveRunTeamMcpTools(w, r, server)
}

// A dispatch can start before room_agent_turn.task_id has been written back.
// The session link already exists at enqueue time, for hosted and remote runs.
const roomToolRunSQL = `EXISTS(SELECT FROM room_agent_turn rt WHERE rt.session_id=q.chat_session_id AND rt.agent_id=q.agent_id)`

func (h *Handler) serveRunTeamMcpTools(w http.ResponseWriter, r *http.Request, server pgtype.UUID) {
	w.Header().Set("Cache-Control", "private, no-store")
	ctx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
	defer cancel()
	r = r.WithContext(ctx)
	raw, err := h.runTeamMcpConfig(r, server)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "运行能力不可用")
		return
	}
	if err != nil {
		roomError(w, err)
		return
	}
	var config teamMcpGatewayConfig
	if json.Unmarshal(raw, &config) != nil {
		writeError(w, http.StatusUnprocessableEntity, "团队连接配置无效")
		return
	}
	readOnly, _ := ctx.Value(hostedMcpReadOnlyKey{}).(bool)
	if !readOnly && len(config.WriteTools) > 0 {
		run, space, executor := teamMcpRunIDs(r)
		if err := h.DB.QueryRow(ctx, `SELECT `+roomToolRunSQL+` FROM agent_task_queue q JOIN agent a ON a.id=q.agent_id WHERE q.id=$1 AND a.workspace_id=$2 AND q.agent_id=$3`, run, space, executor).Scan(&readOnly); err != nil {
			writeError(w, 403, "无法核对运行来源")
			return
		}
	}
	var input teamMcpToolInput
	if r.Method == http.MethodPost {
		r.Body = http.MaxBytesReader(w, r.Body, 128<<10)
		if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
			writeError(w, http.StatusBadRequest, "调用参数无效")
			return
		}
		var args map[string]json.RawMessage
		if len(input.Arguments) == 0 || bytes.Equal(input.Arguments, []byte("null")) {
			input.Arguments = json.RawMessage("{}")
		}
		if json.Unmarshal(input.Arguments, &args) != nil || args == nil || input.SchemaDigest == "" {
			writeError(w, http.StatusBadRequest, "调用参数或工具版本无效")
			return
		}
		_, writes := config.WriteTools[input.Name]
		if input.Name == "" || (readOnly && writes) ||
			(!slices.Contains(config.ReadOnlyTools, input.Name) && !config.WriteTools[input.Name].valid()) {
			writeError(w, http.StatusForbidden, "此工具未获准调用")
			return
		}
	}
	if len(config.ReadOnlyTools) == 0 && (readOnly || len(config.WriteTools) == 0) {
		writeJSON(w, http.StatusOK, []remotemcp.Tool{})
		return
	}
	headers, valid := config.gatewayHeaders()
	if !valid || mcpTransportOf(raw) != "http" {
		writeError(w, http.StatusUnprocessableEntity, "团队连接配置无效")
		return
	}
	tools, session, err := remotemcp.OpenToolSession(ctx, config.URL, nil, nil, headers)
	if err != nil {
		writeError(w, http.StatusBadGateway, "团队 MCP 服务无法连接")
		return
	}
	defer session.Close()
	// Discovery can take time. Honor membership, disabling, unmounting and
	// credential rotation that happened while the remote server was responding.
	latest, err := h.runTeamMcpConfig(r, server)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && !bytes.Equal(raw, latest)) {
		writeError(w, http.StatusNotFound, "运行能力已变更")
		return
	}
	if err != nil {
		roomError(w, err)
		return
	}
	available := make([]remotemcp.Tool, 0)
	for _, tool := range tools {
		policy, isWrite := config.WriteTools[tool.Name]
		if isWrite && !readOnly && policy.valid() {
			tool.Risk = "confirmation"
			tool.Description += "。将提交人工外发审批，批准前不执行。"
		} else if isWrite || !slices.Contains(config.ReadOnlyTools, tool.Name) {
			continue
		}
		summary, _ := json.Marshal(tool)
		if !config.exposesConfig(summary) {
			available = append(available, tool)
		}
	}
	if r.Method == http.MethodGet {
		writeJSON(w, http.StatusOK, available)
		return
	}
	if !slices.ContainsFunc(available, func(tool remotemcp.Tool) bool {
		return tool.Name == input.Name && tool.SchemaDigest == input.SchemaDigest
	}) {
		writeError(w, http.StatusConflict, "工具定义已变更")
		return
	}
	if policy, isWrite := config.WriteTools[input.Name]; isWrite {
		h.requestTeamMcpWrite(w, r, server, raw, config, policy, input)
		return
	}
	output, err := session.CallTool(ctx, input.Name, input.Arguments)
	if err != nil || config.exposesConfig(output) {
		writeError(w, http.StatusBadGateway, "团队 MCP 调用未返回可用结果")
		return
	}
	writeJSON(w, http.StatusOK, output)
}
