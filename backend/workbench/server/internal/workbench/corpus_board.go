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
	ds := MakeDataset("issues", q, page)
	dynamic.Datasets["issues"] = ds
	read := make(map[string]Evidence, len(page.Records))
	for _, e := range page.Records {
		read[e.ID] = e
	}
	apply := func(line string) error {
		return dynamic.applyGeneratedA2UI(line, read)
	}
	title := "Work 工作记录"
	if err := apply(`{"version":"1.0","createSurface":{"surfaceId":"board-1","catalogId":"https://copilotkit.ai/a2ui/catalogs/playground/v1"}}`); err != nil {
		return Result{}, err
	}
	components := []map[string]any{
		{"id": "root", "component": "Column", "children": []string{"title", "table"}},
		{"id": "title", "component": "Heading", "text": "任务记录"},
		{"id": "table", "component": "DataTable", "rows": map[string]string{"@path": "/collections/issues"}, "fields": []string{"title", "status"}},
	}
	if ds.Complete && (strings.Contains(prompt, "进度") || strings.Contains(prompt, "进展") || strings.Contains(prompt, "状态分布")) {
		components = mockStandardProgressComponents()
	}
	rawComponents, _ := json.Marshal(map[string]any{
		"version": "1.0",
		"updateComponents": map[string]any{
			"surfaceId":  "board-1",
			"components": components,
		},
	})
	if err := apply(string(rawComponents)); err != nil {
		return Result{}, err
	}
	rows := make([]map[string]any, 0, len(ds.Rows))
	rows = append(rows, ds.Rows...)
	rawData, _ := json.Marshal(map[string]any{
		"version": "1.0",
		"updateDataModel": map[string]any{
			"surfaceId": "board-1",
			"path":      "/",
			"value":     map[string]any{"collections": map[string]any{"issues": rows}},
		},
	})
	if err := apply(string(rawData)); err != nil {
		return Result{}, err
	}
	dynamic.Plan.Title = title
	dynamic.Plan.Intent = prompt
	dynamic.markStandardCompleteIfReady()
	dynamic.Limitations = []string{"此回答由显式 Mock 模型适配器生成。"}
	view := View{SchemaVersion: 2, Title: title, Intent: prompt, Queries: []Query{q}, Blocks: []Block{}, Limitations: dynamic.Limitations}
	return Result{Model: "explicit-mock", RequestedModel: "explicit-mock", Provider: "Mock", Runtime: "Mock", View: view, Dynamic: dynamic, Evidence: page.Records, Fingerprint: c.ViewFingerprint(view), GeneratedAt: time.Now().UTC().Format(time.RFC3339)}, nil
}

func mockStandardProgressComponents() []map[string]any {
	return []map[string]any{
		{"id": "root", "component": "Column", "children": []string{"title", "note", "table"}},
		{"id": "title", "component": "Heading", "text": "任务进展"},
		{"id": "note", "component": "Callout", "text": "以下为当前检索到的任务记录；Mock 适配器按标准 A2UI 1.0 协议输出。"},
		{"id": "table", "component": "DataTable", "title": "任务明细", "rows": map[string]string{"@path": "/collections/issues"}, "fields": []string{"title", "status"}},
	}
}
