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

func TestRenderPromptIsNatural(t *testing.T) {
	bag := buildContextBag(Fact{
		Type:   FactRoomMemberJoined,
		RoomID: "room-1",
		Payload: map[string]any{
			"user_id": "u1",
		},
	})
	bag.History = "- hello"
	bag.Vars["recent_messages"] = bag.History
	bag.PrevRuns = []string{"先总结最近消息"}
	out := bag.renderPrompt("请欢迎 {{user_id}} 入群", true)
	for _, part := range []string{"请欢迎 u1 入群", "先总结最近消息", "hello"} {
		if !strings.Contains(out, part) {
			t.Fatalf("missing %q in %s", part, out)
		}
	}
	for _, bad := range []string{"【触发上下文】", "fact_type=", "room_id=room-1", "actor_id="} {
		if strings.Contains(out, bad) {
			t.Fatalf("unexpected dump %q in %s", bad, out)
		}
	}
}
