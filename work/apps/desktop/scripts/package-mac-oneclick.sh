#!/usr/bin/env bash
# 双架构未签名发布包，双击 .command 或运行本脚本。
# 用法：package-mac-oneclick.sh [prod|uat|both] [--arch=both|x64|arm64] [--force]
#       [--cdp|--no-cdp] [--disable-devtools|--keep-devtools]
#       [--input=obfuscate=off] [--input=mw_prompt_policy=off]
# 默认依次构建 x64、arm64，配置缺省值直接读取 build-desktop-release.yml。
# 每个架构独立 Node/Bun、依赖及源码快照；签名公证由独立本地脚本完成。
if [[ " ${*} " == *" --help "* || " ${*} " == *" -h "* ]]; then
  sed -n '2,7p' "$0"; exit 0
fi
set -euo pipefail
umask 022

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
TOOLS_DIR="$REPO_ROOT/apps/desktop/.mac-build/tools/bootstrap"

step() { printf '\n\033[36m>> %s\033[0m\n' "$1"; [ -n "${2:-}" ] && printf '  \033[90m（预计 %s，请耐心等待）\033[0m\n' "$2"; return 0; }
ok()   { printf '  \033[32m[OK] %s\033[0m\n' "$1"; }
warn() { printf '  \033[33m[!] %s\033[0m\n' "$1"; }
fail() { printf '\n\033[31m[FAIL] %s\033[0m\n' "$1"; exit 1; }

# curl（prepare-sidecar 用）只认小写代理变量，把大写同步一份
for v in HTTP_PROXY HTTPS_PROXY; do
  eval "val=\${$v:-}"
  [ -n "$val" ] && export "$(echo "$v" | tr 'A-Z' 'a-z')=$val"
done

UNAME_M="$(uname -m)"
case "$UNAME_M" in
  arm64)  NODE_ARCH="darwin-arm64"; CI_ARCH="arm64" ;;
  x86_64) NODE_ARCH="darwin-x64";   CI_ARCH="x64" ;;
  *) fail "不支持的 CPU 架构: $UNAME_M" ;;
esac

# ── 环境检查 / 自动安装 ───────────────────────────────────────────────────────

ensure_xcode_clt() {
  step '检查 Xcode Command Line Tools（node-gyp / codesign 依赖）' '已有则 < 10 秒'
  if xcode-select -p >/dev/null 2>&1; then
    ok "Xcode CLT: $(xcode-select -p)"
  else
    warn '未安装 Xcode CLT，弹出系统安装对话框 —— 装完后重新运行本脚本。'
    xcode-select --install >/dev/null 2>&1 || true
    fail '请先完成 Xcode Command Line Tools 安装，再重跑。'
  fi
}

ensure_git() {
  step '检查 Git' '< 1 分钟'
  if command -v git >/dev/null 2>&1; then ok "git: $(git --version)"; return; fi
  fail '未找到 git（Xcode CLT 自带）。请先 xcode-select --install。'
}

