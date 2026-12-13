@echo off
rem Harris Matrix starten: laufende Prozesse dieses Repos beenden (stop.ps1), dann die
rem Web-App (Vite) starten und den Browser oeffnen. Es gibt keinen Server und
rem keine Datenbank - die App rechnet alles im Browser.
setlocal
set "ROOT=%~dp0"

where npm >nul 2>nul || (echo [FEHLER] npm nicht gefunden - Node.js installieren. & pause & exit /b 1)

echo Beende laufende Prozesse ...
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%stop.ps1"

echo Starte Web-App (Port 5173) ...
if not exist "%ROOT%web\node_modules" (
    echo Node-Pakete fehlen - npm install laeuft einmalig im Fenster der Web-App.
    start "Harris Matrix" cmd /k "cd /d "%ROOT%web" && npm install && npm run dev"
) else (
    start "Harris Matrix" cmd /k "cd /d "%ROOT%web" && npm run dev"
)

echo Warte, bis die Web-App antwortet ...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$u='http://localhost:5173/'; $until=(Get-Date).AddSeconds(180); while($true){ try { Invoke-WebRequest $u -UseBasicParsing -TimeoutSec 3 | Out-Null; Write-Host ('  bereit: ' + $u); break } catch { if((Get-Date) -gt $until){ Write-Host ('  [FEHLER] keine Antwort: ' + $u + ' - siehe Fenster Harris Matrix'); exit 1 }; Start-Sleep -Seconds 1 } }"
if errorlevel 1 (pause & exit /b 1)

start "" http://localhost:5173
echo.
echo Das Fenster "Harris Matrix" offen lassen. Beenden: Fenster schliessen oder dort Strg+C.
endlocal
