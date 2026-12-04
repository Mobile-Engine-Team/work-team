package workbench

import "testing"

func TestStandardA2UIOpsBoard(t *testing.T) {
	d := NewDynamic()
	read := map[string]Evidence{"issue:a": {ID: "issue:a", Kind: "issue", Text: `{"title":"Alpha"}`}}
	if err := d.applyGeneratedA2UI(`{"version":"1.0","createSurface":{"surfaceId":"board-1","catalogId":"https://copilotkit.ai/a2ui/catalogs/playground/v1"}}`, read); err != nil {
		t.Fatal(err)
	}
	if err := d.applyGeneratedA2UI(`{"version":"1.0","updateComponents":{"surfaceId":"board-1","components":[{"id":"root","component":"Column","children":["title","table"]},{"id":"title","component":"Heading","text":"任务"},{"id":"table","component":"DataTable","rows":{"@path":"/collections/d1"}}]}}`, read); err != nil {
		t.Fatal(err)
	}
	if err := d.applyGeneratedA2UI(`{"version":"1.0","updateDataModel":{"surfaceId":"board-1","path":"/","value":{"collections":{"d1":[{"id":"issue:a","title":"Alpha","status":"in_progress"}]}}}}`, read); err != nil {
		t.Fatal(err)
	}
	d.markStandardCompleteIfReady()
	if !d.Complete {
		t.Fatal("expected complete")
	}
	sec := d.Sections["board-1"]
	if sec.SDK != A2UISDK || sec.Runtime != "a2ui@1.0/standard" {
		t.Fatalf("runtime %#v", sec)
	}
	if !isBoardSurface(sec) {
		t.Fatal("expected board surface")
	}
	if len(d.Datasets["d1"].Rows) != 1 {
		t.Fatal("dataset not applied")
	}
	if isStandardA2UIOp(`{"type":"plan","plan":{}}`) {
		t.Fatal("legacy plan must not look like standard op")
	}
}

func TestStandardA2UIOpsCollectionPathPatch(t *testing.T) {
	d := NewDynamic()
	read := map[string]Evidence{}
	if err := d.applyGeneratedA2UI(`{"version":"1.0","createSurface":{"surfaceId":"board-1","catalogId":"https://copilotkit.ai/a2ui/catalogs/playground/v1"}}`, read); err != nil {
		t.Fatal(err)
	}
	if err := d.applyGeneratedA2UI(`{"version":"1.0","updateComponents":{"surfaceId":"board-1","components":[{"id":"root","component":"Column","children":["table"]},{"id":"table","component":"DataTable","rows":{"path":"/collections/tasks"}}]}}`, read); err != nil {
		t.Fatal(err)
	}
	if err := d.applyGeneratedA2UI(`{"version":"1.0","updateDataModel":{"surfaceId":"board-1","path":"/collections/tasks","value":[{"id":"t1","title":"Alpha","status":"todo"},{"id":"t2","title":"Beta","status":"doing"},{"id":"t3","title":"Gamma","status":"done"}]}}`, read); err != nil {
		t.Fatal(err)
	}
	if got := len(d.Datasets["tasks"].Rows); got != 3 {
		t.Fatalf("tasks rows=%d", got)
	}
	refs := d.Sections["board-1"].DataRefs
	found := false
	for _, id := range refs {
		if id == "tasks" {
			found = true
		}
	}
	if !found {
		t.Fatalf("dataRefs missing tasks: %#v", refs)
	}
}
