param(
  [Parameter(Mandatory)][string]$Electron,
  [Parameter(Mandatory)][string]$Workteam,
  [Parameter(Mandatory)][string]$Tools,
  [string]$MobileCoder,
  [string]$PiScript
)
# Source-checkout launcher. Only Electron and its local Host are launched here.
$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$runtime=Join-Path $env:LOCALAPPDATA 'work-team'
New-Item -ItemType Directory -Force -Path $runtime | Out-Null
$manifest=Join-Path $runtime 'installation.json'
$config=@{checkout=$root;runtime=$runtime;workteam=(Resolve-Path -LiteralPath $Workteam).Path;tools=(Resolve-Path -LiteralPath $Tools).Path;node=(Get-Command node.exe).Source}
if(!(Test-Path (Join-Path $config.tools 'node_modules/@deepseek-ai/dsh/lib/bin.js'))){throw 'Tools must contain the installed DSH runtime'}
if($MobileCoder){$env:MULTICA_MC_PATH=(Resolve-Path -LiteralPath $MobileCoder).Path}
if($PiScript){$env:MULTICA_WORKBENCH_PI_SCRIPT=(Resolve-Path -LiteralPath $PiScript).Path}
[IO.File]::WriteAllText($manifest,($config|ConvertTo-Json),[Text.UTF8Encoding]::new($false))
$env:WORKBENCH_DEV_INSTALLATION=$manifest
& (Resolve-Path -LiteralPath $Electron).Path (Join-Path $root 'desktop')
