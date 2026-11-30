#!/bin/sh
# Assemble exactly the same backend for builds and Go tests.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd -P)
target=${1:?target directory required}
cache=${2:?download cache directory required}
base=7a12304f1473c71e0cee970c773246eaf96abc49
expected=7525deff9e94eccbda10ea80febac0c5f30352df1ba0ee5ab70dabce082201b1
archive="$cache/multica-$base.tar.gz"
mkdir -p "$cache" "$target"
if [ ! -f "$archive" ]; then
  download=$(mktemp "$cache/multica-download.XXXXXX")
  trap 'rm -f "$download"' EXIT
  curl --fail --silent --show-error --location --retry 2 \
    -o "$download" "https://codeload.github.com/multica-ai/multica/tar.gz/$base"
  [ "$(shasum -a 256 "$download" | cut -d ' ' -f 1)" = "$expected" ] || { echo 'Multica 源码校验失败' >&2; exit 1; }
  mv "$download" "$archive"
fi
[ "$(shasum -a 256 "$archive" | cut -d ' ' -f 1)" = "$expected" ] || { echo "Multica 源码校验失败：$archive" >&2; exit 1; }
tar -xzf "$archive" -C "$target" --strip-components 1 "multica-$base/server"
# Do not let git apply discover the enclosing work-team repository.
GIT_CEILING_DIRECTORIES="$(dirname "$target")" git -C "$target" apply --whitespace=nowarn "$root/backend/upstream/demo-v2.patch"
GIT_CEILING_DIRECTORIES="$(dirname "$target")" git -C "$target" apply --whitespace=nowarn "$root/backend/workbench/backend.patch"
GIT_CEILING_DIRECTORIES="$(dirname "$target")" git -C "$target" apply "$root/backend/workbench/mobilework.patch"
GIT_CEILING_DIRECTORIES="$(dirname "$target")" git -C "$target" apply "$root/backend/workbench/experience.patch"
cp -R "$root/backend/workbench/server/." "$target/server/"
# Keep this development API loopback-only; leave profiling and maintenance disabled.
python3 - "$target/server" <<'PY'
from pathlib import Path
import sys
server = Path(sys.argv[1])
path = server / "cmd/server/main.go"
source = path.read_text()
old = 'newMainHTTPServer(":"+port, r)'
assert source.count(old) == 1
source = source.replace(old, 'newMainHTTPServer("127.0.0.1:"+port, r)')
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
path.write_text(source)

# The managed Work assistant uses the same Mobile Coder transport as the
# daemon. It uses trusted, short-lived config and does not auto-approve tools.
path = server / "pkg/agent/agent.go"
source = replace_once(path.read_text(), 'type Config struct {', '''type Config struct {
	// ManagedMC uses only Env and Mobile Coder's configured permission policy.
	// Normal daemon jobs keep their existing inherited environment and flags.
	ManagedMC bool''')
path.write_text(source)
path = server / "pkg/agent/mc.go"
source = replace_once(path.read_text(), 'binary = "mc"', 'binary = "mobile-coder"')
source = replace_once(source, 'args := []string{"run", "--format", "json", "--yolo"}', '''args := []string{"run", "--format", "json"}
	if !b.cfg.ManagedMC {
		args = append(args, "--yolo")
	} else {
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
PY
