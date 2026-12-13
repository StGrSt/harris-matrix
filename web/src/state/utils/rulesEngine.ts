import type { Edge, ID, SameAsPair } from '../types/domain';
import type { ValidationResult } from './graphValidation';

/**
 * REGELMODUL (Stufe 0 Pilot 2026-12-09, Stufe 1 Perioden/Schranken,
 * Stufe 2 Gleichsetzen/Zeitgleich/Gruppenphasen und Stufe 4 Import-Validierung
 * 2026-12-10) — Brücke zur Rust-Bibliothek `rules/` (Crate `hma-rules`). Die
 * Funktionen der Stufe 1 stehen in `rulesPeriods.ts`, die der Stufe 2 in
 * `rulesClasses.ts`, die Import-Validierung in `rulesImport.ts`.
 *
 * Dieselbe Bibliothek läuft im Browser als WebAssembly (`web/src/rules`) und
 * in der Android-App als native Bibliothek (`android/modules/hma-rules`); wer
 * sie geladen hat, meldet sie hier mit `registerRulesBackend` an. Die
 * Funktionen in `state/utils` behalten Namen und Signatur und fragen zuerst
 * das Modul; liefert es nichts (nicht geladen, abgeschaltet, Eingabe außerhalb
 * des Vertrags, Fehler), rechnet die TypeScript-Fassung — das Ergebnis ist in
 * beiden Fällen dasselbe (Vergleichstest `web/scripts/rules-parity.mts`,
 * Abnahme: null Abweichungen).
 *
 * VERTRAG DER EINGABE: Ids sind Zeichenketten. Alles andere (fehlende Felder,
 * Zahlen als Id, einzelne Surrogat-Hälften) geht NICHT ans Modul, sondern an
 * die TypeScript-Fassung — so kann es dort keine Abweichung geben.
 *
 * Übertragung: JSON-Text hin und zurück, Listen flach
 * (`[von0, nach0, von1, nach1, …]`).
 */

/** Nummern = Vertrag mit `rules/src/lib.rs`. */
export const RULES_OP = {
    version: 0,
    buildSameAsRep: 1,
    validateEdge: 2,
    findForwardPath: 3,
    redundantEdgeIds: 4,
    // Stufe 1: Perioden und Schranken (rulesPeriods.ts)
    buildPeriodChronology: 5,
    periodLinkCandidate: 6,
    canAddSubPeriod: 7,
    intrinsicPeriodBounds: 8,
    computePeriodBounds: 9,
    canAssignSuToPeriod: 10,
    canRemoveSuFromPeriod: 11,
    canReorderPeriod: 12,
    findCascadePeriodNodes: 13,
    findPeriodViolations: 14,
    findLinkEnclosedSus: 15,
    findRelationPeriodConflict: 16,
    boundPeriodForSlot: 17,
    boundsInterval: 18,
    boundsFromSlots: 19,
    implicitGroupBounds: 20,
    checkGroupBounds: 21,
    // Stufe 2: Gleichsetzen, Zeitgleich, Gruppenphasen (rulesClasses.ts)
    canAddSameAsPair: 22,
    chronologicalReach: 23,
    findSameAsPeriodConflicts: 24,
    impliedPeriodAssignments: 25,
    canAddContemporaryPair: 26,
    contemporaryEdgeConflict: 27,
    contemporaryBlockedCandidates: 28,
    findGroupPhaseConflict: 29,
    groupPhaseBlockedCandidates: 30,
    findEnclosedGroupCandidates: 31,
    // Stufe 4: Import-Validierung (rulesImport.ts) — Eingabe ist der rohe Snapshot
    validateProjectSnapshot: 32,
} as const;

export interface RulesBackend {
    kind: 'wasm' | 'native';
    version: string;
    /** Ergebnis-JSON der Operation. Wirft `RulesInputError`, wenn das Modul die Eingabe ablehnt, sonst einen beliebigen Fehler. */
    call(op: number, input: string): string;
}

/** Das Modul hat die Eingabe abgelehnt (sauberer Fehler, das Modul bleibt benutzbar). */
export class RulesInputError extends Error {}

