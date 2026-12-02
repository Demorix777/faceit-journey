@echo off
REM ============================================================
REM  ROAD TO 10 - local launcher (ASCII only on purpose:
REM  cmd decodes .cmd in OEM codepage, Cyrillic breaks parsing)
REM ============================================================
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found in PATH. Install Node 18+ from nodejs.org
  pause
  exit /b 1
)

netstat -ano | findstr /R /C:":8787 .*LISTENING" >nul
if not errorlevel 1 (
  echo [ERROR] Port 8787 is busy. Close the other process or set PORT=8788
  pause
  exit /b 1
)

echo.
echo   Starting ROAD TO 10 on http://localhost:8787
echo   Press Ctrl+C to stop.
echo.

start "" http://localhost:8787
node server.js

echo.
echo Server stopped.
pause
