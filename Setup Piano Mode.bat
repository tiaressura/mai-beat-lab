@echo off
setlocal
cd /d "%~dp0separator"
title Mai Beat Lab - piano mode setup
echo.
echo  Piano mode setup (one time, needs internet, about 1-2 GB download)
echo  Installs into: %~dp0separator\.venv
echo.

REM ---- find Python 3.10-3.13 (3.12 first: every package has Windows wheels for it)
set "PY="
for %%V in (3.12 3.11 3.13 3.10) do (
  if not defined PY (
    py -%%V -c "import sys" >nul 2>nul && set "PY=py -%%V"
  )
)
if not defined PY (
  echo Python 3.10-3.13 not found - installing Python 3.12 with winget...
  winget install -e --id Python.Python.3.12 --accept-source-agreements --accept-package-agreements
  echo.
  echo Python installed. Close this window and run this file again.
  pause
  exit /b 0
)
echo Using %PY%

REM ---- private virtual environment (never use activate.bat; call its python directly)
if not exist ".venv\Scripts\python.exe" (
  %PY% -m venv .venv || goto :fail
)
set "VPY=%~dp0separator\.venv\Scripts\python.exe"
if exist .ready del .ready

"%VPY%" -m pip install --upgrade pip || goto :fail
REM CPU build of PyTorch (works on every PC)
"%VPY%" -m pip install torch torchaudio --index-url https://download.pytorch.org/whl/cpu || goto :fail
"%VPY%" -m pip install demucs soundfile numpy || goto :fail

echo.
echo Downloading the separation model and running a self-test...
"%VPY%" separate.py --warmup || goto :fail

echo ok> .ready
echo.
echo Piano mode is ready. You can close this window.
pause
exit /b 0

:fail
echo.
echo Setup did not finish - see the messages above. You can run this file again.
pause
exit /b 1
