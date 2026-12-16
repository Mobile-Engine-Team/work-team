#!/usr/bin/env bash
# MobileWork Linux 本地一键打包 —— 复刻 GitHub Action「Build desktop release」的 linux 构建。
# 适用：x86_64 / aarch64 的 Debian 系（Ubuntu / 统信 UOS / 麒麟 Kylin 桌面版），
# Fedora(dnf) / Arch(pacman) 仅做尽力支持。
#
# 用法：
#   ./package-linux-oneclick.sh            # 交互选择 prod/uat、是否开启 CDP、是否禁用开发者工具
#                                          #   ./package-linux-oneclick.sh prod       # 指定环境（CDP / 开发者工具仍会交互询问）
#   ./package-linux-oneclick.sh uat --cdp --keep-devtools
#                                          # 全部跳过交互：uat + 开启 CDP 诊断包（性能测试用，端口 9223）
#                                          #   + 保留开发者工具（F12 / 菜单 Toggle Developer Tools）
#
# 流程：环境检查（缺失自动安装到用户目录）→ 系统构建依赖（sudo apt/dnf/pacman）
#      → prebuilt ripgrep/uv → pnpm install → 选择打包环境 → 选择是否开启 CDP → 选择是否禁用开发者工具
#      → package:electron → 输出安装包路径。
#
# 自动安装到用户目录（不动系统全局）：
#   - Node 24.9.0 → ~/.local/share/MobileWorkBuildTools/（仅本脚本会话生效，忽略系统 Node）
#   - pnpm 11.4.0（corepack 或 npm -g）
#   - Bun → ~/.bun（官方安装脚本）
#   - ripgrep / uv → 上述 tools 目录（复用 ci-fetch-prebuilt-bins.sh）
# 需要 sudo 的系统依赖（脚本会调用包管理器安装，可能提示输密码）：
#   - Debian 系: libwebkit2gtk-4.1-dev build-essential patchelf rpm（arm64 另需 ruby/ruby-dev + gem fpm）
#
# 可覆盖的环境变量：
#   MOBILEWORK_BUILD_NODE_VERSION  Node 版本（默认 24.9.0）
#   RIPGREP_TAG / UV_TAG           钉 prebuilt 版本（GitHub API 限流时用）
#   HTTPS_PROXY                    网络受限时先设代理再运行
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
TOOLS_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/MobileWorkBuildTools"

BUILD_ENV=""
ENABLE_CDP=""
DISABLE_DEVTOOLS=""
for arg in "$@"; do
  case "$arg" in
    prod|uat) BUILD_ENV="$arg" ;;
    --cdp) ENABLE_CDP="1" ;;
    --no-cdp) ENABLE_CDP="0" ;;
    --disable-devtools) DISABLE_DEVTOOLS="1" ;;
    --keep-devtools) DISABLE_DEVTOOLS="0" ;;
    -h|--help) sed -n '2,28p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "未知参数: ${arg}（支持 prod|uat、--cdp、--no-cdp、--disable-devtools、--keep-devtools）"; exit 64 ;;
  esac
done

step() { printf '\n\033[36m>> %s\033[0m\n' "$1"; [ -n "${2:-}" ] && printf '  \033[90m（预计 %s，请耐心等待）\033[0m\n' "$2"; }
ok()   { printf '  \033[32m[OK] %s\033[0m\n' "$1"; }
warn() { printf '  \033[33m[!] %s\033[0m\n' "$1"; }
fail() { printf '\n\033[31m[FAIL] %s\033[0m\n' "$1"; exit 1; }

for v in HTTP_PROXY HTTPS_PROXY; do
  eval "val=\${$v:-}"
  [ -n "$val" ] && export "$(echo "$v" | tr 'A-Z' 'a-z')=$val"
done

UNAME_M="$(uname -m)"
case "$UNAME_M" in
  x86_64)         NODE_ARCH="linux-x64";   CI_ARCH="x64" ;;
  aarch64|arm64)  NODE_ARCH="linux-arm64"; CI_ARCH="arm64" ;;
  *) fail "不支持的 CPU 架构: $UNAME_M" ;;
esac

# ── 系统构建依赖（对应 workflow 的 "Linux build deps" 步骤，需要 sudo） ─────────────

