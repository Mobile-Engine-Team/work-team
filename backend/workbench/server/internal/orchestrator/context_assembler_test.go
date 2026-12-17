package orchestrator

import (
	"strings"
	"testing"
	"time"
)

func TestAssembleTopicWindowPreservesReplyChainAndStopsAtGap(t *testing.T) {
	base := time.Date(2026, 12, 17, 9, 0, 0, 0, time.UTC)
	msgs := []RoomMessage{
		{ID: "m1", Sender: "Alice", Content: "昨天的旧话题", CreatedAt: base.Add(-4 * time.Hour)},
		{ID: "m2", Sender: "Alice", Content: "我们确认一下发布口径：必须支持双模式权限", CreatedAt: base.Add(-3 * time.Hour)},
		{ID: "m3", Sender: "Bob", Content: "中午吃什么", CreatedAt: base.Add(-2 * time.Hour)},
		{ID: "m4", Sender: "Alice", Content: "继续上午发布方案，下午 3 点冻结", CreatedAt: base},
		{ID: "m5", Sender: "Bob", Content: "收到，我来跟进验收", CreatedAt: base.Add(2 * time.Minute)},
		{ID: "m6", Sender: "Carol", Content: "确认按双模式落地", CreatedAt: base.Add(4 * time.Minute)},
		{ID: "m7", Sender: "Alice", ReplyToID: "m2", Content: "把这条转成正式任务", CreatedAt: base.Add(5 * time.Minute)},
	}

	window := AssembleTopicWindow(msgs, "m7", TopicWindowOptions{
		MaxGap:      45 * time.Minute,
		MaxRunes:    4000,
		MinMessages: 3,
	})

	ids := make([]string, 0, len(window))
	for _, m := range window {
		ids = append(ids, m.ID)
	}
	joined := strings.Join(ids, ",")
	if !strings.Contains(joined, "m2") {
		t.Fatalf("expected reply chain ancestor m2 to be preserved, got %s", joined)
	}
	if strings.Contains(joined, "m1") || strings.Contains(joined, "m3") {
		t.Fatalf("expected unrelated pre-gap messages m1/m3 to be excluded, got %s", joined)
	}
	if !strings.Contains(joined, "m4") || !strings.Contains(joined, "m7") {
		t.Fatalf("expected current topic messages m4..m7 to be included, got %s", joined)
	}
}

func TestExtractQueryTermsIncludesTwoCharChineseConcepts(t *testing.T) {
	terms := ExtractQueryTerms("查一下 权限 管控 和 MKT-102 蓝图")
	has := func(target string) bool {
		for _, item := range terms {
			if item == target {
				return true
			}
		}
		return false
	}
	for _, want := range []string{"权限", "管控", "mkt-102", "蓝图"} {
		if !has(want) {
			t.Fatalf("expected term %q in %v", want, terms)
		}
	}
}

func TestRankContextCandidatesBalancesRecencyAndDiversity(t *testing.T) {
	now := time.Date(2026, 12, 17, 10, 0, 0, 0, time.UTC)
	items := []ContextCandidate{
		{ID: "1", SourceKey: "room-a", BaseScore: 5, UpdatedAt: now.Add(-1 * time.Hour)},
		{ID: "2", SourceKey: "room-a", BaseScore: 5, UpdatedAt: now.Add(-2 * time.Hour)},
		{ID: "3", SourceKey: "room-a", BaseScore: 5, UpdatedAt: now.Add(-3 * time.Hour)},
		{ID: "4", SourceKey: "room-b", BaseScore: 4, UpdatedAt: now.Add(-1 * time.Hour)},
	}
	ranked := RankContextCandidates(items, now, 3, 2)
	if len(ranked) != 3 {
		t.Fatalf("expected 3 results, got %d", len(ranked))
	}
	if ranked[2].SourceKey != "room-b" {
		t.Fatalf("expected room-b to be selected due to diversity cap, got %+v", ranked)
	}
}
