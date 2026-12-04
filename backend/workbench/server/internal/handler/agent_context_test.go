package handler

import (
	"strings"
	"testing"
)

func TestRoomWorkSeedIncludesRecentHistory(t *testing.T) {
	seed := roomWorkSeed("room-1", "@Work 总结一下", "成员：先讨论验收\nWork：已记下")
	for _, want := range []string{
		"近期可见群聊记录：",
		"成员：先讨论验收",
		"当前群聊消息：",
		"@Work 总结一下",
		"session_id=room-1",
		"workteam session messages room-1",
	} {
		if !strings.Contains(seed, want) {
			t.Fatalf("roomWorkSeed missing %q in:\n%s", want, seed)
		}
	}
}

func TestRoomWorkSeedFallsBackToThinSeed(t *testing.T) {
	seed := roomWorkSeed("room-2", "只有当前句", "  ")
	if strings.Contains(seed, "近期可见群聊记录") {
		t.Fatalf("empty recent should use thin seed, got:\n%s", seed)
	}
	if !strings.Contains(seed, "session_id=room-2") || !strings.Contains(seed, "只有当前句") {
		t.Fatalf("thin fallback incomplete:\n%s", seed)
	}
}
