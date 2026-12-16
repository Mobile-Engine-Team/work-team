#!/bin/sh
# Assemble exactly the same backend for builds and Go tests.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd -P)
target=${1:?target directory required}
cache=${2:?download cache directory required}
base=7a12304f1473c71e0cee970c773246eaf96abc49
expected=7525deff9e94eccbda10ea80febac0c5f30352df1ba0ee5ab70dabce082201b1
hash256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi; }
archive="$cache/multica-$base.tar.gz"
mkdir -p "$cache" "$target"
if [ ! -f "$archive" ]; then
  download=$(mktemp "$cache/multica-download.XXXXXX")
  trap 'rm -f "$download"' EXIT
  curl --fail --silent --show-error --location --retry 2 \
    -o "$download" "https://codeload.github.com/multica-ai/multica/tar.gz/$base"
  [ "$(hash256 "$download" | cut -d ' ' -f 1)" = "$expected" ] || { echo 'Multica 源码校验失败' >&2; exit 1; }
  mv "$download" "$archive"
fi
[ "$(hash256 "$archive" | cut -d ' ' -f 1)" = "$expected" ] || { echo "Multica 源码校验失败：$archive" >&2; exit 1; }
tar -xzf "$archive" -C "$target" --strip-components 1 "multica-$base/server"
# Do not let git apply discover the enclosing work-team repository.
GIT_CEILING_DIRECTORIES="$(dirname "$target")" git -C "$target" apply --whitespace=nowarn "$root/backend/upstream/demo-v2.patch"
GIT_CEILING_DIRECTORIES="$(dirname "$target")" git -C "$target" apply --whitespace=nowarn "$root/backend/workbench/backend.patch"
GIT_CEILING_DIRECTORIES="$(dirname "$target")" git -C "$target" apply "$root/backend/workbench/mobilework.patch"
GIT_CEILING_DIRECTORIES="$(dirname "$target")" git -C "$target" apply "$root/backend/workbench/experience.patch"
GIT_CEILING_DIRECTORIES="$(dirname "$target")" git -C "$target" apply --whitespace=nowarn "$root/backend/workbench/agent-reply-trigger.patch"
GIT_CEILING_DIRECTORIES="$(dirname "$target")" git -C "$target" apply --whitespace=nowarn "$root/backend/workbench/a2ui-view-fallback.patch"
GIT_CEILING_DIRECTORIES="$(dirname "$target")" git -C "$target" apply --whitespace=nowarn "$root/backend/workbench/issue-owner.patch"
GIT_CEILING_DIRECTORIES="$(dirname "$target")" git -C "$target" apply "$root/backend/workbench/issue-block-reason.patch"
cp -R "$root/backend/workbench/server/." "$target/server/"
# Default LISTEN_ADDR=127.0.0.1 keeps local scripts loopback-only; Docker sets 0.0.0.0.
# Leave profiling and maintenance disabled for the assembled product binary.
python3 - "$target/server" <<'PY'
from pathlib import Path
import sys
server = Path(sys.argv[1])
path = server / "cmd/server/main.go"
source = path.read_text()
old = 'srv := newMainHTTPServer(":"+port, r)'
assert source.count(old) == 1, old
new = '''listenAddr := strings.TrimSpace(os.Getenv("LISTEN_ADDR"))
	if listenAddr == "" {
		listenAddr = "127.0.0.1"
	}
	srv := newMainHTTPServer(listenAddr+":"+port, r)'''
source = source.replace(old, new, 1)
old = """	go func() {
		slog.Info("pprof server starting", "addr", profilingServer.Addr)
		if err := profilingServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			slog.Error("pprof server disabled after startup error", "error", err)
		}
	}()
"""
assert source.count(old) == 1
path.write_text(source.replace(old, ""))

