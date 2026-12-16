@echo off
chcp 65001 >nul
cd /d "%~dp0"
where pwsh >nul 2>&1
if %ERRORLEVEL%==0 (
  pwsh -NoProfile -ExecutionPolicy Bypass -File "%~dp0package-windows-oneclick.ps1" %*
) else (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0package-windows-oneclick.ps1" %*
)
set "EXIT_CODE=%errorlevel%"
echo.
if not "%EXIT_CODE%"=="0" echo [FAIL] Exit code: %EXIT_CODE%
pause
exit /b %EXIT_CODE%
