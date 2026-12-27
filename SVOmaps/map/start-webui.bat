@echo off
rem Serves the app over http://localhost so that OpenStreetMap accepts the map tile requests
rem (it blocks pages opened directly from disk), and saves the paths made with "Create Path"
rem into the project's "path" folder. Usage: double-click, or "map\serve.bat [port]".
setlocal

set "PORT=%~1"
if "%PORT%"=="" set "PORT=8000"

rem Project root = parent folder of this script.
cd /d "%~dp0.."

set "PY="
where py >nul 2>nul && set "PY=py -3"
if not defined PY where python >nul 2>nul && set "PY=python"
if not defined PY (
  echo Error: Python 3 is required. Install it from https://www.python.org/downloads/
  pause
  exit /b 1
)

echo Serving %CD% at http://localhost:%PORT%/  (close this window or press Ctrl+C to stop)
start "" "http://localhost:%PORT%/"
%PY% map\start-webui.py %PORT%
pause