ensure_system_deps() {
  step '检查系统构建依赖（WebKitGTK 4.1 / gcc / patchelf / rpm）' '缺包时约 2–5 分钟（需 sudo）'
  local missing=()
  pkg-config --exists webkit2gtk-4.1 2>/dev/null || missing+=('webkit2gtk-4.1')
  command -v cc >/dev/null 2>&1 || command -v gcc >/dev/null 2>&1 || missing+=('gcc')
  command -v patchelf >/dev/null 2>&1 || missing+=('patchelf')
  command -v rpmbuild >/dev/null 2>&1 || missing+=('rpm')
  command -v git >/dev/null 2>&1 || missing+=('git')

  if [ "${#missing[@]}" -eq 0 ]; then
    ok '系统构建依赖齐全'
  else
    warn "缺失: ${missing[*]} — 尝试用包管理器安装（可能提示输入密码）"
    if command -v apt-get >/dev/null 2>&1; then
      sudo apt-get update
      sudo apt-get install -y libwebkit2gtk-4.1-dev build-essential patchelf rpm git
    elif command -v dnf >/dev/null 2>&1; then
      sudo dnf install -y webkit2gtk4.1-devel gcc gcc-c++ patchelf rpm-build git
    elif command -v pacman >/dev/null 2>&1; then
      sudo pacman -S --needed --noconfirm webkit2gtk-4.1 base-devel patchelf rpm-tools git
    else
      fail "未识别的包管理器，请手动安装: ${missing[*]}"
    fi
    pkg-config --exists webkit2gtk-4.1 2>/dev/null \
      || fail 'webkit2gtk-4.1 仍未就绪，请手动安装后重试'
    ok '系统构建依赖已安装'
  fi

  # arm64：electron-builder 自带 fpm 只有 x86，deb/rpm 打包需系统 fpm（对应 workflow 步骤）
  if [ "$CI_ARCH" = "arm64" ]; then
    if ! command -v fpm >/dev/null 2>&1; then
      warn 'arm64 打包 deb/rpm 需要系统 fpm（ruby gem），安装中…'
      if command -v apt-get >/dev/null 2>&1; then
        sudo apt-get install -y ruby ruby-dev build-essential
      elif command -v dnf >/dev/null 2>&1; then
        sudo dnf install -y ruby ruby-devel gcc make
      elif command -v pacman >/dev/null 2>&1; then
        sudo pacman -S --needed --noconfirm ruby
      fi
      sudo gem install --no-document fpm || fail 'gem install fpm 失败'
    fi
    export USE_SYSTEM_FPM=true
    ok "fpm: $(fpm --version)（USE_SYSTEM_FPM=true）"
  fi
}

ensure_git() {
  step '检查 Git' '< 10 秒'
  if command -v git >/dev/null 2>&1; then ok "git: $(git --version)"; return; fi
  fail 'git 未就绪（系统依赖步骤应已安装）。'
}

