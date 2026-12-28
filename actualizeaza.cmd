@echo off
rem Citeste preturile de pe eMAG si urca istoricul pe GitHub. Dublu-click ca sa pornesti.
rem Dureaza cateva zeci de minute; lasa fereastra deschisa pana apare "Gata".
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\update.ps1"
set "COD=%ERRORLEVEL%"
rem Rezultatul in cuvinte, dupa codul intors de update.ps1 (lista completa e la inceputul acelui fisier).
set "REZ=EROARE: actualizarea s-a oprit neasteptat. Citeste mesajele de mai sus."
if "%COD%"=="0" set "REZ=REUSIT: preturile au fost citite si urcate pe GitHub."
if "%COD%"=="1" set "REZ=PARTIAL: unele cautari au esuat; restul a fost salvat si urcat pe GitHub."
if "%COD%"=="2" set "REZ=BLOCAT DE eMAG: eMAG a refuzat cererile. Nu mai porni actualizarea azi; incearca maine."
if "%COD%"=="10" set "REZ=NEPORNIT: o actualizare ruleaza deja, probabil cea zilnica, ascunsa. Asteapta sa termine."
if "%COD%"=="11" set "REZ=EROARE GIT: nu am putut aduce schimbarile de pe GitHub. Nu s-a citit nimic."
if "%COD%"=="12" set "REZ=EROARE GIT: preturile au fost citite, dar nu au ajuns pe GitHub. Raman pe acest PC; vezi mesajul de mai sus."
if "%COD%"=="13" set "REZ=EROARE: un fisier din data nu este JSON valid. Nu s-a salvat nimic in git."
if "%COD%"=="14" set "REZ=EROARE: scraperul nu a pornit, s-a oprit neasteptat sau nu a citit nimic. Vezi mesajele de mai sus."
echo.
echo %REZ% [cod %COD%]
echo Gata. Poti inchide fereastra.
pause