ensure_node() {
  step '检查 Node 24 / 仓库要求的 pnpm' '首次约 3–5 分钟（下载 Node），已有则 < 1 分钟'

  # better-sqlite3@11 在 Node 24 无 prebuild，必须 node-gyp 编译；打包固定用独立
  # Node 24（优先本机现有版本，缺少时安装 24.9.0；可用 MOBILEWORK_BUILD_NODE_VERSION 固定）。
  local node_pin="${MOBILEWORK_BUILD_NODE_VERSION:-24.9.0}"
  if [ -z "${MOBILEWORK_BUILD_NODE_VERSION:-}" ] && command -v node >/dev/null 2>&1 && [ "$(node -p 'process.versions.node.split(".")[0]')" = "24" ]; then
    node_pin="$(node -p 'process.versions.node')"
  fi
  [[ "$node_pin" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "MOBILEWORK_BUILD_NODE_VERSION 需为 x.y.z，当前: $node_pin"
  [[ "$node_pin" == 24.* ]] || fail "构建要求 Node 24，当前指定: $node_pin"
  local node_tag="v$node_pin"
  local node_dir_name="node-$node_tag-$NODE_ARCH"
  local node_home="$TOOLS_DIR/node"
  local bundled="$node_home/$node_dir_name"

  if command -v node >/dev/null 2>&1 && [ "$(node -v)" != "$node_tag" ]; then
    warn "系统 node 是 $(node -v) — 打包改用独立 $node_tag"
  fi

  if command -v node >/dev/null 2>&1 && [ "$(node -v)" = "$node_tag" ]; then
    ok "node: ${node_tag}（复用本机安装）"
  elif [ -x "$bundled/bin/node" ]; then
    export PATH="$bundled/bin:$PATH"
    ok "node: $(node -v)（独立安装，${bundled}）"
  else
    local base=""
    for candidate in 'https://cdn.npmmirror.com/binaries/node' 'https://nodejs.org/dist'; do
      if curl -fsSL --max-time 20 "$candidate/$node_tag/SHASUMS256.txt" -o /dev/null 2>&1; then
        base="$candidate"; break
      fi
      warn "  $candidate/$node_tag 不可达，尝试下一个镜像"
    done
    [ -n "$base" ] || fail "Node $node_tag 镜像都不可达，请检查网络/代理（设 HTTPS_PROXY 后重试）"
    warn "下载 Node ${node_tag}（${base}）…"
    mkdir -p "$node_home"
    curl -fsSL --retry 3 --connect-timeout 30 --max-time 1200 "$base/$node_tag/$node_dir_name.tar.gz" -o "$node_home/node.tar.gz" \
      || fail "Node 下载失败"
    tar -xzf "$node_home/node.tar.gz" -C "$node_home"
    rm -f "$node_home/node.tar.gz"
    export PATH="$bundled/bin:$PATH"
    ok "node: $(node -v)（独立安装于 ${bundled}）"
  fi

  local pnpm_pin
  pnpm_pin="$(node -p 'require(process.argv[1]).packageManager.split("@")[1]' "$REPO_ROOT/package.json")"
  # pnpm 版本以根 package.json 为准，由 corepack 准备。
  # 注意 COREPACK_ENABLE_PROJECT_SPEC=0：corepack 会按 cwd 最近 package.json 的
  # packageManager 字段解析（apps/desktop 钉的是 10.27.0），版本检查必须绕开它；
  # 构建子进程也禁用 Corepack 按子目录切换，保持根 packageManager 的版本。
  corepack enable >/dev/null 2>&1 || true
  local pnpm_ver=""
  pnpm_ver="$(COREPACK_ENABLE_PROJECT_SPEC=0 pnpm -v 2>/dev/null || true)"
  if [ "$pnpm_ver" != "$pnpm_pin" ]; then
    warn "pnpm 版本不符（当前: ${pnpm_ver:-未安装}），用 corepack 准备 $pnpm_pin…"
    corepack prepare "pnpm@$pnpm_pin" --activate >/dev/null 2>&1 || true
    pnpm_ver="$(COREPACK_ENABLE_PROJECT_SPEC=0 pnpm -v 2>/dev/null || true)"
    if [ "$pnpm_ver" != "$pnpm_pin" ]; then
      fail "需要 pnpm $pnpm_pin，请安装 corepack 后重试"
    fi
    [ "$pnpm_ver" = "$pnpm_pin" ] || fail "pnpm 仍是 '$pnpm_ver'，预期 $pnpm_pin"
  fi
  ok "pnpm: $pnpm_ver"
}


ensure_xcode_clt
ensure_git
ensure_node
cd "$REPO_ROOT"
pnpm install --frozen-lockfile
exec node "$SCRIPT_DIR/package-mac-oneclick.mjs" "$@"