# Workbench's picker can refresh after a CLI login or import. Multica's API
# force flag skips its server cache, but the daemon also memoizes discovery.
# Let a model-list job refresh the Codex memo through the existing enumerator.
def replace_once(source, old, new):
    assert source.count(old) == 1, old
    return source.replace(old, new, 1)

path = server / "cmd/server/router.go"
source = replace_once(path.read_text(), 'r.Post("/api/workbench/conversations", h.WorkbenchConversation)', '''r.Post("/api/workbench/conversations", h.WorkbenchConversation)
            r.Get("/api/workbench/conversations/{id}", h.WorkConversationSettings)
            r.Put("/api/workbench/conversations/{id}", h.WorkConversationSettings)''')
# Relay routes are also in backend.patch; keep assemble idempotent if patch already applied them.
if 'relay/automations' not in source:
    source = replace_once(source, 'r.Post("/api/workbench/squad-room/{id}", h.SquadRoom)', '''r.Post("/api/workbench/squad-room/{id}", h.SquadRoom)
            r.Get("/api/workbench/relay/automations", h.RelayAutomations)
            r.Post("/api/workbench/relay/automations", h.RelayAutomations)
            r.Get("/api/workbench/relay/automations/{id}", h.RelayAutomations)
            r.Put("/api/workbench/relay/automations/{id}", h.RelayAutomations)
            r.Patch("/api/workbench/relay/automations/{id}", h.RelayAutomations)
            r.Delete("/api/workbench/relay/automations/{id}", h.RelayAutomations)
            r.Post("/api/workbench/relay/automations/{id}/trigger", h.RelayAutomationTrigger)
            r.Get("/api/workbench/relay/automations/{id}/runs", h.RelayAutomationRuns)''')
if 'model-catalog' not in source:
    source = replace_once(source, 'r.Put("/api/workbench/preferences", h.MemberPreferences)', '''r.Put("/api/workbench/preferences", h.MemberPreferences)
            r.Get("/api/workbench/model-catalog", h.ModelCatalog)
            r.Post("/api/workbench/model-providers", h.ModelProviders)
            r.Put("/api/workbench/model-providers/{id}", h.ModelProviderItem)
            r.Delete("/api/workbench/model-providers/{id}", h.ModelProviderItem)
            r.Post("/api/workbench/models", h.ModelEntries)
            r.Patch("/api/workbench/models/{id}", h.ModelEntryItem)
            r.Delete("/api/workbench/models/{id}", h.ModelEntryItem)
            r.Post("/api/workbench/runtimes/prune-stale", h.PruneStaleRuntimes)''')
source = replace_once(source, 'r.Post("/api/workbench/models", h.ModelEntries)', """r.Post("/api/workbench/models", h.ModelEntries)
            r.Post("/api/workbench/models/{id}/check", h.CheckCatalogModel)""")
if 'resource-knowledge' not in source:
    source = replace_once(source, 'r.Put("/api/workbench/preferences", h.MemberPreferences)', '''r.Put("/api/workbench/preferences", h.MemberPreferences)
            r.Get("/api/workbench/resource-knowledge", h.ResourceKnowledge)
            r.Put("/api/workbench/resource-knowledge", h.ResourceKnowledge)''')
path.write_text(source)

# After legacy_daemon_ids merge, also fold offline same-machine UUID duplicates
# left by pull/checkout/reinstall without legacy ids.
path = server / "internal/handler/daemon.go"
source = path.read_text()
old = '''\t\tif !isCustom {
\t\t\tregistered, provider := registered, provider
\t\t\tafterCommit = append(afterCommit, func() {
\t\t\t\th.mergeLegacyRuntimes(r, registered, provider, req.LegacyDaemonIDs, mergeOwnerID)
\t\t\t})
\t\t}'''
new = '''\t\tif !isCustom {
\t\t\tregistered, provider := registered, provider
\t\t\tafterCommit = append(afterCommit, func() {
\t\t\t\th.mergeLegacyRuntimes(r, registered, provider, req.LegacyDaemonIDs, mergeOwnerID)
\t\t\t\tif registered.Status == "online" {
\t\t\t\t\th.pruneStaleMachineDuplicates(r, registered.ID, registered.WorkspaceID, mergeOwnerID, provider, registered.CustomName.String, registered.DeviceInfo, registered.Name)
\t\t\t\t}
\t\t\t})
\t\t}'''
if 'pruneStaleMachineDuplicates' not in source:
    source = replace_once(source, old, new)
    path.write_text(source)

