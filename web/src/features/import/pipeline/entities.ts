import { SU_TYPE_SHAPE_OPTIONS, shapeLabelsAllLanguages } from '../../../state/config/suTypeShapes';
import { clampGroupName, GROUP_NAME_MAX_LEN, type SuTypeShape } from '../../../state/types/domain';
import { i18n } from '../../../i18n';
import type { ImportFinding } from '../../../state/utils/importValidation';
import { sanitizeColor } from '../../../state/utils/importValidation';
import type { ImportTable } from './csv';
import { groupColumnsOf, type EntityTableMapping, type GroupDisplayRule, type MappingProfile, type SuTypeTableMapping } from './mappingProfile';

/**
 * Entitäten-Register für Gruppen und Perioden (2026-09-14): sammelt aus
 * einer Entitäten-Tabelle (eine Zeile je Gruppe/Periode ODER je SU↔Entität)
 * und aus den SU-Zeilen-Spalten (Periode/Phase, Gruppe/Untergruppe, Pfade)
 * EINEN Baum je Entitäts-Art. Verweise aus SU-Zeilen werden gegen die
 * Tabelle aufgelöst (Schlüssel, dann Name — case-insensitiv); Unbekanntes
 * wird angelegt. Rein, ohne DOM; wird vom Executor UND vom Wizard (Vorschau
 * der Chronologie) benutzt — beide müssen denselben Baum sehen.
 */

export interface EntityNode {
    /** Opaker, eindeutiger Schlüssel innerhalb des Registers. */
    key: string;
    /** Roh-Schlüssel aus der Quelle (idColumn-Wert bzw. Name). */
    rawKey: string;
    name: string;
    parentKey?: string;
    /** Kinder in Anlege-Reihenfolge. */
    children: string[];
    /** SU-Quellkennungen (getrimmt), dedupliziert, Anlege-Reihenfolge. */
    members: string[];
    description?: string;
    color?: string;
    /** Anzeigename aus der displayNameColumn (nur Gruppen-Tabelle, 2026-10-06). */
    displayName?: string;
    /** Sortierwert aus der orderColumn (nur Perioden-Tabelle). */
    order?: string;
    /** Mit der Folge-Phase verknüpft (linkedColumn, nur Perioden-Tabelle, 2026-10-08). */
    linked?: boolean;
    /** Anlege-Reihenfolge — Rückfall-Ordnung für Geschwister. */
    seq: number;
}

const lower = (s: string) => s.trim().toLowerCase();

export class EntityRegistry {
    readonly nodes = new Map<string, EntityNode>();
    readonly roots: string[] = [];
    private seq = 0;
    /** parentKey ('' = Wurzel) → rawKey (lower) → key */
    private childByRaw = new Map<string, Map<string, string>>();
    /** parentKey ('' = Wurzel) → name (lower) → key */
    private childByName = new Map<string, Map<string, string>>();
    /** rawKey (lower) → keys (alle Ebenen) */
    private allByRaw = new Map<string, string[]>();
    /** name (lower) → keys (alle Ebenen) */
    private allByName = new Map<string, string[]>();

    get size(): number { return this.nodes.size; }

    private index(map: Map<string, Map<string, string>>, parent: string, k: string, key: string): void {
        let inner = map.get(parent);
        if (!inner) { inner = new Map(); map.set(parent, inner); }
        if (!inner.has(k)) inner.set(k, key);
    }

    private indexAll(map: Map<string, string[]>, k: string, key: string): void {
        const list = map.get(k);
        if (list) list.push(key); else map.set(k, [key]);
    }

    /** Kind von `parentKey` (undefined = Wurzel) mit diesem Roh-Schlüssel oder Namen. */
    findChild(parentKey: string | undefined, value: string): EntityNode | undefined {
        const v = lower(value);
        if (!v) return undefined;
        const p = parentKey ?? '';
        const k = this.childByRaw.get(p)?.get(v) ?? this.childByName.get(p)?.get(v);
        return k ? this.nodes.get(k) : undefined;
    }

    /**
     * Knoten auf BELIEBIGER Ebene zu einem Wert: erst Roh-Schlüssel, dann
     * Name. Bei mehreren Treffern gewinnt der oberste (dann der früheste) —
     * so verweist „2" aus einer SU-Zeile auf die Periode, nicht auf eine
     * gleichnamige Phase.
     */
    findAny(value: string): EntityNode | undefined {
        const v = lower(value);
        if (!v) return undefined;
        const pick = (keys: string[] | undefined): EntityNode | undefined => {
            if (!keys || keys.length === 0) return undefined;
            let best: EntityNode | undefined;
            for (const k of keys) {
                const n = this.nodes.get(k)!;
                if (!best || this.depthOf(n) < this.depthOf(best)) best = n;
            }
            return best;
        };
        return pick(this.allByRaw.get(v)) ?? pick(this.allByName.get(v));
    }

    depthOf(node: EntityNode): number {
        let d = 0;
        let cur = node.parentKey;
        const seen = new Set<string>();
        while (cur !== undefined && !seen.has(cur)) {
            seen.add(cur);
            d++;
            cur = this.nodes.get(cur)?.parentKey;
        }
        return d;
    }

    /** Anlegen (ohne Suche). `rawKey` leer → Name ist der Schlüssel. */
    create(name: string, rawKey: string | undefined, parentKey: string | undefined): EntityNode {
        const key = `e${this.seq}`;
        const node: EntityNode = {
            key, rawKey: (rawKey ?? name).trim(), name: name.trim(), parentKey,
            children: [], members: [], seq: this.seq++,
        };
        this.nodes.set(key, node);
        const p = parentKey ?? '';
        if (parentKey === undefined) this.roots.push(key);
        else this.nodes.get(parentKey)?.children.push(key);
        this.index(this.childByRaw, p, lower(node.rawKey), key);
        this.index(this.childByName, p, lower(node.name), key);
        this.indexAll(this.allByRaw, lower(node.rawKey), key);
        this.indexAll(this.allByName, lower(node.name), key);
        return node;
    }

