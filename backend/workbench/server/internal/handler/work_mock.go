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
	section := map[string]any{
		"id": "main", "dataRefs": []string{"issues"},
		"surface": json.RawMessage(`{"catalogId":"https://mobilework.local/catalog/answer/v1","components":[{"id":"root","component":"RecordList","rows":{"@path":"/collections/issues"},"fields":["title","status"],"title":"任务记录"}]}`),
	}
	// The isolated fixture exercises real aggregate bindings and chart renderers,
	// rather than passing invented counters to the client. Production still uses
	// the model-selected A2UI catalog and the same server validation.
	if dynamic.Datasets["issues"].Complete && (strings.Contains(prompt, "进度") || strings.Contains(prompt, "进展") || strings.Contains(prompt, "状态分布")) {
		section = mockProgressSection()
	}
	if err := apply(map[string]any{"type": "section", "section": section}); err != nil {
		return workbench.Result{}, err
	}
	limitations := []string{"此回答由显式 Mock 模型适配器生成。"}
	if err := apply(map[string]any{"type": "final", "sections": []string{"main"}, "limitations": limitations}); err != nil {
		return workbench.Result{}, err
	}
	view := workbench.View{SchemaVersion: 2, Title: title, Intent: prompt, Queries: []workbench.Query{q}, Blocks: []workbench.Block{}, Limitations: limitations}
	return workbench.Result{Model: "explicit-mock", RequestedModel: "explicit-mock", Provider: "Mock", Runtime: "Mock", View: view, Dynamic: dynamic, Evidence: page.Records, Fingerprint: c.ViewFingerprint(view), GeneratedAt: time.Now().UTC().Format(time.RFC3339)}, nil
}

func mockProgressSection() map[string]any {
	facts := []map[string]any{{"id": "total", "datasetId": "issues", "op": "count"}, {"id": "states", "datasetId": "issues", "op": "distribution", "field": "status"}}
	components := []map[string]any{
		{"id": "root", "component": "Stack", "children": []string{"metrics", "chart", "records"}},
		{"id": "metrics", "component": "Grid", "columns": 4, "children": []string{"totalCard", "doneCard", "activeCard", "blockedCard"}},
		{"id": "chart", "component": "Distribution", "title": "任务状态分布", "data": map[string]string{"@path": "/facts/states/value"}, "variant": "bars"},
		{"id": "records", "component": "RecordList", "title": "任务明细", "rows": map[string]string{"@path": "/collections/issues"}, "fields": []string{"title", "status"}},
	}
	for _, metric := range []struct{ id, label, status, tone string }{
		{"total", "任务总数", "", "info"},
		{"done", "已完成", "done", "positive"},
		{"active", "进行中", "in_progress", "info"},
		{"blocked", "已阻塞", "blocked", "warning"},
	} {
		if metric.status != "" {
			facts = append(facts, map[string]any{"id": metric.id, "datasetId": "issues", "op": "count", "filter": []map[string]string{{"field": "status", "op": "eq", "value": metric.status}}})
		}
		components = append(components, map[string]any{"id": metric.id + "Card", "component": "Stat", "label": metric.label, "tone": metric.tone, "value": map[string]string{"@path": "/facts/" + metric.id + "/value"}})
	}
	return map[string]any{"id": "main", "dataRefs": []string{"issues"}, "facts": facts, "surface": map[string]any{"catalogId": "https://mobilework.local/catalog/answer/v1", "components": components}}
}
