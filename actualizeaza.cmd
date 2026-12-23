@echo off
rem Citeste preturile de pe eMAG si urca istoricul pe GitHub. Dublu-click ca sa pornesti.
rem Dureaza cateva zeci de minute; lasa fereastra deschisa pana apare "Gata".
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\update.ps1"
echo.
echo Gata. Poti inchide fereastra.
pause