    /** Kind finden oder anlegen. */
    ensureChild(parentKey: string | undefined, value: string): EntityNode {
        return this.findChild(parentKey, value) ?? this.create(value, undefined, parentKey);
    }

    /**
     * Verweis aus einer SU-Zeile auflösen: `parts` ist der Pfad (z. B.
     * ["Periode C", "Phase C2"] — aus Trennzeichen und/oder Phasen-Spalte).
     * Das erste Glied wird auf allen Ebenen gesucht (Lookup-Tabelle),
     * jedes weitere als Kind des vorigen; Fehlendes wird angelegt.
     */
    resolvePath(parts: string[]): EntityNode | undefined {
        const clean = parts.map(p => p.trim()).filter(p => p.length > 0);
        if (clean.length === 0) return undefined;
        let node = this.findAny(clean[0]) ?? this.create(clean[0], undefined, undefined);
        for (const part of clean.slice(1)) node = this.ensureChild(node.key, part);
        return node;
    }

    addMember(node: EntityNode, suKey: string): void {
        const k = suKey.trim();
        if (k && !node.members.includes(k)) node.members.push(k);
    }

    /** Pfad-Label „A / A2" — Anzeige und Schlüssel für `periodOrder`. */
    labelOf(node: EntityNode): string {
        const names: string[] = [];
        let cur: EntityNode | undefined = node;
        const seen = new Set<string>();
        while (cur && !seen.has(cur.key)) {
            seen.add(cur.key);
            names.unshift(cur.name);
            cur = cur.parentKey ? this.nodes.get(cur.parentKey) : undefined;
        }
        return names.join(' / ');
    }
}

/** Zell-Splitter für Mehrfachwerte. */
export function splitList(value: string, sep: string | undefined): string[] {
    const parts = sep ? value.split(sep) : [value];
    return parts.map(p => p.trim()).filter(p => p.length > 0);
}

interface RawEntityRow {
    rawKey: string;
    name: string;
    parentRaw?: string;
    members: string[];
    description?: string;
    color?: string;
    displayName?: string;
    order?: string;
    linked?: boolean;
    /** Zeilenindex des ersten Auftretens. */
    first: number;
}

/**
 * Entitäten-Tabelle ins Register laden (Struktur b/c aus mappingProfile).
 * Zeilen mit gleichem Schlüssel (case-insensitiv) werden zu EINER Entität
 * vereinigt — so ist eine Zuordnungs-Tabelle (SU je Zeile) dasselbe wie
 * eine Entitäten-Tabelle mit Mitglieder-Liste. Eltern werden über den
 * Schlüssel aufgelöst; unbekannte Eltern und Zyklen werden gemeldet und
 * gekappt (Zeile wird Wurzel).
 */
export function loadEntityTable(
    registry: EntityRegistry,
    table: ImportTable,
    mapping: EntityTableMapping & { orderColumn?: string; linkedColumn?: string },
    kind: EntityKind,
    findings: ImportFinding[],
): void {
    const kindLabel = i18n.t(`importPipeline:kind.${kind}`);
    const kindsLabel = i18n.t(`importPipeline:kindPlural.${kind}`);
    const col = (name: string | undefined): number => (name ? table.headers.indexOf(name) : -1);
    const nameIdx = col(mapping.nameColumn);
    const idIdx = col(mapping.idColumn);
    const parentIdx = col(mapping.parentColumn);
    const membersIdx = col(mapping.membersColumn);
    const descIdx = col(mapping.descriptionColumn);
    const colorIdx = col(mapping.colorColumn);
    const displayIdx = col(mapping.displayNameColumn);
    const orderIdx = col(mapping.orderColumn);
    const linkedIdx = col(mapping.linkedColumn);

    const rows = new Map<string, RawEntityRow>(); // lower(rawKey) → row
    const emptyRows: string[] = [];
    let badColors = 0;
    table.rows.forEach((row, i) => {
        const name = nameIdx >= 0 ? (row[nameIdx] ?? '').trim() : '';
        const rawKey = idIdx >= 0 ? (row[idIdx] ?? '').trim() || name : name;
        if (!rawKey) { emptyRows.push(i18n.t('importPipeline:row', { n: i + 2 })); return; }
        const k = lower(rawKey);
        let rec = rows.get(k);
        if (!rec) {
            rec = { rawKey, name: name || rawKey, members: [], first: i };
            rows.set(k, rec);
        } else if (!rec.name && name) {
            rec.name = name;
        }
        if (parentIdx >= 0 && !rec.parentRaw) {
            const p = (row[parentIdx] ?? '').trim();
            if (p) rec.parentRaw = p;
        }
        if (membersIdx >= 0) {
            for (const m of splitList(row[membersIdx] ?? '', mapping.listSeparator)) {
                if (!rec.members.includes(m)) rec.members.push(m);
            }
        }
        if (descIdx >= 0 && !rec.description) {
            const d = (row[descIdx] ?? '').trim();
            if (d) rec.description = d;
        }
        if (colorIdx >= 0 && !rec.color) {
            const c = (row[colorIdx] ?? '').trim();
            if (c) {
                const { color, replaced } = sanitizeColor(c);
                if (replaced) badColors++; else rec.color = color;
            }
        }
        if (displayIdx >= 0 && !rec.displayName) {
            const d = (row[displayIdx] ?? '').trim();
            if (d) rec.displayName = d;
        }
        if (linkedIdx >= 0 && isTruthyCell(row[linkedIdx] ?? '')) rec.linked = true;
        if (orderIdx >= 0 && rec.order === undefined) {
            const o = (row[orderIdx] ?? '').trim();
            if (o) rec.order = o;
        }
    });
    if (emptyRows.length > 0) {
        findings.push({
            severity: 'warning', code: 'mapping-entity-empty-key', resolution: 'dropped',
            message: i18n.t('importPipeline:entity.emptyKey', { count: emptyRows.length, kind: kindLabel }),
            details: emptyRows,
        });
    }
    if (badColors > 0) {
        findings.push({
            severity: 'warning', code: 'mapping-entity-color', resolution: 'cleared',
            message: i18n.t('importPipeline:entity.badColor', { count: badColors, kind: kindLabel }),
        });
    }

    // Eltern auflösen, Zyklen kappen
    const unknownParents: string[] = [];
    const cyclic: string[] = [];
    const parentOf = new Map<string, string>(); // lower(rawKey) → lower(parentRaw)
    for (const [k, rec] of rows) {
        if (!rec.parentRaw) continue;
        const p = lower(rec.parentRaw);
        if (p === k) { cyclic.push(rec.name); continue; }
        if (!rows.has(p)) { unknownParents.push(rec.name); continue; }
        parentOf.set(k, p);
    }
    for (const k of [...parentOf.keys()]) {
        const seen = new Set<string>([k]);
        let cur = parentOf.get(k);
        while (cur !== undefined) {
            if (seen.has(cur)) { parentOf.delete(k); cyclic.push(rows.get(k)!.name); break; }
            seen.add(cur);
            cur = parentOf.get(cur);
        }
    }
    if (unknownParents.length > 0) {
        findings.push({
            severity: 'warning', code: 'mapping-entity-parent-unknown', resolution: 'cleared',
            message: i18n.t('importPipeline:entity.unknownParent', {
                count: unknownParents.length, kind: kindLabel, kinds: kindsLabel,
                list: shortList(unknownParents, 5),
            }),
        });
    }
    if (cyclic.length > 0) {
        findings.push({
            severity: 'error', code: 'mapping-entity-cycle', resolution: 'cleared',
            message: i18n.t('importPipeline:entity.cycle', { kind: kindLabel, count: cyclic.length }),
        });
    }

    // Anlegen: Eltern vor Kindern (DFS in Zeilen-Reihenfolge)
    const ordered = [...rows.entries()].sort((a, b) => a[1].first - b[1].first);
    const created = new Map<string, EntityNode>(); // lower(rawKey) → node
    const create = (k: string): EntityNode => {
        const done = created.get(k);
        if (done) return done;
        const rec = rows.get(k)!;
        const p = parentOf.get(k);
        const parent = p !== undefined ? create(p) : undefined;
        const existing = parent ? registry.findChild(parent.key, rec.rawKey) : registry.findChild(undefined, rec.rawKey);
        const node = existing ?? registry.create(rec.name, rec.rawKey, parent?.key);
        if (rec.description && !node.description) node.description = rec.description;
        if (rec.color && !node.color) node.color = rec.color;
        if (rec.displayName && !node.displayName) node.displayName = rec.displayName;
        if (rec.order !== undefined && node.order === undefined) node.order = rec.order;
        if (rec.linked) node.linked = true;
        for (const m of rec.members) registry.addMember(node, m);
        created.set(k, node);
        return node;
    };
    for (const [k] of ordered) create(k);
}

