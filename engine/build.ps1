# Baut das Engine-Modul (Layout-Engine layer-engine + Prüfregeln) und legt es
# dorthin, wo die Web-App es erwartet.
#
#   .\build.ps1     WebAssembly -> web\src\engine\hma_engine.wasm
#                   + natives Vergleichsprogramm (target\release\examples\native.exe)
#
# Voraussetzung (frei): Rust mit `rustup target add wasm32-wasip1`. Das Ziel ist
# wasip1 und nicht wasm32-unknown-unknown, weil die Engine eine Uhr braucht
# (std::time::Instant); die sechs WASI-Funktionen liefert web\src\engine\engineWasm.ts.
#
# Nach dem Bauen in web\:  npx tsx scripts/engine-parity.mts
# (Abnahme: null Abweichungen zwischen WebAssembly und nativ).

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location $PSScriptRoot
try {
    # Der Compiler schreibt Quellpfade in die gebaute Datei (Meldungen bei einem
    # Absturz) - samt Benutzerordner des Rechners. Der wird hier durch "~" ersetzt.
    $remap = Join-Path $PSScriptRoot 'target\remap.toml'
    New-Item -ItemType Directory -Force (Split-Path $remap) | Out-Null
    $userDir = $env:USERPROFILE.Replace('\', '\\')
    Set-Content -Path $remap -Encoding ascii -Value "[target.'cfg(all())']`nrustflags = [`"--remap-path-prefix=$userDir=~`"]"

    cargo build --release --target wasm32-wasip1 --config $remap
    if ($LASTEXITCODE -ne 0) { throw 'WebAssembly-Build fehlgeschlagen' }
    $wasm = Join-Path $PSScriptRoot 'target\wasm32-wasip1\release\hma_engine.wasm'
    Copy-Item $wasm (Join-Path $root 'web\src\engine\hma_engine.wasm') -Force
    "WebAssembly: $((Get-Item $wasm).Length) Bytes"

    cargo build --release --example native
    if ($LASTEXITCODE -ne 0) { throw 'Bau des nativen Vergleichsprogramms fehlgeschlagen' }
}
finally {
    Pop-Location
}
