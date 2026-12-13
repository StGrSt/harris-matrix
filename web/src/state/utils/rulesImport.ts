import { i18n } from '../../i18n';
import type { AttributeDef, ID, ProjectSnapshot, SU, SuAttributeValues, SuTypeDef } from '../types/domain';
import type { CycleAnalysis, FindingAnalysis } from './importAnalysis';
import { sanitizeImportLog } from './importLog';
import type { ImportFinding, SnapshotValidationResult } from './importValidation';
import { sapConflictsFromWire, type SapWire } from './rulesClasses';
import { callRulesOp, RULES_NONE, RULES_OP, rulesActive } from './rulesEngine';
import type { RulesNone } from './rulesPeriods';

/**
 * REGELMODUL, STUFE 4 (2026-12-10): Import-Validierung — Brücke zu
 * `rules/src/import_validation.rs`.
 *
 * EINE Operation: hin geht der rohe Snapshot als JSON-Text, zurück kommen die
 * Befunde und der bereinigte Snapshot. Das Ergebnis des Moduls ist
 * sprachunabhängig — Texte kommen als TEXTBAUM (Schlüssel + Parameter) und
 * werden hier mit `i18n.t` gebaut, mit denselben Schlüsseln und Parametern wie
 * in der Vorlage (`validateProjectSnapshotTs`). Wo ein Text von der Sortierung
 * nach Namen abhängt (`localeCompare`), liefert das Modul die Namen bzw. die
 * Fakten unsortiert und sortiert wird hier.
 *
 * TypeScript bleiben `attributeStage`, `cleanSnapshotSuTypes` und
 * `sanitizeImportLog` (Logik, die nur die Oberfläche braucht): ihre Ergebnisse
 * kommen an dieselbe Stelle wie in der Vorlage.
 *
 * VERTRAG DER EINGABE: der Snapshot ist JSON-rein — null, Wahrheitswert,
 * endliche Zahl, Zeichenkette ohne einzelne Surrogat-Hälfte, Array ohne Loch,
 * schlichtes Objekt (Prototyp `Object.prototype` oder keiner) mit eigenen,
 * aufzählbaren Daten-Eigenschaften; keine Eigenschaft mit dem Wert
 * `undefined`, kein `toJSON`. Nur dann sieht das Modul (über `JSON.stringify`)
 * genau, was die Vorlage sieht. Alles andere rechnet die TypeScript-Fassung.
 */

const NONE: RulesNone = RULES_NONE;
const STAGE = 3;
/** Tiefer verschachtelte Eingaben gehen an die TypeScript-Fassung (das Modul liest bis 128). */
const MAX_DEPTH = 100;

/** Was von der Vorlage TypeScript bleibt — von `importValidation.ts` übergeben (kein Import im Kreis). */
export interface ImportTail {
    attributeStage(rawDefs: unknown, rawValues: unknown, sus: SU[], findings: ImportFinding[]): { defs: AttributeDef[]; values: SuAttributeValues };
    cleanSnapshotSuTypes(raw: unknown): SuTypeDef[];
}

// ─── Vertrag ────────────────────────────────────────────────────────────────

const SURROGATE = /[\ud800-\udfff]/;

/** Keine einzelne Surrogat-Hälfte (die trüge der JSON-Text nur als Escape, das Modul lehnte ab). */
function wellFormed(s: string): boolean {
    if (!SURROGATE.test(s)) return true;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c >= 0xd800 && c <= 0xdbff) {
            const next = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
            if (next < 0xdc00 || next > 0xdfff) return false;
            i++;
        } else if (c >= 0xdc00 && c <= 0xdfff) {
            return false;
        }
    }
    return true;
}

function jsonClean(v: unknown, depth: number): boolean {
    switch (typeof v) {
        case 'string': return wellFormed(v);
        case 'boolean': return true;
        case 'number': return Number.isFinite(v);
        case 'object': break;
        default: return false;
    }
    if (v === null) return true;
    if (depth >= MAX_DEPTH) return false;
    if (Array.isArray(v)) {
        if (Object.getPrototypeOf(v) !== Array.prototype) return false;
        for (let i = 0; i < v.length; i++) {
            const x: unknown = v[i];
            // Ein Loch liest sich als undefined.
            if (x === undefined || !jsonClean(x, depth + 1)) return false;
        }
        return true;
    }
    const proto: unknown = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return false;
    const names = Object.getOwnPropertyNames(v);
    for (let i = 0; i < names.length; i++) {
        const d = Object.getOwnPropertyDescriptor(v, names[i]);
        if (!d || !d.enumerable || d.get !== undefined || d.set !== undefined) return false;
        const x: unknown = d.value;
        if (x === undefined || !wellFormed(names[i]) || !jsonClean(x, depth + 1)) return false;
    }
    return true;
}

/** Ein geerbtes `toJSON` ließe `JSON.stringify` etwas anderes schreiben, als die Vorlage liest. */
function inheritedToJson(): boolean {
    return (Object.prototype as { toJSON?: unknown }).toJSON !== undefined
        || (Array.prototype as { toJSON?: unknown }).toJSON !== undefined;
}