/** Gruppen- oder Perioden-Register — bestimmt die Wörter der Meldungen. */
export type EntityKind = 'group' | 'period';

/** Namen in Anführungszeichen der Oberflächensprache, nach `max` mit „ …". */
function shortList(names: readonly string[], max: number): string {
    return names.slice(0, max).map(n => i18n.t('importPipeline:quoted', { name: n })).join(', ') + (names.length > max ? ' …' : '');
}

/** Ja-Zelle („ja", „x", „1", „true", „verknüpft", „✓" …), Groß/klein egal. */
export function isTruthyCell(v: string): boolean {
    return /^(ja|j|x|1|true|wahr|yes|y|verknüpft|verknuepft|linked|✓|✔)$/i.test(v.trim());
}

/** Pfad-Teile eines SU-Zellwerts (Hierarchie-Trennzeichen) + optionales Kind. */
export function referenceParts(value: string, child: string | undefined, separator: string | undefined): string[] {
    const parts = separator ? value.split(separator) : [value];
    const clean = parts.map(p => p.trim()).filter(p => p.length > 0);
    const c = (child ?? '').trim();
    if (c) clean.push(c);
    return clean;
}

/** Ein Glied des Gruppen-Pfads einer SU-Zeile: Wert + Herkunft (Spalte). */
export interface PathPart {
    value: string;
    /** Kennung der Quell-Spalte (bei Pfad-Zellen je Stelle eine eigene). */
    role: string;
}

/**
 * Schachtelung aus SU-Zeilen sichern (2026-10-05): steht ein Wert in MEHR ALS
 * EINER Gruppen-Spalte (z. B. nennt „Objektgruppe" die Kennung eines
 * „Objekts"), ist er EINE Gruppe, die weitere Untergruppen trägt — egal, in
 * welcher Spalte und in welcher Zeilen-Reihenfolge er auftaucht. Solche Werte
 * bekommen genau EINEN Knoten:
 *   • Mutter = der Wert, der in den Zeilen direkt vor ihm steht. Kandidaten,
 *     die selbst Vorfahr eines anderen Kandidaten sind, scheiden aus (in
 *     „Areal · O5 · O7" steht O5 nur deshalb direkt unter dem Areal, weil die
 *     Spalte dazwischen O5 selbst nennt); unter den übrigen entscheidet die
 *     Mehrheit der Zeilen.
 *   • Werte, die nur in EINER Spalte stehen, bleiben wie bisher an ihre Mutter
 *     gebunden (gleicher Name unter zwei Müttern = zwei Gruppen).
 *
 * `chains` = Pfad je Zeile (äußerste … innerste). Rückgabe: Wert (klein) →
 * Knoten, für `resolveNestedPath`.
 */
