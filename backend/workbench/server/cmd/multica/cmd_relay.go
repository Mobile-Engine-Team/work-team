package main

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"strings"

	"github.com/spf13/cobra"

	"github.com/multica-ai/multica/server/internal/cli"
)

// Workspace-global auto-relay automations (create / list / update via dialogue skill).
var relayCmd = &cobra.Command{
	Use:   "relay",
	Short: "Manage workspace auto-relay automations",
	Long: `Create and manage workspace-global automatic tasks.

Triggers listen for room/issue facts; actions notify a member or request an
agent run (prompt required). Chat messages stay read-only — this command never
posts to a room.`,
}

var relayListCmd = &cobra.Command{
	Use:   "list",
	Short: "List automations (optionally filter by squad)",
	RunE:  runRelayList,
}

var relayGetCmd = &cobra.Command{
	Use:   "get <id>",
	Short: "Get one automation",
	Args:  exactArgs(1),
	RunE:  runRelayGet,
}

var relayCreateCmd = &cobra.Command{
	Use:   "create",
	Short: "Create a workspace automation",
	RunE:  runRelayCreate,
}

var relayUpdateCmd = &cobra.Command{
	Use:   "update <id>",
	Short: "Update title / graph / enabled",
	Args:  exactArgs(1),
	RunE:  runRelayUpdate,
}

var relayEnableCmd = &cobra.Command{
	Use:   "enable <id>",
	Short: "Enable an automation",
	Args:  exactArgs(1),
	RunE:  func(cmd *cobra.Command, args []string) error { return runRelaySetEnabled(cmd, args[0], true) },
}

var relayDisableCmd = &cobra.Command{
	Use:   "disable <id>",
	Short: "Disable an automation",
	Args:  exactArgs(1),
	RunE:  func(cmd *cobra.Command, args []string) error { return runRelaySetEnabled(cmd, args[0], false) },
}

var relayRunsCmd = &cobra.Command{
	Use:   "runs <id>",
	Short: "List recent runs for an automation",
	Args:  exactArgs(1),
	RunE:  runRelayRuns,
}

var relayDeleteCmd = &cobra.Command{
	Use:   "delete <id>",
	Short: "Delete an automation",
	Args:  exactArgs(1),
	RunE:  runRelayDelete,
}

func init() {
	relayCmd.GroupID = groupCore
	rootCmd.AddCommand(relayCmd)

	relayCmd.AddCommand(relayListCmd)
	relayCmd.AddCommand(relayGetCmd)
	relayCmd.AddCommand(relayCreateCmd)
	relayCmd.AddCommand(relayUpdateCmd)
	relayCmd.AddCommand(relayEnableCmd)
	relayCmd.AddCommand(relayDisableCmd)
	relayCmd.AddCommand(relayRunsCmd)
	relayCmd.AddCommand(relayDeleteCmd)

	relayListCmd.Flags().String("squad", "", "Filter by squad id")
	relayListCmd.Flags().String("output", "table", "Output format: table or json")

	relayGetCmd.Flags().String("output", "json", "Output format: table or json")

	relayCreateCmd.Flags().String("squad", "", "Optional squad id (only if subject-type=squad_leader)")
	relayCreateCmd.Flags().String("title", "", "Title (required)")
	relayCreateCmd.Flags().String("trigger", "room.message_created", "Trigger fact type")
	relayCreateCmd.Flags().String("keyword", "", "Keyword filter (room/comment content)")
	relayCreateCmd.Flags().String("room", "", "Optional room id to bind")
	relayCreateCmd.Flags().String("issue", "", "Optional issue id to bind")
	relayCreateCmd.Flags().String("action", "run", "Action: notify or run")
	relayCreateCmd.Flags().String("member", "", "Member user id (for notify)")
	relayCreateCmd.Flags().String("agent", "", "Agent id (for run)")
	relayCreateCmd.Flags().String("subject-type", "", "run subject: agent | squad_leader")
	relayCreateCmd.Flags().String("prompt", "", "Prompt for run action (required when action=run)")
	relayCreateCmd.Flags().String("message", "", "Notification message template")
	relayCreateCmd.Flags().String("at", "", "One-shot time RFC3339 (schedule.at)")
	relayCreateCmd.Flags().Int("every-seconds", 0, "Interval seconds (schedule.every, min 60)")
	relayCreateCmd.Flags().String("cron", "", "Five-field cron (schedule.cron)")
	relayCreateCmd.Flags().String("timezone", "UTC", "Timezone for schedule triggers")
	relayCreateCmd.Flags().String("output", "json", "Output format: table or json")

	relayUpdateCmd.Flags().String("title", "", "New title")
	relayUpdateCmd.Flags().Int("revision", -1, "Expected revision (required)")
	relayUpdateCmd.Flags().String("output", "json", "Output format: table or json")

	relayRunsCmd.Flags().String("output", "json", "Output format: table or json")
}

func runRelayList(cmd *cobra.Command, _ []string) error {
	client, err := newAPIClient(cmd)
	if err != nil {
		return err
	}
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()
	path := "/api/workbench/relay/automations"
	if squad, _ := cmd.Flags().GetString("squad"); strings.TrimSpace(squad) != "" {
		path += "?squad=" + url.QueryEscape(strings.TrimSpace(squad))
	}
	var resp struct {
		Automations []map[string]any `json:"automations"`
	}
	if err := client.GetJSON(ctx, path, &resp); err != nil {
		return fmt.Errorf("list relay: %w", err)
	}
	output, _ := cmd.Flags().GetString("output")
	if output != "table" {
		return cli.PrintJSON(os.Stdout, resp.Automations)
	}
	rows := make([][]string, 0, len(resp.Automations))
	for _, a := range resp.Automations {
		rows = append(rows, []string{
			fmt.Sprint(a["id"]),
			fmt.Sprint(a["title"]),
			fmt.Sprint(a["squad_id"]),
			fmt.Sprint(a["enabled"]),
			fmt.Sprint(a["revision"]),
		})
	}
	cli.PrintTable(os.Stdout, []string{"ID", "TITLE", "SQUAD", "ENABLED", "REV"}, rows)
	return nil
}