# Multica only falls back to macOS ChatGPT/Codex.app bundles for Codex. Windows
# Codex Desktop keeps the CLI under ~/.codex off PATH. Mirror DSH's cross-
# platform desktop discovery so every Windows install sees Codex without a
# per-machine launcher override.
path = server / "internal/daemon/config.go"
source = replace_once(path.read_text(), '''// codexDesktopAppBundlePaths returns candidate macOS app-bundle locations for
// the bundled Codex CLI. OpenAI relocated the Desktop app from Codex.app to
// ChatGPT.app (#5205), then nested the CLI under Resources/codex-cli/bin
// (#8941). Candidates are ordered by install location first (system
// /Applications before user ~/Applications). Within each location the current
// ChatGPT.app nested path is tried before the flat Resources/codex path, which
// is tried before the legacy Codex.app path, so the newest install wins while
// older installs still resolve.
var codexDesktopAppBundlePaths = func() []string {
	paths := []string{
		"/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex",
		"/Applications/ChatGPT.app/Contents/Resources/codex",
		"/Applications/Codex.app/Contents/Resources/codex",
	}
	if home, err := os.UserHomeDir(); err == nil {
		paths = append(paths,
			filepath.Join(home, "Applications", "ChatGPT.app", "Contents", "Resources", "codex-cli", "bin", "codex"),
			filepath.Join(home, "Applications", "ChatGPT.app", "Contents", "Resources", "codex"),
			filepath.Join(home, "Applications", "Codex.app", "Contents", "Resources", "codex"),
		)
	}
	return paths
}
''', '''// codexDesktopAppBundlePaths returns candidate locations for the Codex CLI that
// Desktop installs keep off PATH. Same idea as dshDesktopAppBundlePaths: a
// GUI-launched daemon cannot rely on interactive-shell PATH, and an explicit
// but missing MULTICA_CODEX_PATH stays a hard miss (no silent fallback).
//
// macOS: ChatGPT.app / Codex.app bundle layouts (#5205, #8941).
// Windows: Codex Desktop materializes the CLI under ~/.codex (sandbox-bin /
// plugin appserver / standalone package) instead of installing `codex` onto PATH.
var codexDesktopAppBundlePaths = func() []string {
	home, err := os.UserHomeDir()
	if err != nil {
		home = ""
	}
	return codexDesktopBundlePathsFor(runtime.GOOS, home)
}

// codexDesktopBundlePathsFor builds the candidate list for one platform so the
// Windows layout is assertable from any host, matching dshDesktopBundlePathsFor.
func codexDesktopBundlePathsFor(goos, home string) []string {
	switch goos {
	case "windows":
		if home == "" {
			return nil
		}
		return []string{
			filepath.Join(home, ".codex", ".sandbox-bin", "codex.exe"),
			filepath.Join(home, ".codex", "plugins", ".plugin-appserver", "codex.exe"),
			filepath.Join(home, ".codex", "packages", "standalone", "current", "bin", "codex.exe"),
		}
	default:
		paths := []string{
			"/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex",
			"/Applications/ChatGPT.app/Contents/Resources/codex",
			"/Applications/Codex.app/Contents/Resources/codex",
		}
		if home != "" {
			paths = append(paths,
				filepath.Join(home, "Applications", "ChatGPT.app", "Contents", "Resources", "codex-cli", "bin", "codex"),
				filepath.Join(home, "Applications", "ChatGPT.app", "Contents", "Resources", "codex"),
				filepath.Join(home, "Applications", "Codex.app", "Contents", "Resources", "codex"),
			)
		}
		return paths
	}
}
''')
path.write_text(source)

