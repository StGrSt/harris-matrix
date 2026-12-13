/**
 * GeoPackage-Export (2026-10-29: ein GIS-Nutzer will die Matrix in
 * QGIS/ArcGIS an seine Flächen hängen; Geodaten/Koordinaten liefert die App
 * NICHT): EINE SQLite-Datei nach OGC GeoPackage 1.3 mit reinen ATTRIBUT-
 * Tabellen (`gpkg_contents.data_type = 'attributes'`), keine Geometrie-
 * Spalten. Der GIS-Nutzer verknüpft über `external_id` (SU.externalId,
 * Fremdschlüssel seines Systems) oder ersatzweise `su_name` mit seiner
 * Flächen-Ebene.
 *
 * Tabellen- und Spaltennamen sind FEST ENGLISCH und snake_case — GIS-Joins,
 * Ausdrücke und Stile hängen an ihnen, sie dürfen nicht mit der
 * Oberflächensprache wechseln. Nur die Beschreibungen in `gpkg_contents`
 * kommen aus der i18n.
 *
 *   su         eine Zeile je SU: su_name, external_id, su_type, subtype,
 *              description, period (tiefste Zuweisung), period_path,
 *              su_group (Anzeigename), group_path (volle Namen), group_phase,
 *              younger_bound/younger_strict, older_bound/older_strict,
 *              same_as, contemporary (Partner-Namen, „; "), meta_* je
 *              Metadaten-Schlüssel
 *   relation   from_su, from_external_id, to_su, to_external_id, kind
 *              ('above' = liegt über, 'same_as', 'contemporary')
 *   period     name, parent, path, sort_index (0 = jüngste), depth,
 *              description, color, linked_to_next, undated
 *   su_group   name, full_name, parent, path, description, color, visible
 *
 * Engine: sql.js (SQLite als WebAssembly, MIT) über den gemeinsamen Lader
 * `features/geo/sqlJs.ts` (dynamischer Import, ~1 MB wasm, erst beim Gebrauch).
 */

import type { Database } from 'sql.js';

import { i18n } from '../../../i18n';
import type { ProjectSnapshot, SU } from '../../../state/types/domain';
import { loadSqlJs } from '../../geo/sqlJs';

/** „GPKG" als 32-Bit-Kennung im SQLite-Header (GeoPackage-Pflicht). */
const GPKG_APPLICATION_ID = 0x47504b47;
/** GeoPackage 1.3.0 */
const GPKG_USER_VERSION = 10300;

const WGS84_WKT =
    'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563,AUTHORITY["EPSG","7030"]],'
    + 'AUTHORITY["EPSG","6326"]],PRIMEM["Greenwich",0,AUTHORITY["EPSG","8901"]],'
    + 'UNIT["degree",0.0174532925199433,AUTHORITY["EPSG","9122"]],AUTHORITY["EPSG","4326"]]';

type Cell = string | number | null;

function q(ident: string): string {
    return `"${ident.replace(/"/g, '""')}"`;
}

/** Metadaten-Schlüssel → SQL-Spaltenname `meta_<ascii>` (eindeutig je Tabelle). */
export function metaColumnNames(keys: string[]): Map<string, string> {
    const out = new Map<string, string>();
    const used = new Set<string>();
    for (const key of keys) {
        let base = key
            .normalize('NFKD')
            .replace(/[̀-ͯ]/g, '')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/^_+|_+$/g, '');
        if (!base) base = 'key';
        let name = `meta_${base}`.slice(0, 60);
        let n = 2;
        while (used.has(name)) name = `meta_${base}`.slice(0, 56) + `_${n++}`;
        used.add(name);
        out.set(key, name);
    }
    return out;
}

function createGpkgCore(db: Database): void {
    db.run(`PRAGMA application_id = ${GPKG_APPLICATION_ID}`);
    db.run(`PRAGMA user_version = ${GPKG_USER_VERSION}`);
    db.run(`CREATE TABLE gpkg_spatial_ref_sys (
        srs_name TEXT NOT NULL,
        srs_id INTEGER NOT NULL PRIMARY KEY,
        organization TEXT NOT NULL,
        organization_coordsys_id INTEGER NOT NULL,
        definition TEXT NOT NULL,
        description TEXT
    )`);
    const srs = db.prepare('INSERT INTO gpkg_spatial_ref_sys VALUES (?, ?, ?, ?, ?, ?)');
    srs.run(['Undefined Cartesian SRS', -1, 'NONE', -1, 'undefined', 'undefined Cartesian coordinate reference system']);
    srs.run(['Undefined geographic SRS', 0, 'NONE', 0, 'undefined', 'undefined geographic coordinate reference system']);
    srs.run(['WGS 84 geodetic', 4326, 'EPSG', 4326, WGS84_WKT, 'longitude/latitude coordinates in decimal degrees on the WGS 84 spheroid']);
    srs.free();
    db.run(`CREATE TABLE gpkg_contents (
        table_name TEXT NOT NULL PRIMARY KEY,
        data_type TEXT NOT NULL,
        identifier TEXT UNIQUE,
        description TEXT DEFAULT '',
        last_change DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        min_x DOUBLE, min_y DOUBLE, max_x DOUBLE, max_y DOUBLE,
        srs_id INTEGER,
        CONSTRAINT fk_gc_r_srs_id FOREIGN KEY (srs_id) REFERENCES gpkg_spatial_ref_sys(srs_id)
    )`);
    db.run(`CREATE TABLE gpkg_geometry_columns (
        table_name TEXT NOT NULL,
        column_name TEXT NOT NULL,
        geometry_type_name TEXT NOT NULL,
        srs_id INTEGER NOT NULL,
        z TINYINT NOT NULL,
        m TINYINT NOT NULL,
        CONSTRAINT pk_geom_cols PRIMARY KEY (table_name, column_name),
        CONSTRAINT uk_gc_table_name UNIQUE (table_name),
        CONSTRAINT fk_gc_tn FOREIGN KEY (table_name) REFERENCES gpkg_contents(table_name),
        CONSTRAINT fk_gc_srs FOREIGN KEY (srs_id) REFERENCES gpkg_spatial_ref_sys (srs_id)
    )`);
}

