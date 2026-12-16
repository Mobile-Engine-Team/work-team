#!/usr/bin/env bash
# ci-linux-arm64.sh — 灵畿 CI Linux arm64 完整构建脚本（待 runner 就绪）
# 用法: bash scripts/lingji/ci-linux-arm64.sh
# 注意: 必须在代码检出步骤的工作目录内运行（源码已存在，无需 git clone）。

set -euo pipefail

# 本脚本在 build:electron 后直调 electron-builder，未接入 .electron-dist staging；
# 固定走基线明文，避免默认 on 触发 beforePack fail-closed 或打出半混淆包。
export MOBILEWORK_OBFUSCATE=off

############################################################
# 第一步，配置全局变量：定义 Artifactory 压缩包 URL、内网 npm 地址、认证信息及各组件版本常量

REPO_ROOT="$(pwd)"
SIDECAR_TGZ="http://artifact.nc.rdcloud.4c.hq.cmcc:80/artifactory/mobile-work-client/sidecar-tarballs/sidecars-linux-arm64.tar.gz"
RUNNER_ENV_TGZ="http://artifact.nc.rdcloud.4c.hq.cmcc:80/artifactory/mobile-work-client/runner-env/runner-env-linux-arm64.tar.gz"
NPM_REGISTRY="http://artifact.nc.rdcloud.4c.hq.cmcc/artifactory/api/npm/npm-taobao/"
ART_AUTH="xaw8ep4wgihy:Zs3p2o6uw1q8"
NODE_SIDECAR_VER="22.23.1"
NODE_SIDECAR_BASE="node-v${NODE_SIDECAR_VER}-linux-arm64"

############################################################
# 第二步，环境检查：通过 constants.json 确认当前目录为仓库根目录，打印构建平台与时间

if [ ! -f "$REPO_ROOT/constants.json" ]; then
  echo "ERROR: 未在仓库根目录运行（找不到 constants.json，当前目录: $REPO_ROOT）" >&2
  exit 1
fi

echo "=== MobileWork CI: Linux arm64 ==="
echo "    仓库: $REPO_ROOT"
echo "    $(date '+%Y-%m-%d %H:%M:%S')"

############################################################
# 第三步，准备 Runner 环境：从内网拉取 Node.js/Bun/Rust 工具链，安装 pnpm

if ! command -v node &>/dev/null || ! command -v pnpm &>/dev/null || ! command -v bun &>/dev/null; then
  echo ">>> 拉取 Runner 环境..."
  curl -fSL --retry 3 -u "$ART_AUTH" -o /tmp/runner-env.tar.gz "$RUNNER_ENV_TGZ"
  mkdir -p /tmp/runner-env
  tar -xzf /tmp/runner-env.tar.gz -C /tmp/runner-env

  export PATH="/tmp/runner-env/runner-env/node/bin:$PATH"
  BUN_DIR=$(find /tmp/runner-env/runner-env/bun -maxdepth 2 -type d -name "bun-*" | head -1)
  [ -n "$BUN_DIR" ] && export PATH="$BUN_DIR:$PATH"
  RUST_BIN="/tmp/runner-env/runner-env/rust/bin"
  [ -d "$RUST_BIN" ] && export PATH="$RUST_BIN:$PATH"
fi

if ! command -v pnpm &>/dev/null; then
  echo ">>> 安装 pnpm..."
  npm install -g pnpm@11.4.0 --registry "$NPM_REGISTRY"
fi

echo "    node : $(node --version)"
echo "    pnpm : $(pnpm --version)"
echo "    bun  : $(bun --version)"
command -v rustc &>/dev/null && echo "    rustc: $(rustc --version)" || echo "    rustc: (not installed)"

############################################################
# 第四步，安装系统依赖：apt 安装 Electron 编译所需的 GTK/WebKit 等系统库

if ! dpkg -s libwebkit2gtk-4.1-dev &>/dev/null 2>&1; then
  echo ">>> 安装系统依赖..."
  apt-get update -qq
  apt-get install -y -qq libwebkit2gtk-4.1-dev libjavascriptcoregtk-4.1-dev rpm python3 libnss3 libcups2 libxinerama1 libcairo2
fi

############################################################
# 第五步，配置 npm 源：将 npm/pnpm 的 registry 指向内网代理，避免外网访问

