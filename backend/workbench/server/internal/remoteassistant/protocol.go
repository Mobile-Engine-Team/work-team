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
	Harness   string   `json:"harness"`
	Harnesses []string `json:"harnesses,omitempty"`
	Model     string   `json:"model,omitempty"`
}

type SkillFile struct {
	Name    string `json:"name"`
	Content string `json:"content"`
}

type Task struct {
	ID           string      `json:"id"`
	WorkspaceID  string      `json:"workspace_id,omitempty"`
	AgentID      string      `json:"agent_id,omitempty"`
	Model        string      `json:"model,omitempty"`
	DispatchedAt string      `json:"dispatched_at"`
	Instructions string      `json:"instructions"`
	Input        string      `json:"input"`
	APIToken     string      `json:"api_token,omitempty"`
	Skills       []SkillFile `json:"skills,omitempty"`
}

type Result struct {
	DispatchedAt string `json:"dispatched_at"`
	Output       string `json:"output"`
	Error        string `json:"error"`
}