# The managed Work assistant uses the same Mobile Coder transport as the
# daemon. Keep --yolo so permission prompts cannot stall ManagedMC runs.
path = server / "pkg/agent/agent.go"
source = replace_once(path.read_text(), 'type Config struct {', '''type Config struct {
	// ManagedMC uses only Env and Mobile Coder's configured permission policy.
	// Normal daemon jobs keep their existing inherited environment and flags.
	ManagedMC bool''')
path.write_text(source)
path = server / "pkg/agent/mc.go"
source = replace_once(path.read_text(), 'binary = "mc"', 'binary = "mobile-coder"')
source = replace_once(source, 'args := []string{"run", "--format", "json", "--yolo"}', '''args := []string{"run", "--format", "json", "--yolo"}
	if b.cfg.ManagedMC {
		args = append(args, "--agent", "work", "--title", "Work")
	}''')
source = replace_once(source, 'cmd.Env = buildEnv(b.cfg.Env)', '''if b.cfg.ManagedMC {
		cmd.Env = mergeEnv(nil, b.cfg.Env)
	} else {
		cmd.Env = buildEnv(b.cfg.Env)
	}''')
path.write_text(source)

path = server / "pkg/agent/models.go"
source = replace_once(path.read_text(), '''\tcase "codex":
\t\treturn cachedDiscovery(discoveryCacheKey(providerType, runtimeCmd), func() (Catalog, error) {
\t\t\treturn discoverCodexCatalog(ctx, runtimeCmd), nil
\t\t})''', '''\tcase "codex":
\t\treturn cachedDiscovery(discoveryCacheKey(providerType, runtimeCmd), func() (Catalog, error) {
\t\t\treturn discoverCodexCatalog(ctx, runtimeCmd), nil
\t\t}, ctx.Value(freshModelDiscoveryKey{}) != nil)''')
source = replace_once(source, '''// cachedDiscovery invokes fn and caches the result for modelCacheTTL.''',
'''type freshModelDiscoveryKey struct{}

// WithFreshModelDiscovery lets an interactive model-list job bypass the Codex discovery memo.
func WithFreshModelDiscovery(ctx context.Context) context.Context {
\treturn context.WithValue(ctx, freshModelDiscoveryKey{}, true)
}

// cachedDiscovery invokes fn and caches the result for modelCacheTTL.''')
source = replace_once(source, '''func cachedDiscovery(key string, fn func() (Catalog, error)) (Catalog, error) {
\tmodelCacheMu.Lock()
\tif entry, ok := modelCache[key]; ok && time.Now().Before(entry.expiresAt) {''',
'''func cachedDiscovery(key string, fn func() (Catalog, error), refresh ...bool) (Catalog, error) {
\tmodelCacheMu.Lock()
\tif entry, ok := modelCache[key]; ok && time.Now().Before(entry.expiresAt) &&
\t\t(len(refresh) == 0 || !refresh[0]) {''')
path.write_text(source)

path = server / "internal/daemon/daemon.go"
path.write_text(replace_once(path.read_text(),
    'catalog, err := listModels(ctx, rt.Provider, agent.NewCommand(execPath, fixedArgs))',
    'catalog, err := listModels(agent.WithFreshModelDiscovery(ctx), rt.Provider, agent.NewCommand(execPath, fixedArgs))'))

# Product brand in agent/user-facing strings: Multica → work team.
# CLI command name in prompts/help: multica → workteam. Go identifiers stay.
import re

