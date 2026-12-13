/**
 * Expo-Config-Plugin (2026-11-14): neuere CMake-Version des Android-SDK
 * verwenden.
 *
 * Problem: CMake 3.22.1 (AGP-Default) bringt Ninja 1.10 mit, das bei
 * Dateinamen über 260 Zeichen abbricht — unsere Objektdateien unter
 * node_modules erreichen 280 (`…/D_/Dev/Projects/HMA/hma/android/node_modules/…`).
 * Ab Ninja 1.12 (z. B. in CMake 4.x aus dem SDK-Manager von Android Studio)
 * gehen lange Pfade, wenn Windows sie erlaubt (LongPathsEnabled).
 *
 * Das Plugin trägt in `android/local.properties` `cmake.dir` auf die NEUESTE
 * installierte CMake-Version im SDK ein (nur wenn neuer als 3.22). Fehlt sie,
 * bleibt alles beim Default. Gilt für alle Module des Builds.
 */
const fs = require('fs');
const path = require('path');
const { withDangerousMod } = require('expo/config-plugins');

function sdkDir() {
    return process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || (process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk') : null);
}

function newestCmake(sdk) {
    const base = path.join(sdk, 'cmake');
    if (!fs.existsSync(base)) return null;
    const parse = v => v.split('.').map(n => parseInt(n, 10) || 0);
    const newer = (a, b) => {
        for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
        return false;
    };
    let best = null;
    for (const v of fs.readdirSync(base)) {
        if (!fs.existsSync(path.join(base, v, 'bin'))) continue;
        if (!best || newer(parse(v), parse(best))) best = v;
    }
    return best && newer(parse(best), [3, 22, 1]) ? path.join(base, best) : null;
}

module.exports = function withLocalCmake(config) {
    return withDangerousMod(config, [
        'android',
        async cfg => {
            const sdk = sdkDir();
            const cmake = sdk ? newestCmake(sdk) : null;
            if (!cmake) return cfg;
            const file = path.join(cfg.modRequest.platformProjectRoot, 'local.properties');
            const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(l => l && !l.startsWith('cmake.dir=')) : [];
            // Properties-Syntax: Doppelpunkt maskieren, Schrägstriche vorwärts.
            lines.push(`cmake.dir=${cmake.replace(/\\/g, '/').replace(/:/g, '\\:')}`);
            fs.writeFileSync(file, lines.join('\n') + '\n');
            return cfg;
        },
    ]);
};
