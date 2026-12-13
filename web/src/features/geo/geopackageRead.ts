import type { Database } from 'sql.js';

import { i18n } from '../../i18n';
import { CSV_LIMITS, type ImportTable } from '../import/pipeline/csv';

/**
 * GEOPACKAGE LESEN (2026-11-03: GeoPackages laden und darin enthaltene
 * Relations- bzw. Zuordnungsinformation auch für die
 * Harris-Matrix verwenden; dazu der Karten-Viewer). Reine Funktionen über einer
 * offenen sql.js-Datenbank (`sqlJs.ts` öffnet sie); in Node testbar.
 *
 * Zwei Verbraucher:
 *   - Import-Wizard: `attributeTables` — jede Tabelle aus `gpkg_contents`
 *     (attributes UND features) als ImportTable, die Geometriespalte
 *     ausgelassen (eine Notiz nennt sie). Ohne `gpkg_contents` (SQLite ohne
 *     GeoPackage-Verzeichnis) alle Nutzer-Tabellen.
 *   - Karten-Viewer: `featureLayers` — nur Feature-Tabellen, je Zeile die
 *     Attribute als Text plus die rohe WKB-Geometrie (GeoPackage-Binary-
 *     Header abgestreift, `gpkgBlobToWkb`), dazu das Koordinatensystem aus
 *     `gpkg_spatial_ref_sys`.
 *
 * Alles bleibt string (wie CSV/JSON-Adapter): Semantik kommt aus dem
 * Mapping-Profil bzw. aus der Spaltenwahl im Viewer.
 */

export const GPKG_LIMITS = {
    /** sql.js hält die Datei komplett im Speicher; 500 MB seit 2026-11-11, vorher 200. */
    fileBytes: 500 * 1024 * 1024,
    maxTables: 24,
    maxFeatures: 50_000,
} as const;

const SQLITE_MAGIC = 'SQLite format 3';

/** SQLite-Kopf prüfen — Erkennung unabhängig von der Dateiendung. */
export function isSqliteBytes(bytes: Uint8Array): boolean {
    if (bytes.length < 100) return false;
    for (let i = 0; i < SQLITE_MAGIC.length; i++) if (bytes[i] !== SQLITE_MAGIC.charCodeAt(i)) return false;
    return bytes[SQLITE_MAGIC.length] === 0;
}

export interface GpkgContent {
    tableName: string;
    dataType: 'features' | 'attributes' | 'tiles' | string;
    identifier: string;
    description: string;
    srsId: number | null;
    /** Nur features: Name der Geometriespalte und Geometrietyp aus gpkg_geometry_columns. */
    geometryColumn?: string;
    geometryType?: string;
}

export interface GpkgSrs {
    srsId: number;
    name: string;
    organization: string;
    organizationCoordsysId: number;
    /** WKT (gpkg_spatial_ref_sys.definition); 'undefined' bei srs_id 0/-1. */
    definition: string;
}

export interface GpkgFeatureRow {
    /** Primärschlüssel der Zeile (fid/id/rowid). */
    fid: number;
    /** Attribute als Text, Geometriespalte ausgelassen; NULL → ''. */
    props: Record<string, string>;
    /** Reine WKB-Bytes (ohne GP-Header); fehlt bei NULL-/leerer Geometrie. */
    wkb?: Uint8Array;
}

export interface GpkgFeatureLayer {
    tableName: string;
    identifier: string;
    geometryType: string;
    srs: GpkgSrs | null;
    columns: string[];
    rows: GpkgFeatureRow[];
    /** Hinweise (abgeschnitten bei maxFeatures etc.). */
    notes: string[];
}

function cell(v: unknown): string {
    if (v === null || v === undefined) return '';
    if (v instanceof Uint8Array) return '';
    const s = String(v);
    return s.length > CSV_LIMITS.maxCellLen ? s.slice(0, CSV_LIMITS.maxCellLen) : s;
}

