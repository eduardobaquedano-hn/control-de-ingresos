@echo off
cd /d "%~dp0"
where node >nul 2>nul || (echo Se requiere Node.js 22 o posterior. & pause & exit /b 1)
node local.cjs --abrir
if errorlevel 1 pause
