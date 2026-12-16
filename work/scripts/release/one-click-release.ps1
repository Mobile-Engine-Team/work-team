# Windows PowerShell entry point for the one-click release.
#
#   pwsh -File scripts\release\one-click-release.ps1
#   pwsh -File scripts\release\one-click-release.ps1 --version-mode=fix --remote=all --yes
#   pwsh -File scripts\release\one-click-release.ps1 --dry-run
#
# The real logic lives in scripts\release\one-click-release.mjs (shared by all three
# platform entry points). Kept ASCII-only so Windows PowerShell 5.1 reads it correctly
# regardless of the file encoding; the script it launches prints Chinese, hence the
# UTF-8 console encoding below.
$ErrorActionPreference = 'Stop'

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error 'node not found. Install Node 24 (see .nvmrc) and retry.'
  exit 1
}

& node (Join-Path $repoRoot 'scripts\release\one-click-release.mjs') @args
exit $LASTEXITCODE
