package remoteassistant

import "time"

const (
	Provider          = "team_remote"
	TokenPrefix       = "wtr_"
	HeartbeatInterval = 10 * time.Second
	LeaseSeconds      = 35
	MaxPayload        = 2 << 20
)

type Capabilities struct {
	Harness string `json:"harness"`
	Model   string `json:"model,omitempty"`
}

type Task struct {
	ID           string `json:"id"`
	DispatchedAt string `json:"dispatched_at"`
	Instructions string `json:"instructions"`
	Input        string `json:"input"`
}

type Result struct {
	DispatchedAt string `json:"dispatched_at"`
	Output       string `json:"output"`
	Error        string `json:"error"`
}
