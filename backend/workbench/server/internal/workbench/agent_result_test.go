package workbench

import "testing"

func TestResultFromAgentOutputMarkdownOnly(t *testing.T) {
	r := ResultFromAgentOutput("你好，这是普通回答。", "打招呼", Corpus{}, "m")
	if r.Markdown != "你好，这是普通回答。" || r.Dynamic != nil {
		t.Fatalf("%+v", r)
	}
}

func TestResultFromAgentOutputA2UIBlock(t *testing.T) {
	answer := "先看一眼看板：\n<a2ui-json>\n" +
		`{"version":"1.0","createSurface":{"surfaceId":"board-1","catalogId":"https://copilotkit.ai/a2ui/catalogs/playground/v1"}}` + "\n" +
		`{"version":"1.0","updateComponents":{"surfaceId":"board-1","components":[{"id":"root","component":"Column","children":["title","table"]},{"id":"title","component":"Heading","text":"任务"},{"id":"table","component":"DataTable","rows":{"@path":"/collections/d1"}}]}}` + "\n" +
		`{"version":"1.0","updateDataModel":{"surfaceId":"board-1","path":"/","value":{"collections":{"d1":[{"id":"issue:1","title":"Alpha"}]}}}}` +
		"\n</a2ui-json>\n说明如上。"
	r := ResultFromAgentOutput(answer, "生成看板", Corpus{}, "m")
	if r.Dynamic == nil || !r.Dynamic.Complete || !r.CanPinBoard() {
		t.Fatalf("dynamic=%+v complete=%v pin=%v errs=%v", r.Dynamic, r.Dynamic != nil && r.Dynamic.Complete, r.CanPinBoard(), r.ValidationErrors)
	}
	if r.Markdown != "先看一眼看板：\n\n说明如上。" {
		t.Fatalf("markdown=%q", r.Markdown)
	}
}

func TestResultFromAgentOutputUpdatesExistingBoardWithoutMutation(t *testing.T) {
	original := ResultFromAgentOutput(`<a2ui-json>[{"version":"1.0","createSurface":{"surfaceId":"board-1"}},{"version":"1.0","updateComponents":{"surfaceId":"board-1","components":[{"id":"root","component":"DataTable","rows":{"@path":"/collections/d1"}}]}},{"version":"1.0","updateDataModel":{"surfaceId":"board-1","path":"/","value":{"collections":{"d1":[{"id":"issue:1","title":"before"}]}}}}]</a2ui-json>`, "new", Corpus{}, "m")
	before := BoardContext(&original)
	updated := ResultFromAgentOutput(`<a2ui-json>{"version":"1.0","updateDataModel":{"surfaceId":"board-1","path":"/","value":{"collections":{"d1":[{"id":"issue:1","title":"after"}]}}}}</a2ui-json>`, "update", Corpus{}, "m", &original)
	if updated.Dynamic == nil || len(updated.ValidationErrors) > 0 || !updated.CanPinBoard() {
		t.Fatalf("update failed: %+v", updated)
	}
	if before != BoardContext(&original) {
		t.Fatal("mutated prior board")
	}
	if before == BoardContext(&updated) {
		t.Fatal("board did not update")
	}
	plain := ResultFromAgentOutput("ordinary reply", "chat", Corpus{}, "m", &original)
	if plain.Dynamic != nil {
		t.Fatal("plain reply inherited a stale board")
	}
}
