package mobilework

import (
	"os"
	"strings"
	"time"
)

// DefaultTurnTimeout covers long coding runs (multi-hour tool loops).
const DefaultTurnTimeout = 8 * time.Hour

// TurnTimeout is the Work turn budget for coding / tool runs and parent
// workbench / online dispatch. Override with WORKBENCH_TURN_TIMEOUT
// (Go duration, e.g. "12h", "6h30m").
func TurnTimeout() time.Duration {
	if v := strings.TrimSpace(os.Getenv("WORKBENCH_TURN_TIMEOUT")); v != "" {
		if d, err := time.ParseDuration(v); err == nil && d > 0 {
			return d
		}
	}
	return DefaultTurnTimeout
}

// PacketTTL is how long an online work_daemon_input packet stays claimable.
func PacketTTL() time.Duration {
	return TurnTimeout() + time.Hour
}
