# Baut das Regelmodul und legt die Ergebnisse dorthin, wo Web-App und
# Android-App sie erwarten.
#
#   .\build.ps1            WebAssembly  -> web\src\rules\hma_rules.wasm
#   .\build.ps1 -Android   zusätzlich die native Bibliothek je ABI
#                          -> android\modules\hma-rules\android\src\main\jniLibs\<abi>\libhma_rules.so
#
# Voraussetzungen (alle frei): Rust mit `rustup target add wasm32-unknown-unknown`;
# für -Android zusätzlich die vier Android-Ziele (s. $abis) und das Android-NDK
# (ANDROID_NDK_HOME oder das neueste unter %LOCALAPPDATA%\Android\Sdk\ndk).
# Nach dem Bauen: `npx tsx scripts/rules-parity.mts` in web\ (Abnahme: null Abweichungen).
param([switch]$Android)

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

    cargo build --release --target wasm32-unknown-unknown --config $remap
    if ($LASTEXITCODE -ne 0) { throw 'WebAssembly-Build fehlgeschlagen' }
    $wasm = Join-Path $PSScriptRoot 'target\wasm32-unknown-unknown\release\hma_rules.wasm'
    Copy-Item $wasm (Join-Path $root 'web\src\rules\hma_rules.wasm') -Force
    "WebAssembly: $((Get-Item $wasm).Length) Bytes"

    if ($Android) {
        $ndk = $env:ANDROID_NDK_HOME
        if (-not $ndk) {
            $base = Join-Path $env:LOCALAPPDATA 'Android\Sdk\ndk'
            $ndk = (Get-ChildItem $base -Directory | Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1).FullName
        }
        if (-not $ndk -or -not (Test-Path $ndk)) { throw 'Android-NDK nicht gefunden (ANDROID_NDK_HOME setzen)' }
        $bin = Join-Path $ndk 'toolchains\llvm\prebuilt\windows-x86_64\bin'
        $api = 24
        # Rust-Ziel, ABI-Ordner, Präfix des NDK-Compilers
        $abis = @(
            @('aarch64-linux-android', 'arm64-v8a', "aarch64-linux-android$api"),
            @('armv7-linux-androideabi', 'armeabi-v7a', "armv7a-linux-androideabi$api"),
            @('x86_64-linux-android', 'x86_64', "x86_64-linux-android$api"),
            @('i686-linux-android', 'x86', "i686-linux-android$api")
        )
        $libs = Join-Path $root 'android\modules\hma-rules\android\src\main\jniLibs'
        foreach ($a in $abis) {
            $target, $abi, $clang = $a
            $envName = 'CARGO_TARGET_' + $target.ToUpper().Replace('-', '_') + '_LINKER'
            Set-Item "env:$envName" (Join-Path $bin "$clang-clang.cmd")
            cargo build --release --target $target --config $remap
            if ($LASTEXITCODE -ne 0) { throw "Android-Build fehlgeschlagen: $target" }
            $dir = Join-Path $libs $abi
            New-Item -ItemType Directory -Force $dir | Out-Null
            $so = Join-Path $PSScriptRoot "target\$target\release\libhma_rules.so"
            Copy-Item $so (Join-Path $dir 'libhma_rules.so') -Force
            "Android ${abi}: $((Get-Item $so).Length) Bytes"
        }
    }
}
finally {
    Pop-Location
}
