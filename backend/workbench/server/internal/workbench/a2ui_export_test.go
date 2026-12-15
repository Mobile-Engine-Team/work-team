package workbench

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestWriteA2UIRecordsRespectsRenderedRows(t *testing.T) {
	d := NewDynamic()
	d.Plan = &Plan{Sections: []Region{{ID: "main", Title: "任务记录"}, {ID: "disconnected"}}}
	d.Datasets["issues"] = Dataset{Rows: []map[string]any{
		{"id": "visible", "title": "可共享的验收任务", "status": "in_progress", "description": "hidden column"},
		{"id": "unselected", "title": "hidden row"},
	}}
	d.Datasets["aux"] = Dataset{Rows: []map[string]any{{"id": "aux-only", "title": "hidden dataset"}}}
	d.Sections["main"] = Section{SDK: A2UISDK, DataRefs: []string{"issues", "aux"}, Surface: json.RawMessage(`{
		"catalogId":"https://mobilework.local/catalog/answer/v1",
		"components":[
			{"id":"root","component":"Stack","children":["primary","second"]},
			{"id":"second","component":"ComparisonTable","rows":{"@path":"/collections/issues"},"rowIds":["visible"]},
			{"id":"primary","component":"RecordList","rows":{"@path":"/collections/issues"},"rowIds":["visible"],"fields":["title","status","description"]}
		]}`)}
	d.Sections["disconnected"] = Section{SDK: A2UISDK, DataRefs: []string{"aux"}, Surface: json.RawMessage(`{
		"catalogId":"https://mobilework.local/catalog/answer/v1",
		"components":[{"id":"root","component":"Prose","body":"intro"},{"id":"unreachable","component":"RecordList","rows":{"@path":"/collections/aux"}}]}`)}
	var doc strings.Builder
	d.WriteA2UIRecords(&doc)
	want := "\n## 任务记录\n\n- 可共享的验收任务 · in\\_progress\n"
	if got := doc.String(); got != want {
		t.Fatalf("unexpected Markdown:\n%s\nwant:\n%s", got, want)
	}
}

func TestWriteA2UIRecordsUsesStandardTableColumns(t *testing.T) {
	d := NewDynamic()
	d.Plan = &Plan{Sections: []Region{{ID: "main", Title: "进展"}}}
	d.Datasets["issues"] = Dataset{Rows: []map[string]any{
		{"id": "visible", "title": "准备交付", "status": "todo", "description": "internal"},
	}}
	d.Sections["main"] = Section{SDK: A2UISDK, DataRefs: []string{"issues"}, Surface: json.RawMessage(`{
		"catalogId":"https://copilotkit.ai/a2ui/catalogs/playground/v1",
		"components":[{"id":"root","component":"DataTable","rows":{"path":"/collections/issues"},
			"columns":[{"key":"title","label":"任务"}]}]}`)}
	var doc strings.Builder
	d.WriteA2UIRecords(&doc)
	want := "\n## 进展\n\n- 准备交付\n"
	if got := doc.String(); got != want {
		t.Fatalf("unexpected Markdown:\n%s\nwant:\n%s", got, want)
	}
}
