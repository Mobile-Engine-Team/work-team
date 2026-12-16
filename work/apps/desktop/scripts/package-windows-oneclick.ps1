#requires -Version 5.1
<#
.SYNOPSIS
  MobileWork Windows 本地一键打包 —— 复刻 GitHub Action「Build desktop release」的 win 构建。

.DESCRIPTION
  双击同目录的 package-windows-oneclick.bat 运行（也可命令行执行本脚本）。
  流程：环境检查（缺失自动下载安装）→ prebuilt ripgrep/uv → 选择 Sidecar 下载源
       → 选择 pnpm 安装源 → pnpm install → 选择 PyPI 安装源 → 选择打包环境（prod/uat）
       → 选择是否开启 CDP → 选择是否禁用开发者工具 → package:electron → 输出安装包路径。
  步骤与 docs/operation-runbooks/build-windows-release-locally.md 的手动流程一一对应。

  自动安装的内容全部落在用户目录，不需要管理员权限、不动系统全局安装：
    - Node 24.18.0 → %LOCALAPPDATA%\MobileWorkBuildTools\（仅本脚本会话生效，忽略系统 Node）
    - Python 3.12（uv 安装，供 better-sqlite3@11 在 Node 24 上 node-gyp 编译）
    - ripgrep / uv → %LOCALAPPDATA%\MobileWorkBuildTools\prebuilt\
    - Bun → %USERPROFILE%\.bun（官方安装脚本）
    - Git 缺失时尝试 winget 安装 Git.Git（可能弹 UAC）

.PARAMETER BuildEnv
  prod 或 uat。传入后跳过交互选择，便于命令行复用：
    powershell -NoProfile -ExecutionPolicy Bypass -File package-windows-oneclick.ps1 -BuildEnv uat

.PARAMETER EnableCdp
  1 或 0。传入后跳过交互选择。1 = 开启 CDP 的诊断包（启动后监听 127.0.0.1:9223，
  供 evals/perf 性能测试；勿对外发布）：
    powershell -NoProfile -ExecutionPolicy Bypass -File package-windows-oneclick.ps1 -BuildEnv uat -EnableCdp 1

.PARAMETER DisableDevtools
  1 或 0。传入后跳过交互选择。1 = 禁用开发者工具（默认，正式包：用户无法用 F12 或
  菜单 Toggle Developer Tools 打开 DevTools）；0 = 保留开发者工具（调试包）：
    powershell -NoProfile -ExecutionPolicy Bypass -File package-windows-oneclick.ps1 -BuildEnv uat -DisableDevtools 0


.PARAMETER NpmRegistry
  mirror、official 或 internal。传入后跳过交互选择。mirror = 国内源 registry.npmmirror.com（默认）；
  official = 官方源 registry.npmjs.org；internal = 内网 Artifactory npm-taobao：
    powershell -NoProfile -ExecutionPolicy Bypass -File package-windows-oneclick.ps1 -BuildEnv uat -NpmRegistry mirror

.PARAMETER PypiIndex
  mirror、official 或 internal。传入后跳过交互选择。mirror = 清华 PyPI 镜像（默认）；
  official = pypi.org；internal = 内网 Artifactory PyPI。供 prepare-sidecar 安装 sidecar Python 捆绑包：
    powershell -NoProfile -ExecutionPolicy Bypass -File package-windows-oneclick.ps1 -BuildEnv uat -PypiIndex mirror

.PARAMETER ForceSidecar
  强制重新下载 sidecar（MOBILEWORK_SIDECAR_FORCE_BUILD=1，并取消 MOBILEWORK_REUSE_SIDECARS）。
  缺省仅在本脚本打包时向 electron-build 传递 MOBILEWORK_REUSE_SIDECARS=1，复用已有
  resources/sidecars；其它 build 路径仍默认 prepare-sidecar --force。

.PARAMETER SidecarSource
  mirror、official 或 internal。传入后跳过交互选择。统一设置 Node / CPython / LibreOffice /
  Electron 的下载源（与 scripts/lingji/ci-win32-x64.ps1 口径对齐）：
    mirror   = 国内镜像（npmmirror / NJU / TUNA，默认）
    official = 外网官方（nodejs.org / GitHub / documentfoundation）
    internal = 内网 Artifactory（注入 sidecar 压缩包 + LibreOffice 走内网；npm/PyPI 建议同选 internal）
    powershell -NoProfile -ExecutionPolicy Bypass -File package-windows-oneclick.ps1 -BuildEnv uat -SidecarSource internal

.NOTES
  网络受限时先设代理再运行：$env:HTTPS_PROXY = "http://127.0.0.1:7897"
  GitHub API 限流导致 ripgrep 版本查询失败时，设 $env:RIPGREP_TAG（如 "15.1.0"）跳过查询；
  uv 同理可设 $env:UV_TAG。
