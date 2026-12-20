@echo off
cd /d "%~dp0"
title Mai Beat Lab - dev
REM Install packages when missing OR when package.json changed since the last install
REM (a new library like meyda gets added automatically).
powershell -NoProfile -Command "if (!(Test-Path 'node_modules\.package-lock.json') -or (Get-Item 'package.json').LastWriteTime -gt (Get-Item 'node_modules\.package-lock.json').LastWriteTime) { exit 1 }"
if errorlevel 1 call npm install
call npm run dev
