import { i18n } from '../../../i18n';
import type deImportPipeline from '../../../i18n/locales/de/importPipeline';
import { CSV_LIMITS, type ImportTable } from './csv';

/**
 * JSON-/XML-Format-Adapter (Konzept 3.1): strukturierte Dateien →
 * Zwischenmodell-Tabellen. Wie der CSV-Adapter bewusst dumm — es wird
 * nichts interpretiert, nur „Listen gleichförmiger Datensätze" gefunden
 * und zu Tabellen (alles string) plattgeklopft. Semantik kommt aus dem
 * Mapping-Profil.
 */

const MAX_TABLES = 12;

// ─── JSON ────────────────────────────────────────────────────────────────────

function isPlainObject(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Primitive/verschachtelte Werte → Zellen-String; Arrays von Primitiven → "a; b". */
function cellValue(v: unknown): string {
    if (v === null || v === undefined) return '';
    if (typeof v === 'string') return v;
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (Array.isArray(v) && v.every(x => x === null || ['string', 'number', 'boolean'].includes(typeof x))) {
        return v.filter(x => x !== null && x !== '').map(String).join('; ');
    }
    const json = JSON.stringify(v) ?? '';
    return json.length > CSV_LIMITS.maxCellLen ? json.slice(0, CSV_LIMITS.maxCellLen) : json;
}

/**
 * Objekt eine Ebene tief flach klopfen: { ort: { name: 'X' } } →
 * Spalte "ort.name". Tiefere Verschachtelung landet als JSON-String.
 */
function flattenRecord(obj: Record<string, unknown>): Map<string, string> {
    const out = new Map<string, string>();
    for (const [k, v] of Object.entries(obj)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        if (isPlainObject(v)) {
            for (const [k2, v2] of Object.entries(v)) {
                if (k2 === '__proto__' || k2 === 'constructor' || k2 === 'prototype') continue;
                out.set(`${k}.${k2}`, cellValue(v2));
            }
        } else {
            out.set(k, cellValue(v));
        }
    }
    return out;
}

function tableFromObjectArray(name: string, arr: Record<string, unknown>[]): ImportTable {
    const rows = arr.slice(0, CSV_LIMITS.maxRows);
    const flat = rows.map(flattenRecord);
    const headers: string[] = [];
    for (const row of flat) {
        for (const key of row.keys()) {
            if (!headers.includes(key)) headers.push(key);
            if (headers.length >= CSV_LIMITS.maxColumns) break;
        }
    }
    const notes: string[] = [];
    if (arr.length > CSV_LIMITS.maxRows) notes.push(i18n.t('importPipeline:structured.tooManyEntries', { max: CSV_LIMITS.maxRows }));
    return {
        name,
        headers,
        rows: flat.map(row => headers.map(h => (row.get(h) ?? '').trim())),
        notes,
    };
}

/**
 * Findet Arrays gleichförmiger Objekte im JSON-Baum (bis Tiefe 3) und macht
 * daraus je eine Tabelle. Root-Array → eine Tabelle mit dem Dateinamen.
 */
export function tablesFromJson(text: string, fileName: string): ImportTable[] {
    let root: unknown;
    try {
        root = JSON.parse(text);
    } catch {
        throw new Error(i18n.t('importPipeline:structured.invalidJson'));
    }
    const project = extractHmaProject(root);
    if (project) return tablesFromHmaProject(project);
    const tables: ImportTable[] = [];

    function visit(node: unknown, path: string, depth: number): void {
        if (tables.length >= MAX_TABLES) return;
        if (Array.isArray(node)) {
            const objects = node.filter(isPlainObject);
            if (objects.length >= 1 && objects.length >= node.length / 2) {
                tables.push(tableFromObjectArray(path || fileName, objects));
            }
            return; // nicht in Array-Elemente hinein rekursieren
        }
        if (isPlainObject(node) && depth < 3) {
            for (const [k, v] of Object.entries(node)) {
                visit(v, path ? `${path}.${k}` : k, depth + 1);
            }
        }
    }
    visit(root, '', 0);

    if (tables.length === 0) {
        throw new Error(i18n.t('importPipeline:structured.noJsonArray'));
    }
    return tables;
}

// ─── Eigenes Format (.hma.json) ──────────────────────────────────────────────

interface HmaProjectLike {
    sus: Record<string, unknown>[];
    edges: Record<string, unknown>[];
    groups: Record<string, unknown>[];
    periods: Record<string, unknown>[];
    sameAs?: Record<string, unknown>[];
    contemporary?: Record<string, unknown>[];
}

/**
 * Erkennt unser Austauschformat (ProjectExportFile mit `project` oder ein
 * nackter ProjectSnapshot): sus/edges/groups/periods als Arrays. Keine
 * harte magic-Prüfung — wie readProjectFile.
 */
function extractHmaProject(root: unknown): HmaProjectLike | null {
    if (!isPlainObject(root)) return null;
    const p = isPlainObject(root.project) ? root.project : root;
    const arr = (v: unknown): Record<string, unknown>[] | null =>
        Array.isArray(v) && v.every(isPlainObject) ? (v as Record<string, unknown>[]) : null;
    const sus = arr(p.sus), edges = arr(p.edges), groups = arr(p.groups), periods = arr(p.periods);
    if (!sus || !edges || !groups || !periods) return null;
    if (!sus.every(s => typeof s.id === 'string' && typeof s.name === 'string')) return null;
    return {
        sus, edges, groups, periods,
        sameAs: arr(p.sameAs) ?? undefined,
        contemporary: arr(p.contemporary) ?? undefined,
    };
}

/** Spaltenköpfe der `.hma.json`-Wizard-Tabellen in der Sprache der Oberfläche. */
function hmaColumns(...keys: (keyof typeof deImportPipeline.hma.col)[]): string[] {
    return keys.map(k => i18n.t(`importPipeline:hma.col.${k}`));
}

const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const strArr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/**
 * `.hma.json` → NAMENS-basierte Tabellen im Spaltenschema des CSV-Exports
 * (2026-09-14: unter members stehen Namen statt
 * UUIDs). Alle id-Verweise (Kanten, Mitglieder, Gleichsetzungen,
 * Zeitgleichheiten, Mutter-Gruppe/-Periode) werden auf Namen aufgelöst;
 * Quell-ids übernimmt der Import ohnehin nie. Perioden/Gruppen kommen
 * DOPPELT — als Pfad-Spalte der SU-Zeile („Periode A / Phase 1",
 * „Haus / Keller") und als eigene Tabelle mit Mutter/Mitgliedern —, beides
 * ergibt dieselbe Zuordnung; die Tabelle bringt zusätzlich Farbe,
 * Beschreibung und leere Entitäten mit. Die Reihenfolge der Perioden-Liste
 * (= Chronologie, jüngste zuerst) landet in „Reihenfolge".
 */
function tablesFromHmaProject(p: HmaProjectLike): ImportTable[] {
    const suName = new Map<string, string>();
    for (const s of p.sus) suName.set(str(s.id), str(s.name));
    const nameOf = (id: unknown): string => suName.get(str(id)) ?? '';
    const names = (ids: unknown): string => strArr(ids).map(nameOf).filter(Boolean).join('; ');

    // Eltern-Ketten für Pfad-Labels
    const pathOf = (items: Record<string, unknown>[], childKey: string): { path: Map<string, string>; parent: Map<string, string> } => {
        const byId = new Map(items.map(it => [str(it.id), it]));
        const parent = new Map<string, string>();
        for (const it of items) for (const c of strArr(it[childKey])) if (!parent.has(c)) parent.set(c, str(it.id));
        const path = new Map<string, string>();
        for (const it of items) {
            const parts: string[] = [];
            let cur: string | undefined = str(it.id);
            const seen = new Set<string>();
            while (cur && !seen.has(cur) && byId.has(cur)) {
                seen.add(cur);
                parts.unshift(str(byId.get(cur)!.name));
                cur = parent.get(cur);
            }
            path.set(str(it.id), parts.join(' / '));
        }
        return { path, parent };
    };
    const periods = pathOf(p.periods, 'subPeriodIds');
    const groups = pathOf(p.groups, 'subgroupIds');
    const periodOfSu = new Map<string, string>();
    for (const per of p.periods) for (const m of strArr(per.members)) if (!periodOfSu.has(m)) periodOfSu.set(m, periods.path.get(str(per.id)) ?? '');
    const groupOfSu = new Map<string, string>();
    for (const g of p.groups) for (const m of strArr(g.members)) if (!groupOfSu.has(m)) groupOfSu.set(m, groups.path.get(str(g.id)) ?? '');

    // Tabellen-/Spaltennamen und Relationswerte in der Sprache der Oberfläche
    // (2026-10-14) — die Heuristik (`suggestProfile`) und die Rollen-Erkennung
    // im Wizard kennen beide Sprachen.
    const tables: ImportTable[] = [];
    tables.push({
        name: i18n.t('importPipeline:hma.tableSus'),
        headers: hmaColumns('su', 'name', 'type', 'subtype', 'description', 'period', 'group', 'externalId'),
        rows: p.sus.map(s => [
            str(s.name), str(s.name), str(s.type), str(s.subtype ?? s.depositKind), str(s.description),
            periodOfSu.get(str(s.id)) ?? '', groupOfSu.get(str(s.id)) ?? '', str(s.externalId),
        ]),
        notes: [i18n.t('importPipeline:hma.noteResolved')],
    });
    const relRows: string[][] = [];
    for (const e of p.edges) {
        const a = nameOf(e.from), b = nameOf(e.to);
        if (a && b) relRows.push([a, b, i18n.t('importPipeline:hma.relAbove')]);
    }
    for (const s of p.sameAs ?? []) {
        const a = nameOf(s.a), b = nameOf(s.b);
        if (a && b) relRows.push([a, b, i18n.t('importPipeline:hma.relSameAs')]);
    }
    for (const c of p.contemporary ?? []) {
        const a = nameOf(c.a), b = nameOf(c.b);
        if (a && b) relRows.push([a, b, i18n.t('importPipeline:hma.relContemporary')]);
    }
    tables.push({ name: i18n.t('importPipeline:hma.tableRelations'), headers: hmaColumns('from', 'to', 'relation'), rows: relRows, notes: [] });
    if (p.groups.length > 0) {
        const parentName = (id: string) => {
            const pid = groups.parent.get(id);
            return pid ? str(p.groups.find(g => str(g.id) === pid)?.name) : '';
        };
        tables.push({
            name: i18n.t('importPipeline:hma.tableGroups'),
            headers: hmaColumns('name', 'displayName', 'parent', 'members', 'description', 'color'),
            rows: p.groups.map(g => {
                // Name = voller Gruppenname, Anzeigename nur, wenn er abweicht (2026-10-06).
                const full = str((g as { fullName?: unknown }).fullName);
                return [full || str(g.name), full ? str(g.name) : '', parentName(str(g.id)), names(g.members), str(g.description), str(g.color)];
            }),
            notes: [],
        });
    }
    if (p.periods.length > 0) {
        const parentName = (id: string) => {
            const pid = periods.parent.get(id);
            return pid ? str(p.periods.find(x => str(x.id) === pid)?.name) : '';
        };
        tables.push({
            name: i18n.t('importPipeline:hma.tablePeriods'),
            // „Verknüpft" (2026-10-08): mit der Folge-Phase gleicher Tiefe verknüpft.
            headers: hmaColumns('name', 'parent', 'order', 'members', 'description', 'color', 'linked'),
            rows: p.periods.map((per, i) => [
                str(per.name), parentName(str(per.id)), String(i), names(per.members), str(per.description), str(per.color),
                per.linkedToNext === true ? i18n.t('importPipeline:hma.yes') : '',
            ]),
            notes: [i18n.t('importPipeline:hma.noteOrder')],
        });
    }
    return tables;
}

// ─── XML ─────────────────────────────────────────────────────────────────────

/**
 * XML → Tabellen: Element-Namen, die unter demselben Parent wiederholt
 * vorkommen, gelten als Datensätze. Spalten = Attribute + Kind-Elemente
 * mit Textinhalt. Nutzt den Browser-DOMParser (kein zusätzliches Paket,
 * keine Skript-Ausführung — XML wird nur gelesen).
 */
export function tablesFromXml(text: string, fileName: string): ImportTable[] {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.querySelector('parsererror')) {
        throw new Error(i18n.t('importPipeline:structured.invalidXml'));
    }

    // Kandidaten: tagName → Elemente (nur wenn ≥2 Geschwister gleichen Namens existieren)
    const byTag = new Map<string, Element[]>();
    const walker = doc.createTreeWalker(doc.documentElement, NodeFilter.SHOW_ELEMENT);
    let count = 0;
    for (let el = walker.currentNode as Element | null; el; el = walker.nextNode() as Element | null) {
        if (++count > 500_000) break;
        const parent = el.parentElement;
        if (!parent) continue;
        let siblings = 0;
        for (const child of parent.children) {
            if (child.tagName === el.tagName) siblings++;
            if (siblings >= 2) break;
        }
        if (siblings < 2) continue;
        const list = byTag.get(el.tagName);
        if (list) { if (list.length < CSV_LIMITS.maxRows) list.push(el); }
        else byTag.set(el.tagName, [el]);
    }

    const tables: ImportTable[] = [];
    for (const [tag, elements] of byTag) {
        if (tables.length >= MAX_TABLES) break;
        if (elements.length < 2) continue;

        const headers: string[] = [];
        const addHeader = (h: string) => {
            if (!headers.includes(h) && headers.length < CSV_LIMITS.maxColumns) headers.push(h);
        };
        const rows: Map<string, string>[] = [];
        for (const el of elements) {
            const row = new Map<string, string>();
            for (const attr of el.attributes) {
                addHeader(attr.name);
                row.set(attr.name, attr.value);
            }
            let hasChildElements = false;
            for (const child of el.children) {
                hasChildElements = true;
                const key = child.tagName;
                addHeader(key);
                const value = (child.textContent ?? '').trim();
                // wiederholte Kind-Elemente (z. B. mehrere <above>) → Liste
                const prev = row.get(key);
                row.set(key, prev ? `${prev}; ${value}` : value);
            }
            if (!hasChildElements) {
                const own = (el.textContent ?? '').trim();
                if (own) { addHeader('_text'); row.set('_text', own); }
            }
            rows.push(row);
        }
        if (headers.length === 0) continue;
        tables.push({
            name: `${fileName} <${tag}>`,
            headers,
            rows: rows.map(r => headers.map(h => (r.get(h) ?? '').trim())),
            notes: [],
        });
    }

    if (tables.length === 0) {
        throw new Error(i18n.t('importPipeline:structured.noXmlRecords'));
    }
    // Größte Tabellen zuerst — die Datensatz-Liste ist fast immer die größte.
    return tables.sort((a, b) => b.rows.length - a.rows.length);
}
