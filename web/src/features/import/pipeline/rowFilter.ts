import type { ImportTable } from './csv';

/**
 * ZEILEN-FILTER BEIM IMPORT (2026-11-11: zwischen Dateien und Zuordnung
 * ein zusätzlicher Schritt „Filtern" — nach jeder Spalte; numerisch kleiner/
 * größer als/gleich, kategorisch mehrere Kategorien wählen/abwählen).
 *
 * Wirkt auf die Zeilen der geladenen Tabellen, bevor Zuordnung, Heuristik und
 * Executor sie sehen — für alle Formate gleich (CSV, JSON, XML, GeoPackage,
 * GeoJSON landen alle als `ImportTable`). Spalten-Filter einer Tabelle sind
 * UND-verknüpft, ebenso mehrere Bedingungen einer numerischen Spalte.
 */

export type NumOp = 'lt' | 'le' | 'eq' | 'ge' | 'gt';
export const NUM_OPS: NumOp[] = ['lt', 'le', 'eq', 'ge', 'gt'];
export const NUM_OP_SYMBOL: Record<NumOp, string> = { lt: '<', le: '≤', eq: '=', ge: '≥', gt: '>' };

export interface NumericCondition {
    op: NumOp;
    /** null = noch kein Wert eingetragen → Bedingung wirkt nicht. */
    value: number | null;
}

export type ColumnFilter =
    /** Zeile bleibt, wenn der Wert eine Zahl ist und ALLE Bedingungen erfüllt; leere/nicht-numerische Werte fallen weg, sobald eine Bedingung wirkt. */
    | { mode: 'numeric'; conditions: NumericCondition[] }
    /** Abgewählte Werte (getrimmt, '' = leer); neue/unbekannte Werte bleiben. */
    | { mode: 'categorical'; excluded: string[] };

/** Spalte → Filter. */
export type TableFilter = Record<string, ColumnFilter>;

/** Zahl aus einer Zelle; Dezimal-Komma erlaubt („1,5"), Tausender-Trenner nicht. */
export function parseNumber(raw: string | undefined): number | null {
    const s = (raw ?? '').trim();
    if (!s) return null;
    const norm = /^[+-]?\d+,\d+$/.test(s) ? s.replace(',', '.') : s;
    if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(norm)) return null;
    const n = Number(norm);
    return Number.isFinite(n) ? n : null;
}

function test(op: NumOp, v: number, x: number): boolean {
    switch (op) {
        case 'lt': return v < x;
        case 'le': return v <= x;
        case 'eq': return v === x;
        case 'ge': return v >= x;
        case 'gt': return v > x;
    }
}

/** Wirkt der Filter überhaupt (sonst wie nicht vorhanden)? */
export function isActive(f: ColumnFilter | undefined): boolean {
    if (!f) return false;
    return f.mode === 'numeric' ? f.conditions.some(c => c.value !== null) : f.excluded.length > 0;
}

/** Tabelle mit gefilterten Zeilen; ohne wirksamen Filter DIESELBE Tabelle (Caches/Memos bleiben gültig). */
export function applyTableFilter(table: ImportTable, filter: TableFilter | undefined): ImportTable {
    if (!filter) return table;
    const checks: ((row: string[]) => boolean)[] = [];
    for (const [column, f] of Object.entries(filter)) {
        const idx = table.headers.indexOf(column);
        if (idx < 0 || !isActive(f)) continue;
        if (f.mode === 'numeric') {
            const conds = f.conditions.filter((c): c is { op: NumOp; value: number } => c.value !== null);
            checks.push(row => {
                const v = parseNumber(row[idx]);
                return v !== null && conds.every(c => test(c.op, v, c.value));
            });
        } else {
            const ex = new Set(f.excluded);
            checks.push(row => !ex.has((row[idx] ?? '').trim()));
        }
    }
    if (checks.length === 0) return table;
    return { ...table, rows: table.rows.filter(row => checks.every(c => c(row))) };
}

export interface ColumnProfile {
    column: string;
    /** Alle nicht leeren Werte sind Zahlen (und es gibt mindestens einen). */
    numeric: boolean;
    min: number | null;
    max: number | null;
    /** Getrimmter Wert ('' = leer) → Anzahl Zeilen, absteigend nach Anzahl. */
    values: [string, number][];
}

const profileCache = new WeakMap<ImportTable, Map<string, ColumnProfile>>();

/** Kennzahlen einer Spalte (einmal je Tabelle und Spalte, gecacht). */
export function columnProfile(table: ImportTable, column: string): ColumnProfile {
    let cache = profileCache.get(table);
    if (!cache) { cache = new Map(); profileCache.set(table, cache); }
    const hit = cache.get(column);
    if (hit) return hit;
    const idx = table.headers.indexOf(column);
    const counts = new Map<string, number>();
    let numeric = true;
    let nonEmpty = 0;
    let min = Infinity;
    let max = -Infinity;
    for (const row of table.rows) {
        const v = (row[idx] ?? '').trim();
        counts.set(v, (counts.get(v) ?? 0) + 1);
        if (!v) continue;
        nonEmpty++;
        if (numeric) {
            const n = parseNumber(v);
            if (n === null) numeric = false;
            else { if (n < min) min = n; if (n > max) max = n; }
        }
    }
    numeric = numeric && nonEmpty > 0;
    const values = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], undefined, { numeric: true }));
    const out: ColumnProfile = { column, numeric, min: numeric ? min : null, max: numeric ? max : null, values };
    cache.set(column, out);
    return out;
}

/** Kurzbeschreibung eines wirksamen Filters (Badge, Import-Protokoll). */
export function describeFilter(f: ColumnFilter, emptyLabel: string): string {
    if (f.mode === 'numeric') {
        return f.conditions.filter(c => c.value !== null).map(c => `${NUM_OP_SYMBOL[c.op]} ${c.value}`).join(' ∧ ');
    }
    return `≠ ${f.excluded.map(v => v || emptyLabel).join(', ')}`;
}

/**
 * Filter auf Feature-Zeilen einer Geo-Ebene (GeoPackage/GeoJSON, 2026-11-11:
 * nur die Features des gefilterten Imports werden übernommen). Die Ebene hat
 * dieselben Spalten und Zellwerte wie ihre Import-Tabelle, darum gilt derselbe
 * Filter über `props`. Ohne wirksamen Filter dieselbe Zeilenliste.
 */
export function filterFeatureRows<R extends { props: Record<string, string> }>(
    columns: string[], rows: R[], filter: TableFilter | undefined,
): R[] {
    if (!filter) return rows;
    const table: ImportTable = { name: '', headers: columns, rows: rows.map(r => columns.map(c => r.props[c] ?? '')), notes: [] };
    const kept = new Set(applyTableFilter(table, filter).rows);
    if (kept.size === rows.length) return rows;
    return rows.filter((_, i) => kept.has(table.rows[i]));
}
