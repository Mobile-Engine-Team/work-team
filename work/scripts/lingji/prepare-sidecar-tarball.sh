#!/usr/bin/env bash
# =============================================================================
# prepare-sidecar-tarball.sh
#
# 在外网机器（VPN 通 GitHub）上运行，为指定平台/架构下载所有构建所需的 sidecar
# 二进制文件，打包为 tar.gz，供内网 CI runner 拉取解压使用。
#
# 用法:
#   ./scripts/lingji/prepare-sidecar-tarball.sh <platform> <arch> [output-dir]
#
# 示例:
#   ./scripts/lingji/prepare-sidecar-tarball.sh linux x64
#   ./scripts/lingji/prepare-sidecar-tarball.sh darwin arm64 ./my-output/
#
# 参数:
#   platform    : linux | darwin | win32
#   arch        : x64 | arm64
#   output-dir  : 输出目录（默认 output/sidecar-tarballs/）
#
# 环境变量（可覆盖版本号）:
#   ELECTRON_VERSION       Electron 版本（默认从已安装的 node_modules 读取）
#   PY_VERSION             CPython 版本（默认 3.13.14）
#   PBS_TAG                python-build-standalone 发布 tag（默认 20260623）
#   NODE_SIDECAR_VERSION   Node.js sidecar 版本（默认 22.23.1）
#
# 产物:
#   sidecars-{platform}-{arch}.tar.gz
# =============================================================================

set -euo pipefail

# ── 参数解析 ─────────────────────────────────────────────────────────────────

PLATFORM="${1:?Usage: $0 <platform> <arch> [output-dir]}"
ARCH="${2:?}"
OUTPUT_DIR="${3:-$(cd "$(dirname "$0")/../.." && pwd)/output/sidecar-tarballs}"

case "$PLATFORM" in
  linux|darwin|win32) ;;
  *) echo "ERROR: unsupported platform '$PLATFORM' (expected linux|darwin|win32)" >&2; exit 1 ;;
esac
case "$ARCH" in
  x64|arm64) ;;
  *) echo "ERROR: unsupported arch '$ARCH' (expected x64|arm64)" >&2; exit 1 ;;
esac

# ── 路径 ─────────────────────────────────────────────────────────────────────

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

OUTPUT_DIR="$(cd "$OUTPUT_DIR" 2>/dev/null && pwd || echo "$OUTPUT_DIR")"
mkdir -p "$OUTPUT_DIR"

# ── 版本号 ───────────────────────────────────────────────────────────────────

ELECTRON_VERSION="${ELECTRON_VERSION:-$(node -e "console.log(require('$REPO_ROOT/apps/desktop/node_modules/electron/package.json').version)")}"
PY_VERSION="${PY_VERSION:-3.13.14}"
PBS_TAG="${PBS_TAG:-20260623}"
NODE_SIDECAR_VERSION="${NODE_SIDECAR_VERSION:-22.23.1}"

echo "=== Sidecar tarball: platform=$PLATFORM arch=$ARCH ==="
echo "    Electron  : v${ELECTRON_VERSION}"
echo "    CPython   : ${PY_VERSION}+${PBS_TAG}"
echo "    Node.js   : v${NODE_SIDECAR_VERSION}"

# ── 平台映射 ─────────────────────────────────────────────────────────────────

# opencode target triple (prepare-sidecar.mjs 使用)
case "$PLATFORM-$ARCH" in
  linux-x64)    TARGET_TRIPLE="x86_64-unknown-linux-gnu" ;;
  linux-arm64)  TARGET_TRIPLE="aarch64-unknown-linux-gnu" ;;
  darwin-arm64) TARGET_TRIPLE="aarch64-apple-darwin" ;;
  win32-x64)    TARGET_TRIPLE="x86_64-pc-windows-msvc" ;;
  win32-arm64)  TARGET_TRIPLE="aarch64-pc-windows-msvc" ;;
  darwin-x64)   TARGET_TRIPLE="x86_64-apple-darwin" ;;
  *) echo "ERROR: unsupported combination $PLATFORM-$ARCH" >&2; exit 1 ;;