export NPM_CONFIG_REGISTRY="$NPM_REGISTRY"
npm config set registry "$NPM_REGISTRY"
export PIP_INDEX_URL="http://artifact.nc.rdcloud.4c.hq.cmcc:80/artifactory/api/pypi/pypi-aliyun/simple/"
export MOBILEWORK_ENV="${MOBILEWORK_ENV:-uat}"
export MOBILEWORK_LIBREOFFICE_MIRROR="http://xaw8ep4wgihy:Zs3p2o6uw1q8@artifact.nc.rdcloud.4c.hq.cmcc:80/artifactory/mobile-work-client/libreoffice/"
export CI=true
export MOBILEWORK_DISABLE_DEVTOOLS=1
export MOBILEWORK_ENABLE_CDP=0

############################################################
# 第六步，拉取并注入 Sidecar 压缩包：下载 opencode/Python/Node 运行时及 Electron 二进制到项目目录

echo ">>> 拉取 Sidecar 压缩包..."
SIDECAR_CACHE="$REPO_ROOT/.sidecar-cache"
rm -rf "$SIDECAR_CACHE"
mkdir -p "$SIDECAR_CACHE"
curl -fSL --retry 3 -u "$ART_AUTH" -o "$SIDECAR_CACHE/sidecars.tar.gz" "$SIDECAR_TGZ"
tar -xzf "$SIDECAR_CACHE/sidecars.tar.gz" -C "$SIDECAR_CACHE"

TARGET_SIDECAR_DIR="$REPO_ROOT/apps/desktop/resources/sidecars"
mkdir -p "$TARGET_SIDECAR_DIR"
cp -r "$SIDECAR_CACHE/sidecars"/* "$TARGET_SIDECAR_DIR/"
echo "    Sidecar 注入完成"

############################################################
# 第七步，启动本地镜像服务：用 HTTP 服务器提供 Electron/Node 二进制，避免构建触发外网下载

MIRROR_DIR="$SIDECAR_CACHE/mirror"
MIRROR_PORT=19876
if [ -d "$MIRROR_DIR" ]; then
  python3 -m http.server "$MIRROR_PORT" --directory "$MIRROR_DIR" &>/dev/null &
  HTTP_PID=$!
  trap 'kill $HTTP_PID 2>/dev/null || true' EXIT
  sleep 1
  export ELECTRON_MIRROR="http://localhost:$MIRROR_PORT/electron/"
  # arm64 不设 ELECTRON_BUILDER_BINARIES_MIRROR：sidecar 不含 fpm（x86_64 专用），
  # electron-builder 回退到系统自带的 dpkg-deb / rpmbuild（Docker 镜像已预装）。
  echo "    Electron mirror: $ELECTRON_MIRROR"

  # prepare-sidecar.mjs --force 会强制重下 Node.js sidecar（cdn.npmmirror.com 内网不通）。
  # 将已注入的 sidecar node 重新打包为 tar.gz（带顶层 node-v<ver>-<plat>-<arch>/ 目录，
  # 与 prepare-sidecar.mjs 的提取结构一致），放入本地 mirror 供其拉取。
  NODE_STAGE="$SIDECAR_CACHE/node-stage"
  mkdir -p "$NODE_STAGE/$NODE_SIDECAR_BASE"
  cp -r "$TARGET_SIDECAR_DIR/node/." "$NODE_STAGE/$NODE_SIDECAR_BASE/"
  mkdir -p "$MIRROR_DIR/node/v${NODE_SIDECAR_VER}"
  tar -czf "$MIRROR_DIR/node/v${NODE_SIDECAR_VER}/${NODE_SIDECAR_BASE}.tar.gz" \
    -C "$NODE_STAGE" "$NODE_SIDECAR_BASE"
  export MOBILEWORK_NODE_MIRROR="http://localhost:$MIRROR_PORT/node/"
  echo "    Node sidecar mirror: $MOBILEWORK_NODE_MIRROR"
fi

############################################################
# 第八步，版本一致性检查：对比压缩包内版本与仓库要求是否匹配，不匹配则报错退出

echo ">>> 检查 sidecar / runner-env 版本与仓库要求是否匹配..."
bash "$REPO_ROOT/scripts/lingji/check-env-version.sh" "$REPO_ROOT" "$SIDECAR_CACHE" /tmp/runner-env

############################################################
# 第九步，安装 npm 依赖并编译原生模块：pnpm install 跳过编译脚本，再手动编译 better-sqlite3

echo ">>> pnpm install（跳过编译脚本，原生模块手动编译）..."
pnpm install --ignore-scripts --frozen-lockfile

# better-sqlite3 是唯一需要编译的原生模块（server 进程用，Node 24 ABI）。
# 手动跑 node-gyp（不走 pnpm 沙箱），--nodedir 指向 runner-env 内 Node.js 头文件。
echo ">>> 手动编译 better-sqlite3..."
npm install -g node-gyp --registry "$NPM_REGISTRY" --silent
BETTER_SQLITE3_DIR=$(find "$REPO_ROOT/node_modules/.pnpm" -maxdepth 4 -type d -path "*/node_modules/better-sqlite3" | head -1)
if [ -z "$BETTER_SQLITE3_DIR" ]; then
  echo "ERROR: better-sqlite3 目录未找到" >&2
  exit 1
