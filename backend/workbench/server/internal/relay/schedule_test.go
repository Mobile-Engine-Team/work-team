package relay

import (
	"testing"
	"time"
)

func TestValidateScheduleEveryMin(t *testing.T) {
	err := validateScheduleConfig(map[string]any{
		"event": FactScheduleEvery, "every_seconds": 30, "timezone": "UTC",
	})
	if err == nil {
		t.Fatal("expected min interval error")
	}
}

func TestNextFireCron(t *testing.T) {
	after := time.Date(2026, 12, 4, 8, 0, 0, 0, time.UTC)
	next, err := NextFire(map[string]any{
		"event": FactScheduleCron, "cron": "0 9 * * *", "timezone": "UTC",
	}, after)
	if err != nil {
		t.Fatal(err)
	}
	want := time.Date(2026, 12, 4, 9, 0, 0, 0, time.UTC)
	if !next.Equal(want) {
		t.Fatalf("next=%v want=%v", next, want)
	}
}

func TestNextFireAtConsumed(t *testing.T) {
	at := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	next, err := NextFire(map[string]any{
		"event": FactScheduleAt, "at": at.Format(time.RFC3339), "timezone": "UTC",
	}, at.Add(time.Second))
	if err != nil {
		t.Fatal(err)
	}
	if !next.IsZero() {
		t.Fatalf("expected zero after at consumed, got %v", next)
	}
}

func TestValidateGraphSchedule(t *testing.T) {
	g := Graph{
		Nodes: []Node{
			{ID: "t1", Type: "trigger", Config: map[string]any{
				"event": FactScheduleEvery, "every_seconds": 120, "timezone": "Asia/Shanghai",
			}},
			{ID: "a1", Type: "run", Config: map[string]any{"subject_type": "squad_leader", "prompt": "日报"}},
		},
		Edges: []Edge{{From: "t1", To: "a1"}},
	}
	if err := ValidateGraph(g); err != nil {
		t.Fatal(err)
	}
}