func runRelayGet(cmd *cobra.Command, args []string) error {
	client, err := newAPIClient(cmd)
	if err != nil {
		return err
	}
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()
	var a map[string]any
	if err := client.GetJSON(ctx, "/api/workbench/relay/automations/"+args[0], &a); err != nil {
		return fmt.Errorf("get relay: %w", err)
	}
	return cli.PrintJSON(os.Stdout, a)
}

func runRelayCreate(cmd *cobra.Command, _ []string) error {
	client, err := newAPIClient(cmd)
	if err != nil {
		return err
	}
	squad, _ := cmd.Flags().GetString("squad")
	title, _ := cmd.Flags().GetString("title")
	if strings.TrimSpace(title) == "" {
		return fmt.Errorf("--title is required")
	}
	action, _ := cmd.Flags().GetString("action")
	prompt, _ := cmd.Flags().GetString("prompt")
	subject, _ := cmd.Flags().GetString("subject-type")
	agent, _ := cmd.Flags().GetString("agent")
	if action == "run" && strings.TrimSpace(prompt) == "" {
		return fmt.Errorf("--prompt is required when --action=run")
	}
	if action == "run" && strings.TrimSpace(subject) != "squad_leader" && strings.TrimSpace(agent) == "" {
		return fmt.Errorf("--agent is required when --action=run (unless --subject-type=squad_leader with --squad)")
	}
	if strings.TrimSpace(subject) == "squad_leader" && strings.TrimSpace(squad) == "" {
		return fmt.Errorf("--squad is required when --subject-type=squad_leader")
	}
	every, _ := cmd.Flags().GetInt("every-seconds")
	body := map[string]any{
		"squad_id":      strings.TrimSpace(squad),
		"title":         strings.TrimSpace(title),
		"trigger":       relayFlag(cmd, "trigger"),
		"keyword":       relayFlag(cmd, "keyword"),
		"room_id":       relayFlag(cmd, "room"),
		"issue_id":      relayFlag(cmd, "issue"),
		"action":        action,
		"member_id":     relayFlag(cmd, "member"),
		"agent_id":      relayFlag(cmd, "agent"),
		"subject_type":  relayFlag(cmd, "subject-type"),
		"prompt":        prompt,
		"message":       relayFlag(cmd, "message"),
		"at":            relayFlag(cmd, "at"),
		"every_seconds": every,
		"cron":          relayFlag(cmd, "cron"),
		"timezone":      relayFlag(cmd, "timezone"),
	}
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()
	var created map[string]any
	if err := client.PostJSON(ctx, "/api/workbench/relay/automations", body, &created); err != nil {
		return fmt.Errorf("create relay: %w", err)
	}
	return cli.PrintJSON(os.Stdout, created)
}

func runRelayUpdate(cmd *cobra.Command, args []string) error {
	client, err := newAPIClient(cmd)
	if err != nil {
		return err
	}
	rev, _ := cmd.Flags().GetInt("revision")
	if rev < 0 {
		return fmt.Errorf("--revision is required")
	}
	body := map[string]any{"revision": rev}
	if title := relayFlag(cmd, "title"); title != "" {
		body["title"] = title
	}
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()
	var updated map[string]any
	if err := client.PutJSON(ctx, "/api/workbench/relay/automations/"+args[0], body, &updated); err != nil {
		return fmt.Errorf("update relay: %w", err)
	}
	return cli.PrintJSON(os.Stdout, updated)
}

func runRelaySetEnabled(cmd *cobra.Command, id string, enabled bool) error {
	client, err := newAPIClient(cmd)
	if err != nil {
		return err
	}
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()
	var current map[string]any
	if err := client.GetJSON(ctx, "/api/workbench/relay/automations/"+id, &current); err != nil {
		return fmt.Errorf("get relay: %w", err)
	}
	rev, _ := current["revision"].(float64)
	body := map[string]any{"enabled": enabled, "revision": int(rev)}
	var updated map[string]any
	if err := client.PutJSON(ctx, "/api/workbench/relay/automations/"+id, body, &updated); err != nil {
		return fmt.Errorf("set enabled: %w", err)
	}
	return cli.PrintJSON(os.Stdout, updated)
}

func runRelayRuns(cmd *cobra.Command, args []string) error {
	client, err := newAPIClient(cmd)
	if err != nil {
		return err
	}
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()
	var resp map[string]any
	if err := client.GetJSON(ctx, "/api/workbench/relay/automations/"+args[0]+"/runs", &resp); err != nil {
		return fmt.Errorf("list runs: %w", err)
	}
	return cli.PrintJSON(os.Stdout, resp)
}

func runRelayDelete(cmd *cobra.Command, args []string) error {
	client, err := newAPIClient(cmd)
	if err != nil {
		return err
	}
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()
	var resp map[string]any
	if err := client.DeleteJSONResponse(ctx, "/api/workbench/relay/automations/"+args[0], &resp); err != nil {
		return fmt.Errorf("delete relay: %w", err)
	}
	return cli.PrintJSON(os.Stdout, resp)
}

func relayFlag(cmd *cobra.Command, name string) string {
	v, _ := cmd.Flags().GetString(name)
	return strings.TrimSpace(v)
}