function hasTable(db: Database, name: string): boolean {
    const r = db.exec("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", [name]);
    return r.length > 0 && r[0].values.length > 0;
}

function q(ident: string): string {
    return `"${ident.replace(/"/g, '""')}"`;
}

/** Inhaltsverzeichnis (`gpkg_contents` + `gpkg_geometry_columns`). Leer, wenn keine GeoPackage. */
export function readContents(db: Database): GpkgContent[] {
    if (!hasTable(db, 'gpkg_contents')) return [];
    const geom = new Map<string, { column: string; type: string }>();
    if (hasTable(db, 'gpkg_geometry_columns')) {
        const r = db.exec('SELECT table_name, column_name, geometry_type_name FROM gpkg_geometry_columns');
        for (const row of r[0]?.values ?? []) geom.set(String(row[0]), { column: String(row[1]), type: String(row[2]) });
    }
    const r = db.exec('SELECT table_name, data_type, identifier, description, srs_id FROM gpkg_contents ORDER BY rowid');
    const out: GpkgContent[] = [];
    for (const row of r[0]?.values ?? []) {
        const tableName = String(row[0]);
        if (!hasTable(db, tableName)) continue;
        const g = geom.get(tableName);
        out.push({
            tableName,
            dataType: String(row[1] ?? ''),
            identifier: cell(row[2]) || tableName,
            description: cell(row[3]),
            srsId: typeof row[4] === 'number' ? row[4] : null,
            ...(g ? { geometryColumn: g.column, geometryType: g.type } : {}),
        });
    }
    return out;
}

export function readSrs(db: Database, srsId: number): GpkgSrs | null {
    if (!hasTable(db, 'gpkg_spatial_ref_sys')) return null;
    const r = db.exec('SELECT srs_name, organization, organization_coordsys_id, definition FROM gpkg_spatial_ref_sys WHERE srs_id=?', [srsId]);
    const row = r[0]?.values[0];
    if (!row) return null;
    return {
        srsId,
        name: cell(row[0]),
        organization: cell(row[1]),
        organizationCoordsysId: typeof row[2] === 'number' ? row[2] : Number(row[2] ?? 0),
        definition: cell(row[3]),
    };
}

/** Nutzer-Tabellen ohne GeoPackage-Systemtabellen und R*Tree-Hilfstabellen. */
function userTables(db: Database): string[] {
    const r = db.exec("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'gpkg_%' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'rtree_%' ORDER BY rowid");
    return (r[0]?.values ?? []).map(v => String(v[0]));
}

function columnsOf(db: Database, table: string): { name: string; pk: boolean }[] {
    const r = db.exec(`PRAGMA table_info(${q(table)})`);
    return (r[0]?.values ?? []).map(v => ({ name: String(v[1]), pk: Number(v[5]) > 0 }));
}

/**
 * Alle Tabellen als Wizard-Tabellen. Name „<datei>:<tabelle>", damit mehrere
 * GeoPackages nebeneinander lesbar bleiben; die Rollen-Heuristik des Wizards
 * schaut auf den Teil nach dem Doppelpunkt.
 */
