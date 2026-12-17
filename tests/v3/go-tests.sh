#!/bin/sh
# Assemble the same frozen backend and overlays used by the product.
set -eu
root=$(cd "$(dirname "$0")/../.." && pwd -P)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
"$root/backend/assemble.sh" "$tmp/server-build" "${WORKBENCH_DOWNLOAD_CACHE:-$root/.local/downloads}"
cd "$tmp/server-build/server"
GOTOOLCHAIN=go1.26.9 go test -count=1 ./internal/projectplan ./internal/workbench ./internal/qoderruntime ./internal/mobilework ./internal/middleware ./internal/security ./internal/orchestrator
GOTOOLCHAIN=go1.26.9 go build ./cmd/workteam-runner
GOTOOLCHAIN=go1.26.9 go test -count=1 -run '^TestUnified|^TestRoomWorkSeed|^TestRoomTaskReadScope|TestQoder(Catalog|ConnectionSecrets|BaseURL|Overrides)|^TestMockProgress|^TestExperience(UsernameInvitation|ConversationContextScopeAndTemporalBoundary|ScopedWorkIncludesRepliesAndTaskComments)$' ./internal/handler
GOTOOLCHAIN=go1.26.9 go test -count=1 -run '^TestProbeAgentCLIsMobileWork' ./internal/daemon
GOTOOLCHAIN=go1.26.9 go test -count=1 -run '^TestMC' ./pkg/agent
