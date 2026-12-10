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

// Collaboration sessions (rooms). Chat messages are read-only via `session messages`.
var sessionCmd = &cobra.Command{
	Use:   "session",
	Short: "Work with collaboration sessions (rooms)",
	Long: `Query and manage collaboration sessions.

Message history is read-only: use "session messages" to list messages.
There is no CLI command to send or edit chat messages.`,
}

var sessionListCmd = &cobra.Command{
	Use:   "list",
	Short: "List collaboration sessions visible to you",
	RunE:  runSessionList,
}

var sessionGetCmd = &cobra.Command{
	Use:   "get <id>",
	Short: "Get session details (includes linked tasks)",
	Args:  exactArgs(1),
	RunE:  runSessionGet,
}

var sessionCreateCmd = &cobra.Command{
	Use:   "create",
	Short: "Create a collaboration session",
	RunE:  runSessionCreate,
}

var sessionUpdateCmd = &cobra.Command{
	Use:   "update <id>",
	Short: "Update session title or members",
	Args:  exactArgs(1),
	RunE:  runSessionUpdate,
}

var sessionMessagesCmd = &cobra.Command{
	Use:   "messages <id>",
	Short: "List session messages (read-only)",
	Long: `List messages in a collaboration session.

Read-only: this command never sends, edits, or deletes messages.
Use product UI / APIs for speaking in a session.`,
	Args: exactArgs(1),
	RunE: runSessionMessages,
}

func init() {
	sessionCmd.GroupID = groupCore
	rootCmd.AddCommand(sessionCmd)

	sessionCmd.AddCommand(sessionListCmd)
	sessionCmd.AddCommand(sessionGetCmd)
	sessionCmd.AddCommand(sessionCreateCmd)
	sessionCmd.AddCommand(sessionUpdateCmd)
	sessionCmd.AddCommand(sessionMessagesCmd)

	sessionCmd.PersistentFlags().String("kind", "room", "Session source: room, agent-chat, workbench or all (list only)")
	sessionListCmd.Flags().String("q", "", "Search title or message text")
	sessionListCmd.Flags().String("output", "table", "Output format: table or json")
	sessionListCmd.Flags().Bool("full-id", false, "Show full UUIDs in table output")

	sessionGetCmd.Flags().String("output", "json", "Output format: table or json")

	sessionCreateCmd.Flags().String("title", "", "Session title (required)")
	sessionCreateCmd.Flags().String("kind", "group", "Session kind: direct or group")
	sessionCreateCmd.Flags().StringSlice("member", nil, "Member user id (repeatable)")
	sessionCreateCmd.Flags().StringSlice("agent", nil, "Agent id to invite (repeatable; group only)")
	sessionCreateCmd.Flags().String("project", "", "Optional project id")
	sessionCreateCmd.Flags().String("output", "json", "Output format: table or json")

	sessionUpdateCmd.Flags().String("title", "", "New title (required)")
	sessionUpdateCmd.Flags().Int("revision", -1, "Expected revision (required for concurrency)")
	sessionUpdateCmd.Flags().StringSlice("member", nil, "Replacement member user ids")
	sessionUpdateCmd.Flags().StringSlice("add-agent", nil, "Agent ids to add")
	sessionUpdateCmd.Flags().StringSlice("remove-agent", nil, "Agent ids to remove")
	sessionUpdateCmd.Flags().String("project", "", "Project id (empty clears when supported by server)")
	sessionUpdateCmd.Flags().String("output", "json", "Output format: table or json")

	sessionMessagesCmd.Flags().Int("limit", 50, "Maximum messages to return (from the end)")
	sessionMessagesCmd.Flags().String("output", "json", "Output format: table or json")
}