export function prelinkNestedReferences(
    registry: EntityRegistry,
    chains: readonly PathPart[][],
    kind: EntityKind,
    findings: ImportFinding[],
): Map<string, EntityNode> {
    const nestedNodes = new Map<string, EntityNode>();
    const display = new Map<string, string>();
    const roles = new Map<string, Set<string>>();
    const parentVotes = new Map<string, Map<string, number>>(); // Kind → Mutter → Zeilen
    const prefixOf = new Map<string, string[]>(); // „Kind\nMutter" → Pfad bis zur Mutter
    for (const chain of chains) {
        chain.forEach((part, i) => {
            const k = lower(part.value);
            if (!display.has(k)) display.set(k, part.value.trim());
            let r = roles.get(k);
            if (!r) { r = new Set(); roles.set(k, r); }
            r.add(part.role);
            if (i === 0) return;
            const p = lower(chain[i - 1].value);
            if (p === k) return;
            let votes = parentVotes.get(k);
            if (!votes) { votes = new Map(); parentVotes.set(k, votes); }
            votes.set(p, (votes.get(p) ?? 0) + 1);
            const pk = `${k}\n${p}`;
            if (!prefixOf.has(pk)) prefixOf.set(pk, chain.slice(0, i).map(x => x.value));
        });
    }
    const nested = [...roles.entries()].filter(([, r]) => r.size > 1).map(([k]) => k);
    if (nested.length === 0) return nestedNodes;
    const isNested = new Set(nested);

    /** Alle Werte, die in irgendeiner Zeile (mittelbar) über `k` stehen. */
    const ancestorsOf = (k: string): Set<string> => {
        const seen = new Set<string>();
        const queue = [k];
        while (queue.length > 0 && seen.size < 2000) {
            for (const p of parentVotes.get(queue.pop()!)?.keys() ?? []) {
                if (p !== k && !seen.has(p)) { seen.add(p); queue.push(p); }
            }
        }
        return seen;
    };
    /** Mutter-Kandidaten ohne die, die nur Vorfahr eines anderen Kandidaten sind; häufigste zuerst. */
    const candidates = (k: string): [string, number][] => {
        const all = [...(parentVotes.get(k)?.entries() ?? [])];
        if (all.length < 2) return all;
        const above = new Map(all.map(([p]) => [p, ancestorsOf(p)]));
        const direct = all.filter(([p]) => !all.some(([q]) => q !== p && above.get(q)!.has(p)));
        return (direct.length > 0 ? direct : all).sort((a, b) => b[1] - a[1]);
    };

    const visiting = new Set<string>();
    const cyclic: string[] = [];
    const root = (k: string): EntityNode =>
        registry.findChild(undefined, k) ?? registry.create(display.get(k)!, undefined, undefined);
    const walk = (parts: string[]): EntityNode | undefined => {
        let node: EntityNode | undefined;
        for (const part of parts) {
            const k = lower(part);
            node = isNested.has(k) ? resolve(k) : node ? registry.ensureChild(node.key, part) : root(k);
        }
        return node;
    };
    function resolve(k: string): EntityNode {
        const known = nestedNodes.get(k);
        if (known) return known;
        // Die Gruppen-Tabelle kennt den Wert schon → sie bestimmt, wo er hängt.
        let node = registry.findAny(k);
        if (!node) {
            const best = candidates(k)[0];
            if (!best || visiting.has(k)) {
                if (visiting.has(k)) cyclic.push(display.get(k)!);
                node = root(k);
            } else {
                visiting.add(k);
                const parent = walk(prefixOf.get(`${k}\n${best[0]}`) ?? [display.get(best[0])!]);
                visiting.delete(k);
                // Ein Kreis hat den Wert unterwegs schon als oberste Gruppe angelegt.
                node = nestedNodes.get(k)
                    ?? (parent ? registry.create(display.get(k)!, undefined, parent.key) : root(k));
            }
        }
        nestedNodes.set(k, node);
        return node;
    }
    for (const k of nested) resolve(k);

    const names = nested.map(k => display.get(k)!);
    const kindLabel = i18n.t(`importPipeline:kind.${kind}`);
    const kindsLabel = i18n.t(`importPipeline:kindPlural.${kind}`);
    findings.push({
        severity: 'info', code: 'mapping-nested-reference', resolution: 'kept',
        message: i18n.t('importPipeline:entity.nestedReference', {
            count: nested.length, kind: kindLabel, kinds: kindsLabel, list: shortList(names, 8),
        }),
    });
    const ambiguous = nested.filter(k => candidates(k).length > 1).map(k =>
        `${i18n.t('importPipeline:quoted', { name: display.get(k) })} (${candidates(k).map(([p, n]) => `${display.get(p)} ${n}×`).join(', ')})`);
    if (ambiguous.length > 0) {
        findings.push({
            severity: 'warning', code: 'mapping-nested-ambiguous', resolution: 'kept',
            message: i18n.t('importPipeline:entity.nestedAmbiguous', {
                count: ambiguous.length, kind: kindLabel, kinds: kindsLabel,
                list: `${ambiguous.slice(0, 5).join('; ')}${ambiguous.length > 5 ? ' …' : ''}`,
            }),
        });
    }
    if (cyclic.length > 0) {
        findings.push({
            severity: 'error', code: 'mapping-nested-cycle', resolution: 'cleared',
            message: i18n.t('importPipeline:entity.nestedCycle', { kinds: kindsLabel, list: shortList(cyclic, 5) }),
        });
    }
    return nestedNodes;
}

/**
 * Pfad einer SU-Zeile auflösen wie `resolvePath`, aber Werte aus
 * `prelinkNestedReferences` springen auf ihren EINEN Knoten.
 */
export function resolveNestedPath(
    registry: EntityRegistry,
    parts: string[],
    nested: ReadonlyMap<string, EntityNode>,
): EntityNode | undefined {
    let node: EntityNode | undefined;
    for (const part of parts) {
        const fixed = nested.get(lower(part));
        node = fixed ?? (node
            ? registry.ensureChild(node.key, part)
            : registry.findAny(part) ?? registry.create(part, undefined, undefined));
    }
    return node;
}

