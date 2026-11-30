@echo off
rem Smarto preview (branch feature/import-learn-slice). Uses its own data folder, so the main installation is never touched.
chcp 65001 >nul
title Smarto (preview)
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js לא מותקן. התקינו את גרסת LTS מ-https://nodejs.org והפעילו שוב את הקובץ.
  pause
  exit /b 1
)
set "SMARTO_DATA=%USERPROFILE%\smarto-slice-data"
set "SMARTO_PORT=4391"
node --disable-warning=ExperimentalWarning server.js --open
if errorlevel 1 pause
