param(
  [Parameter(Mandatory)][string]$Electron,
  [Parameter(Mandatory)][string]$Workteam,
  [Parameter(Mandatory)][string]$Tools,
  [string]$MobileCoder,
  [string]$PiScript,
  [uri]$InitialServerUrl,
  [ValidateRange(0,40000)][int]$PortOffset=800,
  [switch]$InstallShortcut
)
# Source-checkout launcher. Only Electron and its local Host are launched here.
$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$runtime=Join-Path $env:LOCALAPPDATA 'work-team'
New-Item -ItemType Directory -Force -Path $runtime | Out-Null
$manifest=Join-Path $runtime 'installation.json'
$config=@{portOffset=$PortOffset;checkout=$root;runtime=$runtime;workteam=(Resolve-Path -LiteralPath $Workteam).Path;tools=(Resolve-Path -LiteralPath $Tools).Path;node=(Get-Command node.exe).Source}
if(!(Test-Path (Join-Path $config.tools 'node_modules/@deepseek-ai/dsh/lib/bin.js'))){throw 'Tools must contain the installed DSH runtime'}
# A fresh terminal sees the installer on PATH; an already-open desktop may not.
if(!$MobileCoder -and !$env:MULTICA_MC_PATH){
  $installed = Join-Path $env:LOCALAPPDATA 'mobile-coder/mobile-coder.exe'
  if(Test-Path -LiteralPath $installed -PathType Leaf){$MobileCoder=$installed}
  else {$cmd=Get-Command 'mobile-coder.exe' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1; if($cmd){$MobileCoder=$cmd.Source}}
}
if($MobileCoder){$env:MULTICA_MC_PATH=(Resolve-Path -LiteralPath $MobileCoder).Path}
if($PiScript){$env:MULTICA_WORKBENCH_PI_SCRIPT=(Resolve-Path -LiteralPath $PiScript).Path}
# Discover Multica executors already on PATH so create-agent can bind Codex/Claude/…
# Built-in Online Work still requires Mobile Coder; these only feed custom agents.
function Set-MulticaCliPath([string]$Name, [string[]]$Commands) {
  $key = "MULTICA_${Name}_PATH"
  if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($key, 'Process'))) {
    foreach ($command in $Commands) {
      $cmd = Get-Command $command -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
      # Multica probe needs a native launcher; skip PowerShell script shims.
      if ($cmd -and $cmd.Source -match '\.(exe|cmd|bat)$') { Set-Item -Path "Env:$key" -Value $cmd.Source; break }
    }
  }
}
Set-MulticaCliPath 'CODEX' @('codex.exe','codex.cmd','codex')
# Codex Desktop/ChatGPT on Windows keeps the CLI under ~/.codex, not PATH.
if ([string]::IsNullOrWhiteSpace($env:MULTICA_CODEX_PATH)) {
  foreach ($candidate in @(
    (Join-Path $env:USERPROFILE '.codex\.sandbox-bin\codex.exe'),
    (Join-Path $env:USERPROFILE '.codex\plugins\.plugin-appserver\codex.exe')
  )) {
    if (Test-Path -LiteralPath $candidate -PathType Leaf) { $env:MULTICA_CODEX_PATH = $candidate; break }
  }
}
Set-MulticaCliPath 'CLAUDE' @('claude.exe','claude.cmd','claude')
Set-MulticaCliPath 'OPENCODE' @('opencode.exe','opencode.cmd','opencode')
Set-MulticaCliPath 'PI' @('pi.exe','pi.cmd','pi')
Set-MulticaCliPath 'CURSOR' @('cursor-agent.exe','cursor-agent.cmd','cursor-agent')
Set-MulticaCliPath 'COPILOT' @('copilot.exe','copilot.cmd','copilot')
Set-MulticaCliPath 'QWEN' @('qwen.exe','qwen.cmd','qwen')
Set-MulticaCliPath 'CODEBUDDY' @('codebuddy.exe','codebuddy.cmd','codebuddy')
Set-MulticaCliPath 'KIRO' @('kiro-cli.exe','kiro-cli.cmd','kiro-cli')
Set-MulticaCliPath 'QODER' @('qodercli.exe','qodercli.cmd','qodercli')
Set-MulticaCliPath 'QODERCLICN' @('qoderclicn.exe','qoderclicn.cmd','qoderclicn')
Set-MulticaCliPath 'GROK' @('grok.exe','grok.cmd','grok')
Set-MulticaCliPath 'HERMES' @('hermes.exe','hermes.cmd','hermes')
Set-MulticaCliPath 'TRAECLI' @('traecli.exe','traecli.cmd','traecli')
Set-MulticaCliPath 'ANTIGRAVITY' @('agy.exe','agy.cmd','agy')
Set-MulticaCliPath 'DSH' @('dsh.exe','dsh.cmd','dsh')
Set-MulticaCliPath 'OPENCLAW' @('openclaw.exe','openclaw.cmd','openclaw')
Set-MulticaCliPath 'CODEARTS' @('codearts.exe','codearts.cmd','codearts')
Set-MulticaCliPath 'DEVECO' @('deveco.exe','deveco.cmd','deveco')
Set-MulticaCliPath 'KIMI' @('kimi.exe','kimi.cmd','kimi')
Set-MulticaCliPath 'REASONIX' @('reasonix.exe','reasonix.cmd','reasonix')
Set-MulticaCliPath 'MUSE' @('muse.exe','muse.cmd','muse')
Set-MulticaCliPath 'DEVIN' @('devin.exe','devin.cmd','devin')
Set-MulticaCliPath 'QWENPAW' @('qwenpaw.exe','qwenpaw.cmd','qwenpaw')
Set-MulticaCliPath 'DIM' @('dim.exe','dim.cmd','dim')
Set-MulticaCliPath 'MCODE' @('mcode.exe','mcode.cmd','mcode')
Set-MulticaCliPath 'ZEROCLAW' @('zeroclaw.exe','zeroclaw.cmd','zeroclaw')
Set-MulticaCliPath 'ZCODE' @('zcode.exe','zcode.cmd','zcode')
[IO.File]::WriteAllText($manifest,($config|ConvertTo-Json),[Text.UTF8Encoding]::new($false))
if($InitialServerUrl){
  if(!$InitialServerUrl.IsAbsoluteUri -or $InitialServerUrl.UserInfo -or $InitialServerUrl.Query -or $InitialServerUrl.Fragment -or $InitialServerUrl.AbsolutePath -ne '/' -or !($InitialServerUrl.Scheme -eq 'https' -or ($InitialServerUrl.Scheme -eq 'http' -and $InitialServerUrl.IsLoopback))){throw 'Server must be an HTTPS origin (HTTP allowed only on loopback)'}
  $profile=Join-Path $runtime 'a/desktop'; New-Item -ItemType Directory -Force -Path $profile|Out-Null
  $server=Join-Path $profile 'server.json'; if(!(Test-Path -LiteralPath $server)){
    [IO.File]::WriteAllText($server,(@{apiUrl=$InitialServerUrl.GetLeftPart([UriPartial]::Authority)}|ConvertTo-Json),[Text.UTF8Encoding]::new($false))
  }
}
if($InstallShortcut){
  $shortcut=(New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) 'WorkTeam Online.lnk'))
  $exe=(Resolve-Path -LiteralPath $Electron).Path
  $shortcut.TargetPath=Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'
  $shortcut.Arguments='-NoProfile -WindowStyle Hidden -File "'+$PSCommandPath+'" -Electron "'+$exe+'" -Workteam "'+$config.workteam+'" -Tools "'+$config.tools+'"'
  $shortcut.Arguments+=' -PortOffset '+$PortOffset
  if($env:MULTICA_MC_PATH){$shortcut.Arguments+=' -MobileCoder "'+$env:MULTICA_MC_PATH+'"'}
  if($env:MULTICA_WORKBENCH_PI_SCRIPT){$shortcut.Arguments+=' -PiScript "'+$env:MULTICA_WORKBENCH_PI_SCRIPT+'"'}
  $shortcut.WorkingDirectory=$root; $shortcut.IconLocation=$exe+',0';$shortcut.Save();return
}
$env:WORKBENCH_DEV_INSTALLATION=$manifest
& (Resolve-Path -LiteralPath $Electron).Path (Join-Path $root 'desktop')