function registerAttributeTable(db: Database, table: string, description: string): void {
    const stmt = db.prepare('INSERT INTO gpkg_contents (table_name, data_type, identifier, description, srs_id) VALUES (?, ?, ?, ?, NULL)');
    stmt.run([table, 'attributes', table, description]);
    stmt.free();
}

function createAndFill(db: Database, table: string, columns: string[], rows: Cell[][]): void {
    const defs = ['fid INTEGER PRIMARY KEY AUTOINCREMENT', ...columns.map(c => `${q(c)} ${/_strict$|^visible$|^linked_to_next$|^undated$|^sort_index$|^depth$/.test(c) ? 'INTEGER' : 'TEXT'}`)];
    db.run(`CREATE TABLE ${q(table)} (${defs.join(', ')})`);
    if (rows.length === 0) return;
    const stmt = db.prepare(`INSERT INTO ${q(table)} (${columns.map(q).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`);
    try {
        for (const r of rows) stmt.run(r);
    } finally {
        stmt.free();
    }
}

/** Pfad „A / A2 / A2a" und Mutter je Knoten eines Baums (Perioden/Gruppen). */
function treePaths(items: { id: string; name: string; children?: string[] }[]): { path: Map<string, string>; parent: Map<string, string>; depth: Map<string, number> } {
    const byId = new Map(items.map(it => [it.id, it]));
    const parent = new Map<string, string>();
    for (const it of items) for (const c of it.children ?? []) if (!parent.has(c)) parent.set(c, it.id);
    const path = new Map<string, string>();
    const depth = new Map<string, number>();
    for (const it of items) {
        const parts: string[] = [];
        let cur: string | undefined = it.id;
        const seen = new Set<string>();
        while (cur && !seen.has(cur) && byId.has(cur)) {
            seen.add(cur);
            parts.unshift(byId.get(cur)!.name);
            cur = parent.get(cur);
        }
        path.set(it.id, parts.join(' / '));
        depth.set(it.id, parts.length - 1);
    }
    return { path, parent, depth };
}

/** Partner-Namen je SU aus symmetrischen Paaren („; "-Liste, sortiert). */
function partnerNames(pairs: { a: string; b: string }[] | undefined, nameOf: Map<string, string>): Map<string, string> {
    const sets = new Map<string, Set<string>>();
    for (const p of pairs ?? []) {
        const na = nameOf.get(p.a), nb = nameOf.get(p.b);
        if (na === undefined || nb === undefined) continue;
        (sets.get(p.a) ?? sets.set(p.a, new Set()).get(p.a)!).add(nb);
        (sets.get(p.b) ?? sets.set(p.b, new Set()).get(p.b)!).add(na);
    }
    const out = new Map<string, string>();
    for (const [id, set] of sets) out.set(id, [...set].sort((x, y) => x.localeCompare(y)).join('; '));
    return out;
}

const text = (v: string | undefined | null): Cell => (v && v.length > 0 ? v : null);
const flag = (v: boolean | undefined): Cell => (v ? 1 : 0);

/** Schlüsselliste der SU-Metadaten (Vereinigung, sortiert) — auch der CSV-Export nimmt sie. */
export function metaKeysOf(sus: SU[]): string[] {
    const keys = new Set<string>();
    for (const s of sus) for (const k of Object.keys(s.meta ?? {})) keys.add(k);
    return [...keys].sort((a, b) => a.localeCompare(b));
}

