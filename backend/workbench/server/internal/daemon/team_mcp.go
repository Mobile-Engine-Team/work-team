package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"

	"github.com/multica-ai/multica/server/pkg/remotemcp"
)

func (c *Client) resumeApprovedTeamMCP(ctx context.Context, task Task) (string, error) {
	token, err := taskScopedAuthToken(task)
	if err != nil {
		return "", nil
	}
	var result struct{ State string }
	err = c.postJSONWithToken(ctx, "/api/workbench/run-team-mcp/approved", token, struct{}{}, &result)
	var failure *requestError
	switch {
	case err == nil:
		return result.State, nil
	case errors.As(err, &failure) && failure.StatusCode == http.StatusNotFound:
		return "", nil
	default:
		return "", errors.New("无法恢复已批准的团队 MCP 外发，请查看确认记录")
	}
}

func (c *Client) startTeamMCP(setupCtx, lifetimeCtx context.Context, task Task, logger *slog.Logger) (json.RawMessage, []*pluginHookMCPSet) {
	token, err := taskScopedAuthToken(task)
	if err != nil {
		return nil, nil
	}
	const root = "/api/workbench/run-team-mcp"
	var bindings []struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	}
	if err := c.getJSONWithToken(setupCtx, root, token, &bindings); err != nil {
		var failure *requestError
		if !errors.As(err, &failure) || failure.StatusCode != 404 {
			logger.Warn("could not read team MCP bindings", "error", err)
		}
		return nil, nil
	}
	var config json.RawMessage
	var brokers []*pluginHookMCPSet
	for _, binding := range bindings {
		path := root + "/" + url.PathEscape(binding.ID) + "/tools"
		var available []remotemcp.Tool
		if err := c.getJSONWithToken(setupCtx, path, token, &available); err != nil {
			logger.Warn("could not list team MCP tools", "instance", binding.Name, "error", err)
			continue
		}
		tools := make([]PluginHookTool, 0, len(available))
		for _, tool := range available {
			tools = append(tools, PluginHookTool{
				Name: tool.Name, Description: tool.Description, InputSchema: tool.InputSchema,
				InstallationID: tool.Name, HookKey: tool.SchemaDigest,
			})
		}
		invoke := func(ctx context.Context, _, name, digest string, arguments json.RawMessage) (json.RawMessage, error) {
			body := struct {
				Name         string          `json:"name"`
				SchemaDigest string          `json:"schema_digest"`
				Arguments    json.RawMessage `json:"arguments"`
			}{name, digest, arguments}
			var result json.RawMessage
			if err := c.postJSONWithToken(ctx, path, token, body, &result); err != nil {
				return nil, errors.New("团队 MCP 工具不可用或当前运行权限已收回")
			}
			return result, nil
		}
		fragment, broker, err := startTaskToolMCP(lifetimeCtx, task.ID, "team-"+binding.Name, tools, invoke, true, logger)
		if err != nil {
			logger.Warn("could not start team MCP broker", "instance", binding.Name, "error", err)
			continue
		}
		if broker == nil {
			continue
		}
		merged, err := mergeTaskRemoteMCPConfig(config, fragment)
		if err != nil {
			broker.Close()
			logger.Warn("could not merge team MCP broker", "instance", binding.Name, "error", err)
			continue
		}
		config = merged
		brokers = append(brokers, broker)
	}
	return config, brokers
}
