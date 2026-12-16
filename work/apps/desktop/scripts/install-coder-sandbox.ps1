[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$SandboxRoot,
  [Parameter(Mandatory = $true)][string]$InstallRoot,
  [Parameter(Mandatory = $true)][string]$DataRoot,
  [Parameter(Mandatory = $true)][string]$LogRoot,
  [switch]$Elevate,
  [switch]$ValidateOnly
)

$ErrorActionPreference = 'Stop'
if (-not [Environment]::Is64BitOperatingSystem) { throw '本交付仅支持 Windows x64。' }
foreach ($value in @($SandboxRoot, $InstallRoot, $DataRoot, $LogRoot)) {
  # Windows PowerShell 5.1 无 IsPathFullyQualified；保留盘符绝对路径与 UNC 语义。
  $fullyQualified = $value -match '^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+(?:[\\/]|$))'
  if (-not $fullyQualified -or $value.Contains('"')) { throw '目录必须为无双引号的绝对路径。' }
  if ([IO.Path]::GetFullPath($value).TrimEnd('\') -eq [IO.Path]::GetPathRoot($value).TrimEnd('\')) { throw '不能使用盘根目录。' }
}
$SandboxRoot = (Resolve-Path -LiteralPath $SandboxRoot).Path
$manifest = Get-Content -LiteralPath (Join-Path (Split-Path $SandboxRoot) 'manifest.json') -Raw | ConvertFrom-Json
$product = [IO.Path]::GetFileNameWithoutExtension($manifest.backendProcess)
if ($product -notin @('MobileWorkSandPub', 'MobileWorkUatSandPub') -or $manifest.installer -cne "sandbox/${product}Install.exe" -or $manifest.driver -ine "${product}MF") { throw '沙箱发布清单的产品身份无效，请重新准备资源。' }
$port = if ($product -ceq 'MobileWorkUatSandPub') { 34262 } else { 34261 }
if ($manifest.endpoint -ne "127.0.0.1:$port") { throw '沙箱发布清单的端口与产品身份不一致。' }
$version = Get-Content -LiteralPath (Join-Path $SandboxRoot 'version.json') -Raw | ConvertFrom-Json
if ($version.version -ne $manifest.version) { throw "沙箱版本不匹配：$($version.version)" }
$required = @('files.json', "${product}Install.exe", "${product}InstallCore.dll", "$product/$product.exe", "$product/${product}Core.dll", "$product/${product}Monitor.exe", "$product/$($manifest.driver).dll", "$product/driver/x64/$($manifest.driver).sys")
foreach ($relative in $required) {
  $file = Join-Path $SandboxRoot $relative
  if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "缺少供方文件：$relative" }
  if ([IO.Path]::GetExtension($file) -in @('.exe', '.dll', '.sys')) {
    if ((Get-AuthenticodeSignature -LiteralPath $file).Status -ne 'Valid') { throw "供方签名无效：$relative" }
  }
}
$installer = Join-Path $SandboxRoot "${product}Install.exe"
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
$administrator = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$request = [ordered]@{
  version = $version.version
  installer = $installer
  installerSha256 = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash
  installRoot = [IO.Path]::GetFullPath($InstallRoot)
  dataRoot = [IO.Path]::GetFullPath($DataRoot)
  logRoot = [IO.Path]::GetFullPath($LogRoot)
  elevated = $administrator
  backendProcess = $manifest.backendProcess
  driver = $manifest.driver
  endpoint = $manifest.endpoint
}
if ($ValidateOnly) { $request | ConvertTo-Json; exit 0 }
if (-not $administrator -and -not $Elevate) { throw '需要管理员权限；请在管理员 PowerShell 运行，或使用 -Elevate 并确认 Windows UAC。' }
# 供方安装器负责清单校验、驱动/服务注册与失败回滚，我方不复制这套安装逻辑。
$action = if (Get-CimInstance Win32_SystemDriver -Filter "Name='$($manifest.driver)'" -ErrorAction Stop) { 'update' } else { 'install' }
$arguments = @($action, '--source', ('"' + $SandboxRoot + '"'), '--install-dir', ('"' + $request.installRoot + '"'), '--data-dir', ('"' + $request.dataRoot + '"'), '--log-dir', ('"' + $request.logRoot + '"'), '--log-level', 'info', '--silent')
New-Item -ItemType Directory -Path $LogRoot -Force | Out-Null
$request | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $LogRoot 'install-request.json') -Encoding utf8
if ($administrator) {
  $process = Start-Process -FilePath $installer -ArgumentList $arguments -WorkingDirectory $SandboxRoot -WindowStyle Hidden -PassThru -Wait
} else {
  $process = Start-Process -FilePath $installer -ArgumentList $arguments -WorkingDirectory $SandboxRoot -WindowStyle Hidden -Verb RunAs -PassThru -Wait
}
$result = [ordered]@{ exitCode = $process.ExitCode; request = $request }
$result | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $LogRoot 'install-result.json') -Encoding utf8
if ($process.ExitCode -eq 18) { throw '沙箱安装命令用法错误（exit 18），请核对供方支持的参数和安装目录，并保留安装日志。' }
if ($process.ExitCode -eq 9) { throw '沙箱安装文件复制失败（exit 9），请检查目标目录权限、文件占用及安装日志。' }
if ($process.ExitCode -ne 0) { throw "供方安装器失败，退出码：$($process.ExitCode)。" }
$driver = Get-CimInstance Win32_SystemDriver -Filter "Name='$($manifest.driver)'" -ErrorAction Stop
if ($null -eq $driver) { throw '安装器已成功，但当前账户无法确认驱动状态；请在管理员终端复核，并通过实际文件拦截验证，不能据此判定驱动未运行。' }
if ($driver.State -ne 'Running') { throw '安装器退出成功，但沙箱驱动未运行。' }
$listener = Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort $port -State Listen -ErrorAction Stop
$backend = Get-Process -Id $listener.OwningProcess -ErrorAction Stop
if ($backend.ProcessName -ine $product) { throw '沙箱端口未由供方进程监听。' }
$result | ConvertTo-Json -Depth 5
