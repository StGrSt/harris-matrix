# Harris Matrix: laufende Web-App dieses Repos beenden - vor jedem Start (start.bat ruft
# das auf) oder allein: Rechtsklick > "Mit PowerShell ausfuehren" bzw.
#   powershell -ExecutionPolicy Bypass -File stop.ps1 [-DryRun]
#
# Beendet NUR Prozesse dieses Repos, jeweils mit allen Kindprozessen:
#   - das Fenster der Web-App aus start.bat (cmd.exe mit "npm" im Ordner web)
#   - Vite-Dev-Server dieses Repos (node.exe mit web\node_modules\vite)
# Andere node.exe (VS Code, andere Projekte) bleiben unberuehrt.
param([switch]$DryRun)

$root = (Resolve-Path $PSScriptRoot).Path.TrimEnd('\')
$frontendDir = "$root\web"

function Has([string]$text, [string]$part) {
    return $text -and $text.IndexOf($part, [StringComparison]::OrdinalIgnoreCase) -ge 0
}

$targets = @(Get-CimInstance Win32_Process | Where-Object {
    $cl = $_.CommandLine
    ($_.Name -eq 'cmd.exe' -and (Has $cl $frontendDir) -and (Has $cl 'npm')) -or
    ($_.Name -eq 'node.exe' -and (Has $cl "$frontendDir\node_modules") -and (Has $cl 'vite'))
})

if ($targets.Count -eq 0) {
    Write-Host 'Keine laufenden Prozesse.'
} else {
    foreach ($t in $targets) {
        $line = if ($t.CommandLine) { $t.CommandLine.Substring(0, [Math]::Min(100, $t.CommandLine.Length)) } else { '' }
        if ($DryRun) {
            Write-Host ("[nur anzeigen] {0} (PID {1}) {2}" -f $t.Name, $t.ProcessId, $line)
        } else {
            Write-Host ("Beende {0} (PID {1})" -f $t.Name, $t.ProcessId)
            # /T = samt Kindprozessen (npm, node); Fehler = schon beendet.
            & taskkill.exe /PID $t.ProcessId /T /F *> $null
        }
    }
}

if ($DryRun) { exit 0 }

# Warten, bis der Port frei ist (hoechstens 10 s).
$ports = 5173
for ($i = 0; $i -lt 20; $i++) {
    $busy = @(Get-NetTCPConnection -State Listen -LocalPort $ports -ErrorAction SilentlyContinue)
    if ($busy.Count -eq 0) { break }
    Start-Sleep -Milliseconds 500
}
foreach ($c in @(Get-NetTCPConnection -State Listen -LocalPort $ports -ErrorAction SilentlyContinue)) {
    $p = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue
    Write-Host ("[WARNUNG] Port {0} ist weiter belegt von {1} (PID {2}) - nicht von hier gestartet, nicht beendet." -f $c.LocalPort, $p.ProcessName, $c.OwningProcess)
}
