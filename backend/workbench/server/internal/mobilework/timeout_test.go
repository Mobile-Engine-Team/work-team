package mobilework

import (
	"testing"
	"time"
)

func TestTurnTimeoutDefault(t *testing.T) {
	t.Setenv("WORKBENCH_TURN_TIMEOUT", "")
	if got := TurnTimeout(); got != DefaultTurnTimeout {
		t.Fatalf("TurnTimeout()=%v, want %v", got, DefaultTurnTimeout)
	}
}

func TestTurnTimeoutOverride(t *testing.T) {
	t.Setenv("WORKBENCH_TURN_TIMEOUT", "12h")
	if got := TurnTimeout(); got != 12*time.Hour {
		t.Fatalf("TurnTimeout()=%v, want 12h", got)
	}
}

func TestTurnTimeoutInvalidFallsBack(t *testing.T) {
	t.Setenv("WORKBENCH_TURN_TIMEOUT", "nope")
	if got := TurnTimeout(); got != DefaultTurnTimeout {
		t.Fatalf("TurnTimeout()=%v, want default", got)
	}
}