export function attributeTables(db: Database, fileName: string): ImportTable[] {
    const contents = readContents(db);
    const entries: GpkgContent[] = contents.length > 0
        ? contents.filter(c => c.dataType === 'attributes' || c.dataType === 'features')
        : userTables(db).map(t => ({ tableName: t, dataType: 'attributes', identifier: t, description: '', srsId: null }));
    const out: ImportTable[] = [];
    for (const c of entries.slice(0, GPKG_LIMITS.maxTables)) {
        const cols = columnsOf(db, c.tableName).map(x => x.name).filter(n => n !== c.geometryColumn);
        if (cols.length === 0 || cols.length > CSV_LIMITS.maxColumns) continue;
        const notes: string[] = [];
        if (c.geometryColumn) notes.push(i18n.t('import:gpkg.geometrySkipped', { column: c.geometryColumn, type: c.geometryType ?? '' }));
        const r = db.exec(`SELECT ${cols.map(q).join(', ')} FROM ${q(c.tableName)} LIMIT ${CSV_LIMITS.maxRows + 1}`);
        const values = r[0]?.values ?? [];
        if (values.length > CSV_LIMITS.maxRows) {
            values.length = CSV_LIMITS.maxRows;
            notes.push(i18n.t('import:gpkg.rowsTruncated', { max: CSV_LIMITS.maxRows }));
        }
        out.push({
            name: `${fileName}:${c.tableName}`,
            headers: cols,
            rows: values.map(row => row.map(cell)),
            notes,
        });
    }
    const skipped = contents.filter(c => !entries.includes(c)).map(c => c.tableName);
    if (out[0] && skipped.length) out[0].notes.push(i18n.t('import:gpkg.tablesSkipped', { names: skipped.join(', ') }));
    return out;
}

/**
 * GeoPackage-Binary (Geometrie-Blob) → WKB. Header: 'GP', Version, Flags
 * (Bit 0 Byte-Order, Bits 1–3 Envelope-Typ, Bit 4 leer), srs_id (int32),
 * Envelope (0/32/48/48/64 Byte), dann Standard-WKB. undefined, wenn kein
 * GP-Header, leere Geometrie oder unbekannter Envelope-Typ.
 */
export function gpkgBlobToWkb(blob: Uint8Array): Uint8Array | undefined {
    if (blob.length < 8 || blob[0] !== 0x47 || blob[1] !== 0x50) return undefined;
    const flags = blob[3];
    if (flags & 0x10) return undefined;
    const envType = (flags >> 1) & 0x07;
    const envBytes = [0, 32, 48, 48, 64][envType];
    if (envBytes === undefined) return undefined;
    const start = 8 + envBytes;
    if (blob.length <= start) return undefined;
    return blob.subarray(start);
}

/** Feature-Tabellen mit Geometrie — für den Karten-Viewer. */
export function featureLayers(db: Database): GpkgFeatureLayer[] {
    const out: GpkgFeatureLayer[] = [];
    for (const c of readContents(db)) {
        if (c.dataType !== 'features' || !c.geometryColumn) continue;
        const info = columnsOf(db, c.tableName);
        const pk = info.find(x => x.pk)?.name;
        const cols = info.map(x => x.name).filter(n => n !== c.geometryColumn);
        const select = [`${pk ? q(pk) : 'rowid'} AS __fid`, q(c.geometryColumn), ...cols.map(q)].join(', ');
        const notes: string[] = [];
        const rows: GpkgFeatureRow[] = [];
        const stmt = db.prepare(`SELECT ${select} FROM ${q(c.tableName)} LIMIT ${GPKG_LIMITS.maxFeatures + 1}`);
        try {
            while (stmt.step()) {
                if (rows.length >= GPKG_LIMITS.maxFeatures) {
                    notes.push(i18n.t('geo:load.featuresTruncated', { max: GPKG_LIMITS.maxFeatures }));
                    break;
                }
                const v = stmt.get();
                const props: Record<string, string> = {};
                cols.forEach((name, i) => { props[name] = cell(v[i + 2]); });
                const g = v[1];
                const wkb = g instanceof Uint8Array ? gpkgBlobToWkb(g) : undefined;
                // Kopie: sql.js liefert Sichten auf seinen Heap, die nach close() ungültig sind.
                rows.push({ fid: Number(v[0]), props, ...(wkb ? { wkb: new Uint8Array(wkb) } : {}) });
            }
        } finally {
            stmt.free();
        }
        out.push({
            tableName: c.tableName,
            identifier: c.identifier,
            geometryType: c.geometryType ?? 'GEOMETRY',
            srs: c.srsId !== null ? readSrs(db, c.srsId) : null,
            columns: cols,
            rows,
            notes,
        });
    }
    return out;
}
