@echo off
title GE Terminal — Flipping Utilities Auto-Sync
cd /d "%~dp0.."

set "NODE_BIN=C:\Program Files\nodejs\node.exe"
if not exist "%NODE_BIN%" set "NODE_BIN=node"

"%NODE_BIN%" scripts\watch-flipping-utilities.mjs
if errorlevel 1 pause
