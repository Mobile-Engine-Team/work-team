package relay

import (
	"strings"
	"testing"
)

func TestRenderTemplate(t *testing.T) {
	got := renderTemplate("群={{room_id}} 任务={{issue_id}}", map[string]string{
		"room_id":  "r1",
		"issue_id": "i1",
	})
	if got != "群=r1 任务=i1" {
		t.Fatalf("got %q", got)
	}
}

func TestRenderPromptIncludesPrevRuns(t *testing.T) {
	bag := buildContextBag(Fact{
		Type:   FactRoomMemberJoined,
		RoomID: "room-1",
		Payload: map[string]any{
			"user_id": "u1",
		},
	})
	bag.History = "- hello"
	bag.Vars["recent_messages"] = bag.History
	bag.PrevRuns = []string{"先总结"}
	out := bag.renderPrompt("请把总结发到群 {{room_id}}", true)
	for _, part := range []string{"room_id=room-1", "先总结", "hello", "请把总结发到群 room-1"} {
		if !strings.Contains(out, part) {
			t.Fatalf("missing %q in %s", part, out)
		}
	}
}
