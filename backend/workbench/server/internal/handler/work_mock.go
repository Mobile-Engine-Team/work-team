package handler

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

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
	if _, ok := h.benchAccess(w, r); !ok {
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

// The explicit model adapter queries the same permission-checked workspace corpus as Pi.
func mockWorkbench(c workbench.Corpus, prompt string, base *workbench.Result) (workbench.Result, error) {
	if strings.Contains(prompt, "【模拟失败】") {
		return workbench.Result{}, errors.New("Mock 运行失败")
	}
	q := workbench.Query{Source: "issue", Limit: 40}
	if base != nil && base.Action == "" && len(base.View.Queries) > 0 && base.View.Queries[0].Source == "issue" {
		q = base.View.Queries[0]
	}
	projectTitle := ""
	for _, e := range c.Records {
		if e.Kind == "project" && len(e.Title) > len(projectTitle) && strings.Contains(prompt, e.Title) {
			projectTitle = e.Title
			q = workbench.Query{Source: "issue", Limit: 40, ProjectID: e.ObjectID}
		}
	}
	if strings.Contains(prompt, "未完成") {
		q.Status = "unfinished"
	} else if strings.Contains(prompt, "已完成") {
		q.Status = "done"
	}
	page, err := c.Search(q)
	if err != nil {
		return workbench.Result{}, err
	}
	dynamic := workbench.NewDynamic()
	dynamic.Datasets["issues"] = workbench.MakeDataset("issues", q, page)
	read := make(map[string]workbench.Evidence, len(page.Records))
	for _, e := range page.Records {
		read[e.ID] = e
	}
	apply := func(event any) error { return dynamic.Apply(string(benchJSON(event)), read) }
	title := "Work 工作记录"
	if err := apply(map[string]any{"type": "plan", "plan": workbench.Plan{Title: title, Intent: prompt, Layout: "stack", Sections: []workbench.Region{{ID: "main", Role: "primary"}}}}); err != nil {
		return workbench.Result{}, err
	}
	if err := apply(map[string]any{"type": "section", "section": map[string]any{
		"id": "main", "dataRefs": []string{"issues"},
		"surface": json.RawMessage(`{"catalogId":"https://mobilework.local/catalog/answer/v1","components":[{"id":"root","component":"RecordList","rows":{"@path":"/collections/issues"},"fields":["title","status"],"title":"任务记录"}]}`),
	}}); err != nil {
		return workbench.Result{}, err
	}
	limitations := []string{"此回答由显式 Mock 模型适配器生成。"}
	if err := apply(map[string]any{"type": "final", "sections": []string{"main"}, "limitations": limitations}); err != nil {
		return workbench.Result{}, err
	}
	view := workbench.View{SchemaVersion: 2, Title: title, Intent: prompt, Queries: []workbench.Query{q}, Blocks: []workbench.Block{}, Limitations: limitations}
	return workbench.Result{Model: "explicit-mock", RequestedModel: "explicit-mock", Provider: "Mock", Runtime: "Mock", View: view, Dynamic: dynamic, Evidence: page.Records, Fingerprint: c.ViewFingerprint(view), GeneratedAt: time.Now().UTC().Format(time.RFC3339)}, nil
}
