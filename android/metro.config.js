// Metro-Konfiguration der Android-App (2026-11-01).
//
// Die App teilt den State der Web-App: Redux-Slices, Thunks, Validierung,
// Typen und i18n kommen 1:1 aus `../web/src` — nichts davon wird kopiert.
//
//  * `watchFolders`: Metro darf Dateien außerhalb des Projektordners bündeln.
//  * Pakete (react, react-redux, i18next …), die eine Datei in ../web/src
//    importiert, werden so aufgelöst, als stünde der Import in android/ —
//    sonst fände Metro web/node_modules/react und es gäbe zwei React.
//    (`disableHierarchicalLookup` wäre die übliche Monorepo-Lösung, bricht
//    hier aber die verschachtelten Abhängigkeiten von expo selbst.)
//  * `@hma/...` → `../web/src/...` (die TypeScript-Seite steht in tsconfig.json).
//  * SHIMS: zwei Web-Module haben Browser-Abhängigkeiten (File System
//    Access, IndexedDB) und werden durch Gegenstücke in src/shims ersetzt —
//    Verhalten siehe dort.
const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

const projectRoot = __dirname;
const webSrc = path.resolve(projectRoot, '..', 'web', 'src');

const config = getDefaultConfig(projectRoot);

config.watchFolders = [...(config.watchFolders ?? []), webSrc];

const appOrigin = path.join(projectRoot, 'index.ts');
const isBareModule = name => !name.startsWith('.') && !path.isAbsolute(name) && !name.startsWith('@hma/');
const isUnderWeb = p => key(p).startsWith(key(webSrc) + path.sep);

const key = p => path.normalize(p).toLowerCase();
const SHIMS = new Map(
    [
        ['state/fs/workspaceStore.ts', 'workspaceStore.ts'],
        ['features/graph/layout/layoutPersist.ts', 'layoutPersist.ts'],
    ].map(([web, shim]) => [key(path.join(webSrc, web)), path.resolve(projectRoot, 'src', 'shims', shim)]),
);

config.resolver.resolveRequest = (context, moduleName, platform) => {
    const name = moduleName.startsWith('@hma/') ? path.join(webSrc, moduleName.slice('@hma/'.length)) : moduleName;
    const ctx = isBareModule(name) && isUnderWeb(context.originModulePath) ? { ...context, originModulePath: appOrigin } : context;
    const res = context.resolveRequest(ctx, name, platform);
    if (res.type === 'sourceFile') {
        const shim = SHIMS.get(key(res.filePath));
        if (shim) return { type: 'sourceFile', filePath: shim };
    }
    return res;
};

module.exports = config;
