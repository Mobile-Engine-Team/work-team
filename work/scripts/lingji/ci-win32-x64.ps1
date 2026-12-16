# ci-win32-x64.ps1 — 灵畿 CI Windows amd64 完整构建脚本（待 Windows runner 就绪）
# 用法: pwsh -File scripts/lingji/ci-win32-x64.ps1
# 注意: 必须在代码检出步骤的工作目录内运行（源码已存在，无需 git clone）。

$ErrorActionPreference = "Stop"

############################################################
# 第一步，配置全局变量：定义 Artifactory 压缩包 URL、内网 npm 地址及各组件版本常量

$REPO_ROOT = (Get-Location).Path
$SIDECAR_TGZ = "http://artifact.nc.rdcloud.4c.hq.cmcc:80/artifactory/mobile-work-client/sidecar-tarballs/sidecars-win32-x64.tar.gz"
$RUNNER_ENV_TGZ = "http://artifact.nc.rdcloud.4c.hq.cmcc:80/artifactory/mobile-work-client/runner-env/runner-env-win32-x64.tar.gz"
$NPM_REGISTRY = "http://artifact.nc.rdcloud.4c.hq.cmcc/artifactory/api/npm/npm-taobao/"
$NODE_SIDECAR_VER = "22.23.1"
$NODE_SIDECAR_BASE = "node-v$NODE_SIDECAR_VER-win-x64"

############################################################
# 第二步，环境检查：通过 constants.json 确认当前目录为仓库根目录，打印构建平台与时间

if (-not (Test-Path "$REPO_ROOT\constants.json")) {
  Write-Error "未在仓库根目录运行（找不到 constants.json，当前目录: $REPO_ROOT）"
  exit 1
}

Write-Host "=== MobileWork CI: Windows x64 ==="
Write-Host "    仓库: $REPO_ROOT"
Write-Host "    $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')"

############################################################
# 第三步，准备 Runner 环境：检查 Node.js/pnpm 是否就绪，拉取 Bun 工具链

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "Node.js 未安装，请预装 Node.js 24 到 Windows runner"
  exit 1
}

if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
  Write-Host ">>> 安装 pnpm..."
  npm install -g pnpm@11.4.0 --registry $NPM_REGISTRY
}

if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
  Write-Host ">>> 下载 bun..."
  Invoke-WebRequest -Uri $RUNNER_ENV_TGZ -OutFile "$env:TEMP\runner-env.tar.gz"
  tar -xzf "$env:TEMP\runner-env.tar.gz" -C "$env:TEMP\runner-env"
  $BUN_DIR = Get-ChildItem "$env:TEMP\runner-env\runner-env\bun" -Directory | Select-Object -First 1
  $env:Path = "$($BUN_DIR.FullName);$env:Path"
}

Write-Host "    node : $(node --version)"
Write-Host "    pnpm : $(pnpm --version)"
Write-Host "    bun  : $(bun --version)"

############################################################
# 第四步，配置 npm 源：将 npm/pnpm 的 registry 指向内网代理，避免外网访问

npm config set registry $NPM_REGISTRY
$env:MOBILEWORK_ENV = "uat"
$env:MOBILEWORK_LIBREOFFICE_MIRROR = "http://xaw8ep4wgihy:Zs3p2o6uw1q8@artifact.nc.rdcloud.4c.hq.cmcc:80/artifactory/mobile-work-client/libreoffice/"
$env:CI = "true"
$env:MOBILEWORK_DISABLE_DEVTOOLS = "1"
$env:MOBILEWORK_ENABLE_CDP = "0"

############################################################
# 第五步，拉取并注入 Sidecar 压缩包：下载 opencode/Python/Node 运行时及 Electron 二进制到项目目录

Write-Host ">>> 拉取 Sidecar 压缩包..."
$SIDECAR_CACHE = "$REPO_ROOT\.sidecar-cache"
if (Test-Path $SIDECAR_CACHE) { Remove-Item -Recurse -Force $SIDECAR_CACHE }
New-Item -ItemType Directory -Force -Path $SIDECAR_CACHE | Out-Null