#>
param(
  [ValidateSet('prod', 'uat')]
  [string]$BuildEnv,
  [ValidateSet('0', '1')]
  [string]$EnableCdp,
  [ValidateSet('0', '1')]
  [string]$DisableDevtools,
  [ValidateSet('mirror', 'official', 'internal')]
  [string]$NpmRegistry,
  [ValidateSet('mirror', 'official', 'internal')]
  [string]$PypiIndex,
  [ValidateSet('mirror', 'official', 'internal')]
  [string]$SidecarSource,
  [switch]$ForceSidecar,
  [switch]$LaunchedElevated
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # Invoke-WebRequest 不开进度条，提速一个数量级

# 中文 Windows 默认 GBK 控制台；双击 .bat 时 chcp 65001 已切 UTF-8，这里对齐 PowerShell 输出编码
if ($Host.Name -eq 'ConsoleHost') {
  try {
    [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    [Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
  } catch {}
}
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$toolsDir = Join-Path $env:LOCALAPPDATA 'MobileWorkBuildTools'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$NpmRegistryMirror = 'https://registry.npmmirror.com'
$NpmRegistryOfficial = 'https://registry.npmjs.org'
# 与 apps/server knowledge-conversion-service 的 PIP_INDEX_URL 口径一致（清华 simple）
$PypiIndexMirror = 'https://pypi.tuna.tsinghua.edu.cn/simple'
$PypiIndexOfficial = 'https://pypi.org/simple'
# 与 scripts/lingji/ci-win32-x64.ps1、ci-linux-x64.sh 口径一致（Artifactory 令牌 key:token）
$ArtifactoryAuth = 'yiinkto0flze:rUI9S99B0Um6'
$ArtifactoryHost = 'artifact.nc.rdcloud.4c.hq.cmcc:80'
$ArtifactoryBase = "http://${ArtifactoryHost}/artifactory/mobile-work-client"
$NpmRegistryInternal = 'http://artifact.nc.rdcloud.4c.hq.cmcc/artifactory/api/npm/npm-taobao/'
$PypiIndexInternal = "http://${ArtifactoryHost}/artifactory/api/pypi/pypi-aliyun/simple/"
$SidecarTarballUrl = "$ArtifactoryBase/sidecar-tarballs/sidecars-win32-x64.tar.gz"
$SidecarLocalMirrorPort = 19876

function Get-ArtifactoryUrlWithAuth($httpUrl) {
  if ($httpUrl -match '^(https?://)') {
    return ($httpUrl -replace '^(https?://)', "`$1$ArtifactoryAuth@")
  }
  return $httpUrl
}

function Format-UrlForLog($url) {
  return ($url -replace '://[^@/]+@', '://***@')
}

# 与 ci-linux-x64.sh 的 curl -u "$ART_AUTH" 对齐；PowerShell 的 curl 是 Invoke-WebRequest 别名，必须用 curl.exe。
function Invoke-ArtifactoryDownload($url, $outFile) {
  $errors = @()

  $curl = Get-Command curl.exe -ErrorAction SilentlyContinue
  if ($curl) {
    Write-Host '  下载方式: curl.exe -u（与 ci-linux-x64.sh 一致）' -ForegroundColor DarkGray
    & curl.exe -fSL --retry 3 --retry-delay 2 -u $ArtifactoryAuth -o $outFile $url
    if ($LASTEXITCODE -eq 0 -and (Test-Path $outFile) -and (Get-Item $outFile).Length -gt 0) {
      return
    }
    $errors += "curl -u 失败 (exit $LASTEXITCODE)"
    if (Test-Path $outFile) { Remove-Item -Force $outFile -ErrorAction SilentlyContinue }
  } else {
    $errors += '未找到 curl.exe（Git for Windows 自带）'
  }

  $authUrl = Get-ArtifactoryUrlWithAuth $url
  Write-Host '  下载方式: URL 内嵌凭据（与 ci-win32-x64.ps1 LibreOffice 一致）' -ForegroundColor DarkGray
  try {
    Invoke-WebRequest -UseBasicParsing -Uri $authUrl -OutFile $outFile
    if ((Test-Path $outFile) -and (Get-Item $outFile).Length -gt 0) { return }
  } catch {
    $errors += "URL 内嵌凭据: $($_.Exception.Message)"
    if (Test-Path $outFile) { Remove-Item -Force $outFile -ErrorAction SilentlyContinue }
  }

  $authParts = $ArtifactoryAuth.Split(':', 2)
  if ($authParts.Length -eq 2) {
    Write-Host '  下载方式: Invoke-WebRequest -Credential' -ForegroundColor DarkGray
    try {
      $cred = New-Object PSCredential(
        $authParts[0],
        (ConvertTo-SecureString $authParts[1] -AsPlainText -Force)
      )
      Invoke-WebRequest -UseBasicParsing -Uri $url -Credential $cred -OutFile $outFile
      if ((Test-Path $outFile) -and (Get-Item $outFile).Length -gt 0) { return }
    } catch {
      $errors += "Credential: $($_.Exception.Message)"
      if (Test-Path $outFile) { Remove-Item -Force $outFile -ErrorAction SilentlyContinue }
    }
  }

  Fail @(
    '内网 Artifactory 下载失败（curl -u / URL 内嵌凭据 / Credential 均未成功）：'
    ($errors -join '; ')
    '请确认：① 已连办公网/VPN  ② 令牌 key/token 有效  ③ sidecar 制品未过期'
    "手动验证: curl.exe -fL -u `"$($ArtifactoryAuth.Split(':')[0]):***`" -I `"$url`""
  ) -join "`n  "
}

function Set-PypiIndexEnv($indexUrl) {
  $env:PIP_INDEX_URL = $indexUrl
  $env:UV_INDEX_URL = $indexUrl
  $env:UV_DEFAULT_INDEX = $indexUrl
}

function Write-Step($msg, $eta) {
  Write-Host "`n>> $msg" -ForegroundColor Cyan
  if ($eta) { Write-Host "  （预计 $eta，请耐心等待）" -ForegroundColor DarkGray }
}
function Write-Ok($msg)   { Write-Host "  [OK] $msg" -ForegroundColor Green }
function Write-Warn($msg) { Write-Host "  [!] $msg" -ForegroundColor Yellow }
function Fail($msg) {
  Write-Host "`n[FAIL] $msg" -ForegroundColor Red
  if ($LaunchedElevated) { Read-Host '按 Enter 键退出' }
  exit 1
}

function Test-ForceSidecarRebuild {
  return $ForceSidecar -or $env:MOBILEWORK_SIDECAR_FORCE_BUILD -eq '1'
}

function Test-LocalSidecarResourcesCurrent {
  $resourcesDir = Join-Path $repoRoot 'apps\desktop\resources'
  $versionsPath = Join-Path $resourcesDir 'sidecars\versions.json'
  if (-not (Test-Path $versionsPath)) { return $false }

  $checkScript = Join-Path $repoRoot 'scripts\lingji\check-env-version.sh'
  if ((Get-Command bash -ErrorAction SilentlyContinue) -and (Test-Path $checkScript)) {
    $prev = $env:MOBILEWORK_SKIP_VERSION_CHECK
    $env:MOBILEWORK_SKIP_VERSION_CHECK = '0'
    & bash $checkScript $repoRoot $resourcesDir '' 2>$null | Out-Null
    $ok = ($LASTEXITCODE -eq 0)
    if ($null -ne $prev) { $env:MOBILEWORK_SKIP_VERSION_CHECK = $prev }
    else { Remove-Item Env:MOBILEWORK_SKIP_VERSION_CHECK -ErrorAction SilentlyContinue }
    return $ok
  }

  $nodeCheck = @'
const fs = require("fs");
const path = require("path");
const repo = process.argv[1];
const got = String(JSON.parse(fs.readFileSync(path.join(repo, "apps/desktop/resources/sidecars/versions.json"), "utf8")).version || "").trim();
process.exit(got === want ? 0 : 1);
'@
  & node -e $nodeCheck $repoRoot 2>$null | Out-Null
  return ($LASTEXITCODE -eq 0)
}

function Resolve-RegistryUrl($kind) {
  switch ($kind) {
    'official' { return $NpmRegistryOfficial }
    'internal' { return $NpmRegistryInternal }
    default    { return $NpmRegistryMirror }
  }
}

function Resolve-PypiIndexUrl($kind) {
  switch ($kind) {
    'official' { return $PypiIndexOfficial }
    'internal' { return $PypiIndexInternal }
    default    { return $PypiIndexMirror }
  }
}

function Apply-SidecarMirrorEnv($source) {
  switch ($source) {
    'official' {
      $env:MOBILEWORK_NODE_MIRROR = 'https://nodejs.org/dist/'
      $env:UV_PYTHON_INSTALL_MIRROR = 'https://github.com/astral-sh/python-build-standalone/releases/download/'
      $env:MOBILEWORK_LIBREOFFICE_MIRROR = 'https://download.documentfoundation.org/libreoffice/'
      Remove-Item Env:ELECTRON_MIRROR -ErrorAction SilentlyContinue
      Remove-Item Env:ELECTRON_BUILDER_BINARIES_MIRROR -ErrorAction SilentlyContinue
    }
    'internal' {
      $env:MOBILEWORK_LIBREOFFICE_MIRROR = Get-ArtifactoryUrlWithAuth "$ArtifactoryBase/libreoffice/"
      # Node / CPython / Electron 在 Inject-InternalSidecarTarball 注入压缩包后改走本地 mirror；
      # 注入失败或未执行时回落国内镜像，避免内网完全无 sidecar。
      $env:MOBILEWORK_NODE_MIRROR = 'https://cdn.npmmirror.com/binaries/node/'
      $env:UV_PYTHON_INSTALL_MIRROR = 'https://mirror.nju.edu.cn/github-release/astral-sh/python-build-standalone/'
      $env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
      $env:ELECTRON_BUILDER_BINARIES_MIRROR = 'https://npmmirror.com/mirrors/electron-builder-binaries/'
    }
    default {
      $env:MOBILEWORK_NODE_MIRROR = 'https://cdn.npmmirror.com/binaries/node/'
      $env:UV_PYTHON_INSTALL_MIRROR = 'https://mirror.nju.edu.cn/github-release/astral-sh/python-build-standalone/'
      $env:MOBILEWORK_LIBREOFFICE_MIRROR = 'https://mirrors.tuna.tsinghua.edu.cn/libreoffice/libreoffice/'
      $env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
      $env:ELECTRON_BUILDER_BINARIES_MIRROR = 'https://npmmirror.com/mirrors/electron-builder-binaries/'
    }
  }
}

function Start-SidecarLocalMirror($mirrorRoot) {
  if (-not $mirrorRoot -or -not (Test-Path $mirrorRoot)) { return $false }

  $port = $SidecarLocalMirrorPort
  $portBusy = $false
  try {
    $portBusy = [bool](Get-NetTCPConnection -LocalPort $port -ErrorAction SilentlyContinue | Select-Object -First 1)
  } catch {
    $portBusy = $false
  }
  if ($portBusy) {
    Write-Warn "端口 $port 已被占用 — 假定已有本地 mirror 服务，直接复用"
    $env:ELECTRON_MIRROR = "http://localhost:$port/electron/"
    $env:ELECTRON_BUILDER_BINARIES_MIRROR = "http://localhost:$port/builder/"
    $env:MOBILEWORK_NODE_MIRROR = "http://localhost:$port/node/"
    return $true
  }

  $pythonExe = $env:PYTHON
  if (-not (Test-Path $pythonExe)) {
    foreach ($cmd in @('python', 'python3')) {
      $exe = Get-Command $cmd -ErrorAction SilentlyContinue
      if ($exe) { $pythonExe = $exe.Source; break }
    }
  }
  if (-not $pythonExe -or -not (Test-Path $pythonExe)) {
    Write-Warn '未找到 Python，无法启动 sidecar 本地 mirror — Electron/Node 仍走已设镜像 URL'
    return $false
  }

  Write-Warn "启动本地 sidecar mirror（http://localhost:$port/）…"
  Start-Process -FilePath $pythonExe `
    -ArgumentList @('-m', 'http.server', "$port", '--directory', $mirrorRoot) `
    -WindowStyle Hidden | Out-Null
  Start-Sleep -Seconds 1

  $env:ELECTRON_MIRROR = "http://localhost:$port/electron/"
  $env:ELECTRON_BUILDER_BINARIES_MIRROR = "http://localhost:$port/builder/"
  $env:MOBILEWORK_NODE_MIRROR = "http://localhost:$port/node/"
  Write-Ok "本地 mirror: ELECTRON_MIRROR=$($env:ELECTRON_MIRROR)"
  Write-Ok "本地 mirror: MOBILEWORK_NODE_MIRROR=$($env:MOBILEWORK_NODE_MIRROR)"
  return $true
}

function Inject-InternalSidecarTarball {
  $forceSidecar = Test-ForceSidecarRebuild
  $targetSidecarDir = Join-Path $repoRoot 'apps\desktop\resources\sidecars'

  if (-not $forceSidecar -and (Test-LocalSidecarResourcesCurrent)) {
    Write-Ok '本地 resources/sidecars 版本已匹配，跳过内网 sidecar 压缩包拉取与注入'
    $cacheRoot = Join-Path $repoRoot '.sidecar-cache'
    $mirrorRoot = Join-Path $cacheRoot 'mirror'
    if (Test-Path $mirrorRoot) {
      Start-SidecarLocalMirror $mirrorRoot | Out-Null
    }
    return
  }

  Write-Step '拉取内网 sidecar 压缩包（Node / CPython / opencode 等）' '约 3–10 分钟（取决于内网带宽；已缓存则跳过下载）'
  Write-Host "  URL: $SidecarTarballUrl（Artifactory 令牌已配置）" -ForegroundColor DarkGray

  if (-not (Get-Command tar -ErrorAction SilentlyContinue)) {
    Fail '内网 sidecar 模式需要 tar（Git for Windows 自带）；请先安装 Git 后重试'
  }

  $cacheRoot = Join-Path $repoRoot '.sidecar-cache'
  New-Item -ItemType Directory -Force -Path $cacheRoot | Out-Null

  $tarball = Join-Path $cacheRoot 'sidecars-win32-x64.tar.gz'
  if (-not $forceSidecar -and (Test-Path $tarball) -and (Get-Item $tarball).Length -gt 0) {
    Write-Ok "复用已缓存 sidecar 压缩包 -> $tarball"
  } else {
    if (Test-Path $tarball) { Remove-Item -Force $tarball }
    Invoke-ArtifactoryDownload $SidecarTarballUrl $tarball
  }

  foreach ($dirName in @('sidecars', 'mirror')) {
    $dirPath = Join-Path $cacheRoot $dirName
    if ($forceSidecar -and (Test-Path $dirPath)) {
      Remove-Item -Recurse -Force $dirPath
    }
  }

  $extractedSidecars = Join-Path $cacheRoot 'sidecars'
  if ($forceSidecar -or -not (Test-Path $extractedSidecars)) {
    & tar -xzf $tarball -C $cacheRoot
    if ($LASTEXITCODE -ne 0) { Fail 'sidecar 压缩包解压失败' }
  } else {
    Write-Ok '复用已解压 sidecar 缓存（.sidecar-cache/sidecars）'
  }

  if (-not (Test-Path $extractedSidecars)) {
    Fail "压缩包内未找到 sidecars/ 目录 — 制品可能损坏，请按 scripts/lingji/灵畿公共制品更新说明.md 重新上传"
  }

  New-Item -ItemType Directory -Force -Path $targetSidecarDir | Out-Null
  Copy-Item -Path (Join-Path $extractedSidecars '*') -Destination $targetSidecarDir -Recurse -Force
  Write-Ok "sidecar 已注入 -> $targetSidecarDir"

  $mirrorRoot = Join-Path $cacheRoot 'mirror'
  if (Test-Path $mirrorRoot) {
    Start-SidecarLocalMirror $mirrorRoot | Out-Null
  } else {
    Write-Warn '压缩包内无 mirror/ 目录 — Electron/Node 回落到国内镜像 URL'
  }

  if (Get-Command bash -ErrorAction SilentlyContinue) {
    Write-Step '检查 sidecar 版本与仓库要求是否匹配' '< 30 秒'
    & bash (Join-Path $repoRoot 'scripts\lingji\check-env-version.sh') $repoRoot $cacheRoot ''
    if ($LASTEXITCODE -ne 0) {
      Fail 'sidecar 压缩包版本与仓库 constants.json / prepare-sidecar.mjs 不一致 — 请更新内网制品'
    }
    Write-Ok 'sidecar 版本检查通过'
  } else {
    Write-Warn '未找到 bash，跳过 sidecar 版本一致性检查（建议安装 Git Bash）'
  }
}

function Test-IsAdministrator {
  $principal = New-Object Security.Principal.WindowsPrincipal(
    [Security.Principal.WindowsIdentity]::GetCurrent()
  )
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Ensure-Administrator {
  if (Test-IsAdministrator) { return }

  Write-Host ''
  Write-Host '需要管理员权限才能继续打包。' -ForegroundColor Yellow
  Write-Host '请在 UAC 对话框中点击「是」。' -ForegroundColor Yellow
  Write-Host ''

  $elevatedArgs = @(
    '-NoProfile',
    '-ExecutionPolicy', 'Bypass',
    '-File', $PSCommandPath,
    '-LaunchedElevated'
  )
  if ($BuildEnv) {
    $elevatedArgs += '-BuildEnv'
    $elevatedArgs += $BuildEnv
  }
  if ($EnableCdp) {
    $elevatedArgs += '-EnableCdp'
    $elevatedArgs += $EnableCdp
  }
  if ($DisableDevtools) {
    $elevatedArgs += '-DisableDevtools'
    $elevatedArgs += $DisableDevtools
  }
  if ($NpmRegistry) {
    $elevatedArgs += '-NpmRegistry'
    $elevatedArgs += $NpmRegistry
  }
  if ($PypiIndex) {
    $elevatedArgs += '-PypiIndex'
    $elevatedArgs += $PypiIndex
  }
  if ($SidecarSource) {
    $elevatedArgs += '-SidecarSource'
    $elevatedArgs += $SidecarSource
  }
  if ($ForceSidecar) {
    $elevatedArgs += '-ForceSidecar'
  }

  $shellExe = 'powershell.exe'
  if (Get-Command pwsh -ErrorAction SilentlyContinue) {
    $shellExe = (Get-Command pwsh).Source
  }

  try {
    Write-Host '请在 UAC 中点「是」后，于弹出的管理员窗口查看打包进度（本窗口会等待其结束）。' -ForegroundColor DarkGray
    $proc = Start-Process -FilePath $shellExe `
      -Verb RunAs `
      -ArgumentList $elevatedArgs `
      -WorkingDirectory $repoRoot `
      -PassThru `
      -Wait
  } catch {
    Write-Host ''
    Write-Host "[FAIL] 无法启动管理员进程：$($_.Exception.Message)" -ForegroundColor Red
    Read-Host '按 Enter 键退出'
    exit 1
  }

  if ($null -eq $proc) {
    Write-Host ''
    Write-Host '[FAIL] 未获取管理员权限（可能已取消 UAC）。' -ForegroundColor Red
    Read-Host '按 Enter 键退出'
    exit 1
  }

  if ($proc.ExitCode -ne 0) {
    Write-Host "`n[FAIL] 管理员窗口打包失败，退出码: $($proc.ExitCode)" -ForegroundColor Red
    Read-Host '按 Enter 键退出'
  }
  exit $proc.ExitCode
}

Ensure-Administrator

# 提权后的新窗口也保留完整日志，失败时无需手工复制控制台。
$packageLogDir = Join-Path $repoRoot 'outputs\windows-package-logs'
New-Item -ItemType Directory -Force -Path $packageLogDir | Out-Null
$packageLog = Join-Path $packageLogDir ("package-{0}-{1}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'), $PID)
Start-Transcript -LiteralPath $packageLog | Out-Null
Write-Host "打包日志: $packageLog"

trap {
  Write-Host ''
  Write-Host "[FAIL] 未捕获错误: $($_.Exception.Message)" -ForegroundColor Red
  if ($_.ScriptStackTrace) {
    Write-Host $_.ScriptStackTrace -ForegroundColor DarkGray
  }
  if ($LaunchedElevated) { Read-Host '按 Enter 键退出' }
  exit 1
}

if ($ForceSidecar) {
  $env:MOBILEWORK_SIDECAR_FORCE_BUILD = '1'
  Remove-Item Env:MOBILEWORK_REUSE_SIDECARS -ErrorAction SilentlyContinue
} else {
  $env:MOBILEWORK_REUSE_SIDECARS = '1'
}

function Add-PathFront($dir) { $env:Path = "$dir;$env:Path" }

# 机器/用户级安装（winget）后刷新本会话 PATH
function Refresh-Path {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' +
              [Environment]::GetEnvironmentVariable('Path', 'User')
}

# curl（prepare-sidecar 用）只认小写代理变量，把大写同步一份
foreach ($v in 'HTTP_PROXY', 'HTTPS_PROXY') {
  if (Test-Path "Env:$v") {
    [Environment]::SetEnvironmentVariable($v.ToLower(), (Get-Item "Env:$v").Value, 'Process')
  }
}

# ── 环境检查 / 自动安装 ───────────────────────────────────────────────────────

function Ensure-Git {
  Write-Step '检查 Git' '< 1 分钟'
  if (Get-Command git -ErrorAction SilentlyContinue) { Write-Ok "git: $(git --version)"; return }
  Write-Warn '未找到 git，尝试用 winget 安装 Git for Windows…'
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
    Fail '未找到 git 且 winget 不可用。请手动安装 Git for Windows 后重试：https://git-scm.com/download/win'
  }
  winget install --id Git.Git -e --silent --accept-source-agreements --accept-package-agreements
  Refresh-Path
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Fail 'git 安装后仍不在 PATH，请重开窗口或手动安装。' }
  Write-Ok "git: $(git --version)"
}

function Ensure-Node {
  Write-Step '检查 Node 24 / pnpm 11.4.0' '首次约 3–5 分钟（下载 Node），已有则 < 1 分钟'

  # better-sqlite3@11.10.0 在 Node 24 无任何 prebuild（最高只到 Node 23 ABI），必须 node-gyp 编译。
  # 24.9.0 在本机中文路径的 fs.cpSync 会复制到乱码目录；固定到已通过路径回归的版本。
  $nodePin = if ($env:MOBILEWORK_BUILD_NODE_VERSION) { $env:MOBILEWORK_BUILD_NODE_VERSION.Trim() } else { '24.18.0' }
  if ($nodePin -notmatch '^\d+\.\d+\.\d+$') { Fail "MOBILEWORK_BUILD_NODE_VERSION 需为 x.y.z，当前: $nodePin" }
  $nodeTag = "v$nodePin"
  $nodeDirName = "node-$nodeTag-win-x64"
  $nodeHome = Join-Path $toolsDir 'node'
  $bundledNodeDir = Join-Path $nodeHome $nodeDirName

  $systemNode = Get-Command node -ErrorAction SilentlyContinue
  $sysVer = ''
  if ($systemNode) {
    $sysVer = (node -v)
    if ($sysVer -ne $nodeTag) {
      Write-Warn "系统 node 是 $sysVer — 打包改用独立 $nodeTag"
    }
  }

  if (Test-Path (Join-Path $bundledNodeDir 'node.exe')) {
    Add-PathFront $bundledNodeDir
    Write-Ok "node: $(node -v)（独立安装，$bundledNodeDir）"
  } else {
    $shaTxt = $null; $base = $null
    foreach ($candidate in 'https://cdn.npmmirror.com/binaries/node', 'https://nodejs.org/dist') {
      try {
        $shaTxt = (Invoke-WebRequest -UseBasicParsing "$candidate/$nodeTag/SHASUMS256.txt").Content
        $base = $candidate
        break
      } catch { Write-Warn "  $candidate/$nodeTag 不可达，尝试下一个镜像" }
    }
    if (-not $shaTxt) { Fail "Node $nodeTag 镜像都不可达，请检查网络/代理（设 HTTPS_PROXY 后重试）" }
    Write-Warn "下载 Node $nodeTag（$base）…"
    $zip = Join-Path $env:TEMP "$nodeDirName.zip"
    Invoke-WebRequest -UseBasicParsing "$base/$nodeTag/$nodeDirName.zip" -OutFile $zip
    New-Item -ItemType Directory -Force $nodeHome | Out-Null
    Expand-Archive $zip -DestinationPath $nodeHome -Force
    Remove-Item $zip
    Add-PathFront $bundledNodeDir
    Write-Ok "node: $(node -v)（独立安装于 $bundledNodeDir）"
  }

  # pnpm 11.4.0：优先 corepack（Node 自带）。
  # bat 的工作目录在 apps/desktop/scripts，corepack 会命中子包 packageManager（当前为 10.27.0）。
  # 版本以仓库根为准，与后面 Push-Location 后的安装、打包一致。
  corepack enable 2>$null
  Push-Location $repoRoot
  try {
    $pnpmVer = ''
    try { $pnpmVer = "$((pnpm -v) 2>$null)".Trim() } catch {}
    if ($pnpmVer -ne '11.4.0') {
      Write-Warn "pnpm 版本不符（当前: $(if ($pnpmVer) { $pnpmVer } else { '未安装' })），用 corepack 准备 11.4.0…"
      corepack prepare pnpm@11.4.0 --activate
      try { $pnpmVer = "$((pnpm -v) 2>$null)".Trim() } catch {}
      if ($pnpmVer -ne '11.4.0') {
        Write-Warn 'corepack 未能提供 pnpm 11.4.0，改用 npm 全局安装…'
        npm install -g pnpm@11.4.0
        try { $pnpmVer = "$((pnpm -v) 2>$null)".Trim() } catch {}
      }
      if ($pnpmVer -ne '11.4.0') { Fail "pnpm 仍是 '$pnpmVer'，预期 11.4.0" }
    }
    Write-Ok "pnpm: $pnpmVer"
  } finally {
    Pop-Location
  }
}

function Ensure-Bun {
  Write-Step '检查 Bun' '首次约 2–3 分钟，已有则 < 30 秒'
  if (Get-Command bun -ErrorAction SilentlyContinue) { Write-Ok "bun: $(bun --version)"; return }
  $bunBin = Join-Path $env:USERPROFILE '.bun\bin'
  if (Test-Path (Join-Path $bunBin 'bun.exe')) {
    Add-PathFront $bunBin
    Write-Ok "bun: $(bun --version)（已有安装，补进 PATH）"
    return
  }
  Write-Warn '未找到 bun，执行官方安装脚本（装到 ~/.bun，无需管理员）…'
  Invoke-Expression (Invoke-WebRequest -UseBasicParsing 'https://bun.sh/install.ps1').Content
  if (Test-Path (Join-Path $bunBin 'bun.exe')) { Add-PathFront $bunBin }
  if (-not (Get-Command bun -ErrorAction SilentlyContinue)) { Fail 'bun 安装失败，请手动安装：https://bun.sh' }
  Write-Ok "bun: $(bun --version)"
}

function Test-VsBuildTools {
  $vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
  if (-not (Test-Path $vswhere)) { return $false }
  $found = & $vswhere -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath 2>$null
  return [bool]$found
}

function Import-VsDevCmdEnv {
  $vsDevCmd = $env:VSDEVCMD_PATH
  if (-not $vsDevCmd) {
    $vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
    if (Test-Path $vswhere) {
      $vsDevCmd = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 `
        -find 'Common7\Tools\VsDevCmd.bat' 2>$null | Select-Object -First 1
    }
  }
  if (-not $vsDevCmd) {
    $fallback = 'C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\Common7\Tools\VsDevCmd.bat'
    if (Test-Path $fallback) { $vsDevCmd = $fallback }
  }
  if (-not $vsDevCmd -or -not (Test-Path $vsDevCmd)) { return $false }

  $hostArch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
  cmd /c "`"$vsDevCmd`" -arch=$hostArch -host_arch=$hostArch >nul && set" | ForEach-Object {
    if ($_ -match '^([^=]+)=(.*)$') {
      Set-Item -Path "Env:$($Matches[1])" -Value $Matches[2]
    }
  }
  return $true
}

function Ensure-MsvcEnv {
  if (-not (Test-VsBuildTools)) { return $false }
  Write-Step '加载 MSVC 环境（VsDevCmd）' '< 30 秒'
  if (Import-VsDevCmdEnv) {
    Write-Ok 'cl.exe / link.exe 已加入当前会话 PATH'
    return $true
  }
  Write-Warn '已安装 VS C++ 工具，但未找到 VsDevCmd.bat — node-gyp 可能仍找不到 cl.exe'
  return $false
}

function Set-PythonEnv($pythonExe) {
  $env:PYTHON = $pythonExe
  $env:npm_config_python = $pythonExe
}

function Test-WorkingPython($pythonExe) {
  if (-not $pythonExe -or -not (Test-Path $pythonExe)) { return $false }
  try {
    & $pythonExe -c "import sys; print(f'{sys.version_info[0]}.{sys.version_info[1]}')" 2>$null | Out-Null
    return ($LASTEXITCODE -eq 0)
  } catch { return $false }
}

function Ensure-PythonForNodeGyp {
  Write-Step '准备 Python（better-sqlite3@11 在 Node 24 无 prebuild，需 node-gyp 编译）' '首次约 1–2 分钟，已有则 < 30 秒'

  if (Test-WorkingPython $env:PYTHON) {
    Write-Ok "python: $env:PYTHON（已有 PYTHON）"
    Set-PythonEnv $env:PYTHON
    return
  }

  foreach ($cmd in @('python', 'py')) {
    $exe = Get-Command $cmd -ErrorAction SilentlyContinue
    if ($exe -and (Test-WorkingPython $exe.Source)) {
      Set-PythonEnv $exe.Source
      Write-Ok "python: $($exe.Source)（系统 PATH）"
      return
    }
  }

  if (-not $env:UV_BIN -or -not (Test-Path $env:UV_BIN)) {
    Fail '未找到可用 Python，且 uv 未就绪。请先完成 prebuilt 下载，或手动安装 Python 3 并设 PYTHON'
  }

  $pyPin = if ($env:MOBILEWORK_BUILD_PYTHON) { $env:MOBILEWORK_BUILD_PYTHON.Trim() } else { '3.12' }
  Write-Warn "系统 Python 不可用（注册表残留不算），用 uv 安装 CPython $pyPin …"
  & $env:UV_BIN python install $pyPin --quiet
  if ($LASTEXITCODE -ne 0) { Fail "uv python install $pyPin 失败" }
  $py = (& $env:UV_BIN python find $pyPin).Trim()
  if (-not (Test-WorkingPython $py)) { Fail "uv python find $pyPin 未返回可执行的 Python：$py" }
  Set-PythonEnv $py
  Write-Ok "python: $py（uv 安装）"
}

# ── prebuilt ripgrep / uv（对应 CI 的 ci-fetch-prebuilt-bins.sh win x64） ─────

function Ensure-PrebuiltBins {
  Write-Step '准备 prebuilt ripgrep / uv' '首次约 1–3 分钟，已有则 < 30 秒'
  $pre = Join-Path $toolsDir 'prebuilt'
  New-Item -ItemType Directory -Force $pre | Out-Null

  # ripgrep
  if ($env:RIPGREP_BIN -and (Test-Path $env:RIPGREP_BIN)) {
    Write-Ok "ripgrep: 用已有 RIPGREP_BIN=$env:RIPGREP_BIN"
  } else {
    $rg = Get-ChildItem $pre -Recurse -Filter 'rg.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $rg) {
      $tag = $env:RIPGREP_TAG
      if (-not $tag) {
        try {
          $tag = (Invoke-RestMethod -Headers @{ 'User-Agent' = 'mobilework-build' } `
            'https://api.github.com/repos/BurntSushi/ripgrep/releases/latest').tag_name
        } catch {
          Fail '查询 ripgrep 最新版本失败（GitHub API 限流？）。请设 $env:RIPGREP_TAG 后重试'
        }
      }
      Write-Warn "下载 ripgrep $tag …"
      $zip = Join-Path $env:TEMP "ripgrep-$tag-win.zip"
      Invoke-WebRequest -UseBasicParsing `
        "https://github.com/BurntSushi/ripgrep/releases/download/$tag/ripgrep-$tag-x86_64-pc-windows-msvc.zip" `
        -OutFile $zip
      Expand-Archive $zip -DestinationPath (Join-Path $pre 'ripgrep') -Force
      Remove-Item $zip
      $rg = Get-ChildItem (Join-Path $pre 'ripgrep') -Recurse -Filter 'rg.exe' | Select-Object -First 1
      if (-not $rg) { Fail 'ripgrep 解压后未找到 rg.exe' }
    }
    $env:RIPGREP_BIN = $rg.FullName
    Write-Ok "ripgrep: $env:RIPGREP_BIN"
  }

  # uv（latest/download 直链，无需 API；UV_TAG 可钉版本）
  if ($env:UV_BIN -and (Test-Path $env:UV_BIN)) {
    Write-Ok "uv: 用已有 UV_BIN=$env:UV_BIN"
  } else {
    $uv = Get-ChildItem $pre -Recurse -Filter 'uv.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $uv) {
      $uvUrl = if ($env:UV_TAG) {
        "https://github.com/astral-sh/uv/releases/download/$env:UV_TAG/uv-x86_64-pc-windows-msvc.zip"
      } else {
        'https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip'
      }
      Write-Warn "下载 uv（$uvUrl）…"
      $zip = Join-Path $env:TEMP 'uv-win.zip'
      Invoke-WebRequest -UseBasicParsing $uvUrl -OutFile $zip
      Expand-Archive $zip -DestinationPath (Join-Path $pre 'uv') -Force
      Remove-Item $zip
      $uv = Get-ChildItem (Join-Path $pre 'uv') -Recurse -Filter 'uv.exe' | Select-Object -First 1
      if (-not $uv) { Fail 'uv 解压后未找到 uv.exe' }
    }
    $env:UV_BIN = $uv.FullName
    Write-Ok "uv: $env:UV_BIN"
  }
}

# ── 主流程 ──────────────────────────────────────────────────────────────────

Write-Host '=== MobileWork Windows 一键打包 ===' -ForegroundColor Cyan
Write-Host "仓库: $repoRoot"
Write-Host '整体预计 30–60 分钟（首次更久：依赖安装 + sidecar 下载 + electron-builder）' -ForegroundColor DarkGray

if (-not [Environment]::Is64BitOperatingSystem) { Fail '仅支持 64 位 Windows' }
if (-not (Test-Path (Join-Path $repoRoot 'constants.json'))) { Fail "未找到仓库根（constants.json 不存在）：$repoRoot" }

Ensure-Git
Ensure-Node
Ensure-Bun
$hasMsvc = Test-VsBuildTools
if ($hasMsvc) {
  Write-Ok 'MSVC 生成工具: 已安装'
} else {
  Write-Warn '未检测到 Visual Studio C++ 生成工具 — better-sqlite3 在 Node 24 需本地编译；'
  Write-Warn '若 pnpm install 因 cl.exe / MSBuild 失败，请安装「Visual Studio 生成工具」的 C++ 工作负载后重试。'
}

Push-Location $repoRoot
try {
  # 仓库状态提示（不打断：任何分支/脏工作区都能打包，但与 CI 包对齐需要 origin/0820 干净状态）
  Write-Step '仓库状态' '< 10 秒'
  $branch = (git rev-parse --abbrev-ref HEAD)
  $sha = (git rev-parse --short HEAD)
  Write-Ok "分支: $branch ($sha)"
  if (git status --porcelain) {
    Write-Warn '工作区有未提交改动 —— 产物会包含这些改动，与 CI 包不一致'
  }

  Ensure-PrebuiltBins
  Ensure-PythonForNodeGyp
  if ($hasMsvc) { Ensure-MsvcEnv | Out-Null }

  # Sidecar 下载源（Node / CPython / LibreOffice / Electron — 与 ci-win32-x64.ps1 对齐）
  $sidecarKind = $SidecarSource
  if (-not $sidecarKind) {
    Write-Host "`n选择 Sidecar 下载源（Node / CPython / LibreOffice / Electron）：" -ForegroundColor Cyan
    Write-Host '  [1] 国内镜像（默认，npmmirror / NJU / TUNA）'
    Write-Host '  [2] 外网官方（nodejs.org / GitHub / documentfoundation）'
    Write-Host "  [3] 内网 Artifactory（注入 sidecar 压缩包 + LibreOffice 走内网；需办公网/VPN）"
    $sidecarChoice = Read-Host '输入 1 / 2 / 3（直接回车 = 国内镜像）'
    $sidecarKind = switch ($sidecarChoice) {
      '2' { 'official' }
      '3' { 'internal' }
      default { 'mirror' }
    }
  }
  Apply-SidecarMirrorEnv $sidecarKind
  Write-Ok "Sidecar 源: $sidecarKind"
  Write-Host "  Node:        $($env:MOBILEWORK_NODE_MIRROR)" -ForegroundColor DarkGray
  Write-Host "  CPython:     $($env:UV_PYTHON_INSTALL_MIRROR)" -ForegroundColor DarkGray
  Write-Host "  LibreOffice: $(Format-UrlForLog $env:MOBILEWORK_LIBREOFFICE_MIRROR)" -ForegroundColor DarkGray
  if ($env:ELECTRON_MIRROR) {
    Write-Host "  Electron:    $($env:ELECTRON_MIRROR)" -ForegroundColor DarkGray
  }
  if ($sidecarKind -eq 'internal') {
    Inject-InternalSidecarTarball
    if (-not $NpmRegistry) { $NpmRegistry = 'internal' }
    if (-not $PypiIndex) { $PypiIndex = 'internal' }
  } elseif (-not (Test-ForceSidecarRebuild) -and (Test-LocalSidecarResourcesCurrent)) {
    Write-Ok '本地 sidecar 已就绪，electron-build 将复用 resources/sidecars（与 pnpm prepare:sidecar 相同）'
  } elseif (Test-ForceSidecarRebuild) {
    Write-Warn 'MOBILEWORK_SIDECAR_FORCE_BUILD=1 / -ForceSidecar：将强制重新准备 sidecar'
  }

  Write-Step 'pnpm install --frozen-lockfile' '约 5–15 分钟（better-sqlite3 编译 1–2 分钟；electron 下载可能 3–5 分钟，进度条长时间不动属正常）'

  $registryKind = $NpmRegistry
  if (-not $registryKind) {
    Write-Host "`n选择 pnpm 安装源：" -ForegroundColor Cyan
    Write-Host "  [1] 国内源（默认，$NpmRegistryMirror）"
    Write-Host "  [2] 官方源（$NpmRegistryOfficial）"
    Write-Host "  [3] 内网源（$NpmRegistryInternal）"
    $registryChoice = Read-Host '输入 1 / 2 / 3（直接回车 = 国内源）'
    $registryKind = switch ($registryChoice) {
      '2' { 'official' }
      '3' { 'internal' }
      default { 'mirror' }
    }
  }
  $npmRegistryUrl = Resolve-RegistryUrl $registryKind
  Write-Ok "pnpm registry: $npmRegistryUrl"
  if ($registryKind -eq 'official') {
    Write-Warn '官方源在国内网络可能较慢；若 minimumReleaseAge 相关包 404，请改选国内源'
  }
  if ($registryKind -eq 'internal') {
    Write-Warn '内网 npm 源需办公网/VPN；与 ci-win32-x64.ps1 一致'
  }

  pnpm install --frozen-lockfile --registry $npmRegistryUrl | Out-Host
  if ($LASTEXITCODE -ne 0) { Fail 'pnpm install 失败' }

  # PyPI 源（prepare-sidecar 用 uv/pip 安装 sidecar Python 捆绑包：PyYAML / markitdown 文档 extras / pydantic）
  $pypiKind = $PypiIndex
  if (-not $pypiKind) {
    Write-Host "`n选择 PyPI 安装源（sidecar Python 捆绑包，prepare-sidecar 阶段使用）：" -ForegroundColor Cyan
    Write-Host "  [1] 国内源（默认，$PypiIndexMirror）"
    Write-Host "  [2] 官方源（$PypiIndexOfficial）"
    Write-Host "  [3] 内网源（$PypiIndexInternal）"
    $pypiChoice = Read-Host '输入 1 / 2 / 3（直接回车 = 国内源）'
    $pypiKind = switch ($pypiChoice) {
      '2' { 'official' }
      '3' { 'internal' }
      default { 'mirror' }
    }
  }
  $pypiIndexUrl = Resolve-PypiIndexUrl $pypiKind
  Set-PypiIndexEnv $pypiIndexUrl
  Write-Ok "PyPI index: $pypiIndexUrl"
  if ($pypiKind -eq 'official') {
    Write-Warn '官方 PyPI 在国内网络可能极慢或长时间无输出（uv 安装 markitdown 文档 extras 依赖较多）'
  }
  if ($pypiKind -eq 'internal') {
    Write-Warn '内网 PyPI 源需办公网/VPN；与 ci-win32-x64.ps1 一致'
  } else {
    Write-Host '  （若卡在 wrote python/python3/pip/pip3 shim(s) 后长时间无输出，多为 PyPI 不可达 — 可 Ctrl+C 后改选另一源或设 HTTPS_PROXY）' -ForegroundColor DarkGray
  }

  # 打包环境选择（与 workflow 的 build_env 输入对应）
  $envName = $BuildEnv
  if (-not $envName) {
    Write-Host "`n选择打包环境：" -ForegroundColor Cyan
    Write-Host '  [1] prod（默认，正式环境配置 + 正式图标）'
    Write-Host '  [2] uat （测试环境配置 + UAT 丝带角标图标，独立 appId 可与 prod 共存）'
    $choice = Read-Host '输入 1 或 2（直接回车 = prod）'
    $envName = if ($choice -eq '2') { 'uat' } else { 'prod' }
  }
  if (-not (Test-Path (Join-Path $repoRoot "apps\desktop\.env.$envName"))) {
    Fail "apps\desktop\.env.$envName 不存在 —— 该文件入库提供运行时配置，请确认仓库完整"
  }

  # CDP 开关（与 workflow 的 enable_cdp 输入对应）
  $cdp = $EnableCdp
  if (-not $cdp) {
    Write-Host "`n是否开启 CDP（Chrome DevTools Protocol 诊断口）：" -ForegroundColor Cyan
    Write-Host '  [1] 关闭（默认，正式包）'
    Write-Host '  [2] 开启（诊断包，启动后监听 127.0.0.1:9223，供 evals/perf 性能测试；勿对外发布）'
    $cdpChoice = Read-Host '输入 1 或 2（直接回车 = 关闭）'
    $cdp = if ($cdpChoice -eq '2') { '1' } else { '0' }
  }
  if ($cdp -eq '1') {
    Write-Warn 'CDP 诊断包：packagedCdpAllowed 会 baked 进 build-info.json，启动后监听 127.0.0.1:9223'
    Write-Warn '该包仅用于性能测试/诊断，不要对外发布'
  }

  # 开发者工具开关（与 workflow 的 disable_devtools 输入对应）
  $devtools = $DisableDevtools
  if (-not $devtools) {
    Write-Host "`n是否禁用开发者工具（F12 / 菜单 Toggle Developer Tools）：" -ForegroundColor Cyan
    Write-Host '  [1] 禁用（默认，正式包：用户无法用 F12 或菜单打开 DevTools）'
    Write-Host '  [2] 保留（调试包：F12 / 菜单可打开 DevTools）'
    $devtoolsChoice = Read-Host '输入 1 或 2（直接回车 = 禁用）'
    $devtools = if ($devtoolsChoice -eq '2') { '0' } else { '1' }
  }
  if ($devtools -eq '0') {
    Write-Warn '保留开发者工具：disableDevTools 会以 false baked 进 build-info.json，打包版可用 F12 / 菜单打开 DevTools'
    Write-Warn '该包仅用于调试，对外发布请选「禁用」'
  }

  Write-Step "打包（MOBILEWORK_ENV=$envName，Sidecar=$sidecarKind，ENABLE_CDP=$cdp，DISABLE_DEVTOOLS=$devtools，PyPI=$pypiIndexUrl）" '约 20–40 分钟（prepare-sidecar 下载 opencode/LibreOffice 等 + electron-builder 打包）'
  Write-Host '  （日志里 signing is skipped / deprecated publisherName 属正常 — Windows 包不签名）' -ForegroundColor DarkGray
  if ($env:ELECTRON_BUILDER_BINARIES_MIRROR) {
    Write-Ok "electron-builder 镜像: $($env:ELECTRON_BUILDER_BINARIES_MIRROR)"
  } else {
    Write-Ok 'electron-builder 镜像: https://npmmirror.com/mirrors/electron-builder-binaries/（electron-builder-run 默认）'
  }
  Write-Host '  （NSIS 安装包生成若曾因 GitHub 中断失败，直接重跑即可；win-unpacked 已生成时会更快）' -ForegroundColor DarkGray
  # 与 workflow 的 Package 步骤 env 对齐；build-stamp 走非交互 keep+no-tag（不动 git）
  $env:CI = 'true'
  $env:MOBILEWORK_ENV = $envName
  $env:MOBILEWORK_DISABLE_DEVTOOLS = $devtools
  $env:MOBILEWORK_ENABLE_CDP = $cdp
  $env:MOBILEWORK_PRESET_MODEL = '0'
  # MOBILEWORK_SKIP_BUILD_STAMP 是 CI 专用（要求 build-info.json 已存在），本地必须不设；
  # CSC_* / GITHUB_TOKEN / GH_TOKEN 会触发 electron-builder 签名或发布行为，一律清掉。
  foreach ($v in 'MOBILEWORK_SKIP_BUILD_STAMP', 'CSC_LINK', 'CSC_KEY_PASSWORD', 'GITHUB_TOKEN', 'GH_TOKEN') {
    Remove-Item "Env:$v" -ErrorAction SilentlyContinue
  }

  pnpm --filter @mobilework/desktop --fail-if-no-match run package:electron | Out-Host
  if ($LASTEXITCODE -ne 0) {
    Fail '打包失败，向上翻看 electron-builder / prepare-sidecar 的报错。若停在 NSIS 下载，多为 GitHub 网络中断 — 直接重跑脚本即可（已默认走 npmmirror 镜像）'
  }

  $exe = Get-ChildItem (Join-Path $repoRoot 'apps\desktop\dist-electron\*-Setup-win-*.exe') -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if (-not $exe) { Fail '打包结束但未在 apps\desktop\dist-electron 找到 *-Setup-win-*.exe' }

  Write-Host "`n=== 打包完成 ===" -ForegroundColor Green
  Write-Host "环境: $envName ｜ Sidecar: $sidecarKind ｜ CDP: $cdp ｜ 禁用开发者工具: $devtools ｜ PyPI: $pypiIndexUrl"
  Write-Host "安装包: $($exe.FullName)" -ForegroundColor Green
  Write-Host ("大小: {0:N1} MB" -f ($exe.Length / 1MB))
  if ($cdp -eq '1') {
    Write-Host '性能测试：安装后用 evals/perf/run-perf-windows.bat 一键跑性能用例（CDP 端口 9223）。'
  }
  explorer.exe "/select,`"$($exe.FullName)`""
  if ($LaunchedElevated) {
    Write-Host ''
    Read-Host '按 Enter 键退出'
  }
} finally {
  Pop-Location
  Stop-Transcript | Out-Null
}
