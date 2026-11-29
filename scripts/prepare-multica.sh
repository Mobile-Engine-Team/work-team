#!/bin/sh
set -eu
umask 077
cd "$(dirname "$0")/.."
root="$(pwd -P)"
runtime="${WORKBENCH_RUNTIME:-$root/.local/standalone}"
cache="${WORKBENCH_DOWNLOAD_CACHE:-$root/.local/downloads}"
mkdir -p "$runtime/bin" "$runtime/logs" "$runtime/upstream" "$cache"
backend_hash=$( { shasum -a 256 "$0"; cd "$root/backend"; find . -type f | LC_ALL=C sort | while IFS= read -r path; do shasum -a 256 "$path"; done; } | shasum -a 256 | cut -d ' ' -f 1)
if [ -f "$runtime/bin/backend.sha256" ] && [ "$(cat "$runtime/bin/backend.sha256")" = "$backend_hash" ] &&
   [ -x "$runtime/bin/api" ] && [ -x "$runtime/bin/migrate" ] && [ -x "$runtime/bin/multica" ] &&
   [ -d "$runtime/migrations" ] && [ -x "$runtime/workbench-pi/node_modules/.bin/pi" ]; then
  exit 0
fi
src="$(mktemp -d "$runtime/upstream/multica.XXXXXX")"
trap 'rm -rf "$src"' EXIT
# Reuse a previously verified source download when upgrading an existing installation.
for old in "$runtime/upstream"/multica-*.tar.gz; do
  if [ -f "$old" ] && [ ! -f "$cache/$(basename "$old")" ]; then cp "$old" "$cache/"; fi
done
"$root/backend/assemble.sh" "$src" "$cache"
pnpm --dir "$src/server/workbench-pi" install --frozen-lockfile --ignore-scripts

(
  mkdir "$src/build"
  cd "$src/server"
  for tool in server migrate multica; do
    GOTOOLCHAIN=go1.26.9 go build -p 4 -trimpath -o "$src/build/$tool" "./cmd/$tool"
  done
)
mv "$src/build/server" "$runtime/bin/api"
mv "$src/build/migrate" "$runtime/bin/migrate"
mv "$src/build/multica" "$runtime/bin/multica"
rm -rf "$runtime/migrations" "$runtime/workbench-pi"
mv "$src/server/migrations" "$runtime/migrations"
mv "$src/server/workbench-pi" "$runtime/workbench-pi"
printf '%s\n' "$backend_hash" > "$runtime/bin/backend.sha256"
