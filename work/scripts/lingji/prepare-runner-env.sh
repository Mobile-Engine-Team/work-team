#!/usr/bin/env bash
# =============================================================================
# prepare-runner-env.sh
#
# 在外网机器上运行，下载 CI runner 所需的运行时工具（Node.js / pnpm / bun / Rust），
# 打包为 tar.gz，供内网 CI runner 拉取解压使用。
#
# 用法:
#   ./scripts/lingji/prepare-runner-env.sh <platform> <arch> [output-dir]
#
# 示例:
#   ./scripts/lingji/prepare-runner-env.sh linux x64
#   ./scripts/lingji/prepare-runner-env.sh darwin arm64
#
# 产物:
#   runner-env-{platform}-{arch}.tar.gz
#
# 环境变量（可覆盖版本号）:
#   NODE_VERSION    Node.js 版本（默认 24.11.0）
#   PNPM_VERSION    pnpm 版本（默认 11.4.0）
#   BUN_VERSION     bun 版本（默认 latest）
# =============================================================================

set -euo pipefail

# ── 参数解析 ─────────────────────────────────────────────────────────────────

PLATFORM="${1:?Usage: $0 <platform> <arch> [output-dir]}"
ARCH="${2:?}"
OUTPUT_DIR="${3:-$(cd "$(dirname "$0")/../.." && pwd)/output/runner-env}"

case "$PLATFORM" in
  linux|darwin|win32) ;;
  *) echo "ERROR: unsupported platform '$PLATFORM'" >&2; exit 1 ;;
esac

# ── 版本号 ───────────────────────────────────────────────────────────────────

NODE_VERSION="${NODE_VERSION:-24.11.0}"
PNPM_VERSION="${PNPM_VERSION:-11.4.0}"
BUN_VERSION="${BUN_VERSION:-1.3.14}"

echo "=== Runner env tarball: platform=$PLATFORM arch=$ARCH ==="
echo "    Node.js : v${NODE_VERSION}"
echo "    pnpm    : v${PNPM_VERSION}"
echo "    bun     : v${BUN_VERSION}"
echo "    Rust    : stable toolchain"

# ── 路径 ─────────────────────────────────────────────────────────────────────

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT
ENV_DIR="$WORK_DIR/runner-env"
mkdir -p "$ENV_DIR"

OUTPUT_DIR="$(cd "$OUTPUT_DIR" 2>/dev/null && pwd || echo "$OUTPUT_DIR")"
mkdir -p "$OUTPUT_DIR"

IS_WINDOWS=false
[ "$PLATFORM" = "win32" ] && IS_WINDOWS=true

# ── Node.js 命名映射 ─────────────────────────────────────────────────────────

case "$PLATFORM-$ARCH" in
  linux-x64)    NODE_PLAT="linux-x64" ;;
  linux-arm64)  NODE_PLAT="linux-arm64" ;;
  darwin-arm64) NODE_PLAT="darwin-arm64" ;;
  darwin-x64)   NODE_PLAT="darwin-x64" ;;
  win32-x64)    NODE_PLAT="win-x64" ;;
  win32-arm64)  NODE_PLAT="win-arm64" ;;
  *) echo "ERROR: unsupported $PLATFORM-$ARCH" >&2; exit 1 ;;
esac

# ── Target triple（Rust 下载用）─────────────────────────────────────────────────

case "$PLATFORM-$ARCH" in
  linux-x64)    TARGET_TRIPLE="x86_64-unknown-linux-gnu" ;;
  linux-arm64)  TARGET_TRIPLE="aarch64-unknown-linux-gnu" ;;
  darwin-arm64) TARGET_TRIPLE="aarch64-apple-darwin" ;;
  darwin-x64)   TARGET_TRIPLE="x86_64-apple-darwin" ;;
  win32-x64)    TARGET_TRIPLE="x86_64-pc-windows-msvc" ;;
  win32-arm64)  TARGET_TRIPLE="aarch64-pc-windows-msvc" ;;
esac

# ── 下载 Node.js ─────────────────────────────────────────────────────────────

echo ""
echo ">>> [1/4] 下载 Node.js v${NODE_VERSION}..."

NODE_EXT="tar.xz"
[ "$PLATFORM" = "win32" ] && NODE_EXT="zip"
NODE_ASSET="node-v${NODE_VERSION}-${NODE_PLAT}.${NODE_EXT}"
NODE_URL="https://nodejs.org/dist/v${NODE_VERSION}/${NODE_ASSET}"
NODE_DL="$WORK_DIR/node.${NODE_EXT}"