export interface RulesEngineInfo {
    kind: RulesBackend['kind'];
    version: string;
    /** Laden + Anmelden in ms, soweit der Lader es gemessen hat. */
    loadMs: number | null;
    enabled: boolean;
    /** Was die angemeldete Bibliothek beherrscht: 0 = Pilot (0.1.x), 1 = dazu Perioden und Schranken (ab 0.2.0), 2 = dazu Gleichsetzen, Zeitgleich, Gruppenphasen (ab 0.3.0), 3 = dazu die Import-Validierung (ab 0.4.0). */
    stage: number;
    /** Aufrufe, die das Modul beantwortet hat. */
    calls: number;
    /** Aufrufe, die wegen eines Fehlers an die TypeScript-Fassung gingen. */
    failures: number;
}

let backend: RulesBackend | null = null;
let enabled = true;
let loadMs: number | null = null;
let stage = 0;
let calls = 0;
let failures = 0;

/**
 * Stufe einer Bibliotheks-Version. Eine ältere installierte App kann eine
 * ältere Bibliothek tragen als der JavaScript-Teil erwartet — deren unbekannte
 * Operationen werden gar nicht erst gerufen (dort rechnet TypeScript).
 */
function stageOfVersion(version: string): number {
    const m = /^(\d+)\.(\d+)\./.exec(version);
    if (!m) return 0;
    const minor = Number(m[1]) > 0 ? Infinity : Number(m[2]);
    return minor >= 4 ? 3 : minor >= 3 ? 2 : minor >= 2 ? 1 : 0;
}

export function registerRulesBackend(b: RulesBackend, opts?: { loadMs?: number }): void {
    backend = b;
    stage = stageOfVersion(b.version);
    loadMs = opts?.loadMs ?? null;
    calls = 0;
    failures = 0;
}

/** Nur für Tests: Modul abmelden. */
export function unregisterRulesBackend(): void {
    backend = null;
    loadMs = null;
}

/** Schaltet das Modul ab/an, ohne es abzumelden (aus = überall die TypeScript-Fassung). */
export function setRulesEngineEnabled(on: boolean): void {
    enabled = on;
}

/** null = kein Modul geladen. */
export function getRulesEngineInfo(): RulesEngineInfo | null {
    if (!backend) return null;
    return { kind: backend.kind, version: backend.version, loadMs, enabled, stage, calls, failures };
}

/** „Das Modul antwortet nicht" — der Aufrufer rechnet mit der TypeScript-Fassung. */
export const RULES_NONE = Symbol('rules-none');
const NONE = RULES_NONE;

/** Ist ein Modul angemeldet und eingeschaltet, das mindestens `minStage` beherrscht? */
export function rulesActive(minStage = 0): boolean {
    return backend !== null && enabled && stage >= minStage;
}

/** Ein Aufruf des Moduls: Ergebnis (aus dem JSON gelesen) oder `RULES_NONE`. */
export function callRulesOp(op: number, input: unknown): unknown {
    return callRules(op, input);
}

function callRules(op: number, input: unknown): unknown {
    const b = backend;
    if (!b || !enabled) return NONE;
    try {
        const out = JSON.parse(b.call(op, JSON.stringify(input))) as unknown;
        calls++;
        return out;
    } catch (err) {
        failures++;
        if (!(err instanceof RulesInputError)) {
            // Unerwarteter Fehler (z. B. Absturz im Modul): für den Rest der
            // Sitzung rechnet die TypeScript-Fassung.
            backend = null;
            console.warn('[rules] Regelmodul abgeschaltet:', err);
        }
        return NONE;
    }
}

const isStr = (v: unknown): v is string => typeof v === 'string';

/** Kanten flach `[von, nach, …]`; null = außerhalb des Vertrags. */
export function flatEdges(edges: readonly Pick<Edge, 'from' | 'to'>[]): string[] | null {
    if (!Array.isArray(edges)) return null;
    const flat = new Array<string>(edges.length * 2);
    for (let i = 0; i < edges.length; i++) {
        const e = edges[i];
        if (!e || !isStr(e.from) || !isStr(e.to)) return null;
        flat[2 * i] = e.from;
        flat[2 * i + 1] = e.to;
    }
    return flat;
}

