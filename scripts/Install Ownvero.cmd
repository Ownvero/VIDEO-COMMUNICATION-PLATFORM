@echo off
setlocal
pushd "%~dp0" || exit /b 1
where node.exe >nul 2>&1
if errorlevel 1 (
  echo Install Node.js 22.22 or later before running Ownvero.
  pause
  exit /b 1
)
node.exe tools\install.mjs %*
set "result=%errorlevel%"
popd
if not "%result%"=="0" pause
exit /b %result%
