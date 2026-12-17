package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/pkg/remotemcp"
)

type teamMcpWriteTool struct {
	ServiceAccount   string `json:"serviceAccount"`
	DestinationField string `json:"destinationField"`
	BodyField        string `json:"bodyField"`
}

func (p teamMcpWriteTool) valid() bool {
	return strings.TrimSpace(p.ServiceAccount) != "" && len(p.ServiceAccount) <= 160 &&
		!strings.ContainsAny(p.ServiceAccount, "\r\n") &&
		p.DestinationField != "" && p.BodyField != "" && p.DestinationField != p.BodyField
}

func teamMcpRunIDs(r *http.Request) (string, string, string) {
	return r.Header.Get("X-Task-ID"), r.Header.Get("X-Workspace-ID"), r.Header.Get("X-Agent-ID")
}

func (h *Handler) requestTeamMcpWrite(w http.ResponseWriter, r *http.Request, server pgtype.UUID, raw json.RawMessage, config teamMcpGatewayConfig, policy teamMcpWriteTool, input teamMcpToolInput) {
	var arguments map[string]json.RawMessage
	var destination, body string
	if json.Unmarshal(input.Arguments, &arguments) != nil ||
		json.Unmarshal(arguments[policy.DestinationField], &destination) != nil ||
		json.Unmarshal(arguments[policy.BodyField], &body) != nil ||
		strings.TrimSpace(destination) == "" || len(destination) > 512 || strings.IndexFunc(destination, unicode.IsControl) >= 0 ||
		strings.TrimSpace(body) == "" {
		writeError(w, http.StatusUnprocessableEntity, "外发工具需要明确的目标和正文")
		return
	}
	input.Arguments = benchJSON(arguments)
	var formatted bytes.Buffer
	if json.Indent(&formatted, input.Arguments, "", "  ") != nil || formatted.Len() > 16000 ||
		config.exposesConfig(formatted.Bytes()) || config.exposesConfig(benchJSON(policy.ServiceAccount)) {
		writeError(w, http.StatusUnprocessableEntity, "外发内容超出确认卡限制或包含连接配置")
		return
	}
	run, space, executor := teamMcpRunIDs(r)
	// A model replay after resumption may repeat the original tool call. Return
	// its status without creating a new authorization or sending it again.
	var prior string
	var manual bool
	err := h.DB.QueryRow(r.Context(), `SELECT state,receipt_at IS NOT NULL FROM team_mcp_confirmation WHERE run_id=$1 AND workspace_id=$2
		AND server_id=$3 AND tool_name=$4 AND arguments=$5 AND schema_digest=$6
		ORDER BY requested_at DESC LIMIT 1`, run, space, server, input.Name, input.Arguments, input.SchemaDigest).Scan(&prior, &manual)
	if err == nil {
		text := "同一外发操作已有审批记录，请查看待我处理。"
		if manual {
			text = "任务负责人已本人发送并提交凭证，请继续剩余工作。"
		} else if prior == "sent" {
			text = "已按原审批完成外发。"
		}
		writeTeamMcpNotice(w, http.StatusOK, text, prior != "sent")
		return
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		roomError(w, err)
		return
	}
	preview := []rune(strings.TrimSpace(body))
	summary := string(preview)
	if len(preview) > 280 {
		summary = string(preview[:280]) + "…"
	}
	var id pgtype.UUID
	ctx := r.Context()
	err = pgx.BeginFunc(ctx, h.TxStarter, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `SELECT team_mcp_request_confirmation($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
			run, space, executor, server, raw, input.Name, input.SchemaDigest, remotemcp.DigestBytes(raw), input.Arguments,
			destination, summary, policy.ServiceAccount, body).Scan(&id)
		if err != nil || !id.Valid {
			return err
		}
		// The hosted worker returns immediately after acceptance. A member
		// daemon must instead wait for its local process to drain.
		var released bool
		err = tx.QueryRow(ctx, `SELECT team_mcp_release_claim(q.id,c.claim_time)
			FROM team_mcp_confirmation c JOIN agent_task_queue q ON q.id=c.run_id
			JOIN team_platform_runtime p ON p.id=q.runtime_id AND p.workspace_id=c.workspace_id
			WHERE c.id=$1 AND q.agent_id=$2 AND c.workspace_id=$3`, id, executor, space).Scan(&released)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err == nil && !released {
			return errors.New("unable to release hosted MCP confirmation claim")
		}
		return err
	})
	if err != nil {
		roomError(w, err)
		return
	}
	if !id.Valid {
		writeError(w, http.StatusConflict, "运行尚未开始或已有待确认的外发")
		return
	}
	writeTeamMcpNotice(w, http.StatusAccepted, "已提交外发审批，运行进入等待人工确认。", true)
}

func writeTeamMcpNotice(w http.ResponseWriter, status int, text string, toolError bool) {
	writeJSON(w, status, map[string]any{"isError": toolError, "content": []map[string]string{{"type": "text", "text": text}}})
}

func (h *Handler) RunTeamMcpApproved(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("X-Actor-Source") != "task_token" {
		writeError(w, http.StatusForbidden, "仅运行令牌可恢复已批准的外发")
		return
	}
	h.serveRunTeamMcpApproved(w, r)
}

func (h *Handler) serveRunTeamMcpApproved(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	ctx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
	defer cancel()
	r = r.WithContext(ctx)
	run, space, executor := teamMcpRunIDs(r)
	var id, server pgtype.UUID
	var tool, digest, configHash, initiator, approver string
	var arguments json.RawMessage
	err := h.DB.QueryRow(ctx, `SELECT c.id,c.server_id,c.tool_name,c.schema_digest,c.config_digest,c.arguments,
		coalesce(u.name,''),coalesce(a.name,'')
		FROM team_mcp_confirmation c
		JOIN agent_task_queue q ON q.id=c.run_id AND q.agent_id=$3 AND q.status='running'
		LEFT JOIN "user" u ON u.id=c.requester_id LEFT JOIN "user" a ON a.id=c.approver_id
		WHERE c.run_id=$1 AND c.workspace_id=$2 AND c.state='approved' AND c.released_at IS NOT NULL AND NOT `+roomToolRunSQL,
		run, space, executor).Scan(&id, &server, &tool, &digest, &configHash, &arguments, &initiator, &approver)
	if errors.Is(err, pgx.ErrNoRows) {
		var manual bool
		err = h.DB.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM team_mcp_confirmation c
            JOIN agent_task_queue q ON q.id=c.run_id AND q.agent_id=$3 AND q.status='running'
            WHERE c.run_id=$1 AND c.workspace_id=$2 AND c.state='sent' AND c.receipt_at IS NOT NULL)`, run, space, executor).Scan(&manual)
		if err != nil {
			roomError(w, err)
			return
		}
		state := "none"
		if manual {
			state = "manual"
		}
		writeJSON(w, http.StatusOK, map[string]string{"state": state})
		return
	}
	if err != nil {
		roomError(w, err)
		return
	}
	raw, err := h.runTeamMcpConfig(r, server)
	var config teamMcpGatewayConfig
	if err != nil || remotemcp.DigestBytes(raw) != configHash ||
		json.Unmarshal(raw, &config) != nil || mcpTransportOf(raw) != "http" {
		writeError(w, http.StatusConflict, "已批准的外发配置或运行权限已变更")
		return
	}
	policy := config.WriteTools[tool]
	headers, valid := config.gatewayHeaders()
	initiator = strings.Join(strings.Fields(initiator), " ")
	approver = strings.Join(strings.Fields(approver), " ")
	if !valid || !policy.valid() || initiator == "" || approver == "" {
		writeError(w, http.StatusConflict, "外发配置或实名审计信息不可用")
		return
	}
	tools, session, err := remotemcp.OpenToolSession(ctx, config.URL, nil, nil, headers)
	if err != nil {
		writeError(w, http.StatusBadGateway, "团队 MCP 服务无法连接")
		return
	}
	defer session.Close()
	available := false
	for _, candidate := range tools {
		if candidate.Name == tool && candidate.SchemaDigest == digest {
			available = true
			break
		}
	}
	var args map[string]json.RawMessage
	var body string
	if !available || json.Unmarshal(arguments, &args) != nil ||
		json.Unmarshal(args[policy.BodyField], &body) != nil {
		writeError(w, http.StatusConflict, "已批准的外发工具定义已变更")
		return
	}
	args[policy.BodyField] = benchJSON(body + "\n\n发起人：" + initiator + " · 审批人：" + approver)
	var taken bool
	err = h.DB.QueryRow(ctx, `SELECT team_mcp_take_approved($1,$2,$3,$4,$5)`, id, run, space, executor, raw).Scan(&taken)
	if err != nil {
		roomError(w, err)
		return
	}
	if !taken {
		writeError(w, http.StatusConflict, "外发授权已使用、已过期或已收回")
		return
	}

	output, err := session.CallTool(ctx, tool, benchJSON(args))
	var response struct {
		IsError bool `json:"isError"`
	}
	finished := err == nil && json.Unmarshal(output, &response) == nil && !response.IsError
	state := "failed"
	if finished {
		state = "sent"
	}
	storeCtx, stop := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer stop()
	if _, err = h.DB.Exec(storeCtx, `UPDATE team_mcp_confirmation SET state=$2,execution_finished_at=now()
		WHERE id=$1 AND state='executing'`, id, state); err != nil {
		roomError(w, err)
		return
	}
	if !finished {
		writeError(w, http.StatusBadGateway, "外部服务未确认发送结果")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"state": "sent"})
}