/** Erzeugt die GeoPackage-Datei (SQLite-Bytes) aus einem validierten Snapshot. */
export async function snapshotToGeoPackage(snapshot: ProjectSnapshot): Promise<Uint8Array> {
    const SQL = await loadSqlJs();
    const db = new SQL.Database();
    try {
        createGpkgCore(db);

        const nameOf = new Map(snapshot.sus.map(s => [s.id, s.name]));
        const externalOf = new Map(snapshot.sus.map(s => [s.id, s.externalId]));
        const periodTree = treePaths(snapshot.periods.map(p => ({ id: p.id, name: p.name, children: p.subPeriodIds })));
        const groupTree = treePaths(snapshot.groups.map(g => ({ id: g.id, name: g.fullName ?? g.name, children: g.subgroupIds })));
        const periodById = new Map(snapshot.periods.map(p => [p.id, p]));
        const groupById = new Map(snapshot.groups.map(g => [g.id, g]));

        const periodOfSu = new Map<string, string>();
        for (const p of snapshot.periods) for (const m of p.members) if (!periodOfSu.has(m)) periodOfSu.set(m, p.id);
        const groupOfSu = new Map<string, string>();
        for (const g of snapshot.groups) for (const m of g.members) if (!groupOfSu.has(m)) groupOfSu.set(m, g.id);
        const groupPhaseOfSu = new Map<string, string>();
        for (const gp of snapshot.groupPhases ?? []) for (const m of gp.members) if (!groupPhaseOfSu.has(m)) groupPhaseOfSu.set(m, gp.name);
        const sameAsOf = partnerNames(snapshot.sameAs, nameOf);
        const contemporaryOf = partnerNames(snapshot.contemporary, nameOf);

        const metaKeys = metaKeysOf(snapshot.sus);
        const metaCols = metaColumnNames(metaKeys);

        const suColumns = [
            'su_name', 'external_id', 'su_type', 'subtype', 'description',
            'period', 'period_path', 'su_group', 'group_path', 'group_phase',
            'younger_bound', 'younger_strict', 'older_bound', 'older_strict',
            'same_as', 'contemporary',
            ...metaKeys.map(k => metaCols.get(k)!),
        ];
        const suRows: Cell[][] = snapshot.sus.map(s => {
            const pid = periodOfSu.get(s.id);
            const gid = groupOfSu.get(s.id);
            return [
                s.name, text(s.externalId), text(s.type), text(s.subtype), text(s.description),
                text(pid ? periodById.get(pid)?.name : undefined), text(pid ? periodTree.path.get(pid) : undefined),
                text(gid ? groupById.get(gid)?.name : undefined), text(gid ? groupTree.path.get(gid) : undefined),
                text(groupPhaseOfSu.get(s.id)),
                text(s.youngerOrEqualPeriodId ? periodById.get(s.youngerOrEqualPeriodId)?.name : undefined),
                flag(!!s.youngerOrEqualPeriodId && s.youngerBoundStrict),
                text(s.olderOrEqualPeriodId ? periodById.get(s.olderOrEqualPeriodId)?.name : undefined),
                flag(!!s.olderOrEqualPeriodId && s.olderBoundStrict),
                text(sameAsOf.get(s.id)), text(contemporaryOf.get(s.id)),
                ...metaKeys.map(k => text(s.meta?.[k])),
            ];
        });
        createAndFill(db, 'su', suColumns, suRows);
        registerAttributeTable(db, 'su', i18n.t('export:gpkg.table.su'));

        const relColumns = ['from_su', 'from_external_id', 'to_su', 'to_external_id', 'kind'];
        const relRows: Cell[][] = [];
        const pushRel = (a: string, b: string, kind: string) => {
            const na = nameOf.get(a), nb = nameOf.get(b);
            if (na === undefined || nb === undefined) return;
            relRows.push([na, text(externalOf.get(a)), nb, text(externalOf.get(b)), kind]);
        };
        for (const e of snapshot.edges) pushRel(e.from, e.to, 'above');
        for (const p of snapshot.sameAs ?? []) pushRel(p.a, p.b, 'same_as');
        for (const p of snapshot.contemporary ?? []) pushRel(p.a, p.b, 'contemporary');
        createAndFill(db, 'relation', relColumns, relRows);
        registerAttributeTable(db, 'relation', i18n.t('export:gpkg.table.relation'));

        const periodColumns = ['name', 'parent', 'path', 'sort_index', 'depth', 'description', 'color', 'linked_to_next', 'undated'];
        const periodRows: Cell[][] = snapshot.periods.map((p, i) => {
            const parent = periodTree.parent.get(p.id);
            return [
                p.name, text(parent ? periodById.get(parent)?.name : undefined), text(periodTree.path.get(p.id)),
                i, periodTree.depth.get(p.id) ?? 0, text(p.description), text(p.color),
                flag(p.linkedToNext), flag(p.undated),
            ];
        });
        createAndFill(db, 'period', periodColumns, periodRows);
        registerAttributeTable(db, 'period', i18n.t('export:gpkg.table.period'));

        const groupColumns = ['name', 'full_name', 'parent', 'path', 'description', 'color', 'visible'];
        const groupRows: Cell[][] = snapshot.groups.map(g => {
            const parent = groupTree.parent.get(g.id);
            return [
                g.name, g.fullName ?? g.name, text(parent ? groupById.get(parent)?.name : undefined), text(groupTree.path.get(g.id)),
                text(g.description), text(g.color), flag(g.visible !== false),
            ];
        });
        createAndFill(db, 'su_group', groupColumns, groupRows);
        registerAttributeTable(db, 'su_group', i18n.t('export:gpkg.table.group'));

        return db.export();
    } finally {
        db.close();
    }
}