esac

WIN_EXE=""
if [ "$PLATFORM" = "win32" ]; then
  WIN_EXE=".exe"
fi

# Electron naming
ELECTRON_PLATFORM="$PLATFORM"  # linux, darwin, win32
ELECTRON_ARCH="$ARCH"          # x64, arm64

# Node.js arch naming
case "$PLATFORM-$ARCH" in
  linux-x64)    NODE_ARCH="linux-x64" ;;
  linux-arm64)  NODE_ARCH="linux-arm64" ;;
  darwin-arm64) NODE_ARCH="darwin-arm64" ;;
  darwin-x64)   NODE_ARCH="darwin-x64" ;;
  win32-x64)    NODE_ARCH="win-x64" ;;
  win32-arm64)  NODE_ARCH="win-arm64" ;;
  *) echo "ERROR: no node arch for $PLATFORM-$ARCH" >&2; exit 1 ;;
esac

IS_LINUX=false
[ "$PLATFORM" = "linux" ] && IS_LINUX=true

# ── 工作目录结构 ─────────────────────────────────────────────────────────────

SIDECAR_DIR="$WORK_DIR/sidecars"
MIRROR_DIR="$WORK_DIR/mirror"
mkdir -p "$SIDECAR_DIR" "$MIRROR_DIR/electron" "$MIRROR_DIR/builder"

# ── 下载 CPython 3.13 standalone ─────────────────────────────────────────────

echo ""
echo ">>> [2/5] 下载 CPython ${PY_VERSION}..."

PBS_MIRROR="${UV_PYTHON_INSTALL_MIRROR:-https://mirror.nju.edu.cn/github-release/astral-sh/python-build-standalone/}"
PBS_MIRROR="${PBS_MIRROR%/}/"
PY_ASSET="cpython-${PY_VERSION}+${PBS_TAG}-${TARGET_TRIPLE}-install_only.tar.gz"
PY_URL="${PBS_MIRROR}${PBS_TAG}/${PY_ASSET}"
PY_DL="$WORK_DIR/cpython.tar.gz"
PY_EXTRACT="$WORK_DIR/cpython-extract"
mkdir -p "$PY_EXTRACT"

curl -fSL --retry 3 --retry-delay 5 -o "$PY_DL" "$PY_URL"
tar -xzf "$PY_DL" -C "$PY_EXTRACT"

PYTHON_DIR="$SIDECAR_DIR/python"
mkdir -p "$PYTHON_DIR"

# install_only tarball 顶层是 python/ 目录
EXTRACTED_PY="$PY_EXTRACT/python"
if [ ! -d "$EXTRACTED_PY" ]; then
  EXTRACTED_PY="$PY_EXTRACT"  # 可能没有顶层目录
fi

