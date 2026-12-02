package workbench

import (
	"encoding/json"
	"errors"
	"strings"
	"time"
)

// The explicit model adapter queries the same permission-checked workspace corpus as Pi.
func CorpusBoard(c Corpus, prompt string, base *Result) (Result, error) {
	if strings.Contains(prompt, "【模拟失败】") {
		return Result{}, errors.New("Mock 运行失败")
	}
	q := Query{Source: "issue", Limit: 40}
	if base != nil && base.Action == "" && len(base.View.Queries) > 0 && base.View.Queries[0].Source == "issue" {
		q = base.View.Queries[0]
	}
	projectTitle := ""
	for _, e := range c.Records {
		if e.Kind == "project" && len(e.Title) > len(projectTitle) && strings.Contains(prompt, e.Title) {
			projectTitle = e.Title
			q = Query{Source: "issue", Limit: 40, ProjectID: e.ObjectID}
		}
	}
	if strings.Contains(prompt, "未完成") {
		q.Status = "unfinished"
	} else if strings.Contains(prompt, "已完成") {
		q.Status = "done"
	}
	page, err := c.Search(q)
	if err != nil {
		return Result{}, err
	}
	dynamic := NewDynamic()
	dynamic.Datasets["issues"] = MakeDataset("issues", q, page)
	read := make(map[string]Evidence, len(page.Records))
	for _, e := range page.Records {
		read[e.ID] = e
	}
	apply := func(event any) error {
		raw, err := json.Marshal(event)
		if err != nil {
			return err
		}
		return dynamic.Apply(string(raw), read)
	}
	title := "Work 工作记录"
	if err := apply(map[string]any{"type": "plan", "plan": Plan{Title: title, Intent: prompt, Layout: "stack", Sections: []Region{{ID: "main", Role: "primary"}}}}); err != nil {
		return Result{}, err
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
		return Result{}, err
	}
	limitations := []string{"此回答由显式 Mock 模型适配器生成。"}
	if err := apply(map[string]any{"type": "final", "sections": []string{"main"}, "limitations": limitations}); err != nil {
		return Result{}, err
	}
	view := View{SchemaVersion: 2, Title: title, Intent: prompt, Queries: []Query{q}, Blocks: []Block{}, Limitations: limitations}
	return Result{Model: "explicit-mock", RequestedModel: "explicit-mock", Provider: "Mock", Runtime: "Mock", View: view, Dynamic: dynamic, Evidence: page.Records, Fingerprint: c.ViewFingerprint(view), GeneratedAt: time.Now().UTC().Format(time.RFC3339)}, nil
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
