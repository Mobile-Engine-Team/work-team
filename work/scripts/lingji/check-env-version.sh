#!/usr/bin/env bash
# check-env-version.sh — 对比仓库要求版本与 sidecar/runner-env 压缩包内的实际版本
#
# 内网 CI 构建前调用：版本不一致时打印差异并以非零退出码报错，
# 提示重新生成压缩包并上传（避免内网构建拿到过期依赖）。
#
# 用法:
#   check-env-version.sh <repo-root> <sidecar-root> [runner-env-root]
#     sidecar-root    : 解压后的 sidecar 根目录（内含 sidecars/ 与 mirror/），
#                       也可以直接传 .tar.gz 文件（自动只提取版本文件）
#     runner-env-root : 解压后的 runner-env 根目录（内含 runner-env/）或 .tar.gz，
#                       可省略（跳过 runner-env 检查）
#
# 环境变量:
#   MOBILEWORK_SKIP_VERSION_CHECK=1  跳过全部检查（调试用）

set -euo pipefail

[ "${MOBILEWORK_SKIP_VERSION_CHECK:-}" = "1" ] && { echo ">>> 版本检查已跳过（MOBILEWORK_SKIP_VERSION_CHECK=1）"; exit 0; }

REPO_ROOT="${1:?Usage: check-env-version.sh <repo-root> <sidecar-root> [runner-env-root]}"
SIDECAR_ROOT="${2:?}"
RUNNER_ENV_ROOT="${3:-}"

FAILURES=0

say() { echo "    $*"; }
fail() { echo "    [FAIL] $*"; FAILURES=$((FAILURES + 1)); }

# ── 从目录或 tar.gz 读取压缩包内文件内容 ────────────────────────────────────

read_member() {
  local root="$1" member="$2"
  if [ -f "$root" ]; then
    tar -xOf "$root" "$member" 2>/dev/null || true
  else
    cat "$root/$member" 2>/dev/null || true
  fi
}

# ── 读取仓库内各版本的"期望值"（单一事实来源）───────────────────────────────

