@echo off
rem Windows (cmd / double-click) entry point for the one-click release.
rem
rem   scripts\release\one-click-release.cmd
rem   scripts\release\one-click-release.cmd --version-mode=fix --remote=all --yes
rem   scripts\release\one-click-release.cmd --dry-run
rem
rem The real logic lives in scripts\release\one-click-release.mjs (shared by all
rem three platform entry points). Keep this file ASCII-only: cmd re-reads it with
rem the active code page, and non-ASCII bytes break parsing under GBK consoles.
setlocal
chcp 65001 >nul

set "REPO_ROOT=%~dp0..\.."

where node >nul 2>nul
if errorlevel 1 (
  echo   [x] node not found. Install Node 24 ^(see .nvmrc^) and retry.
  set "EXIT_CODE=1"
  goto :done
)

node "%REPO_ROOT%\scripts\release\one-click-release.mjs" %*
set "EXIT_CODE=%ERRORLEVEL%"

:done
rem Double-clicked from Explorer: keep the window open so the summary stays readable.
echo %cmdcmdline% | find /i "%~nx0" >nul
if not errorlevel 1 pause
exit /b %EXIT_CODE%
