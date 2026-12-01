@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install-offline-windows.ps1"
set "installExit=%errorlevel%"
if not "%installExit%"=="0" pause
exit /b %installExit%
