package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"strings"

	"github.com/multica-ai/multica/server/internal/cli"
	"github.com/multica-ai/multica/server/internal/projectplan"
	"github.com/spf13/cobra"
)

var blueprintCmd = &cobra.Command{Use: "blueprint", Short: "Read and edit project blueprint drafts"}
var blueprintGetCmd = &cobra.Command{Use: "get <project-id>", Short: "Get the current blueprint draft", Args: exactArgs(1), RunE: runBlueprintGet}
var blueprintUpdateCmd = &cobra.Command{Use: "update <project-id>", Short: "Save a blueprint draft with revision checking", Args: exactArgs(1), RunE: runBlueprintUpdate}
var searchCmd = &cobra.Command{Use: "search <keyword>", Short: "Search visible tasks, projects, sessions, messages and people", Args: exactArgs(1), RunE: runWorkspaceSearch}

func init() {
	blueprintCmd.GroupID = groupCore
	searchCmd.GroupID = groupCore
	rootCmd.AddCommand(blueprintCmd, searchCmd)
	blueprintCmd.AddCommand(blueprintGetCmd, blueprintUpdateCmd)
	blueprintGetCmd.Flags().Bool("create", false, "Initialize a draft if needed (requires edit permission)")
	blueprintUpdateCmd.Flags().String("graph-file", "", "UTF-8 JSON graph file inside the working directory (required)")
	blueprintUpdateCmd.Flags().Int("revision", -1, "Expected draft revision (required)")
}
func runBlueprintGet(cmd *cobra.Command, args []string) error {
	client, err := newAPIClient(cmd)
	if err != nil {
		return err
	}
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()
	var result map[string]any
	path := "/api/projects/" + url.PathEscape(args[0]) + "/blueprint/draft"
	create, _ := cmd.Flags().GetBool("create")
	if create {
		err = client.PostJSON(ctx, path, map[string]any{}, &result)
	} else {
		err = client.GetJSON(ctx, path, &result)
	}
	if err != nil {
		return err
	}
	return cli.PrintJSON(os.Stdout, result)
}
func runBlueprintUpdate(cmd *cobra.Command, args []string) error {
	revision, _ := cmd.Flags().GetInt("revision")
	if revision < 0 {
		return fmt.Errorf("--revision is required; read the draft first")
	}
	path, _ := cmd.Flags().GetString("graph-file")
	if path == "" {
		return fmt.Errorf("--graph-file is required")
	}
	if err := ensureFileFlagWithinWorkdir(cmd, "graph-file", "graph", path); err != nil {
		return err
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	var graph projectplan.Graph
	if err = json.Unmarshal(raw, &graph); err != nil {
		return fmt.Errorf("invalid graph JSON: %w", err)
	}
	if err = graph.Validate(); err != nil {
		return err
	}
	client, err := newAPIClient(cmd)
	if err != nil {
		return err
	}
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()
	var result map[string]any
	if err = client.PutJSON(ctx, "/api/projects/"+url.PathEscape(args[0])+"/blueprint/draft", map[string]any{"expected_revision": revision, "graph": graph}, &result); err != nil {
		return err
	}
	return cli.PrintJSON(os.Stdout, result)
}
func runWorkspaceSearch(cmd *cobra.Command, args []string) error {
	q := strings.TrimSpace(args[0])
	if q == "" || len([]rune(q)) > 200 {
		return fmt.Errorf("keyword must contain 1 to 200 characters")
	}
	client, err := newAPIClient(cmd)
	if err != nil {
		return err
	}
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()
	var result []map[string]any
	if err = client.GetJSON(ctx, "/api/workbench/search?q="+url.QueryEscape(q), &result); err != nil {
		return err
	}
	return cli.PrintJSON(os.Stdout, result)
}
