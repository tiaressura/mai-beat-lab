@echo off
setlocal
cd /d "%~dp0"
title Mai Beat Lab - build

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js not found - installing Node.js LTS with winget...
  winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
  echo.
  echo Node.js installed. Close this window and run this file again.
  pause
  exit /b 0
)

REM Install packages when missing OR when package.json changed since the last install
REM (a new library like meyda gets added automatically).
powershell -NoProfile -Command "if (!(Test-Path 'node_modules\.package-lock.json') -or (Get-Item 'package.json').LastWriteTime -gt (Get-Item 'node_modules\.package-lock.json').LastWriteTime) { exit 1 }"
if errorlevel 1 (
  echo Installing packages ^(needs internet^)...
  call npm install || goto :fail
)

echo Building Mai Beat Lab...
call npm run dist:dir || goto :fail

set "EXE=%~dp0release\win-unpacked\MaiBeatLab.exe"
powershell -NoProfile -Command ^
  "$s=(New-Object -ComObject WScript.Shell).CreateShortcut([Environment]::GetFolderPath('Desktop')+'\Mai Beat Lab.lnk');" ^
  "$s.TargetPath='%EXE%'; $s.WorkingDirectory='%~dp0release\win-unpacked'; $s.Save()"

echo.
echo Done. App: release\win-unpacked\MaiBeatLab.exe  (Desktop shortcut added)
start "" "%EXE%"
exit /b 0

:fail
echo.
echo Build failed - see the messages above.
pause
exit /b 1
