@echo off
cd /d "%~dp0" || exit /b 1
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Install Node.js 20 or newer and Git for Windows, then open Pagemancer again.
  pause
  exit /b 1
)
node.exe open.mjs
if errorlevel 1 pause