func runSessionList(cmd *cobra.Command, _ []string) error {
	client, err := newAPIClient(cmd)
	if err != nil {
		return err
	}
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()

	kind, _ := cmd.Flags().GetString("kind")
	path := "/api/workbench/rooms"
	if kind != "room" {
		path = "/api/workbench/sessions?kind=" + url.QueryEscape(kind)
	}
	if q, _ := cmd.Flags().GetString("q"); strings.TrimSpace(q) != "" {
		sep := "?"
		if strings.Contains(path, "?") {
			sep = "&"
		}
		path += sep + "q=" + url.QueryEscape(strings.TrimSpace(q))
	}
	var rooms []map[string]any
	if err := client.GetJSON(ctx, path, &rooms); err != nil {
		return fmt.Errorf("list sessions: %w", err)
	}
	output, _ := cmd.Flags().GetString("output")
	if output != "table" {
		return cli.PrintJSON(os.Stdout, rooms)
	}
	fullID, _ := cmd.Flags().GetBool("full-id")
	rows := make([][]string, 0, len(rooms))
	for _, room := range rooms {
		rows = append(rows, []string{
			displayID(strVal(room, "id"), fullID),
			strVal(room, "title"),
			strVal(room, "kind"),
			numVal(room, "unread"),
			strVal(room, "latest"),
		})
	}
	cli.PrintTable(os.Stdout, []string{"ID", "TITLE", "KIND", "UNREAD", "LATEST"}, rows)
	return nil
}

func runSessionGet(cmd *cobra.Command, args []string) error {
	kind, _ := cmd.Flags().GetString("kind")
	if kind != "room" {
		return printPrivateSession(cmd, args[0], kind)
	}
	client, err := newAPIClient(cmd)
	if err != nil {
		return err
	}
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()

	var room map[string]any
	if err := client.GetJSON(ctx, "/api/workbench/rooms/"+args[0], &room); err != nil {
		return fmt.Errorf("get session: %w", err)
	}
	// Detail payloads can be large; default JSON omits raw message bodies unless requested via messages.
	if msgs, ok := room["messages"].([]any); ok {
		room["message_count"] = len(msgs)
		delete(room, "messages")
	}
	output, _ := cmd.Flags().GetString("output")
	if output != "table" {
		return cli.PrintJSON(os.Stdout, room)
	}
	fmt.Fprintf(os.Stdout, "ID\t%s\nTITLE\t%s\nKIND\t%s\nMESSAGES\t%s\n",
		strVal(room, "id"), strVal(room, "title"), strVal(room, "kind"), numVal(room, "message_count"))
	return nil
}

func runSessionCreate(cmd *cobra.Command, _ []string) error {
	client, err := newAPIClient(cmd)
	if err != nil {
		return err
	}
	title, _ := cmd.Flags().GetString("title")
	title = strings.TrimSpace(title)
	if title == "" {
		return fmt.Errorf("--title is required")
	}
	kind, _ := cmd.Flags().GetString("kind")
	members, _ := cmd.Flags().GetStringSlice("member")
	agents, _ := cmd.Flags().GetStringSlice("agent")
	if len(members) == 0 && len(agents) == 0 {
		return fmt.Errorf("provide at least one --member or --agent")
	}
	body := map[string]any{
		"title":     title,
		"kind":      kind,
		"members":   members,
		"agent_ids": agents,
	}
	if project, _ := cmd.Flags().GetString("project"); strings.TrimSpace(project) != "" {
		body["project_id"] = strings.TrimSpace(project)
	}
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()
	var created map[string]any
	if err := client.PostJSON(ctx, "/api/workbench/rooms", body, &created); err != nil {
		return fmt.Errorf("create session: %w", err)
	}
	return printSessionResult(cmd, created)
}

func runSessionUpdate(cmd *cobra.Command, args []string) error {
	client, err := newAPIClient(cmd)
	if err != nil {
		return err
	}
	title, _ := cmd.Flags().GetString("title")
	title = strings.TrimSpace(title)
	if title == "" {
		return fmt.Errorf("--title is required")
	}
	revision, _ := cmd.Flags().GetInt("revision")
	if revision < 0 {
		return fmt.Errorf("--revision is required")
	}
	body := map[string]any{
		"title":    title,
		"revision": revision,
	}
	if cmd.Flags().Changed("member") {
		members, _ := cmd.Flags().GetStringSlice("member")
		body["members"] = members
	}
	if add, _ := cmd.Flags().GetStringSlice("add-agent"); len(add) > 0 {
		body["add_agents"] = add
	}
	if remove, _ := cmd.Flags().GetStringSlice("remove-agent"); len(remove) > 0 {
		body["remove_agents"] = remove
	}
	if cmd.Flags().Changed("project") {
		project, _ := cmd.Flags().GetString("project")
		body["project_id"] = project
	}
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()
	var updated map[string]any
	if err := client.PutJSON(ctx, "/api/workbench/rooms/"+args[0], body, &updated); err != nil {
		return fmt.Errorf("update session: %w", err)
	}
	return printSessionResult(cmd, updated)
}

