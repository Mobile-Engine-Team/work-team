param(
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$CliArgs
)

$ErrorActionPreference = "Stop"
$scriptPath = Join-Path $PSScriptRoot "workday_calendar.py"
$invocations = @()

foreach ($candidate in @(
    @{ Command = "py"; Prefix = @("-3") },
    @{ Command = "python"; Prefix = @() },
    @{ Command = "python3"; Prefix = @() }
)) {
    $resolved = Get-Command $candidate.Command -ErrorAction SilentlyContinue
    if ($resolved) {
        $invocations += @{
            Command = $resolved.Source
            Prefix = $candidate.Prefix
        }
    }
}

$commonPythonPaths = @()
$commonPythonPaths += Get-ChildItem -Path "C:\Python*\python.exe" -File -ErrorAction SilentlyContinue
$commonPythonPaths += Get-ChildItem -Path "$env:LOCALAPPDATA\Programs\Python\Python*\python.exe" -File -ErrorAction SilentlyContinue
foreach ($item in $commonPythonPaths) {
    $invocations += @{ Command = $item.FullName; Prefix = @() }
}

$selected = $null
foreach ($invocation in $invocations) {
    try {
        & $invocation.Command @($invocation.Prefix) -c "import sys; print(sys.executable)" *> $null
        if ($LASTEXITCODE -eq 0) {
            $selected = $invocation
            break
        }
    }
    catch {
        continue
    }
}

if (-not $selected) {
    Write-Error "No usable Python 3 interpreter was found. WindowsApps placeholders are not usable."
    exit 1
}

$env:PYTHONIOENCODING = "utf-8"
$env:PYTHONUTF8 = "1"
& $selected.Command @($selected.Prefix) $scriptPath @CliArgs
exit $LASTEXITCODE
