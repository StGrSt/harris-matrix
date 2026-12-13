import { i18n } from '../../../i18n';

/**
 * CSV-Format-Adapter (Konzept 3.1): Datei → Zwischenmodell. Bewusst dumm —
 * nur Syntax (RFC 4180 + Delimiter-Sniffing), keine Interpretation der
 * Inhalte. Alles bleibt string; Typkonvertierung/Semantik gehört ins
 * Mapping-Profil.
 */

export interface ImportTable {
    /** Anzeigename, i. d. R. der Dateiname. */
    name: string;
    headers: string[];
    rows: string[][];
    /** Beim Parsen erkannte Auffälligkeiten (verkürzte Zeilen etc.). */
    notes: string[];
}

/** Harte Limits gegen DoS — geprüft VOR dem Parsen bzw. während des Parsens. */
export const CSV_LIMITS = {
    fileBytes: 25 * 1024 * 1024,
    maxRows: 200_000,
    maxColumns: 256,
    maxCellLen: 10_000,
} as const;

const DELIMITERS = [',', ';', '\t', '|'] as const;

/** Delimiter-Sniffing: Kandidat mit den meisten Treffern außerhalb von Quotes in der ersten nicht-leeren Zeile. */
function sniffDelimiter(text: string): string {
    const firstLine = text.split(/\r?\n/).find(l => l.trim().length > 0) ?? '';
    let best: string = ',';
    let bestCount = 0;
    for (const d of DELIMITERS) {
        let count = 0;
        let inQuotes = false;
        for (const ch of firstLine) {
            if (ch === '"') inQuotes = !inQuotes;
            else if (ch === d && !inQuotes) count++;
        }
        if (count > bestCount) { best = d; bestCount = count; }
    }
    return best;
}

/** RFC-4180-Zustandsautomat; toleriert \r\n und \n, "" als Escape. */
function parseRows(text: string, delimiter: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = '';
    let inQuotes = false;
    let i = 0;
    const push = () => {
        row.push(cell.length > CSV_LIMITS.maxCellLen ? cell.slice(0, CSV_LIMITS.maxCellLen) : cell);
        cell = '';
    };
    const endRow = () => {
        push();
        // komplett leere Zeilen überspringen
        if (row.length > 1 || row[0] !== '') rows.push(row);
        row = [];
    };
    while (i < text.length) {
        const ch = text[i];
        if (inQuotes) {
            if (ch === '"') {
                if (text[i + 1] === '"') { cell += '"'; i += 2; continue; }
                inQuotes = false; i++; continue;
            }
            cell += ch; i++; continue;
        }
        if (ch === '"' && cell === '') { inQuotes = true; i++; continue; }
        if (ch === delimiter) { push(); i++; continue; }
        if (ch === '\n') { endRow(); i++; continue; }
        if (ch === '\r') { if (text[i + 1] === '\n') i++; endRow(); i++; continue; }
        cell += ch; i++;
        if (rows.length > CSV_LIMITS.maxRows) break;
    }
    if (cell !== '' || row.length > 0) endRow();
    return rows;
}

/**
 * Parst einen CSV-Text zum Zwischenmodell. Erste Zeile = Header; leere
 * Header-Zellen werden benannt, Duplikate durchnummeriert; Zeilen werden
 * auf Header-Breite normalisiert.
 */
export function parseCsv(text: string, name: string): ImportTable {
    const notes: string[] = [];
    // BOM entfernen
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);

    const delimiter = sniffDelimiter(text);
    const raw = parseRows(text, delimiter);
    if (raw.length > CSV_LIMITS.maxRows) {
        notes.push(i18n.t('importPipeline:csv.tooManyRows', { max: CSV_LIMITS.maxRows }));
        raw.length = CSV_LIMITS.maxRows;
    }
    if (raw.length === 0) return { name, headers: [], rows: [], notes: [i18n.t('importPipeline:csv.empty')] };

    const headerRow = raw[0].slice(0, CSV_LIMITS.maxColumns);
    if (raw[0].length > CSV_LIMITS.maxColumns) {
        notes.push(i18n.t('importPipeline:csv.tooManyColumns', { max: CSV_LIMITS.maxColumns }));
    }
    const seen = new Map<string, number>();
    const headers = headerRow.map((h, idx) => {
        // Sprachunabhängig: Mapping-Profile verweisen über diesen Namen auf die Spalte.
        let base = h.trim() || `Spalte_${idx + 1}`;
        const n = seen.get(base) ?? 0;
        seen.set(base, n + 1);
        if (n > 0) base = `${base}_${n + 1}`;
        return base;
    });

    let irregular = 0;
    const rows = raw.slice(1).map(r => {
        if (r.length !== headers.length) irregular++;
        const row = r.slice(0, headers.length);
        while (row.length < headers.length) row.push('');
        return row.map(c => c.trim());
    });
    if (irregular > 0) {
        notes.push(i18n.t('importPipeline:csv.irregular', { count: irregular }));
    }
    if (delimiter !== ',') {
        notes.push(i18n.t('importPipeline:csv.delimiter', {
            delimiter: delimiter === '\t' ? i18n.t('importPipeline:csv.tab') : delimiter,
        }));
    }
    return { name, headers, rows, notes };
}

/** Die ersten n eindeutigen, nicht-leeren Werte einer Spalte (für Mapping-UI und LLM-Sample). */
/**
 * Anzahl verschiedener, nicht leerer Werte je Spalte (2026-11-11, Anzeige
 * beim Zuordnen) — einmal je Tabelle
 * berechnet und am Tabellenobjekt gecacht.
 */
const distinctCache = new WeakMap<ImportTable, Map<string, number>>();
export function distinctCounts(table: ImportTable): Map<string, number> {
    const hit = distinctCache.get(table);
    if (hit) return hit;
    const sets = table.headers.map(() => new Set<string>());
    for (const row of table.rows) {
        for (let i = 0; i < sets.length; i++) {
            const v = row[i];
            if (v) sets[i].add(v.trim());
        }
    }
    const out = new Map<string, number>();
    table.headers.forEach((h, i) => out.set(h, sets[i].size));
    distinctCache.set(table, out);
    return out;
}

export function distinctValues(table: ImportTable, column: string, max = 50): string[] {
    const idx = table.headers.indexOf(column);
    if (idx < 0) return [];
    const out = new Set<string>();
    for (const row of table.rows) {
        const v = row[idx];
        if (v) out.add(v);
        if (out.size >= max) break;
    }
    return [...out];
}
