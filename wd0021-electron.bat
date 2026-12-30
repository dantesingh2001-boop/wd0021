@echo off
setlocal
set "APP=%~dp0electron-panel"
if not exist "%APP%\main.js" (
  echo WD0021 electron-panel folder not found next to this .bat.
  pause
  exit /b 1
)

set "EL="
if exist "%~dp0electron\electron.exe" set "EL=%~dp0electron\electron.exe"
if not defined EL if exist "C:\Users\atomic\Downloads\YOO\Module Elite\panel\electron\electron.exe" set "EL=C:\Users\atomic\Downloads\YOO\Module Elite\panel\electron\electron.exe"
if not defined EL if exist "C:\Users\atomic\Downloads\New folder (3)\ultron\node_modules\electron\dist\electron.exe" set "EL=C:\Users\atomic\Downloads\New folder (3)\ultron\node_modules\electron\dist\electron.exe"
if not defined EL (
  echo electron.exe runtime not found. Copy the electron folder next to this .bat
  echo or install Electron.
  pause
  exit /b 1
)

start "" "%EL%" "%APP%"