func runSessionMessages(cmd *cobra.Command, args []string) error {
	kind, _ := cmd.Flags().GetString("kind")
	if kind != "room" {
		return printPrivateSession(cmd, args[0], kind)
	}
	client, err := newAPIClient(cmd)
	if err != nil {
		return err
	}
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()

	var room map[string]any
	if err := client.GetJSON(ctx, "/api/workbench/rooms/"+args[0], &room); err != nil {
		return fmt.Errorf("read session messages: %w", err)
	}
	raw, _ := room["messages"].([]any)
	limit, _ := cmd.Flags().GetInt("limit")
	if limit <= 0 {
		limit = 50
	}
	if len(raw) > limit {
		raw = raw[len(raw)-limit:]
	}
	messages := make([]map[string]any, 0, len(raw))
	for _, item := range raw {
		msg, ok := item.(map[string]any)
		if !ok {
			continue
		}
		// Keep a compact, read-only projection for agents.
		entry := map[string]any{
			"id":         strVal(msg, "id"),
			"sender_id":  strVal(msg, "sender_id"),
			"content":    strVal(msg, "content"),
			"created_at": strVal(msg, "created_at"),
		}
		if work, ok := msg["work"].(map[string]any); ok {
			entry["work_status"] = strVal(work, "status")
			if answer := strVal(work, "answer"); answer != "" {
				entry["work_answer"] = answer
			}
		}
		if agent, ok := msg["agent"].(map[string]any); ok {
			entry["agent_name"] = strVal(agent, "name")
			entry["agent_status"] = strVal(agent, "status")
			if answer := strVal(agent, "answer"); answer != "" {
				entry["agent_answer"] = answer
			}
		}
		messages = append(messages, entry)
	}
	payload := map[string]any{
		"session_id": args[0],
		"title":      strVal(room, "title"),
		"read_only":  true,
		"messages":   messages,
		"note":       "Messages are read-only via workteam CLI. Do not attempt to send or edit chat messages.",
	}
	output, _ := cmd.Flags().GetString("output")
	if output != "table" {
		return cli.PrintJSON(os.Stdout, payload)
	}
	rows := make([][]string, 0, len(messages))
	for _, msg := range messages {
		content := strVal(msg, "content")
		if runes := []rune(content); len(runes) > 80 {
			content = string(runes[:80]) + "…"
		}
		rows = append(rows, []string{strVal(msg, "created_at"), strVal(msg, "sender_id"), content})
	}
	cli.PrintTable(os.Stdout, []string{"CREATED", "SENDER", "CONTENT"}, rows)
	return nil
}

func printSessionResult(cmd *cobra.Command, result map[string]any) error {
	output, _ := cmd.Flags().GetString("output")
	if output != "table" {
		return cli.PrintJSON(os.Stdout, result)
	}
	fmt.Fprintf(os.Stdout, "ID\t%s\n", strVal(result, "id"))
	if title := strVal(result, "title"); title != "" {
		fmt.Fprintf(os.Stdout, "TITLE\t%s\n", title)
	}
	return nil
}

func printPrivateSession(cmd *cobra.Command, id, kind string) error {
	if kind != "agent-chat" && kind != "workbench" {
		return fmt.Errorf("--kind must be room, agent-chat or workbench")
	}
	client, err := newAPIClient(cmd)
	if err != nil {
		return err
	}
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()
	var result map[string]any
	if err = client.GetJSON(ctx, "/api/workbench/sessions/"+url.PathEscape(id)+"?kind="+url.QueryEscape(kind), &result); err != nil {
		return err
	}
	return cli.PrintJSON(os.Stdout, result)
}
