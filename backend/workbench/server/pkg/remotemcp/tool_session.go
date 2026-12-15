package remotemcp

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
)

// ToolSession keeps the upstream endpoint, headers and session ID server-side.
type ToolSession struct {
	client    *http.Client
	endpoint  *url.URL
	headers   http.Header
	sessionID string
}

func (s *ToolSession) Close() {
	s.client.CloseIdleConnections()
}

func (s *ToolSession) CallTool(ctx context.Context, name string, arguments json.RawMessage) (json.RawMessage, error) {
	response, _, err := call(ctx, s.client, s.endpoint, s.headers, s.sessionID, map[string]any{
		"jsonrpc": "2.0", "id": 3, "method": "tools/call",
		"params": map[string]any{"name": name, "arguments": arguments},
	})
	if err != nil {
		return nil, err
	}
	var result struct {
		Content           []json.RawMessage `json:"content"`
		StructuredContent map[string]any    `json:"structuredContent,omitempty"`
		IsError           bool              `json:"isError,omitempty"`
	}
	if err := json.Unmarshal(response.Result, &result); err != nil || (result.Content == nil && result.StructuredContent == nil) {
		return nil, errors.New("invalid MCP tool result")
	}
	return json.Marshal(result)
}
