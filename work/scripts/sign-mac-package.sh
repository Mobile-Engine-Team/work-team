#!/bin/bash
# 本地签名入口：密码只在交互终端读取，禁止 shell 跟踪。
set +x
set -euo pipefail
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]')" != "24" ]; then
  # Finder 启动 Terminal 时可能未加载 nvm；复用打包时安装的 Node。
  if [ -s "$HOME/.nvm/nvm.sh" ]; then
    set +u
    . "$HOME/.nvm/nvm.sh"
    nvm use 24 >/dev/null
    set -u
  fi
fi
if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]')" != "24" ]; then
  echo '需要 Node 24，请先按仓库说明安装 Node 24 与 pnpm 依赖。' >&2
  exit 1
fi
exec node "$SCRIPT_DIR/sign-mac-package.mjs" "$@"