/**
 * Anzeigenamen der Gruppen (≤ GROUP_NAME_MAX_LEN) je Registry-Knoten
 * (2026-10-06): eine Spalte „Anzeigename" der Gruppen-Tabelle gewinnt; sonst
 * die Regel — 'start' = Anfang des Namens (wie bisher), 'end' = Ende,
 * 'strip-common' = gemeinsamen Anfang der Geschwister (gleiche Mutter)
 * weglassen, dann Anfang; 'after-first'/'after-last' (2026-10-21) = alles bis
 * einschließlich des ersten/letzten `separator` weglassen, dann Anfang — ein
 * Name ohne Trennzeichen (oder nur mit Trennzeichen am Ende) bleibt, wie er
 * ist. Der volle Name bleibt in `Group.fullName`.
 */
export function groupDisplayNames(registry: EntityRegistry, rule: GroupDisplayRule, separator = '_'): Map<string, string> {
    const cut = (name: string): string => {
        if ((rule !== 'after-first' && rule !== 'after-last') || separator.length === 0) return name;
        const i = rule === 'after-first' ? name.indexOf(separator) : name.lastIndexOf(separator);
        if (i < 0) return name;
        const rest = name.slice(i + separator.length).trim();
        return rest.length > 0 ? rest : name;
    };
    const out = new Map<string, string>();
    const isWordChar = (ch: string | undefined): boolean => ch !== undefined && /[\p{L}\p{N}]/u.test(ch);
    const siblingSets = [registry.roots, ...[...registry.nodes.values()].map(n => n.children)];
    for (const keys of siblingSets) {
        const nodes = keys.map(k => registry.nodes.get(k)!);
        let prefix = 0;
        if (rule === 'strip-common' && nodes.length >= 2) {
            const names = nodes.map(n => n.name.trim());
            const first = names[0];
            while (prefix < first.length && names.every(n => n[prefix]?.toLowerCase() === first[prefix].toLowerCase())) prefix++;
            // Nicht mitten im Wort schneiden — in KEINEM der Namen.
            while (prefix > 0 && names.some(n => isWordChar(n[prefix - 1]) && isWordChar(n[prefix]))) prefix--;
            if (names.some(n => n.slice(prefix).trim().length === 0)) prefix = 0;
        }
        for (const n of nodes) {
            const explicit = n.displayName?.trim();
            let d: string;
            if (explicit) d = explicit;
            else {
                const base = cut(n.name.trim().slice(prefix).trim());
                d = rule === 'end' ? base.slice(-GROUP_NAME_MAX_LEN) : base.slice(0, GROUP_NAME_MAX_LEN);
            }
            out.set(n.key, clampGroupName(d) || clampGroupName(n.name));
        }
    }
    return out;
}

/**
 * Gruppen-Spalten von der äußersten zur innersten ordnen. Maßgeblich ist
 * die Abhängigkeit in den Daten: A ist Mutter von B, wenn jeder B-Wert zu
 * genau einem A-Wert gehört (Verstöße zählen gegen diese Lesart). Bei
 * Gleichstand: innere Spalten sind öfter leer (SU nur mit Gruppe, ohne
 * Objekt), dann die Spalte mit den wenigsten verschiedenen Werten nach
 * außen, zuletzt die gegebene Reihenfolge.
 */
export function orderGroupColumns(table: ImportTable | undefined, columns: string[]): string[] {
    if (!table || columns.length < 2) return columns;
    const idxOf = new Map(columns.map(c => [c, table.headers.indexOf(c)]));
    const cell = (row: string[], c: string): string => {
        const i = idxOf.get(c) ?? -1;
        return i >= 0 ? lower(row[i] ?? '') : '';
    };
    /** Zahl der b-Werte mit mehr als einem a-Wert (a als Mutter von b gelesen). */
    const violations = (a: string, b: string): number => {
        const parents = new Map<string, Set<string>>();
        for (const row of table.rows) {
            const vb = cell(row, b), va = cell(row, a);
            if (!vb || !va) continue;
            let s = parents.get(vb);
            if (!s) { s = new Set(); parents.set(vb, s); }
            s.add(va);
        }
        let n = 0;
        for (const s of parents.values()) if (s.size > 1) n++;
        return n;
    };
    const stats = columns.map((name, i) => {
        let empty = 0;
        const seen = new Set<string>();
        for (const row of table.rows) {
            const v = cell(row, name);
            if (v) seen.add(v); else empty++;
        }
        const asParent = columns.filter(o => o !== name).reduce((acc, o) => acc + violations(name, o), 0);
        return { name, i, asParent, empty, distinct: seen.size };
    });
    return stats
        .sort((a, b) => a.asParent - b.asParent || a.empty - b.empty || a.distinct - b.distinct || a.i - b.i)
        .map(x => x.name);
}

export interface OrderedEntity {
    node: EntityNode;
    depth: number;
    label: string;
}

/** Stimmen „a ist jünger als b" zwischen GESCHWISTERN des Baums: a → b → Anzahl. */
export type SiblingVotes = Map<string, Map<string, number>>;

/**
 * Chronologie der Perioden/Phasen aus den Relationen ableiten: liegt eine
 * datierte SU über einer anders datierten (direkt oder über einen Pfad aus
 * lauter UNDATIERTEN SUs), ist ihr Knoten jünger. Gezählt wird auf der
 * Ebene, auf der sich die beiden Datierungen trennen (Geschwister mit
 * derselben Mutter); „Periode" gegen „eigene Phase" sagt nichts aus.
 * Die Rohdaten sind noch ungeprüft: Zyklen brechen nichts ab, sie liefern
 * Stimmen in beide Richtungen — die wertet `countSiblingVotes` aus.
 */
