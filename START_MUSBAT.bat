@echo off
setlocal EnableExtensions EnableDelayedExpansion
title Musbat Media - Integrated Launcher
cd /d "%~dp0"

set "PORT=3000"
if exist ".env" (
  for /f "usebackq eol=# tokens=1,* delims==" %%A in (".env") do (
    if /I "%%A"=="PORT" set "PORT=%%B"
  )
)
set "PORT=!PORT: =!"
if not defined PORT set "PORT=3000"

echo.
echo  ===========================================================
echo   MUSBAT MEDIA - INTEGRATED PLATFORM
echo  ===========================================================
echo   Folder : %CD%
echo   Port   : !PORT!
echo.

if /I "%~1"=="stop" goto :stop_server

where node >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Node.js was not found in PATH.
  echo         Install Node.js 20+ from https://nodejs.org/ and run this file again.
  pause
  exit /b 1
)
for /f "tokens=*" %%V in ('node -v') do set "NODEVER=%%V"
echo [OK] Runtime !NODEVER!

if not exist "server.js" (
  echo [ERROR] server.js is missing from this folder.
  pause
  exit /b 1
)

if not exist "node_modules\express\package.json" (
  echo [SETUP] Dependencies missing - installing. This can take a few minutes.
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo [ERROR] npm install failed. Check your internet connection and retry.
    pause
    exit /b 1
  )
  echo [OK] Dependencies installed.
) else (
  echo [OK] Dependencies present.
)

if not exist "output" mkdir output
if not exist "sessions" mkdir sessions

set "BUSY="
for /f "tokens=2,5" %%A in ('netstat -ano ^| findstr LISTENING') do (
  if /I "%%A"=="127.0.0.1:!PORT!" set "BUSY=1"
  if /I "%%A"=="0.0.0.0:!PORT!" set "BUSY=1"
  if /I "%%A"=="localhost:!PORT!" set "BUSY=1"
  if /I "%%A"=="[::]:!PORT!" set "BUSY=1"
)

if defined BUSY (
  call :is_healthy
  if not errorlevel 1 (
    echo [OK] Platform is already running on port !PORT!. Reusing it.
    goto :after_start
  )
  echo [ERROR] Port !PORT! is occupied by another process.
  echo         Stop that process or set PORT in .env, then run this file again.
  pause
  exit /b 1
)

echo [START] Launching server in its own window...
start "Musbat Media - Server" /D "%~dp0" cmd /k "node server.js"

echo [WAIT] Checking http://localhost:!PORT!/api/health
for /L %%I in (1,1,45) do (
  call :is_healthy
  if not errorlevel 1 goto :after_start
  timeout /t 1 /nobreak >nul
)

echo [ERROR] Server did not become healthy in 45 seconds.
echo         Check the "Musbat Media - Server" window for the error.
pause
exit /b 1

:is_healthy
powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 -Uri 'http://127.0.0.1:!PORT!/api/health'; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }"
exit /b %ERRORLEVEL%

:after_start
echo [OK] Platform is healthy.
start "" "http://localhost:!PORT!"

if /I "%~1"=="news" (
  echo.
  echo [PIPELINE] Extracting fresh news from Jang, Nawaiwaqt and Khabrain...
  node scripts/extract-batch.js --max 14 --total 42 --enrich https://jang.com.pk/category/latest-news https://www.nawaiwaqt.com.pk/ https://dailykhabrain.com.pk/
  echo [PIPELINE] Rendering the Musbat Media bulletin...
  node scripts/make-bulletin.js
  echo [OK] Bulletin pages are in the output folder.
)

if /I "%~1"=="qr" (
  echo.
  echo [WHATSAPP] Starting the connection and opening the QR code...
  powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 120 -Method Post -ContentType 'application/json' -Body '{}' -Uri 'http://127.0.0.1:!PORT!/whatsapp/connect' | Out-Null } catch { }"
  start "" "http://localhost:!PORT!/whatsapp/qr.png"
)

echo.
echo  ===========================================================
echo   PLATFORM READY
echo  ===========================================================
echo   Dashboard   : http://localhost:!PORT!
echo   Server log  : the "Musbat Media - Server" window
echo.
echo   START_MUSBAT.bat news   start + refresh news and bulletin
echo   START_MUSBAT.bat qr     start + show WhatsApp QR
echo   START_MUSBAT.bat stop   stop the running server
echo.
pause
exit /b 0

:stop_server
echo [STOP] Looking for the server on port !PORT!...
set "FOUND="
for /f "tokens=2,5" %%A in ('netstat -ano ^| findstr LISTENING') do (
  if /I "%%A"=="127.0.0.1:!PORT!" (
    if not defined KILL_%%B (
      echo [STOP] Terminating PID %%B
      taskkill /PID %%B /F >nul 2>&1
      set "KILL_%%B=1"
      set "FOUND=1"
    )
  )
  if /I "%%A"=="0.0.0.0:!PORT!" (
    if not defined KILL_%%B (
      echo [STOP] Terminating PID %%B
      taskkill /PID %%B /F >nul 2>&1
      set "KILL_%%B=1"
      set "FOUND=1"
    )
  )
  if /I "%%A"=="localhost:!PORT!" (
    if not defined KILL_%%B (
      echo [STOP] Terminating PID %%B
      taskkill /PID %%B /F >nul 2>&1
      set "KILL_%%B=1"
      set "FOUND=1"
    )
  )
  if /I "%%A"=="[::]:!PORT!" (
    if not defined KILL_%%B (
      echo [STOP] Terminating PID %%B
      taskkill /PID %%B /F >nul 2>&1
      set "KILL_%%B=1"
      set "FOUND=1"
    )
  )
)
if defined FOUND (
  echo [OK] Server stopped.
) else (
  echo [OK] Nothing was listening on port !PORT!.
)
pause
exit /b 0