// ─── Übertragungsform ───────────────────────────────────────────────────────

type Tx =
    | string
    | number
    | { k: string; p?: Record<string, Tx> }
    | { c: Tx[] }
    | { j: Tx[]; s: string }
    | { nl: Tx[]; n: number }
    | { so: string[]; s: string }
    | { sm: [number, number] };

interface CycleWire {
    /** Knoten: Id, Name, Name der Periode. */
    n: [string, string, string | null][];
    /** Relationen im Zyklus, flach. */
    e: string[];
    t: boolean;
    /** Kandidaten mit Punktzahl > 0, in der Reihenfolge der Relationen. */
    s: { f: string; t: string; fn: string; tn: string; sc: number; cd: boolean; fp: string | null; tp: string | null; rv: boolean; ba: boolean; rp: boolean }[];
}

interface ConflictSideWire { names: string[]; period?: string | null }

type AnalysisWire =
    | { kind: 'period-conflict'; items: { suId: ID; name: string; period: string; conflicts: { id: ID; name: string; period: string; relation: 'über' | 'unter'; direct: boolean }[]; suggestion: Tx | string }[] }
    | { kind: 'contemporary-conflict'; items: { a: ConflictSideWire; b: ConflictSideWire; pair: { a: string; b: string }; blocked?: string[] }[] };

interface FindingWire {
    severity: ImportFinding['severity'];
    code: string;
    resolution?: ImportFinding['resolution'];
    /** `resolution` steht in der Vorlage nach `message`. */
    o?: 1;
    message: Tx;
    details?: Tx[];
    analysis?: AnalysisWire;
    cy?: CycleWire;
}

interface CleanedWire {
    id: string;
    name: string;
    sus: SU[];
    edges: ProjectSnapshot['edges'];
    groups: ProjectSnapshot['groups'];
    periods: ProjectSnapshot['periods'];
    sameAs: ProjectSnapshot['sameAs'];
    contemporary: ProjectSnapshot['contemporary'];
    groupPhases?: ProjectSnapshot['groupPhases'];
    groupPhaseContemporary?: ProjectSnapshot['groupPhaseContemporary'];
    periodsInGraph?: false;
    contemporaryInGraph?: false;
}

interface ResultWire {
    findings: FindingWire[];
    cleaned: CleanedWire | null;
    /** Perioden-Konflikte über Zeit-Klassen: Fakten wie bei `findSameAsPeriodConflicts`. */
    sap: SapWire[];
    /** Es gibt Gruppen mit `subgroupIds: null` = Schlüssel vorhanden, Wert `undefined`. */
    gu?: true;
}

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

type Params = Record<string, string | number>;
type LooseT = (this: typeof i18n, key: string, params?: Params) => string;

/**
 * `i18n.t` für Schlüssel, die das Modul liefert. Sie stehen dort wörtlich wie
 * in der Vorlage, lassen sich hier aber nicht gegen die Schlüssel-Typen prüfen.
 */
function translate(key: string, params?: Params): string {
    const t = i18n.t as unknown as LooseT;
    return params === undefined ? t.call(i18n, key) : t.call(i18n, key, params);
}

/** `analyzeCycle` ab den Fakten: Kandidaten sortieren, die besten fünf, Gründe als Text. */
function cycleAnalysis(cy: CycleWire): CycleAnalysis {
    const best = [...cy.s].sort((a, b) => b.sc - a.sc || byName(a.fn, b.fn)).slice(0, 5);
    const edges: { from: ID; to: ID }[] = [];
    for (let i = 0; i < cy.e.length; i += 2) edges.push({ from: cy.e[i], to: cy.e[i + 1] });
    return {
        kind: 'cycle',
        nodes: cy.n.map(([id, name, period]) => ({ id, name, period: period ?? undefined })),
        edges,
        truncated: cy.t,
        suggestions: best.map(g => {
            const reasons: string[] = [];
            if (g.cd) {
                reasons.push(i18n.t('validation:analysis.contradictsDating', {
                    from: g.fn, fromPeriod: g.fp ?? '', to: g.tn, toPeriod: g.tp ?? '',
                }));
            }
            if (g.rv) reasons.push(i18n.t('validation:analysis.reverseAlsoPresent'));
            if (g.ba) reasons.push(i18n.t('validation:analysis.breaksAlone'));
            if (g.rp) reasons.push(i18n.t('validation:analysis.reversible'));
            return { from: g.f, to: g.t, fromName: g.fn, toName: g.tn, score: g.sc, reasons, breaksAlone: g.ba, reversible: g.rp };
        }),
    };
}

// ─── Aufruf ─────────────────────────────────────────────────────────────────