export function periodVotesFromEdges(
    registry: EntityRegistry,
    edges: readonly { from: string; to: string }[],
    periodKeyOf: ReadonlyMap<string, string>,
): SiblingVotes {
    const votes: SiblingVotes = new Map();
    const children = new Map<string, string[]>();
    const ids = new Set<string>();
    for (const e of edges) {
        const list = children.get(e.from);
        if (list) list.push(e.to); else children.set(e.from, [e.to]);
        ids.add(e.from);
        ids.add(e.to);
    }
    // Nachordnung einer Tiefensuche (ohne Rekursion): Kinder vor Eltern. Eine
    // Kante, die einen Zyklus schließt, trifft auf ein noch offenes Kind —
    // dessen Menge fehlt dann einfach; der Rest des Graphen zählt weiter.
    const post: string[] = [];
    const state = new Map<string, number>(); // 1 = offen, 2 = fertig
    for (const start of ids) {
        if (state.has(start)) continue;
        const stack: { id: string; next: number }[] = [{ id: start, next: 0 }];
        state.set(start, 1);
        while (stack.length > 0) {
            const top = stack[stack.length - 1];
            const kids = children.get(top.id);
            if (kids && top.next < kids.length) {
                const c = kids[top.next++];
                if (!state.has(c)) { state.set(c, 1); stack.push({ id: c, next: 0 }); }
            } else {
                state.set(top.id, 2);
                post.push(top.id);
                stack.pop();
            }
        }
    }

    const pathCache = new Map<string, string[]>();
    const pathOf = (key: string): string[] => {
        let path = pathCache.get(key);
        if (!path) {
            path = [];
            const seen = new Set<string>();
            let cur: string | undefined = key;
            while (cur !== undefined && !seen.has(cur)) {
                seen.add(cur);
                path.unshift(cur);
                cur = registry.nodes.get(cur)?.parentKey;
            }
            pathCache.set(key, path);
        }
        return path;
    };
    const vote = (younger: string, older: string): void => {
        if (younger === older) return;
        const a = pathOf(younger), b = pathOf(older);
        let i = 0;
        while (i < a.length && i < b.length && a[i] === b[i]) i++;
        if (i >= a.length || i >= b.length) return; // Vorfahr/Nachfahr
        let inner = votes.get(a[i]);
        if (!inner) { inner = new Map(); votes.set(a[i], inner); }
        inner.set(b[i], (inner.get(b[i]) ?? 0) + 1);
    };

    // Rückwärts: je SU die nächsten datierten Knoten UNTER ihr.
    const below = new Map<string, Set<string>>();
    for (const u of post) {
        const set = new Set<string>();
        for (const c of children.get(u) ?? []) {
            const pk = periodKeyOf.get(c);
            if (pk !== undefined) set.add(pk);
            else for (const k of below.get(c) ?? []) set.add(k);
        }
        if (set.size === 0) continue;
        const own = periodKeyOf.get(u);
        if (own === undefined) below.set(u, set);
        else for (const k of set) vote(own, k);
    }
    return votes;
}

/** Geschwister-Paar, bei dem Stimmen GEGEN die gewählte Folge stehen. */
export interface VoteConflict {
    /** In der Folge jünger / älter eingeordnet. */
    younger: string;
    older: string;
    /** Stimmen für die gewählte Richtung / dagegen. */
    pro: number;
    contra: number;
}

/**
 * Gegenprobe der FERTIGEN Folge (`position` = Index je Knoten, kleiner =
 * jünger) gegen alle Stimmen: jede Stimme, die ihr widerspricht, ist ein
 * Fehler im Datensatz (falsche Relation oder falsche Datierung). Erfasst
 * auch Kreise über drei und mehr Perioden, bei denen kein einzelnes Paar
 * Stimmen in beide Richtungen hat.
 */
export function checkSiblingVotes(
    votes: SiblingVotes,
    position: ReadonlyMap<string, number>,
): { total: number; conflicts: VoteConflict[] } {
    let total = 0;
    const conflicts: VoteConflict[] = [];
    for (const [a, inner] of votes) {
        for (const [b, n] of inner) {
            total += n;
            const pa = position.get(a), pb = position.get(b);
            if (pa === undefined || pb === undefined || pa < pb) continue;
            conflicts.push({ younger: b, older: a, pro: votes.get(b)?.get(a) ?? 0, contra: n });
        }
    }
    return { total, conflicts };
}

/** Ab dieser Geschwisterzahl bleibt es bei der Ausgangs-Reihenfolge (Aufwand kubisch). */
const VOTE_SORT_MAX = 200;

/**
 * Geschwister nach Stimmen ordnen (jüngste zuerst): immer der Erste der
 * Ausgangs-Reihenfolge, über dem mehrheitlich keiner der Übrigen liegt;
 * bei Widersprüchen (Kreis) der mit dem größten Stimmen-Überschuss.
 */
function sortByVotes(base: EntityNode[], votes: SiblingVotes): EntityNode[] {
    if (base.length < 2 || base.length > VOTE_SORT_MAX) return base;
    const net = (a: EntityNode, b: EntityNode): number =>
        (votes.get(a.key)?.get(b.key) ?? 0) - (votes.get(b.key)?.get(a.key) ?? 0);
    const rest = [...base];
    const out: EntityNode[] = [];
    while (rest.length > 0) {
        let pick = rest.findIndex(n => rest.every(m => net(m, n) <= 0));
        if (pick < 0) {
            let best = -Infinity;
            rest.forEach((n, i) => {
                const score = rest.reduce((acc, m) => acc + net(n, m), 0);
                if (score > best) { best = score; pick = i; }
            });
        }
        out.push(rest.splice(pick, 1)[0]);
    }
    return out;
}

/**
 * Preorder-Liste des Baums. Geschwister-Ordnung: erst `order` (Labels aus
 * dem Profil, jüngste zuerst), dann die Sortier-Spalte (numerisch, sonst
 * Text; `oldest-first` dreht um), dann Anlege-Reihenfolge. OHNE `order`
 * ordnen `votes` (aus den Relationen) darüber — Sortier-Spalte und
 * Anlege-Reihenfolge entscheiden dann nur, wo die Relationen nichts sagen.
 */
