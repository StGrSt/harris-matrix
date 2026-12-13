import type { Database, SqlJsStatic } from 'sql.js';

/**
 * sql.js (SQLite als WebAssembly, MIT) — EIN Lader für GeoPackage-Export
 * (`export/formats/geopackageWriter.ts`), GeoPackage-Import (Wizard) und den
 * Karten-Viewer (`features/geo`). Dynamischer Import: die ~1 MB wasm wird
 * erst beim ersten Gebrauch geladen, nie beim App-Start.
 */

let sqlJs: Promise<SqlJsStatic> | undefined;

export async function loadSqlJs(): Promise<SqlJsStatic> {
    sqlJs ??= (async () => {
        const [{ default: initSqlJs }, wasm] = await Promise.all([
            import('sql.js'),
            import('sql.js/dist/sql-wasm.wasm?url'),
        ]);
        return initSqlJs({ locateFile: () => wasm.default });
    })();
    return sqlJs;
}

/** SQLite-Datei (Bytes) öffnen — der Aufrufer schließt mit `db.close()`. */
export async function openSqlite(bytes: Uint8Array): Promise<Database> {
    const SQL = await loadSqlJs();
    return new SQL.Database(bytes);
}