Invoke-WebRequest -Uri $SIDECAR_TGZ -OutFile "$SIDECAR_CACHE\sidecars.tar.gz"
tar -xzf "$SIDECAR_CACHE\sidecars.tar.gz" -C $SIDECAR_CACHE

$TARGET_SIDECAR_DIR = "$REPO_ROOT\apps\desktop\resources\sidecars"
New-Item -ItemType Directory -Force -Path $TARGET_SIDECAR_DIR | Out-Null
Copy-Item -Recurse -Force "$SIDECAR_CACHE\sidecars\*" $TARGET_SIDECAR_DIR
Write-Host "    Sidecar 注入完成"

############################################################
# 第六步，启动本地镜像服务：用 HTTP 服务器提供 Electron/Node 二进制，避免构建触发外网下载

$MIRROR_DIR = "$SIDECAR_CACHE\mirror"
if (Test-Path $MIRROR_DIR) {
  $env:ELECTRON_MIRROR = "http://localhost:19876/electron/"
  $env:ELECTRON_BUILDER_BINARIES_MIRROR = "http://localhost:19876/builder/"
  # Windows 上用 npx serve 或 python3 启动 mirror
  if (Get-Command python3 -ErrorAction SilentlyContinue) {
    Start-Process python3 -ArgumentList "-m","http.server","19876","--directory",$MIRROR_DIR -WindowStyle Hidden
    Start-Sleep 1
  }
  Write-Host "    Electron mirror: $env:ELECTRON_MIRROR"

  # prepare-sidecar.mjs --force 会强制重下 Node.js sidecar（cdn.npmmirror.com 内网不通）。
  # 将已注入的 sidecar node 重新打包为 tar.gz（带顶层 node-v<ver>-win-x64/ 目录，
  # 与 prepare-sidecar.mjs 的提取结构一致），放入本地 mirror 供其拉取。
  $NODE_STAGE = "$SIDECAR_CACHE\node-stage"
  if (Test-Path $NODE_STAGE) { Remove-Item -Recurse -Force $NODE_STAGE }
  New-Item -ItemType Directory -Force -Path "$NODE_STAGE\$NODE_SIDECAR_BASE" | Out-Null
  Copy-Item -Recurse -Force "$TARGET_SIDECAR_DIR\node\*" "$NODE_STAGE\$NODE_SIDECAR_BASE\"
  New-Item -ItemType Directory -Force -Path "$MIRROR_DIR\node\v$NODE_SIDECAR_VER" | Out-Null
  tar -czf "$MIRROR_DIR\node\v$NODE_SIDECAR_VER\$NODE_SIDECAR_BASE.tar.gz" -C "$NODE_STAGE" $NODE_SIDECAR_BASE
  $env:MOBILEWORK_NODE_MIRROR = "http://localhost:19876/node/"
  Write-Host "    Node sidecar mirror: $env:MOBILEWORK_NODE_MIRROR"
}

############################################################
# 第七步，版本一致性检查：对比压缩包内版本与仓库要求是否匹配，不匹配则报错退出

if (Get-Command bash -ErrorAction SilentlyContinue) {
  Write-Host ">>> 检查 sidecar / runner-env 版本与仓库要求是否匹配..."
  bash "$REPO_ROOT\scripts\mobilework\check-env-version.sh" $REPO_ROOT "$SIDECAR_CACHE" "$env:TEMP\runner-env"
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} else {
  Write-Host "    WARNING: 未找到 bash，跳过版本一致性检查"
}

############################################################
# 第八步，安装 npm 依赖并编译原生模块：pnpm install 跳过编译脚本，再手动编译 better-sqlite3

Write-Host ">>> pnpm install（跳过编译脚本，原生模块手动编译）..."
pnpm install --ignore-scripts --frozen-lockfile

# better-sqlite3 是唯一需要编译的原生模块（server 进程用，Node 24 ABI）。
# 手动跑 node-gyp（不走 pnpm 沙箱），--nodedir 指向 runner-env 内 Node.js 头文件。
Write-Host ">>> 手动编译 better-sqlite3..."
npm install -g node-gyp --registry $NPM_REGISTRY --silent
$BETTER_SQLITE3_DIR = Get-ChildItem "$REPO_ROOT\node_modules\.pnpm" -Directory -Recurse -Depth 3 |
  Where-Object { $_.FullName -match "\\node_modules\\better-sqlite3$" } |
  Select-Object -First 1