ensure_node() {
  step '检查 Node 24 / pnpm 11.4.0' '首次约 3–5 分钟（下载 Node），已有则 < 1 分钟'

  # better-sqlite3@11 在 Node 24 无 prebuild，必须 node-gyp 编译；打包固定用独立
  # Node 24.9.0（MOBILEWORK_BUILD_NODE_VERSION 可覆盖），不用系统 Node。
  local node_pin="${MOBILEWORK_BUILD_NODE_VERSION:-24.9.0}"
  [[ "$node_pin" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "MOBILEWORK_BUILD_NODE_VERSION 需为 x.y.z，当前: $node_pin"
  local node_tag="v$node_pin"
  local node_dir_name="node-$node_tag-$NODE_ARCH"
  local node_home="$TOOLS_DIR/node"
  local bundled="$node_home/$node_dir_name"

  if command -v node >/dev/null 2>&1 && [ "$(node -v)" != "$node_tag" ]; then
    warn "系统 node 是 $(node -v) — 打包改用独立 $node_tag"
  fi

  if [ -x "$bundled/bin/node" ]; then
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
    curl -fsSL "$base/$node_tag/$node_dir_name.tar.gz" -o "$node_home/node.tar.gz" \
      || fail "Node 下载失败"
    tar -xzf "$node_home/node.tar.gz" -C "$node_home"
    rm -f "$node_home/node.tar.gz"
    export PATH="$bundled/bin:$PATH"
    ok "node: $(node -v)（独立安装于 ${bundled}）"
  fi

  # pnpm 11.4.0：优先 corepack（Node 自带）。
  # 注意 COREPACK_ENABLE_PROJECT_SPEC=0：corepack 会按 cwd 最近 package.json 的
  # packageManager 字段解析（apps/desktop 钉的是 10.27.0），版本检查必须绕开它；
  # 实际构建在仓库根执行，根 packageManager 正好是 11.4.0，行为一致。
  corepack enable >/dev/null 2>&1 || true
  local pnpm_ver=""
  pnpm_ver="$(COREPACK_ENABLE_PROJECT_SPEC=0 pnpm -v 2>/dev/null || true)"
  if [ "$pnpm_ver" != "11.4.0" ]; then
    warn "pnpm 版本不符（当前: ${pnpm_ver:-未安装}），用 corepack 准备 11.4.0…"
    corepack prepare pnpm@11.4.0 --activate >/dev/null 2>&1 || true
    pnpm_ver="$(COREPACK_ENABLE_PROJECT_SPEC=0 pnpm -v 2>/dev/null || true)"
    if [ "$pnpm_ver" != "11.4.0" ]; then
      warn 'corepack 未能提供 pnpm 11.4.0，改用 npm 全局安装（--force 覆盖 corepack shim）…'
      npm install -g --force pnpm@11.4.0
      hash -r
      pnpm_ver="$(pnpm -v 2>/dev/null || true)"
    fi
    [ "$pnpm_ver" = "11.4.0" ] || fail "pnpm 仍是 '$pnpm_ver'，预期 11.4.0"
  fi
  ok "pnpm: $pnpm_ver"
}

version_ge() { [ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -n1)" = "$2" ]; }

ensure_bun() {
  step '检查 Bun（>= 1.3.14）' '首次约 2–3 分钟，已有则 < 30 秒'
  if ! command -v bun >/dev/null 2>&1 && [ -x "$HOME/.bun/bin/bun" ]; then
    export PATH="$HOME/.bun/bin:$PATH"
  fi
  if command -v bun >/dev/null 2>&1; then
    local bv
    bv="$(bun --version)"
    if version_ge "$bv" "1.3.14"; then
      ok "bun: $bv"
      return
    fi
    # 1.3.9 的 fs.watch 在 Linux 上对已替换目录返回死 watcher（根 AGENTS.md 硬性要求 1.3.14+）
    warn "bun $bv 低于 1.3.14（fs.watch 缺陷），执行 bun upgrade…"
    bun upgrade >/dev/null 2>&1 || true
    bv="$(bun --version)"
    version_ge "$bv" "1.3.14" && { ok "bun: ${bv}（已升级）"; return; }
    warn "bun upgrade 后仍是 ${bv}，改用官方脚本重装"
  fi
  warn '未找到 bun，执行官方安装脚本（装到 ~/.bun）…'
  curl -fsSL https://bun.sh/install | bash
  [ -x "$HOME/.bun/bin/bun" ] && export PATH="$HOME/.bun/bin:$PATH"
  command -v bun >/dev/null 2>&1 || fail 'bun 安装失败，请手动安装：https://bun.sh'
  ok "bun: $(bun --version)"
}

# ── prebuilt ripgrep / uv（复用 CI 脚本，对应 workflow 的 ci-fetch-prebuilt 步骤） ──

ensure_prebuilt_bins() {
  step '准备 prebuilt ripgrep / uv' '首次约 1–3 分钟，已有则 < 30 秒'
  if [ -n "${RIPGREP_BIN:-}" ] && [ -x "${RIPGREP_BIN}" ] && [ -n "${UV_BIN:-}" ] && [ -x "${UV_BIN}" ]; then
    ok "ripgrep: ${RIPGREP_BIN}（已有）"; ok "uv: ${UV_BIN}（已有）"; return
  fi
  mkdir -p "$TOOLS_DIR/prebuilt"
  local rg uv
  rg="$(find "$TOOLS_DIR/prebuilt" -type f -name rg 2>/dev/null | head -1 || true)"
  uv="$(find "$TOOLS_DIR/prebuilt" -type f -name uv 2>/dev/null | head -1 || true)"
  if [ -z "$rg" ] || [ -z "$uv" ]; then
    # GITHUB_TOKEN 会触发 electron-builder 发布行为，打包步骤不能带；
    # 这里只给 CI 脚本提 GitHub API 限额用，可用 PREBUILT_GITHUB_TOKEN 单独传。
    local out
    out="$(OUT="$TOOLS_DIR/prebuilt" GITHUB_TOKEN="${PREBUILT_GITHUB_TOKEN:-}" \
      bash "$SCRIPT_DIR/ci-fetch-prebuilt-bins.sh" linux "$CI_ARCH")" \
      || fail 'prebuilt 下载失败（GitHub 限流可设 RIPGREP_TAG / UV_TAG 后重试）'
    rg="$(printf '%s\n' "$out" | grep '^RIPGREP_BIN=' | head -1 | cut -d= -f2-)"
    uv="$(printf '%s\n' "$out" | grep '^UV_BIN=' | head -1 | cut -d= -f2-)"
  fi
  [ -n "$rg" ] && [ -x "$rg" ] || fail 'ripgrep 未就绪'
  [ -n "$uv" ] && [ -x "$uv" ] || fail 'uv 未就绪'
  export RIPGREP_BIN="$rg" UV_BIN="$uv"
  ok "ripgrep: $RIPGREP_BIN"
  ok "uv: $UV_BIN"
}

ensure_python_for_node_gyp() {
  step '准备 Python（better-sqlite3@11 在 Node 24 无 prebuild，需 node-gyp 编译）' '已有则 < 30 秒'
  local py=""
  for candidate in "${PYTHON:-}" python3 python; do
    [ -z "$candidate" ] && continue
    if command -v "$candidate" >/dev/null 2>&1; then py="$(command -v "$candidate")"; break; fi
    [ -x "$candidate" ] && { py="$candidate"; break; }
  done
  if [ -z "$py" ]; then
    warn '系统 Python 不可用，用 uv 安装 CPython 3.12…'
    "$UV_BIN" python install "${MOBILEWORK_BUILD_PYTHON:-3.12}" --quiet \
      || fail "uv python install 失败"
    py="$("$UV_BIN" python find "${MOBILEWORK_BUILD_PYTHON:-3.12}" | tail -1)"
    [ -x "$py" ] || fail "uv 未返回可执行的 Python: $py"
  fi
  export PYTHON="$py" npm_config_python="$py"
  ok "python: $py"
}

# ── 主流程 ──────────────────────────────────────────────────────────────────

printf '\033[36m=== MobileWork Linux 一键打包（%s）===\033[0m\n' "$UNAME_M"
echo "仓库: $REPO_ROOT"
printf '\033[90m整体预计 30–60 分钟（首次更久：依赖安装 + sidecar 下载 + electron-builder）\033[0m\n'

[ -f "$REPO_ROOT/constants.json" ] || fail "未找到仓库根（constants.json 不存在）：$REPO_ROOT"
# sidecar 暂存 + 安装包生成很吃磁盘（CI 专门清磁盘），先检查
avail_gb="$(df -BG --output=avail "$REPO_ROOT" | tail -1 | tr -dc '0-9')"
if [ "${avail_gb:-99}" -lt 10 ]; then
  warn "磁盘可用空间 ${avail_gb}GB，低于建议的 10GB，打包可能中途失败"
fi

ensure_system_deps
ensure_git
ensure_node
ensure_bun

cd "$REPO_ROOT"

step '仓库状态' '< 10 秒'
ok "分支: $(git rev-parse --abbrev-ref HEAD) ($(git rev-parse --short HEAD))"
if [ -n "$(git status --porcelain)" ]; then
  warn '工作区有未提交改动 —— 产物会包含这些改动，与 CI 包不一致'
fi

ensure_prebuilt_bins
ensure_python_for_node_gyp

step 'pnpm install --frozen-lockfile' '约 5–15 分钟（better-sqlite3 编译 1–2 分钟；electron 下载可能 3–5 分钟，进度条长时间不动属正常）'
registry="$(pnpm config get registry 2>/dev/null || true)"
[ -n "$registry" ] && [ "$registry" != "undefined" ] && ok "pnpm registry: $registry"
pnpm install --frozen-lockfile || fail 'pnpm install 失败'

# 打包环境选择（与 workflow 的 build_env 输入对应）
if [ -z "$BUILD_ENV" ]; then
  printf '\n\033[36m选择打包环境：\033[0m\n'
  echo '  [1] prod（默认，正式环境配置）'
  echo '  [2] uat （测试环境配置，独立 appId 可与 prod 共存）'
  read -r -p '输入 1 或 2（直接回车 = prod）: ' choice
  [ "$choice" = "2" ] && BUILD_ENV="uat" || BUILD_ENV="prod"
fi
[ -f "$REPO_ROOT/apps/desktop/.env.$BUILD_ENV" ] \
  || fail "apps/desktop/.env.$BUILD_ENV 不存在 —— 该文件入库提供运行时配置，请确认仓库完整"

# CDP 开关（与 workflow 的 enable_cdp 输入对应；--cdp/--no-cdp 可跳过交互）
if [ -z "$ENABLE_CDP" ]; then
  printf '\n\033[36m是否开启 CDP（Chrome DevTools Protocol 诊断口）：\033[0m\n'
  echo '  [1] 关闭（默认，正式包）'
  echo '  [2] 开启（诊断包，启动后监听 127.0.0.1:9223，供 evals/perf 性能测试；勿对外发布）'
  read -r -p '输入 1 或 2（直接回车 = 关闭）: ' cdp_choice
  [ "$cdp_choice" = "2" ] && ENABLE_CDP="1" || ENABLE_CDP="0"
fi

# 开发者工具开关（与 workflow 的 disable_devtools 输入对应；--disable-devtools/--keep-devtools 可跳过交互）
if [ -z "$DISABLE_DEVTOOLS" ]; then
  printf '\n\033[36m是否禁用开发者工具（F12 / 菜单 Toggle Developer Tools）：\033[0m\n'
  echo '  [1] 禁用（默认，正式包：用户无法用 F12 或菜单打开 DevTools）'
  echo '  [2] 保留（调试包：F12 / 菜单可打开 DevTools）'
  read -r -p '输入 1 或 2（直接回车 = 禁用）: ' devtools_choice
  [ "$devtools_choice" = "2" ] && DISABLE_DEVTOOLS="0" || DISABLE_DEVTOOLS="1"
fi

step "打包（MOBILEWORK_ENV=${BUILD_ENV}，ENABLE_CDP=${ENABLE_CDP}，DISABLE_DEVTOOLS=${DISABLE_DEVTOOLS}）" '约 20–40 分钟（prepare-sidecar 下载 opencode/LibreOffice 等 + electron-builder 打包）'
if [ "$ENABLE_CDP" = "1" ]; then
  warn 'CDP 诊断包：packagedCdpAllowed 会 baked 进 build-info.json，启动后监听 127.0.0.1:9223'
  warn '该包仅用于性能测试/诊断，不要对外发布'
fi
if [ "$DISABLE_DEVTOOLS" = "0" ]; then
  warn '保留开发者工具：disableDevTools 会以 false baked 进 build-info.json，打包版可用 F12 / 菜单打开 DevTools'
  warn '该包仅用于调试，对外发布请选「禁用」'
fi

# 与 workflow 的 Package 步骤 env 对齐；build-stamp 走非交互 keep+no-tag（不动 git）
export CI=true
export MOBILEWORK_ENV="$BUILD_ENV"
export MOBILEWORK_DISABLE_DEVTOOLS="$DISABLE_DEVTOOLS"
export MOBILEWORK_ENABLE_CDP="$ENABLE_CDP"
export MOBILEWORK_PRESET_MODEL=0
# MOBILEWORK_SKIP_BUILD_STAMP 是 CI 专用（要求 build-info.json 已存在），本地必须不设；
# CSC_* / GITHUB_TOKEN / GH_TOKEN 会触发 electron-builder 签名或发布行为，一律清掉。
unset MOBILEWORK_SKIP_BUILD_STAMP CSC_LINK CSC_KEY_PASSWORD GITHUB_TOKEN GH_TOKEN || true

pnpm --filter @mobilework/desktop --fail-if-no-match run package:electron \
  || fail '打包失败，向上翻看 electron-builder / prepare-sidecar 的报错。重跑本脚本即可断点续跑（sidecar 有缓存）'

shopt -s nullglob
artifacts=("$REPO_ROOT"/apps/desktop/dist-electron/*-Setup-Linux-*.AppImage \
           "$REPO_ROOT"/apps/desktop/dist-electron/*-Setup-Linux-*.deb \
           "$REPO_ROOT"/apps/desktop/dist-electron/*-Setup-Linux-*.rpm)
shopt -u nullglob
[ "${#artifacts[@]}" -gt 0 ] || fail '打包结束但未在 apps/desktop/dist-electron 找到 *-Setup-Linux-* 产物'

printf '\n\033[32m=== 打包完成 ===\033[0m\n'
echo "环境: $BUILD_ENV ｜ CDP: $ENABLE_CDP ｜ 禁用开发者工具: $DISABLE_DEVTOOLS"
for f in "${artifacts[@]}"; do
  printf '\033[32m%s\033[0m  (%s)\n' "$f" "$(ls -lh "$f" | awk '{print $5}')"
done
[ "$ENABLE_CDP" = "1" ] && echo '性能测试：安装后用 evals/perf/run-perf-linux.sh 一键跑性能用例（CDP 端口 9223）。'
command -v xdg-open >/dev/null 2>&1 && xdg-open "$REPO_ROOT/apps/desktop/dist-electron" >/dev/null 2>&1 || true
