@echo off
chcp 65001 >nul
title Trading Journal
cd /d "%~dp0"

set "PY=python"
where python >nul 2>&1 || set "PY=py"

%PY% tj.py serve --open
if errorlevel 1 (
  echo.
  echo [ERROR] Trading Journal could not start. Python 3.10+ is required.
  echo Check it with:  python --version
  pause
)