curl -fSL --retry 3 --retry-delay 5 -o "$NODE_DL" "$NODE_URL"

NODE_DIR="$ENV_DIR/node"
mkdir -p "$NODE_DIR"

if [[ "$NODE_EXT" == "zip" ]]; then
  unzip -q "$NODE_DL" -d "$WORK_DIR/node-extract"
else
  tar -xJf "$NODE_DL" -C "$WORK_DIR" 2>/dev/null || tar -xf "$NODE_DL" -C "$WORK_DIR"
fi

NODE_INNER=$(find "$WORK_DIR" -maxdepth 2 -type d -name "node-v${NODE_VERSION}*" | head -1)
if [ -z "$NODE_INNER" ]; then
  echo "ERROR: Node.js extracted directory not found" >&2; exit 1
fi
cp -r "$NODE_INNER"/* "$NODE_DIR/"
echo "    Node.js → $NODE_DIR"

# 下载 Node.js 头文件（node-gyp 编译 native 模块如 better-sqlite3 需要）
NODE_HEADERS_TGZ="node-v${NODE_VERSION}-headers.tar.gz"
NODE_HEADERS_URL="https://nodejs.org/dist/v${NODE_VERSION}/${NODE_HEADERS_TGZ}"
NODE_HEADERS_DL="$WORK_DIR/node-headers.tar.gz"
NODE_HEADERS_EXT="$WORK_DIR/node-headers-extract"
mkdir -p "$NODE_HEADERS_EXT"

curl -fSL --retry 3 --retry-delay 5 -o "$NODE_HEADERS_DL" "$NODE_HEADERS_URL"
tar -xzf "$NODE_HEADERS_DL" -C "$NODE_HEADERS_EXT"
mkdir -p "$NODE_DIR/include"
cp -r "$NODE_HEADERS_EXT/node-v${NODE_VERSION}/include"/* "$NODE_DIR/include/"
echo "    Node.js headers → $NODE_DIR/include/"

# ── pnpm（不预下载，CI runner 通过 corepack 安装，走内网 npm registry）─────────

echo ""
echo ">>> [2/4] 跳过 pnpm（CI runner 上通过 corepack 安装）"

# pnpm 不在 runner env 中预下载。原因：
# 1) pnpm GitHub releases tarball 约 48MB，中国网络不稳定
# 2) CI runner 上 Node.js 自带 corepack，执行 `corepack prepare pnpm@${PNPM_VERSION} --activate` 即可
# 3) corepack 从 npm registry 下载 pnpm，内网 npm 源可达
# runner 上执行：
#   corepack enable
#   corepack prepare pnpm@${PNPM_VERSION} --activate

# ── 下载 bun ─────────────────────────────────────────────────────────────────

echo ""
echo ">>> [3/4] 下载 bun v${BUN_VERSION}..."

BUN_DIR="$ENV_DIR/bun"
mkdir -p "$BUN_DIR"

case "$PLATFORM-$ARCH" in
  linux-x64)    BUN_TARGET="bun-linux-x64-baseline" ;;
  linux-arm64)  BUN_TARGET="bun-linux-aarch64" ;;
  darwin-arm64) BUN_TARGET="bun-darwin-aarch64" ;;
  darwin-x64)   BUN_TARGET="bun-darwin-x64-baseline" ;;
  win32-x64)    BUN_TARGET="bun-windows-x64-baseline" ;;
  *) echo "ERROR: unsupported bun target $PLATFORM-$ARCH" >&2; exit 1 ;;
esac

BUN_ASSET="${BUN_TARGET}.zip"
BUN_URL="https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}/${BUN_ASSET}"
BUN_DL="$WORK_DIR/bun.zip"

curl -fSL --retry 3 --retry-delay 5 -o "$BUN_DL" "$BUN_URL"
unzip -q "$BUN_DL" -d "$BUN_DIR"
chmod +x "$BUN_DIR/${BUN_TARGET}/bun" 2>/dev/null || true

echo "    bun → $BUN_DIR"

# ── 下载 Rust 工具链（预编译独立包，不依赖 rustup-init）──────────────────────

echo ""
echo ">>> [4/4] 下载 Rust 工具链..."

# Rust target triple 映射
case "$TARGET_TRIPLE" in
  *) RUST_TRIPLE="$TARGET_TRIPLE" ;;
esac

RUST_DIR="$ENV_DIR/rust"

if $IS_WINDOWS; then
  echo "    NOTE: Windows Rust 工具链需要 Visual Studio Build Tools，请在 runner 上预装"
  echo "    跳过 Rust 打包。"
  mkdir -p "$RUST_DIR/bin" "$RUST_DIR/lib"
else
  # 从 channel-rust-stable.toml 获取最新 stable 版本号
  RUST_CHANNEL_URL="https://static.rust-lang.org/dist/channel-rust-stable.toml"
  RUST_CHANNEL_FILE="$WORK_DIR/channel-rust-stable.toml"
  curl -sSL -o "$RUST_CHANNEL_FILE" "$RUST_CHANNEL_URL"
  RUST_VERSION="${RUST_VERSION:-$(awk '/^\[pkg\.rustc\]$/{f=1} f && /^version/{print $3; exit}' "$RUST_CHANNEL_FILE" | tr -d '"')}"
  if [ -z "$RUST_VERSION" ]; then
    echo "    ERROR: 无法解析 Rust 版本号" >&2; exit 1
  fi
  echo "    Rust stable: ${RUST_VERSION}"

  RUST_TGZ="rust-${RUST_VERSION}-${RUST_TRIPLE}.tar.xz"
  RUST_URL="https://static.rust-lang.org/dist/${RUST_TGZ}"
  RUST_DL="$WORK_DIR/rust.tar.xz"
  RUST_EXT="$WORK_DIR/rust-extract"
  mkdir -p "$RUST_EXT"

  curl -fSL --retry 3 --retry-delay 5 -o "$RUST_DL" "$RUST_URL"
  tar -xJf "$RUST_DL" -C "$RUST_EXT"

  RUST_SRC="$RUST_EXT/rust-${RUST_VERSION}-${RUST_TRIPLE}"

  # 构建标准 sysroot 结构（rustc 通过相对路径自动发现 sysroot）
  # 如果 rustc 位于 $RUST_DIR/bin/rustc，sysroot 为 $RUST_DIR/lib/rustlib/
  mkdir -p "$RUST_DIR/bin" "$RUST_DIR/lib/rustlib/${RUST_TRIPLE}/lib"

  cp "$RUST_SRC/rustc/bin/rustc" "$RUST_DIR/bin/"
  cp "$RUST_SRC/cargo/bin/cargo" "$RUST_DIR/bin/"
  chmod +x "$RUST_DIR/bin/rustc" "$RUST_DIR/bin/cargo"

  cp "$RUST_SRC/rust-std-${RUST_TRIPLE}/lib/"*.rlib "$RUST_DIR/lib/rustlib/${RUST_TRIPLE}/lib/" 2>/dev/null || true
  cp "$RUST_SRC/rust-std-${RUST_TRIPLE}/lib/"*.so  "$RUST_DIR/lib/rustlib/${RUST_TRIPLE}/lib/" 2>/dev/null || true
  # 某些版本把 stdlib 文件放在 lib/rustlib/ 子目录下
  if [ -d "$RUST_SRC/rust-std-${RUST_TRIPLE}/lib/rustlib" ]; then
    cp -r "$RUST_SRC/rust-std-${RUST_TRIPLE}/lib/rustlib/"* "$RUST_DIR/lib/rustlib/" 2>/dev/null || true
  fi

  echo "    Rust → $RUST_DIR"
fi

# ── 写入版本清单 ─────────────────────────────────────────────────────────────

cat > "$ENV_DIR/versions.txt" <<EOF
node=${NODE_VERSION}
pnpm=${PNPM_VERSION}
bun=${BUN_VERSION}
rust=stable
EOF

# ── 打包 ─────────────────────────────────────────────────────────────────────

TARBALL_NAME="runner-env-${PLATFORM}-${ARCH}.tar.gz"
TARBALL_PATH="$OUTPUT_DIR/$TARBALL_NAME"

echo ""
echo ">>> 打包 $TARBALL_NAME ..."
tar -czf "$TARBALL_PATH" -C "$WORK_DIR" runner-env

SIZE=$(du -h "$TARBALL_PATH" | cut -f1)
echo ""
echo "=== 完成 ==="
echo "    产物: $TARBALL_PATH"
echo "    大小: $SIZE"
echo ""
echo "    Runner 上解压后，将以下路径加入 PATH:"
echo "    export PATH=\"\$EXTRACT_DIR/runner-env/node/bin:\$EXTRACT_DIR/runner-env/bun/${BUN_TARGET}:\$PATH\""
echo "    pnpm 通过 corepack 安装（走内网 npm registry）"
if ! $IS_WINDOWS; then
  echo "    export PATH=\"\$EXTRACT_DIR/runner-env/rust/bin:\$PATH\""
fi
