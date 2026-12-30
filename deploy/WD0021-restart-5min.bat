@echo off
setlocal
cd /d "%~dp0"
if not exist "WD0021.exe" (
  echo Put this .bat next to WD0021.exe
  pause
  exit /b 1
)

echo WD0021 will relaunch every 5 minutes to recover voice.
echo Keep this window open. Close it to stop.
:loop
echo [%date% %time%] starting WD0021 ...
start "" /wait "WD0021.exe"
echo [%date% %time%] WD0021 closed. Restarting in 5 seconds ...
timeout /t 5 /nobreak >nul
goto loop
