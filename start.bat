@echo off
chcp 65001 >nul
cd /d "%~dp0"
title RKCZ RB Publisher

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo Node.js not found. Install Node.js 20 or newer from https://nodejs.org
  echo Then run this file again.
  echo.
  pause
  exit /b 1
)

node start.js
if errorlevel 1 (
  echo.
  echo The program stopped with an error. See the messages above.
  pause
)