fi
echo "    better-sqlite3 → $BETTER_SQLITE3_DIR"
node-gyp rebuild --directory="$BETTER_SQLITE3_DIR" --nodedir="/tmp/runner-env/runner-env/node"

############################################################
# 第十步，预装 plugin seed：用内网 registry 预装 opencode 插件，避免运行时访问外网

# prepare-opencode-plugin-seed.mjs 硬编码 registry.npmmirror.com（内网不通）。
# 用内网 registry 预装 seed，脚本检测到版本匹配会自动跳过。
echo ">>> 预装 plugin seed（内网 npm registry）..."
OPENCODE_VERSION=$(node -e "console.log(require('$REPO_ROOT/constants.json').opencodeVersion.replace(/^v/,''))")

PLUGIN_SEED_DIR="$REPO_ROOT/apps/desktop/resources/opencode-plugin-seed"
rm -rf "$PLUGIN_SEED_DIR"
mkdir -p "$PLUGIN_SEED_DIR"
echo "{\"name\":\"seed\",\"private\":true,\"dependencies\":{\"@opencode-ai/plugin\":\"$OPENCODE_VERSION\"}}" \
  > "$PLUGIN_SEED_DIR/package.json"
(cd "$PLUGIN_SEED_DIR" && npm install --registry "$NPM_REGISTRY" --no-audit --no-fund --omit=dev --loglevel warn)
echo "    plugin seed done"

CDT_DIR="$REPO_ROOT/apps/desktop/resources/opencode-plugin-cache-seed/opencode-chrome-devtools@1.0.4"
rm -rf "$(dirname "$CDT_DIR")"
mkdir -p "$CDT_DIR"
echo '{"dependencies":{"opencode-chrome-devtools":"1.0.4"}}' > "$CDT_DIR/package.json"
(cd "$CDT_DIR" && npm install --registry "$NPM_REGISTRY" --no-audit --no-fund --omit=dev --loglevel warn)
echo "    chrome-devtools seed done"

############################################################
# 第十一步，编译项目：执行 pnpm build，完成 TypeScript 编译与 Vite 打包

echo ">>> pnpm build（Sidecar 已就位，跳过外网下载）..."
pnpm build

############################################################
# 第十二步，打包 Electron 安装包：生成 Debian/RPM（arm64 跳过 AppImage，该格式不支持 aarch64）

export USE_SYSTEM_FPM=true
echo ">>> pnpm package:electron（arm64 跳过 AppImage，使用系统 Ruby fpm 打 deb）..."
(cd "$REPO_ROOT/apps/desktop" && pnpm run build:stamp && node ./scripts/electron-build.mjs --keep-build-info && pnpm exec electron-builder --config electron-builder.config.cjs --linux deb rpm)

############################################################
# 第十三步，收集构建产物：将安装包拷贝到 output/artifacts 目录

OUTPUT_DIR="$REPO_ROOT/output/artifacts"
mkdir -p "$OUTPUT_DIR"
DIST_DIR="$REPO_ROOT/apps/desktop/dist-electron"
find "$DIST_DIR" -maxdepth 1 -type f \( -name "*.AppImage" -o -name "*.deb" -o -name "*.rpm" \) \
  -exec cp -v {} "$OUTPUT_DIR/" \;

echo ""
echo "=== 构建完成 ==="
echo "    产物: $OUTPUT_DIR"
ls -lh "$OUTPUT_DIR/"