/** `validateProjectSnapshot` im Modul; `RULES_NONE` = die TypeScript-Fassung rechnet. */
export function nativeValidateProjectSnapshot(raw: unknown, tail: ImportTail): SnapshotValidationResult | RulesNone {
    if (!rulesActive(STAGE)) return NONE;
    if (inheritedToJson() || !jsonClean(raw, 0)) return NONE;
    const out = callRulesOp(RULES_OP.validateProjectSnapshot, raw);
    if (out === NONE) return NONE;
    const w = out as ResultWire;
    const cleanedWire = w.cleaned;

    // Meldungen der Perioden-Konflikte: derselbe Text-Bau wie bei `findSameAsPeriodConflicts`.
    let nameOf: Map<ID, string> | null = null;
    let periodName: Map<ID, string> | null = null;
    const sapMessages: (string[] | undefined)[] = [];
    const sapMessage = (table: number, at: number): string => {
        let list = sapMessages[table];
        if (!list) {
            nameOf ??= new Map((cleanedWire?.sus ?? []).map(s => [s.id, s.name]));
            periodName ??= new Map((cleanedWire?.periods ?? []).map(p => [p.id, p.name]));
            list = sapConflictsFromWire(w.sap[table], nameOf, periodName).map(c => c.message);
            sapMessages[table] = list;
        }
        return list[at];
    };

    const render = (t: Tx): string | number => {
        if (typeof t === 'string' || typeof t === 'number') return t;
        if ('k' in t) {
            if (!t.p) return translate(t.k);
            const params: Params = {};
            for (const key of Object.keys(t.p)) params[key] = render(t.p[key]);
            return translate(t.k, params);
        }
        if ('c' in t) {
            let s = '';
            for (const part of t.c) s += text(part);
            return s;
        }
        if ('j' in t) return t.j.map(text).join(t.s);
        if ('nl' in t) {
            // `nameList(names)`: die ersten fünf, dann „(+n weitere)".
            const shown = t.nl.map(n => i18n.t('validation:q', { v: render(n) })).join(', ');
            return t.n > t.nl.length ? i18n.t('validation:nameListMore', { shown, count: t.n - t.nl.length }) : shown;
        }
        if ('so' in t) return [...t.so].sort(byName).join(t.s);
        return sapMessage(t.sm[0], t.sm[1]);
    };
    const text = (t: Tx): string => {
        const v = render(t);
        return typeof v === 'string' ? v : String(v);
    };

    const findings: ImportFinding[] = [];
    for (const f of w.findings) {
        let message = text(f.message);
        let analysis: FindingAnalysis | undefined;
        if (f.cy) {
            const cycle = cycleAnalysis(f.cy);
            const best = cycle.suggestions[0];
            message += best
                ? i18n.t(best.reversible ? 'validation:import.cycleCauseReversible' : 'validation:import.cycleCauseRemove', { from: best.fromName, to: best.toName })
                : i18n.t('validation:import.cycleNoCause');
            analysis = cycle;
        } else if (f.analysis) {
            if (f.analysis.kind === 'period-conflict') {
                for (const it of f.analysis.items) it.suggestion = text(it.suggestion as Tx);
            } else {
                // `period: undefined` der Vorlage kommt als null.
                for (const it of f.analysis.items) {
                    if (it.a.period === null) it.a.period = undefined;
                    if (it.b.period === null) it.b.period = undefined;
                }
            }
            analysis = f.analysis as FindingAnalysis;
        }
        const finding: ImportFinding = f.resolution === undefined
            ? { severity: f.severity, code: f.code, message }
            : f.o
                ? { severity: f.severity, code: f.code, message, resolution: f.resolution }
                : { severity: f.severity, code: f.code, resolution: f.resolution, message };
        if (f.details) finding.details = f.details.map(text);
        if (analysis) finding.analysis = analysis;
        findings.push(finding);
    }
    if (!cleanedWire) return { findings, cleaned: null };

    if (w.gu) {
        for (const g of cleanedWire.groups) {
            if ((g.subgroupIds as unknown) === null) g.subgroupIds = undefined;
        }
    }
    // Der TypeScript-Teil der Vorlage, in ihrer Reihenfolge.
    const source = raw as Record<string, unknown>;
    const importLog = sanitizeImportLog(source.importLog);
    const attrs = tail.attributeStage(source.attributes, source.suAttributes, cleanedWire.sus, findings);
    const suTypes = tail.cleanSnapshotSuTypes(source.suTypes);
    return {
        findings,
        cleaned: {
            id: cleanedWire.id,
            name: cleanedWire.name,
            sus: cleanedWire.sus,
            edges: cleanedWire.edges,
            groups: cleanedWire.groups,
            periods: cleanedWire.periods,
            sameAs: cleanedWire.sameAs,
            contemporary: cleanedWire.contemporary,
            ...(cleanedWire.groupPhases ? { groupPhases: cleanedWire.groupPhases } : {}),
            ...(cleanedWire.groupPhaseContemporary ? { groupPhaseContemporary: cleanedWire.groupPhaseContemporary } : {}),
            ...(importLog.length > 0 ? { importLog } : {}),
            ...(cleanedWire.periodsInGraph === false ? { periodsInGraph: false } : {}),
            ...(cleanedWire.contemporaryInGraph === false ? { contemporaryInGraph: false } : {}),
            ...(attrs.defs.length > 0 ? { attributes: attrs.defs } : {}),
            ...(Object.keys(attrs.values).length > 0 ? { suAttributes: attrs.values } : {}),
            ...(suTypes.length > 0 ? { suTypes } : {}),
        },
    };
}