if (-not $BETTER_SQLITE3_DIR) {
  Write-Error "better-sqlite3 目录未找到"
  exit 1
}
Write-Host "    better-sqlite3 → $($BETTER_SQLITE3_DIR.FullName)"
node-gyp rebuild --directory "$($BETTER_SQLITE3_DIR.FullName)" --nodedir "$env:TEMP\runner-env\runner-env\node"

############################################################
# 第九步，预装 plugin seed：用内网 registry 预装 opencode 插件，避免运行时访问外网

# prepare-opencode-plugin-seed.mjs 硬编码 registry.npmmirror.com（内网不通）。
# 用内网 registry 预装 seed，脚本检测到版本匹配会自动跳过。
Write-Host ">>> 预装 plugin seed（内网 npm registry）..."
$OPENCODE_VERSION = (Get-Content "$REPO_ROOT\constants.json" -Raw | ConvertFrom-Json).opencodeVersion.Trim().TrimStart('v')

$PLUGIN_SEED_DIR = "$REPO_ROOT\apps\desktop\resources\opencode-plugin-seed"
if (Test-Path $PLUGIN_SEED_DIR) { Remove-Item -Recurse -Force $PLUGIN_SEED_DIR }
New-Item -ItemType Directory -Force -Path $PLUGIN_SEED_DIR | Out-Null
$PLUGIN_JSON = @{ name = "seed"; private = $true; dependencies = @{ "@opencode-ai/plugin" = $OPENCODE_VERSION } } | ConvertTo-Json
Set-Content -Path "$PLUGIN_SEED_DIR\package.json" -Value $PLUGIN_JSON -Encoding UTF8
Push-Location $PLUGIN_SEED_DIR
npm install --registry $NPM_REGISTRY --no-audit --no-fund --omit=dev --loglevel warn
Pop-Location
Write-Host "    plugin seed done"

$CDT_DIR = "$REPO_ROOT\apps\desktop\resources\opencode-plugin-cache-seed\opencode-chrome-devtools@1.0.4"
if (Test-Path (Split-Path $CDT_DIR)) { Remove-Item -Recurse -Force (Split-Path $CDT_DIR) }
New-Item -ItemType Directory -Force -Path $CDT_DIR | Out-Null
Set-Content -Path "$CDT_DIR\package.json" -Value '{"dependencies":{"opencode-chrome-devtools":"1.0.4"}}' -Encoding UTF8
Push-Location $CDT_DIR
npm install --registry $NPM_REGISTRY --no-audit --no-fund --omit=dev --loglevel warn
Pop-Location
Write-Host "    chrome-devtools seed done"

############################################################
# 第十步，编译项目：执行 pnpm build，完成 TypeScript 编译与 Vite 打包

Write-Host ">>> pnpm build（Sidecar 已就位，跳过外网下载）..."
pnpm build

############################################################
# 第十一步，打包 Electron 安装包：生成 Windows 安装程序（exe）

Write-Host ">>> pnpm package:electron..."
pnpm --filter @mobilework/desktop package:electron

############################################################
# 第十二步，收集构建产物：将安装包拷贝到 output\artifacts 目录

$OUTPUT_DIR = "$REPO_ROOT\output\artifacts"
New-Item -ItemType Directory -Force -Path $OUTPUT_DIR | Out-Null
$DIST_DIR = "$REPO_ROOT\apps\desktop\dist-electron"

Get-ChildItem $DIST_DIR -Filter *.exe | ForEach-Object {
  Copy-Item $_.FullName -Destination $OUTPUT_DIR
  Write-Host "    $_ -> $OUTPUT_DIR"
}

Write-Host ""
Write-Host "=== 构建完成 ==="
Write-Host "    产物: $OUTPUT_DIR"
Get-ChildItem $OUTPUT_DIR | ForEach-Object { Write-Host "    $($_.Name)  $($_.Length)" }