export function orderedPreorder(
    registry: EntityRegistry,
    order?: string[],
    direction: 'youngest-first' | 'oldest-first' = 'youngest-first',
    votes?: SiblingVotes,
): OrderedEntity[] {
    const rank = new Map<string, number>();
    (order ?? []).forEach((label, i) => { if (!rank.has(label)) rank.set(label, i); });
    const cmpOrderValue = (a: EntityNode, b: EntityNode): number => {
        if (a.order === undefined && b.order === undefined) return 0;
        if (a.order === undefined) return 1;
        if (b.order === undefined) return -1;
        const na = Number(a.order), nb = Number(b.order);
        const both = a.order.trim() !== '' && b.order.trim() !== '' && !Number.isNaN(na) && !Number.isNaN(nb);
        const r = both ? na - nb : a.order.localeCompare(b.order, undefined, { numeric: true });
        return direction === 'oldest-first' ? -r : r;
    };
    const sortSiblings = (keys: string[]): EntityNode[] => {
        const base = keys.map(k => registry.nodes.get(k)!).sort((a, b) => {
            const ra = rank.get(registry.labelOf(a)), rb = rank.get(registry.labelOf(b));
            if (ra !== undefined || rb !== undefined) {
                if (ra === undefined) return 1;
                if (rb === undefined) return -1;
                return ra - rb;
            }
            return cmpOrderValue(a, b) || a.seq - b.seq;
        });
        return votes && votes.size > 0 && rank.size === 0 ? sortByVotes(base, votes) : base;
    };
    const out: OrderedEntity[] = [];
    const walk = (keys: string[], depth: number) => {
        for (const node of sortSiblings(keys)) {
            out.push({ node, depth, label: registry.labelOf(node) });
            walk(node.children, depth + 1);
        }
    };
    walk(registry.roots, 0);
    return out;
}

/** Spalten-Indizes des Datierungs-Pfads einer SU-Zeile (−1 = nicht zugeordnet). */
export interface PeriodPathColumns {
    period: number;
    phase: number;
    subphases: number[];
}

export function periodPathColumns(profile: MappingProfile, table: ImportTable): PeriodPathColumns {
    const idx = (name: string | undefined): number => (name ? table.headers.indexOf(name) : -1);
    return {
        period: idx(profile.su.periodColumn),
        phase: idx(profile.su.phaseColumn),
        subphases: (profile.su.subphaseColumns ?? []).map(idx).filter(i => i >= 0),
    };
}

/**
 * Datierungs-Pfad der Zeile: Periode (mit Trennzeichen auch selbst ein Pfad)
 * › Phase › Subphase(n). Leere Zellen fallen weg — eine Subphase ohne Phase
 * hängt dann direkt an der Periode. Executor und Wizard lesen BEIDE hierüber.
 */
export function periodPathOfRow(row: string[], cols: PeriodPathColumns, separator: string | undefined): string[] {
    const cell = (i: number): string => (i >= 0 ? (row[i] ?? '').trim() : '');
    const parts = referenceParts(cell(cols.period), undefined, separator);
    for (const i of [cols.phase, ...cols.subphases]) {
        const v = cell(i);
        if (v) parts.push(v);
    }
    return parts;
}

/**
 * Perioden-Baum aus SU-Tabelle + Perioden-Tabelle wie ihn der Executor
 * anlegt — für die Chronologie-Vorschau im Wizard (ohne SUs zu erzeugen).
 */
export function collectPeriodRegistry(
    profile: MappingProfile,
    suTable: ImportTable | undefined,
    periodTable: ImportTable | undefined,
): EntityRegistry {
    const reg = new EntityRegistry();
    if (profile.periods && periodTable) loadEntityTable(reg, periodTable, profile.periods, 'period', []);
    if (suTable && profile.su.source === 'table' && profile.su.periodColumn) {
        const cols = periodPathColumns(profile, suTable);
        const seen = new Set<string>();
        for (const row of suTable.rows) {
            const parts = periodPathOfRow(row, cols, profile.su.hierarchySeparator);
            if (parts.length === 0) continue;
            const sig = parts.join('\n');
            if (seen.has(sig)) continue;
            seen.add(sig);
            if (seen.size > 2000) break;
            reg.resolvePath(parts);
        }
    }
    return reg;
}

// ─── Farben der Datierung, Gruppenphasen (2026-10-05) ────────────────────────

/**
 * Farbzelle lesen: Hex (auch ohne „#"), rgb()/hsl(), Farbwort — oder drei
 * Zahlen 0–255 mit beliebigem Trenner („255,128,0", „255 128 0",
 * „255/128/0"), wie Grabungsdatenbanken RGB-Codes ablegen. Ungültig →
 * undefined.
 */
export function parseColorCell(value: string | undefined): string | undefined {
    const t = (value ?? '').trim();
    if (!t) return undefined;
    const m = /^\(?\s*(\d{1,3})[\s,;/|]+(\d{1,3})[\s,;/|]+(\d{1,3})\s*\)?$/.exec(t);
    if (m) {
        const nums = [Number(m[1]), Number(m[2]), Number(m[3])];
        if (nums.some(n => n > 255)) return undefined;
        return `#${nums.map(n => n.toString(16).padStart(2, '0')).join('')}`;
    }
    if (/^[0-9a-f]{6}$/i.test(t)) return `#${t.toLowerCase()}`;
    const r = sanitizeColor(t);
    return r.replaced ? undefined : r.color;
}

/** Gruppe, zu der eine Gruppenphase der SU-Zeile gehört ('top' = oberste Mutter). */
export function groupPhaseTarget(registry: EntityRegistry, node: EntityNode, level: 'top' | 'direct' | undefined): EntityNode {
    if (level === 'direct') return node;
    let cur = node;
    const seen = new Set<string>();
    while (cur.parentKey !== undefined && !seen.has(cur.key)) {
        seen.add(cur.key);
        const parent = registry.nodes.get(cur.parentKey);
        if (!parent) break;
        cur = parent;
    }
    return cur;
}

/** Namen nach ihrem Rang in `order` sortieren; Unbekannte dahinter, in ihrer Reihenfolge. */
export function sortByRank(names: string[], order: string[] | undefined): string[] {
    const rank = new Map<string, number>();
    (order ?? []).forEach((n, i) => { const k = lower(n); if (!rank.has(k)) rank.set(k, i); });
    return names
        .map((name, i) => ({ name, i, r: rank.get(lower(name)) }))
        .sort((a, b) => (a.r ?? Infinity) - (b.r ?? Infinity) || a.i - b.i)
        .map(x => x.name);
}

