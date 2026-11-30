package handler

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/workbench"
)

func TestMockProgressUsesScopedCanonicalFacts(t *testing.T) {
	c := workbench.Corpus{Records: []workbench.Evidence{
		{ID: "project:p", Kind: "project", ObjectID: "p", Title: "限定项目"},
		{ID: "issue:a", Kind: "issue", ObjectID: "a", ProjectID: "p", Title: "任务一", Status: "done"},
		{ID: "issue:b", Kind: "issue", ObjectID: "b", ProjectID: "p", Title: "任务二", Status: "in_progress"},
		{ID: "issue:c", Kind: "issue", ObjectID: "c", ProjectID: "p", Title: "任务三", Status: "blocked"},
		{ID: "issue:other", Kind: "issue", ObjectID: "other", ProjectID: "other", Title: "其他项目", Status: "done"},
	}}
	result, err := mockWorkbench(c, "查看限定项目的进展与状态分布", nil)
	if err != nil {
		t.Fatal(err)
	}
	if !result.Dynamic.Complete {
		t.Fatal("progress surface must complete")
	}
	for id, want := range map[string]string{"total": "3", "done": "1", "active": "1", "blocked": "1"} {
		fact, ok := result.Dynamic.Facts[id]
		if !ok || fmt.Sprint(fact.Value) != want {
			t.Fatalf("%s: %+v want %s", id, fact, want)
		}
	}
	raw, err := json.Marshal(result.Dynamic.Sections["main"])
	if err != nil {
		t.Fatal(err)
	}
	for _, component := range []string{"Distribution", "Stat", "RecordList"} {
		if !strings.Contains(string(raw), component) {
			t.Fatalf("missing %s", component)
		}
	}
	if len(result.Evidence) != 3 {
		t.Fatalf("out-of-scope evidence: %+v", result.Evidence)
	}
}

func TestMockProgressDoesNotPresentPartialPageAsTotals(t *testing.T) {
	c := workbench.Corpus{}
	for i := 0; i < 45; i++ {
		id := fmt.Sprint(i)
		c.Records = append(c.Records, workbench.Evidence{ID: "issue:" + id, Kind: "issue", ObjectID: id, Title: "任务" + id, Status: "done"})
	}
	result, err := mockWorkbench(c, "任务进度", nil)
	if err != nil {
		t.Fatal(err)
	}
	if result.Dynamic.Datasets["issues"].Complete {
		t.Fatal("fixture should retain pagination")
	}
	if len(result.Dynamic.Facts) > 0 {
		t.Fatal("do not show a partial page as total progress")
	}
}