/** `buildSameAsRep` im Modul; undefined = TypeScript-Fassung nehmen. */
export function nativeBuildSameAsRep(pairs: SameAsPair[], suOrder?: ID[]): Map<ID, ID> | undefined {
    if (!backend || !enabled) return undefined;
    if (!Array.isArray(pairs) || pairs.length === 0) return undefined;
    const p = new Array<string>(pairs.length * 2);
    for (let i = 0; i < pairs.length; i++) {
        const pair = pairs[i];
        if (!pair || !isStr(pair.a) || !isStr(pair.b)) return undefined;
        p[2 * i] = pair.a;
        p[2 * i + 1] = pair.b;
    }
    let order: string[] | null = null;
    if (suOrder !== undefined) {
        if (!Array.isArray(suOrder)) return undefined;
        for (let i = 0; i < suOrder.length; i++) if (!isStr(suOrder[i])) return undefined;
        order = suOrder;
    }
    const out = callRules(RULES_OP.buildSameAsRep, { p, order });
    if (out === NONE) return undefined;
    const flat = out as string[];
    const rep = new Map<ID, ID>();
    for (let i = 0; i < flat.length; i += 2) rep.set(flat[i], flat[i + 1]);
    return rep;
}

/** `validateEdge` im Modul; undefined = TypeScript-Fassung nehmen. */
export function nativeValidateEdge(edges: Edge[], from: ID, to: ID): ValidationResult | undefined {
    if (!backend || !enabled) return undefined;
    if (!isStr(from) || !isStr(to)) return undefined;
    const e = flatEdges(edges);
    if (!e) return undefined;
    const out = callRules(RULES_OP.validateEdge, { e, from, to });
    return out === NONE ? undefined : (out as ValidationResult);
}

/** `findForwardPath` im Modul; undefined = TypeScript-Fassung nehmen (null ist ein Ergebnis: kein Weg). */
export function nativeFindForwardPath(edges: Edge[], fromId: ID, toId: ID, excludeDirect: boolean): ID[] | null | undefined {
    if (!backend || !enabled) return undefined;
    if (!isStr(fromId) || !isStr(toId) || typeof excludeDirect !== 'boolean') return undefined;
    const e = flatEdges(edges);
    if (!e) return undefined;
    const out = callRules(RULES_OP.findForwardPath, { e, from: fromId, to: toId, x: excludeDirect });
    return out === NONE ? undefined : (out as ID[] | null);
}

/**
 * Transitive Redundanz im Modul. `rep` = nicht leere Gleichsetzungs-Map
 * (`computeRedundantEdgeIdsAcrossSameAs`), ohne = `computeRedundantEdgeIds`.
 * undefined = TypeScript-Fassung nehmen.
 */
export function nativeRedundantEdgeIds(edges: readonly Pick<Edge, 'id' | 'from' | 'to'>[], rep?: Map<ID, ID>): Set<ID> | undefined {
    if (!backend || !enabled) return undefined;
    if (!Array.isArray(edges)) return undefined;
    const e = new Array<string>(edges.length * 3);
    for (let i = 0; i < edges.length; i++) {
        const edge = edges[i];
        if (!edge || !isStr(edge.id) || !isStr(edge.from) || !isStr(edge.to)) return undefined;
        e[3 * i] = edge.id;
        e[3 * i + 1] = edge.from;
        e[3 * i + 2] = edge.to;
    }
    let repFlat: string[] | undefined;
    if (rep !== undefined) {
        if (!(rep instanceof Map) || rep.size === 0) return undefined;
        repFlat = [];
        for (const [su, r] of rep) {
            if (!isStr(su) || !isStr(r)) return undefined;
            repFlat.push(su, r);
        }
    }
    const out = callRules(RULES_OP.redundantEdgeIds, repFlat ? { e, rep: repFlat } : { e });
    return out === NONE ? undefined : new Set(out as string[]);
}