# Electron 版本（pnpm-lock.yaml 里的精确解析版本）
EXPECT_ELECTRON_VERSION="$(grep -oP '^\s+electron@\K[^:]+' "$REPO_ROOT/pnpm-lock.yaml" 2>/dev/null | head -1 || true)"
# Node.js sidecar 版本（prepare-sidecar.mjs 默认值）
EXPECT_NODE_SIDECAR="$(grep -oP 'NODE_VERSION = process\.env\.MOBILEWORK_NODE_VERSION\?\.trim\(\) \|\| "\K[^"]+' "$REPO_ROOT/apps/desktop/scripts/prepare-sidecar.mjs" 2>/dev/null | head -1 || true)"
# CPython 版本（prepare-sidecar.mjs 默认值，格式 3.13.14+20260623）
EXPECT_PYTHON="$(grep -oP 'PY_VERSION = process\.env\.MOBILEWORK_PY_VERSION\?\.trim\(\) \|\| "\K[^"]+' "$REPO_ROOT/apps/desktop/scripts/prepare-sidecar.mjs" 2>/dev/null | head -1 || true)"
EXPECT_PYTHON_TAG="$(grep -oP 'PBS_TAG = process\.env\.MOBILEWORK_PBS_TAG\?\.trim\(\) \|\| "\K[^"]+' "$REPO_ROOT/apps/desktop/scripts/prepare-sidecar.mjs" 2>/dev/null | head -1 || true)"
# runner-env 工具版本（prepare-runner-env.sh 默认值）
EXPECT_RUNNER_NODE="$(grep -oP 'NODE_VERSION="\$\{NODE_VERSION:-\K[^"}]+' "$REPO_ROOT/scripts/lingji/prepare-runner-env.sh" 2>/dev/null | head -1 || true)"
EXPECT_RUNNER_BUN="$(grep -oP 'BUN_VERSION="\$\{BUN_VERSION:-\K[^"}]+' "$REPO_ROOT/scripts/lingji/prepare-runner-env.sh" 2>/dev/null | head -1 || true)"
EXPECT_RUNNER_PNPM="$(grep -oP 'PNPM_VERSION="\$\{PNPM_VERSION:-\K[^"}]+' "$REPO_ROOT/scripts/lingji/prepare-runner-env.sh" 2>/dev/null | head -1 || true)"

echo "=== 版本一致性检查 ==="
echo "    仓库期望: electron=${EXPECT_ELECTRON_VERSION} node-sidecar=${EXPECT_NODE_SIDECAR} python=${EXPECT_PYTHON}+${EXPECT_PYTHON_TAG}"
[ -n "$RUNNER_ENV_ROOT" ] && echo "    仓库期望: runner-node=${EXPECT_RUNNER_NODE} bun=${EXPECT_RUNNER_BUN} pnpm=${EXPECT_RUNNER_PNPM}"

# ── Sidecar 检查 ─────────────────────────────────────────────────────────────

echo ""
echo ">>> Sidecar（$SIDECAR_ROOT）..."

# Node.js sidecar（.mobilework-node-version 标记，取 '-' 前段）
ACTUAL_NODE_SIDECAR="$(read_member "$SIDECAR_ROOT" "sidecars/node/.mobilework-node-version" | head -1)"
ACTUAL_NODE_SIDECAR_VER="${ACTUAL_NODE_SIDECAR%%-*}"
if [ -z "$ACTUAL_NODE_SIDECAR_VER" ]; then
  fail "node sidecar 标记缺失（sidecars/node/.mobilework-node-version）"
elif [ "$ACTUAL_NODE_SIDECAR_VER" != "$EXPECT_NODE_SIDECAR" ]; then
  fail "node sidecar 版本不匹配: 压缩包=${ACTUAL_NODE_SIDECAR_VER} 期望=${EXPECT_NODE_SIDECAR}"
else
  say "node sidecar 版本一致: ${ACTUAL_NODE_SIDECAR_VER}"
fi

# CPython（.mobilework-py-version 标记）
ACTUAL_PYTHON="$(read_member "$SIDECAR_ROOT" "sidecars/python/.mobilework-py-version" | head -1)"
ACTUAL_PYTHON_VER="${ACTUAL_PYTHON%%-*}"
if [ -z "$ACTUAL_PYTHON_VER" ]; then
  fail "python sidecar 标记缺失（sidecars/python/.mobilework-py-version）"
elif [ "$ACTUAL_PYTHON_VER" != "${EXPECT_PYTHON}+${EXPECT_PYTHON_TAG}" ]; then
  fail "python sidecar 版本不匹配: 压缩包=${ACTUAL_PYTHON_VER} 期望=${EXPECT_PYTHON}+${EXPECT_PYTHON_TAG}"
else
  say "python sidecar 版本一致: ${ACTUAL_PYTHON_VER}"
fi

# Electron（mirror/electron/v<ver>/ 目录名）
if [ -f "$SIDECAR_ROOT" ]; then
  ACTUAL_ELECTRON="$(tar -tzf "$SIDECAR_ROOT" 2>/dev/null | grep -oP 'mirror/electron/v\K[^/]+' | head -1 || true)"
else
  ACTUAL_ELECTRON="$(ls "$SIDECAR_ROOT/mirror/electron" 2>/dev/null | sed 's/^v//' | head -1 || true)"
fi
if [ -z "$ACTUAL_ELECTRON" ]; then
  say "electron mirror 未找到（可能非 Linux 平台或未打包 electron，跳过）"
elif [ "$ACTUAL_ELECTRON" != "$EXPECT_ELECTRON_VERSION" ]; then
  fail "electron 版本不匹配: 压缩包=${ACTUAL_ELECTRON} 期望=${EXPECT_ELECTRON_VERSION}"
else
  say "electron 版本一致: $ACTUAL_ELECTRON"
fi

# ── Runner-env 检查 ─────────────────────────────────────────────────────────

if [ -n "$RUNNER_ENV_ROOT" ]; then
  echo ""
  echo ">>> Runner-env（$RUNNER_ENV_ROOT）..."

  if [ -d "$RUNNER_ENV_ROOT/runner-env" ] || [ -f "$RUNNER_ENV_ROOT" ]; then
    VERSIONS_TXT="$(read_member "$RUNNER_ENV_ROOT" "runner-env/versions.txt")"
    if [ -z "$VERSIONS_TXT" ]; then
      fail "versions.txt 缺失（runner-env/versions.txt）"
    else
      ACTUAL_RUNNER_NODE="$(printf '%s\n' "$VERSIONS_TXT" | grep -oP '^node=\K[^ ]+' | head -1)"
      ACTUAL_RUNNER_BUN="$(printf '%s\n' "$VERSIONS_TXT" | grep -oP '^bun=\K[^ ]+' | head -1)"
      ACTUAL_RUNNER_PNPM="$(printf '%s\n' "$VERSIONS_TXT" | grep -oP '^pnpm=\K[^ ]+' | head -1)"

      [ "$ACTUAL_RUNNER_NODE" != "$EXPECT_RUNNER_NODE" ] \
        && fail "runner node 版本不匹配: 压缩包=${ACTUAL_RUNNER_NODE:-缺失} 期望=${EXPECT_RUNNER_NODE}" \
        || say "runner node 版本一致: ${ACTUAL_RUNNER_NODE}"
      [ "$ACTUAL_RUNNER_BUN" != "$EXPECT_RUNNER_BUN" ] \
        && fail "runner bun 版本不匹配: 压缩包=${ACTUAL_RUNNER_BUN:-缺失} 期望=${EXPECT_RUNNER_BUN}" \
        || say "runner bun 版本一致: ${ACTUAL_RUNNER_BUN}"
      [ "$ACTUAL_RUNNER_PNPM" != "$EXPECT_RUNNER_PNPM" ] \
        && fail "runner pnpm 版本不匹配: 压缩包=${ACTUAL_RUNNER_PNPM:-缺失} 期望=${EXPECT_RUNNER_PNPM}" \
        || say "runner pnpm 版本一致: ${ACTUAL_RUNNER_PNPM}"
    fi
  else
    say "runner-env 未解压（跳过 runner-env 检查）"
  fi
fi

# ── 汇总 ─────────────────────────────────────────────────────────────────────

echo ""
if [ "$FAILURES" -gt 0 ]; then
  echo "=== 版本检查失败（${FAILURES} 项不一致）==="
  echo "    请在外网机器重新生成并上传压缩包:"
  echo "      bash scripts/lingji/prepare-sidecar-tarball.sh <platform> <arch>"
  echo "      bash scripts/lingji/prepare-runner-env.sh <platform> <arch>"
  echo "    然后更新 CI 脚本中的 SIDECAR_TGZ / RUNNER_ENV_TGZ URL（版本号在文件名里）。"
  exit 1
fi

echo "=== 版本检查通过 ==="
