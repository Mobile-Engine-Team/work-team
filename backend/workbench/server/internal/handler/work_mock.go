package handler

import (
	"net/http"

	"github.com/multica-ai/multica/server/internal/workbench"
)

func (h *Handler) WorkModelReadiness(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	ready := h.workspaceWorkReady(r.Context(), m.WorkspaceID)
	status := "offline"
	if ready {
		status = "ready"
	}
	body := map[string]any{"runtimeStatus": status, "modelReady": ready}
	node, err := h.teamPlatformRuntime(r.Context(), m.WorkspaceID)
	if err == nil {
		agentID := uuidToString(node)
		body["platformNode"] = map[string]any{
			"agentId": agentID, "maxConcurrentTasks": h.workAgentConcurrency(r.Context(), agentID),
		}
		body["platformReady"] = ready
	}
	writeJSON(w, http.StatusOK, body)
}

func (h *Handler) readyWorkModel(w http.ResponseWriter) (string, bool) {
	if mockWork() {
		return "explicit-mock", true
	}
	if !h.WorkbenchPi.Enabled() {
		writeError(w, 503, "Work 尚未配置模型服务")
		return "", false
	}
	model, err := h.WorkbenchPi.Select("")
	if err != nil {
		writeError(w, 503, err.Error())
		return "", false
	}
	if !h.WorkbenchPi.CanAccept() {
		w.Header().Set("Retry-After", "5")
		message := "查询服务未就绪，请稍后重试"
		if err := h.WorkbenchPi.RequireReady(); err != nil {
			message = err.Error()
		}
		writeError(w, 503, message)
		return "", false
	}
	return model, true
}

func mockWorkbench(c workbench.Corpus, prompt string, base *workbench.Result) (workbench.Result, error) {
	return workbench.CorpusBoard(c, prompt, base)
}
