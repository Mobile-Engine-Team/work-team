#!/usr/bin/env bash
# macOS / Linux 一键发版入口。
#
#   bash scripts/release/one-click-release.sh                     # 全程交互
#   bash scripts/release/one-click-release.sh --version-mode=fix --remote=all --yes
#   bash scripts/release/one-click-release.sh --dry-run
#
# 真正的逻辑在 scripts/release/one-click-release.mjs（跨平台，三个入口共用）。
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "${script_dir}/../.." && pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "  ✗ 找不到 node，请先安装 Node 24（见 .nvmrc）后重试。" >&2
  exit 1
fi

exec node "${repo_root}/scripts/release/one-click-release.mjs" "$@"
