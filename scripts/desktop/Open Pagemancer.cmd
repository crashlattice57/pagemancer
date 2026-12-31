@echo off
cd /d "%~dp0" || exit /b 1
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Open Edit offline.html to work without installing anything. For Git history, install Node.js 20 or newer and Git for Windows.
  pause
  exit /b 1
)
node.exe open.mjs
if errorlevel 1 pause