/**
 * Namen der Gruppenphasen, wie der Executor sie anlegt (nur Zeilen MIT
 * Gruppe), in der Folge des Profils — für die Sortier-Liste im Wizard.
 */
export function collectGroupPhaseNames(profile: MappingProfile, suTable: ImportTable | undefined): string[] {
    const s = profile.su;
    if (!suTable || s.source !== 'table' || !s.groupPhaseColumn) return [];
    const pIdx = suTable.headers.indexOf(s.groupPhaseColumn);
    const gIdxs = groupColumnsOf(s).map(c => suTable.headers.indexOf(c)).filter(i => i >= 0);
    if (pIdx < 0) return [];
    const names: string[] = [];
    const seen = new Set<string>();
    for (const row of suTable.rows) {
        const name = (row[pIdx] ?? '').trim();
        if (!name || seen.has(lower(name))) continue;
        const hasGroup = gIdxs.some(i => (row[i] ?? '').trim());
        if (!hasGroup) continue;
        seen.add(lower(name));
        names.push(name);
        if (names.length >= 500) break;
    }
    return sortByRank(names, profile.groupPhaseOrder);
}

// ─── SU-Typen ────────────────────────────────────────────────────────────────

export interface ImportedSuSubtype {
    name: string;
    shape?: SuTypeShape;
    color?: string;
}

/** Typ-Definition, wie der Import sie anlegen würde (Typen sind app-weit, nicht im Snapshot). */
export interface ImportedSuType {
    name: string;
    shape?: SuTypeShape;
    color?: string;
    subtypes: ImportedSuSubtype[];
}

/** Zeichenform aus einem Zellwert: Schlüssel (RECT) oder deutsches Label (Rechteck), case-insensitiv. */
export function parseShape(value: string | undefined): SuTypeShape | undefined {
    const v = (value ?? '').trim().toLowerCase();
    if (!v) return undefined;
    const hit = SU_TYPE_SHAPE_OPTIONS.find(o => o.value.toLowerCase() === v
        || shapeLabelsAllLanguages(o.value).some(l => l.toLowerCase() === v));
    return hit?.value;
}

export class SuTypeRegistry {
    readonly types = new Map<string, ImportedSuType>(); // lower(name) → Typ

    ensureType(name: string): ImportedSuType | undefined {
        const n = name.trim();
        if (!n) return undefined;
        const k = lower(n);
        let t = this.types.get(k);
        if (!t) { t = { name: n, subtypes: [] }; this.types.set(k, t); }
        return t;
    }

    ensureSubtype(type: ImportedSuType, name: string): ImportedSuSubtype | undefined {
        const n = name.trim();
        if (!n) return undefined;
        const k = lower(n);
        let s = type.subtypes.find(x => lower(x.name) === k);
        if (!s) { s = { name: n }; type.subtypes.push(s); }
        return s;
    }

    /** Kanonische Schreibweise eines Typ-Namens (Anlege-Schreibweise gewinnt). */
    canonicalType(name: string): string {
        return this.types.get(lower(name))?.name ?? name.trim();
    }

    canonicalSubtype(typeName: string, subtypeName: string): string {
        const t = this.types.get(lower(typeName));
        return t?.subtypes.find(s => lower(s.name) === lower(subtypeName))?.name ?? subtypeName.trim();
    }

    list(): ImportedSuType[] { return [...this.types.values()]; }
}

/**
 * Typen-Tabelle laden: eine Zeile je Typ oder Subtyp (`parentColumn` =
 * Typ, zu dem der Subtyp gehört). Form/Farbe optional.
 */
export function loadSuTypeTable(
    registry: SuTypeRegistry,
    table: ImportTable,
    mapping: SuTypeTableMapping,
    findings: ImportFinding[],
): void {
    const col = (name: string | undefined): number => (name ? table.headers.indexOf(name) : -1);
    const nameIdx = col(mapping.nameColumn);
    const parentIdx = col(mapping.parentColumn);
    const shapeIdx = col(mapping.shapeColumn);
    const colorIdx = col(mapping.colorColumn);
    let badShapes = 0;
    let badColors = 0;
    let empty = 0;
    for (const row of table.rows) {
        const name = nameIdx >= 0 ? (row[nameIdx] ?? '').trim() : '';
        if (!name) { empty++; continue; }
        const parent = parentIdx >= 0 ? (row[parentIdx] ?? '').trim() : '';
        const shapeRaw = shapeIdx >= 0 ? (row[shapeIdx] ?? '').trim() : '';
        const shape = parseShape(shapeRaw);
        if (shapeRaw && !shape) badShapes++;
        let color: string | undefined;
        const colorRaw = colorIdx >= 0 ? (row[colorIdx] ?? '').trim() : '';
        if (colorRaw) {
            const r = sanitizeColor(colorRaw);
            if (r.replaced) badColors++; else color = r.color;
        }
        if (parent) {
            const t = registry.ensureType(parent)!;
            const s = registry.ensureSubtype(t, name)!;
            if (shape && !s.shape) s.shape = shape;
            if (color && !s.color) s.color = color;
        } else {
            const t = registry.ensureType(name)!;
            if (shape && !t.shape) t.shape = shape;
            if (color && !t.color) t.color = color;
        }
    }
    if (empty > 0) {
        findings.push({
            severity: 'warning', code: 'mapping-type-empty', resolution: 'dropped',
            message: i18n.t('importPipeline:types.empty', { count: empty }),
        });
    }
    if (badShapes > 0) {
        findings.push({
            severity: 'warning', code: 'mapping-type-shape', resolution: 'cleared',
            message: i18n.t('importPipeline:types.badShape', {
                count: badShapes, allowed: SU_TYPE_SHAPE_OPTIONS.map(o => o.value).join(', '),
            }),
        });
    }
    if (badColors > 0) {
        findings.push({
            severity: 'warning', code: 'mapping-type-color', resolution: 'cleared',
            message: i18n.t('importPipeline:types.badColor', { count: badColors }),
        });
    }
}
