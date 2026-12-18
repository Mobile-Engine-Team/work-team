package handler

import (
	"context"
	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/middleware"

	"github.com/multica-ai/multica/server/internal/mobilework"
	"net/http"
	"strings"
	"time"
)

func (h *Handler) WorkActivation(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	manage := roleAllowed(m.Role, "owner", "admin")
	var bound, verified bool
	err := h.DB.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM team_platform_runtime p JOIN agent a ON a.id=p.work_agent_id AND a.runtime_id=p.id AND a.workspace_id=p.workspace_id WHERE p.workspace_id=$1 AND a.archived_at IS NULL), EXISTS(SELECT 1 FROM work_activation v JOIN team_platform_runtime p ON p.id=v.runtime_id AND p.workspace_id=v.workspace_id WHERE v.workspace_id=$1)`, m.WorkspaceID).Scan(&bound, &verified)
	if err != nil {
		writeError(w, 503, "无法读取团队助手配置")
		return
	}
	executor, model, executorDetail := mobilework.HostedReadiness()
	if mockWork() {
		executor, model, executorDetail = true, true, ""
	}
	ready := bound && executor && model
	if r.Method == http.MethodPost {
		if !manage {
			writeError(w, 403, "请联系团队管理员完成验证")
			return
		}
		if !ready {
			writeError(w, 409, "请先配置团队托管运行时和模型")
			return
		}
		challenge := uuid.NewString()[:8]
		probe, cancel := context.WithTimeout(ctx, 90*time.Second)
		defer cancel()
		answer, err := mobilework.Answer(mobilework.WithHostedRun(probe), "仅原样返回用户输入的校验码，不要加任何说明。", "", challenge, "")
		if err != nil || strings.TrimSpace(answer) != challenge {
			writeError(w, 503, "Work 未返回正确校验码，请检查执行器、模型和网络后重试")
			return
		}
		tag, err := h.DB.Exec(ctx, `INSERT INTO work_activation(workspace_id,runtime_id,verified_by) SELECT p.workspace_id,p.id,$2 FROM team_platform_runtime p JOIN agent a ON a.id=p.work_agent_id AND a.runtime_id=p.id AND a.archived_at IS NULL JOIN member m ON m.workspace_id=p.workspace_id AND m.user_id=$2 AND m.role IN ('owner','admin') WHERE p.workspace_id=$1 ON CONFLICT(workspace_id) DO UPDATE SET verified_at=now(),verified_by=$2,runtime_id=excluded.runtime_id`, m.WorkspaceID, m.UserID)
		if err != nil || tag.RowsAffected() != 1 {
			writeError(w, 409, "绑定或权限已变化，请刷新")
			return
		}
		verified = true
	}
	writeJSON(w, 200, map[string]any{
		"executor":        executor,
		"model":           model,
		"manage":          manage,
		"bound":           bound,
		"ready":           ready,
		"verified":        verified && ready,
		"executor_detail": executorDetail,
	})
}

// RequireTeamActivation runs after workspace membership resolution, including
// slug-based requests. Account, join and team administration have separate
// routes: an unconfigured team must not trap the user in that workspace.
func (h *Handler) RequireTeamActivation(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/workbench/activation", "/api/workbench/model-readiness":
			next.ServeHTTP(w, r)
			return
		}
		m, ok := middleware.MemberFromContext(r.Context())
		if !ok {
			writeError(w, 403, "请先加入团队")
			return
		}
		var team, activated bool
		err := h.DB.QueryRow(r.Context(), `SELECT s.kind='team',EXISTS (
          SELECT FROM work_activation v JOIN team_platform_runtime p ON p.id=v.runtime_id AND p.workspace_id=v.workspace_id
          JOIN agent a ON a.id=p.work_agent_id AND a.runtime_id=p.id AND a.workspace_id=p.workspace_id AND a.archived_at IS NULL
          WHERE v.workspace_id=s.id) FROM workspace s WHERE s.id=$1`, m.WorkspaceID).Scan(&team, &activated)
		if err != nil {
			writeError(w, 503, "无法检查团队运行状态")
			return
		}
		if team && (!activated || !teamPlatformReady()) {
			// The global rail polls every team, including unfinished ones.
			if r.Method == http.MethodGet && r.URL.Path == "/api/workbench/inbox-actions" {
				writeJSON(w, 200, []any{})
				return
			}
			writeError(w, 409, "请先完成团队助手运行验证")
			return
		}
		next.ServeHTTP(w, r)
	})
}
