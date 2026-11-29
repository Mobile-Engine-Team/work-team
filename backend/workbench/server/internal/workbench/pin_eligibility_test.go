package workbench

import (
	"encoding/json"
	"testing"
)

func TestCanPinBoard(t *testing.T) {
	d := NewDynamic()
	apply := func(line string) {
		t.Helper()
		if err := d.Apply(line, nil); err != nil {
			t.Fatal(err)
		}
	}
	apply(`{"type":"plan","plan":{"title":"Reply","intent":"Summarize","layout":"stack","sections":[{"id":"intro","role":"primary"},{"id":"main","role":"primary"}]}}`)
	d.Datasets["d1"] = MakeDataset("d1", Query{Source: "issue"}, Page{Complete: true})
	apply(`{"type":"section","section":{"id":"intro","dataRefs":["d1"],"surface":{"catalogId":"https://mobilework.local/catalog/answer/v1","components":[{"id":"root","component":"Stack","children":["intro"]},{"id":"intro","component":"Prose","body":"This is text, not a board."}]}}}`)
	apply(`{"type":"section","section":{"id":"main","dataRefs":["d1"],"surface":{"catalogId":"https://mobilework.local/catalog/answer/v1","components":[{"id":"root","component":"RecordList","rows":{"@path":"/collections/d1"}}]}}}`)
	r := &Result{Dynamic: d}
	if r.CanPinBoard() {
		t.Fatal("unfinished board must not be pinned")
	}
	apply(`{"type":"final","sections":["intro","main"]}`)
	if !r.CanPinBoard() {
		t.Fatal("a completed board with prose should be pinnable, including an empty list")
	}
	r.Action = "invite"
	if r.CanPinBoard() {
		t.Fatal("action reply must not be pinned")
	}
	r.Action = ""
	d.Plan.Sections = d.Plan.Sections[:1]
	if r.CanPinBoard() {
		t.Fatal("prose with a dataset and an orphaned board section still isn't a board")
	}
	d.Sections["intro"] = Section{SDK: A2UISDK, Surface: json.RawMessage(`{"catalogId":"https://mobilework.local/catalog/answer/v1","components":[{"id":"root","component":"Prose","body":"hello"},{"id":"orphan","component":"RecordList","rows":{"@path":"/collections/d1"}}]}`)}
	if r.CanPinBoard() {
		t.Fatal("invalid surface must not be pinned")
	}
	if (&Result{View: View{Title: "Snapshot"}}).CanPinBoard() {
		t.Fatal("legacy response has no A2UI board")
	}
}