def brand_text(text: str) -> str:
    def rewrite(value: str) -> str:
        value = value.replace("Multica's", "work team's")
        value = value.replace("Multica CLI", "workteam CLI").replace("Multica", "work team")
        value = value.replace("`multica.exe", "`workteam.exe").replace("`multica", "`workteam")
        value = value.replace("multica CLI", "workteam CLI").replace("multica.exe", "workteam.exe")
        return value

    tokens = r'//[^\n]*|/\*[\s\S]*?\*/|`[^`]*`|"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\''
    return re.sub(tokens, lambda m: rewrite(m[0]) if m[0][0] in ('"', '`') else m[0], text)

brand_files = [
    "internal/daemon/prompt.go",
    "internal/daemon/prompt_test.go",
    "internal/daemon/execenv/runtime_config_sections.go",
    "internal/daemon/execenv/runtime_config_kind_test.go",
    "internal/daemon/execenv/runtime_config_test.go",
    "internal/daemon/execenv/execenv_test.go",
    "internal/daemon/execenv/reply_instructions_shell_test.go",
    "internal/qoderruntime/prompt.go",
    "internal/handler/agent_builder.go",
    "pkg/agent/pi_invocation_test.go",
    "pkg/agent/pi_invocation_windows_test.go",
    "cmd/multica/main.go",
    "cmd/multica/help.go",
    "cmd/multica/cmd_version.go",
]
for rel in brand_files:
    path = server / rel
    if path.is_file():
        path.write_text(brand_text(path.read_text()))

shell_stub = server / "internal/daemon/execenv/reply_instructions_shell_test.go"
if shell_stub.is_file():
    shell_stub.write_text(
        shell_stub.read_text().replace('name, body := "multica"', 'name, body := "workteam"')
    )

# Cobra root command becomes `workteam` (package path stays cmd/multica).
main = server / "cmd/multica/main.go"
if main.is_file():
    source = main.read_text()
    source = replace_once(source, 'Use:           "multica"', 'Use:           "workteam"')
    source = replace_once(
        source,
        'rootCmd.SetVersionTemplate("multica {{.Version}}\\n")',
        'rootCmd.SetVersionTemplate("workteam {{.Version}}\\n")',
    )
    if 'Use:           "workteam"' not in source:
        raise AssertionError('CLI Use rename failed')
    main.write_text(source)

# Bare CLI name in help/version only — never touch import paths.
help = server / "cmd/multica/help.go"
if help.is_file():
    text = help.read_text()
    text = text.replace("  multica <command>", "  workteam <command>")
    text = text.replace("$ multica ", "$ workteam ")
    text = text.replace('"`multica <command>', '"`workteam <command>')
    text = text.replace('"multica <command>', '"workteam <command>')
    if 'USAGE\n  workteam <command>' not in text:
        raise AssertionError('CLI help rename failed')
    help.write_text(text)

version = server / "cmd/multica/cmd_version.go"
if version.is_file():
    text = version.read_text()
    text = replace_once(
        text,
        'fmt.Printf("multica %s (commit: %s, built: %s)\\n", version, commit, date)',
        'fmt.Printf("workteam %s (commit: %s, built: %s)\\n", version, commit, date)',
    )
    version.write_text(text)

mika = server / "internal/service/builtin_agents/mika/INSTRUCTIONS.md"
if mika.is_file():
    text = mika.read_text().replace("Multica's", "work team's")
    text = text.replace("Multica CLI", "workteam CLI").replace("Multica", "work team")
    text = text.replace("`multica", "`workteam").replace("multica CLI", "workteam CLI")
    mika.write_text(text)
PY
python3 "$root/backend/online_hooks.py" "$target/server"
python3 "$root/backend/workbench/install-agent-cooperation.py" "$target/server"
python3 "$root/backend/workbench/install-team-mcp-gateway.py" "$target/server"
python3 "$root/backend/workbench/install-member-machine-share.py" "$target/server"
python3 "$root/backend/workbench/install-team-agent-runtime-binding.py" "$target/server"
python3 "$root/backend/workbench/install-team-daemon-dispatch.py" "$target/server"
python3 "$root/backend/workbench/install-remote-assistant.py" "$target/server"
