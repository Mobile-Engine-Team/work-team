package handler

import (
	"net/http"

	"github.com/multica-ai/multica/server/internal/workbench"
)

// The directory and workbench report the same adapter readiness without starting a model run.
func (h *Handler) workRuntimeStatus() string {
	if mockWork() {
		return "ready"
	}
	return h.WorkbenchPi.Status()
}

func (h *Handler) workModelAccepting() bool {
	return mockWork() || h.WorkbenchPi.CanAccept()
}

func (h *Handler) WorkModelReadiness(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	if onlineWork() {
		ready := h.ensureOnlineWork(r.Context(), uuidToString(m.WorkspaceID), uuidToString(m.UserID))
		status := "offline"
		if ready {
			status = "ready"
		}
		writeJSON(w, 200, map[string]any{"modelReady": ready, "runtimeStatus": status})
		return
	}
	status := h.workRuntimeStatus()
	writeJSON(w, http.StatusOK, map[string]any{"runtimeStatus": status, "modelReady": h.workModelAccepting()})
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