cp -r "$EXTRACTED_PY"/* "$PYTHON_DIR/"

# Unix: 确保 python → python3 软链接（pip 安装前先建好）
if [ "$PLATFORM" != "win32" ]; then
  PY_BIN_DIR="$PYTHON_DIR/bin"
  if [ ! -e "$PY_BIN_DIR/python" ] && [ -e "$PY_BIN_DIR/python3" ]; then
    ln -sf python3 "$PY_BIN_DIR/python"
  fi
  chmod +x "$PY_BIN_DIR/python3" "$PY_BIN_DIR/python" 2>/dev/null || true
fi

# 与普通构建共用依赖安装、哈希校验、可迁移 CLI 和缓存契约。
# 任何依赖准备失败都终止离线包生成，不能把缺包留给客户端首用补装。
echo ">>> 预装 bundled Python 包与 cmit-browser..."
node "$REPO_ROOT/apps/desktop/scripts/cmit-browser-runtime.mjs" "$PYTHON_DIR" "$PLATFORM"
PKG_HASH="$(node "$REPO_ROOT/apps/desktop/scripts/cmit-browser-runtime.mjs" --contract)"

# 版本标记（必须与 prepare-sidecar.mjs 的 wantMarker 精确匹配:
# <py>+<pbs>-<triple>-packages-<contractHash>）
PY_MARKER="${PY_VERSION}+${PBS_TAG}-${TARGET_TRIPLE}-packages-${PKG_HASH}"
echo "$PY_MARKER" > "$PYTHON_DIR/.mobilework-py-version"

echo "    CPython → $PYTHON_DIR ($PY_MARKER)"

# ── 下载 Node.js sidecar ─────────────────────────────────────────────────────

echo ""
echo ">>> [3/5] 下载 Node.js v${NODE_SIDECAR_VERSION}..."

NODE_MIRROR="${MOBILEWORK_NODE_MIRROR:-https://cdn.npmmirror.com/binaries/node/}"
NODE_MIRROR="${NODE_MIRROR%/}/"
NODE_EXT="tar.gz"
[ "$PLATFORM" = "win32" ] && NODE_EXT="zip"
NODE_ASSET="node-v${NODE_SIDECAR_VERSION}-${NODE_ARCH}.${NODE_EXT}"
NODE_URL="${NODE_MIRROR}v${NODE_SIDECAR_VERSION}/${NODE_ASSET}"
NODE_DL="$WORK_DIR/node.${NODE_EXT}"
NODE_EXTRACT="$WORK_DIR/node-extract"
mkdir -p "$NODE_EXTRACT"

curl -fSL --retry 3 --retry-delay 5 -o "$NODE_DL" "$NODE_URL"

if [[ "$NODE_EXT" == "zip" ]]; then
  unzip -q "$NODE_DL" -d "$NODE_EXTRACT"
else
  tar -xzf "$NODE_DL" -C "$NODE_EXTRACT"
fi

NODE_DIR="$SIDECAR_DIR/node"
mkdir -p "$NODE_DIR"

NODE_INNER="$NODE_EXTRACT/node-v${NODE_SIDECAR_VERSION}-${NODE_ARCH}"
if [ ! -d "$NODE_INNER" ]; then
  NODE_INNER=$(find "$NODE_EXTRACT" -maxdepth 1 -type d -name "node-v${NODE_SIDECAR_VERSION}*" | head -1)
fi
cp -r "$NODE_INNER"/* "$NODE_DIR/"

NODE_MARKER="${NODE_SIDECAR_VERSION}-${TARGET_TRIPLE}"
echo "$NODE_MARKER" > "$NODE_DIR/.mobilework-node-version"

echo "    Node.js → $NODE_DIR"

# ── 下载 Electron 运行时 ─────────────────────────────────────────────────────

echo ""
echo ">>> [4/5] 下载 Electron v${ELECTRON_VERSION}..."

ELECTRON_ASSET="electron-v${ELECTRON_VERSION}-${ELECTRON_PLATFORM}-${ELECTRON_ARCH}.zip"
ELECTRON_URL="https://github.com/electron/electron/releases/download/v${ELECTRON_VERSION}/${ELECTRON_ASSET}"

# 放入 mirror/electron/ 目录，与 ELECTRON_MIRROR 路径结构一致
ELECTRON_MIRROR_DIR="$MIRROR_DIR/electron/v${ELECTRON_VERSION}"
mkdir -p "$ELECTRON_MIRROR_DIR"
curl -fSL --retry 3 --retry-delay 5 -o "$ELECTRON_MIRROR_DIR/$ELECTRON_ASSET" "$ELECTRON_URL"
echo "    Electron → $ELECTRON_MIRROR_DIR/$ELECTRON_ASSET"

# ── 下载 electron-builder 工具（仅 Linux）────────────────────────────────────

if $IS_LINUX; then
  echo ""
  echo ">>> [5/5] 下载 electron-builder 工具..."

  BUILDER_MIRROR_BASE="https://github.com/electron-userland/electron-builder-binaries/releases/download"

  # electron-builder 的二进制命名用 x86_64（不是 x64）
  case "$ARCH" in
    x64)   BUILDER_ARCH="x86_64" ;;
    arm64) BUILDER_ARCH="arm64" ;;
    *) echo "ERROR: unsupported builder arch $ARCH" >&2; exit 1 ;;
  esac

  # 仅 x86_64 需要 fpm/appimage。ARM 平台 electron-builder 用系统工具
  if [ "$BUILDER_ARCH" = "arm64" ]; then
    echo "    ARM64: fpm/appimage 预编译工具不可用，electron-builder 将用系统 dpkg-deb/rpmbuild"
  else
    FPM_ASSET="fpm-1.9.3-2.3.1-linux-${BUILDER_ARCH}"
    FPM_DIR="$MIRROR_DIR/builder/${FPM_ASSET}"
    mkdir -p "$FPM_DIR"
    curl -fSL --retry 3 --retry-delay 5 \
      -o "$FPM_DIR/${FPM_ASSET}.7z" \
      "${BUILDER_MIRROR_BASE}/${FPM_ASSET}/${FPM_ASSET}.7z"
    echo "    fpm → $FPM_DIR/${FPM_ASSET}.7z"

    APPIMAGE_ASSET="appimage-12.0.1"
    APPIMAGE_DIR="$MIRROR_DIR/builder/${APPIMAGE_ASSET}"
    mkdir -p "$APPIMAGE_DIR"
    curl -fSL --retry 3 --retry-delay 5 \
      -o "$APPIMAGE_DIR/${APPIMAGE_ASSET}.7z" \
      "${BUILDER_MIRROR_BASE}/${APPIMAGE_ASSET}/${APPIMAGE_ASSET}.7z"
    echo "    appimage → $APPIMAGE_DIR/${APPIMAGE_ASSET}.7z"
  fi
else
  echo ""
  echo ">>> [5/5] 跳过（非 Linux 平台不需要 fpm/appimage）"
fi

# ── 写入 versions.json ───────────────────────────────────────────────────────

DESKTOP_VERSION=$(node -e "console.log(require('$REPO_ROOT/apps/desktop/package.json').version)")
cat > "$SIDECAR_DIR/versions.json" <<EOF
{
  "openwork-server": {
    "version": "${DESKTOP_VERSION}",
    "sha256": "in-process"
  },
}
EOF

# 同时写入带 target triple 后缀的副本（electron-builder.yml filter 需要）
cp "$SIDECAR_DIR/versions.json" \
   "$SIDECAR_DIR/versions.json-${TARGET_TRIPLE}$WIN_EXE"

# ── 打包 ─────────────────────────────────────────────────────────────────────
# 产物用固定名（不带版本号），与 runner-env 一致：版本升级时覆盖上传同名文件，
# CI 脚本的 SIDECAR_TGZ URL 无需随之改动。版本正确性由 check-env-version.sh
# 在构建前读压缩包内部的版本标记文件（versions.json / .mobilework-*-version /
# mirror/electron/v<ver> 目录名）兜底校验。

TARBALL_NAME="sidecars-${PLATFORM}-${ARCH}.tar.gz"
TARBALL_PATH="$OUTPUT_DIR/$TARBALL_NAME"

echo ""
echo ">>> 打包 $TARBALL_NAME ..."
tar -czf "$TARBALL_PATH" -C "$WORK_DIR" sidecars mirror

SIZE=$(du -h "$TARBALL_PATH" | cut -f1)
echo ""
echo "=== 完成 ==="
echo "    产物: $TARBALL_PATH"
echo "    大小: $SIZE"
echo ""
echo "    上传到内网 Artifactory（覆盖同名文件）:"
echo "    curl -u '${ART_AUTH:-xaw8ep4wgihy:Zs3p2o6uw1q8}' -T '$TARBALL_PATH' \\"
echo "      '${ART_BASE:-http://artifact.nc.rdcloud.4c.hq.cmcc:80/artifactory/mobile-work-client/sidecar-tarballs}/$TARBALL_NAME'"
