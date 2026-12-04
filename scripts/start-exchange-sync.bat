@echo off
title GE Terminal - RuneLite Exchange Logger Sync
cd /d "%~dp0.."

"%SystemRoot%\System32\where.exe" node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found on PATH. Install Node.js 22+ and retry.
  pause
  exit /b 1
)

node --experimental-strip-types scripts\watch-runelite-exchange.mjs %*
if errorlevel 1 pause
