import type { ContemporaryPair, Edge, GroupPhase, ID, Period, SameAsPair, SU, ZeitlosBounds } from '../types/domain';
import { canAddContemporaryPairTs } from './contemporary';
import { contemporaryBlockedCandidatesTs, contemporaryEdgeConflictTs, type TimeWorld } from './contemporaryEdges';
import {
    computeRedundantEdgeIdsAcrossSameAsTs,
    computeRedundantEdgeIdsTs,
    findForwardPathTs,
    validateEdgeTs,
} from './graphValidation';
import { findEnclosedGroupCandidatesTs } from './groupCascade';
import { findGroupPhaseConflictTs, groupPhaseBlockedCandidatesTs, type GroupPhaseWorld } from './groupPhases';
import { validateProjectSnapshot, validateProjectSnapshotTs } from './importValidation';
import { boundPeriodForSlotTs, boundsFromSlotsTs, boundsIntervalTs, checkGroupBoundsTs, implicitGroupBoundsTs } from './implicitBounds';
import { findLinkEnclosedSusTs, findPeriodViolationsTs, suToPeriodOf } from './periodLinks';
import { buildPeriodChronologyTs, canAddSubPeriodTs, periodLinkCandidateTs } from './periodTree';
import {
    canAssignSuToPeriodTs,
    canRemoveSuFromPeriodTs,
    canReorderPeriodTs,
    computePeriodBoundsTs,
    findCascadePeriodNodesTs,
    intrinsicPeriodBoundsTs,
    toChronologyTs,
} from './periodValidation';
import { findRelationPeriodConflict, findRelationPeriodConflictTs } from './relationPeriods';
import {
    nativeCanAddContemporaryPair,
    nativeCanAddSameAsPair,
    nativeChronologicalReach,
    nativeContemporaryBlockedCandidates,
    nativeContemporaryEdgeConflict,
    nativeFindEnclosedGroupCandidates,
    nativeFindGroupPhaseConflict,
    nativeFindSameAsPeriodConflicts,
    nativeGroupPhaseBlockedCandidates,
    nativeImpliedPeriodAssignments,
} from './rulesClasses';
import {
    getRulesEngineInfo,
    nativeBuildSameAsRep,
    nativeFindForwardPath,
    nativeRedundantEdgeIds,
    nativeValidateEdge,
    RULES_NONE,
    rulesActive,
} from './rulesEngine';
import {
    nativeBoundPeriodForSlot,
    nativeBoundsFromSlots,
    nativeBoundsInterval,
    nativeBuildPeriodChronology,
    nativeCanAddSubPeriod,
    nativeCanAssignSuToPeriod,
    nativeCanRemoveSuFromPeriod,
    nativeCanReorderPeriod,
    nativeCheckGroupBounds,
    nativeComputePeriodBounds,
    nativeFindCascadePeriodNodes,
    nativeFindLinkEnclosedSus,
    nativeFindPeriodViolations,
    nativeFindRelationPeriodConflict,
    nativeImplicitGroupBounds,
    nativeIntrinsicPeriodBounds,
    nativePeriodLinkCandidate,
} from './rulesPeriods';
import { buildSameAsRepTs, canAddSameAsPairTs, collapseEdges, reachParentsTs } from './sameAs';
import { findSameAsPeriodConflictsTs, impliedPeriodAssignmentsTs, type SameAsPeriodInput } from './sameAsPeriods';

/**
 * SELBSTTEST DES REGELMODULS (Stufe 0 Pilot, Stufe 1 Perioden/Schranken,
 * Stufe 2 Gleichsetzen/Zeitgleich/Gruppenphasen, Stufe 4 Import-Validierung):
 * rechnet jede Funktion des Moduls einmal mit der TypeScript-Fassung und
 * einmal im Modul, vergleicht die Ergebnisse vollständig (Werte, Schlüssel,
 * Reihenfolge) und misst beide Zeiten. Rein — läuft in Node
 * (`web/scripts/rules-parity.mts`), im Browser und in der Android-App
 * (Einstellungen).
 */

type BoundSu = Pick<SU, 'id' | 'name' | 'youngerOrEqualPeriodId' | 'olderOrEqualPeriodId' | 'youngerBoundStrict' | 'olderBoundStrict'>;

/** Stufe 1: Perioden-Daten eines Falls. */
export interface PeriodRulesPart {
    /** Perioden und Phasen in Chronologie-Reihenfolge (wie `period.allIds`). */
    list: Period[];
    allIds: ID[];
    /** SUs mit Schranken-Attributen. */
    sus: BoundSu[];
    /** Gleichsetzungs- und Zeitgleich-Paare. */
    timePairs: { a: ID; b: ID }[];
    /** Anzahl SU-Stichproben (Zuweisen, Lösen, Kaskade); Vorgabe 12. */
    probeCount?: number;
}

/** Stufe 2: Zeitgleichheiten und Gruppenphasen eines Falls. */
export interface ClassRulesPart {
    contemporary: ContemporaryPair[];
    groupPhases: GroupPhase[];
    groupPhaseContemporary: { a: ID; b: ID }[];
    /** Mitglieder-Mengen (Gruppen) für die Suche nach eingeschlossenen SUs. */
    memberSets: ID[][];
    /** Anzahl Stichproben je Bereich; Vorgabe 8. */
    probeCount?: number;
}

export interface RulesCase {
    label: string;
    edges: Edge[];
    pairs: SameAsPair[];
    suOrder?: ID[];
    /** Kandidaten-Kanten [von, nach] für validateEdge / findForwardPath. */
    probes: [ID, ID][];
    /** Fehlt = nur die Funktionen des Piloten. */
    periods?: PeriodRulesPart;
    /** Fehlt = ohne die Funktionen der Stufe 2. */
    classes?: ClassRulesPart;
    /** Stufe 4: roher Projekt-Snapshot (JSON-rein) für `validateProjectSnapshot`. Fehlt = ohne. */
    snapshot?: unknown;
}

/** Zeilen der Auswertung: die vier Funktionen des Piloten, dazu die Bereiche der Stufen 1, 2 und 4. */
export const RULES_OP_NAMES = [
    'validateEdge', 'findForwardPath', 'redundantEdgeIds', 'buildSameAsRep',
    'chronology', 'periodBounds', 'periodAssign', 'periodLinks', 'relationPeriod', 'implicitBounds',
    'sameAsPair', 'sameAsPeriods', 'contemporary', 'groupPhases', 'groupCascade',
    'importValidation',
] as const;
export type RulesOpName = (typeof RULES_OP_NAMES)[number];

export interface RulesSelfTestResult {
    backend: { kind: string; version: string } | null;
    comparisons: number;
    deviations: number;
    /** Die ersten Abweichungen als Text (höchstens 20). */
    details: string[];
    /** Aufrufe, die das Modul nicht beantwortet hat (dann rechnete niemand außer TypeScript). */
    unanswered: number;
    tsMs: number;
    nativeMs: number;
    perOp: Record<RulesOpName, { n: number; tsMs: number; nativeMs: number }>;
}

/**
 * Als Text vergleichbar: Map/Set mit Reihenfolge, Objekte mit Schlüssel-
 * Reihenfolge, `undefined` als eigener Wert (auch als Wert eines Schlüssels),
 * ±Infinity/NaN/−0 unterscheidbar.
 */
export function rulesCanon(v: unknown): string {
    return JSON.stringify(v, (_k, x: unknown) => {
        if (x === undefined) return { $undef: true };
        if (typeof x === 'number' && (!Number.isFinite(x) || Object.is(x, -0))) return { $num: Object.is(x, -0) ? '-0' : String(x) };
        if (x instanceof Map) return { $map: [...x.entries()] };
        if (x instanceof Set) return { $set: [...x.values()] };
        return x;
    });
}

type Compare = (op: RulesOpName, label: string, ts: () => unknown, native: () => unknown) => void;

/** Pilot-Funktionen melden „nicht beantwortet" als undefined. */
const answered = (v: unknown): unknown => (v === undefined ? RULES_NONE : v);

export function runRulesSelfTest(cases: RulesCase[], now: () => number = () => performance.now()): RulesSelfTestResult {
    const info = getRulesEngineInfo();
    const perOp = Object.fromEntries(RULES_OP_NAMES.map(op => [op, { n: 0, tsMs: 0, nativeMs: 0 }])) as RulesSelfTestResult['perOp'];
    const res: RulesSelfTestResult = {
        backend: info ? { kind: info.kind, version: info.version } : null,
        comparisons: 0, deviations: 0, details: [], unanswered: 0, tsMs: 0, nativeMs: 0, perOp,
    };
    const compare: Compare = (op, label, ts, native) => {
        const t0 = now();
        const a = ts();
        const t1 = now();
        const b = native();
        const t2 = now();
        perOp[op].n++;
        perOp[op].tsMs += t1 - t0;
        perOp[op].nativeMs += t2 - t1;
        res.tsMs += t1 - t0;
        res.nativeMs += t2 - t1;
        res.comparisons++;
        if (b === RULES_NONE) {
            res.unanswered++;
            if (res.details.length < 20) res.details.push(`${op} [${label}] vom Modul nicht beantwortet`);
            return;
        }
        const ca = rulesCanon(a);
        const cb = rulesCanon(b);
        if (ca !== cb) {
            res.deviations++;
            if (res.details.length < 20) res.details.push(`${op} [${label}] TS ${ca.slice(0, 300)} ≠ Modul ${cb.slice(0, 300)}`);
        }
    };

    for (const c of cases) {
        compare('buildSameAsRep', c.label, () => buildSameAsRepTs(c.pairs), () => (c.pairs.length === 0 ? new Map() : answered(nativeBuildSameAsRep(c.pairs))));
        if (c.suOrder) {
            const order = c.suOrder;
            compare('buildSameAsRep', `${c.label} +order`, () => buildSameAsRepTs(c.pairs, order), () => (c.pairs.length === 0 ? new Map() : answered(nativeBuildSameAsRep(c.pairs, order))));
        }
        compare('redundantEdgeIds', c.label, () => computeRedundantEdgeIdsTs(c.edges), () => answered(nativeRedundantEdgeIds(c.edges)));
        const rep = buildSameAsRepTs(c.pairs, c.suOrder);
        if (rep.size > 0) {
            compare('redundantEdgeIds', `${c.label} +rep`, () => computeRedundantEdgeIdsAcrossSameAsTs(c.edges, rep), () => answered(nativeRedundantEdgeIds(c.edges, rep)));
        }
        for (const [from, to] of c.probes) {
            const tag = `${c.label} ${from}→${to}`;
            compare('validateEdge', tag, () => validateEdgeTs(c.edges, from, to), () => answered(nativeValidateEdge(c.edges, from, to)));
            compare('findForwardPath', tag, () => findForwardPathTs(c.edges, from, to, false), () => answered(nativeFindForwardPath(c.edges, from, to, false)));
            compare('findForwardPath', `${tag} x`, () => findForwardPathTs(c.edges, from, to, true), () => answered(nativeFindForwardPath(c.edges, from, to, true)));
        }
        // Eine ältere Bibliothek (Pilot) kennt die Perioden-Funktionen nicht — dort gibt es nichts zu vergleichen.
        if (c.periods && rulesActive(1)) comparePeriodRules(c, c.periods, compare);
        if (c.classes && rulesActive(2)) compareClassRules(c, c.classes, compare);
        if (c.snapshot !== undefined && rulesActive(3)) {
            const snapshot = c.snapshot;
            // Öffentliche Funktion gegen die Vorlage; ob das Modul geantwortet hat, zeigt sein Zähler.
            compare('importValidation', c.label, () => validateProjectSnapshotTs(snapshot), () => {
                const before = getRulesEngineInfo()?.calls ?? 0;
                const out = validateProjectSnapshot(snapshot);
                return (getRulesEngineInfo()?.calls ?? 0) > before ? out : RULES_NONE;
            });
        }
    }
    return res;
}

/** Stufe 2: Gleichsetzen, Zeitgleich, Gruppenphasen eines Falls, Stichproben fest aus dem Fall abgeleitet. */
function compareClassRules(c: RulesCase, part: ClassRulesPart, compare: Compare): void {
    const { contemporary, groupPhases, groupPhaseContemporary, memberSets } = part;
    const rnd = rulesRng(0xc1a55 ^ (c.edges.length * 131 + contemporary.length * 17 + groupPhases.length));
    const int = (n: number): number => Math.floor(rnd() * n);
    const edges = c.edges;
    const sameAs = c.pairs;
    const tag = c.label;
    const probeCount = part.probeCount ?? 8;
    const list: Period[] = c.periods?.list ?? [];
    const allIds: ID[] = c.periods?.allIds ?? [];
    let sus: BoundSu[] = c.periods?.sus ?? [];
    if (!c.periods) {
        const ids = new Set<ID>(c.suOrder ?? []);
        for (const e of edges) { ids.add(e.from); ids.add(e.to); }
        sus = [...ids].map(id => ({ id, name: `SU ${id}` }));
    }
    const suIds: ID[] = sus.map(s => s.id);
    const pickSu = (): ID => (suIds.length === 0 || rnd() < 0.05 ? 'fremde-su' : suIds[int(suIds.length)]);
    const probes: [ID, ID][] = c.probes.slice(0, probeCount);
    while (probes.length < probeCount) probes.push([pickSu(), pickSu()]);
    const sample = (n: number): ID[] => {
        const out: ID[] = [];
        for (let i = 0; i < n; i++) out.push(pickSu());
        return out;
    };

    // ── Gleichsetzen ──
    const rep = buildSameAsRepTs(sameAs);
    const timeRep = buildSameAsRepTs([...sameAs, ...contemporary]);
    for (const [a, b] of probes) {
        compare('sameAsPair', `${tag} canAddSameAsPair ${a}/${b}`, () => canAddSameAsPairTs(sameAs, edges, a, b), () => nativeCanAddSameAsPair(sameAs, edges, a, b));
    }
    for (const [a] of probes.slice(0, 3)) {
        compare('sameAsPair', `${tag} chronologicalReach ${a}`, () => reachParentsTs(edges, rep, a), () => nativeChronologicalReach(edges, rep, a));
        compare('sameAsPair', `${tag} chronologicalReach Zeit-Klassen ${a}`, () => reachParentsTs(edges, timeRep, a), () => nativeChronologicalReach(edges, timeRep, a));
    }

    // ── Datierung über Zeit-Klassen ──
    const chrono = buildPeriodChronologyTs(list, allIds);
    const input: SameAsPeriodInput = { sus, edges, periods: list, sameAs, contemporary, chrono };
    const inputs: [string, SameAsPeriodInput][] = [
        ['', input],
        [' ohne Zeitgleich', { sus, edges, periods: list, sameAs, chrono }],
        [' nur Zeitgleich', { ...input, sameAs: [] }],
    ];
    for (const [name, inp] of inputs) {
        compare('sameAsPeriods', `${tag} findSameAsPeriodConflicts${name}`, () => findSameAsPeriodConflictsTs(inp), () => nativeFindSameAsPeriodConflicts(inp));
        compare('sameAsPeriods', `${tag} impliedPeriodAssignments${name}`, () => impliedPeriodAssignmentsTs(inp), () => nativeImpliedPeriodAssignments(inp));
    }

    // ── Zeitgleich ──
    for (const [a, b] of probes) {
        compare('contemporary', `${tag} canAddContemporaryPair ${a}/${b}`, () => canAddContemporaryPairTs(contemporary, sameAs, edges, list, a, b), () => nativeCanAddContemporaryPair(contemporary, sameAs, edges, list, a, b));
    }
    const tw: TimeWorld = { timeRep, timeEdges: collapseEdges(edges, timeRep), contemporaryPairs: contemporary };
    const extra: { from: ID; to: ID }[] = [];
    for (let i = 0; i < 3; i++) extra.push({ from: pickSu(), to: pickSu() });
    for (const [from, to] of probes) {
        const t = `${tag} contemporaryEdgeConflict ${from}→${to}`;
        compare('contemporary', t, () => contemporaryEdgeConflictTs(tw, from, to), () => nativeContemporaryEdgeConflict(tw, from, to, []));
        compare('contemporary', `${t} +geplant`, () => contemporaryEdgeConflictTs(tw, from, to, extra), () => nativeContemporaryEdgeConflict(tw, from, to, extra));
    }
    const candidates = sample(Math.min(40, suIds.length + 2));
    for (const [anchor] of probes.slice(0, 3)) {
        for (const dir of ['incoming', 'outgoing'] as const) {
            compare('contemporary', `${tag} contemporaryBlockedCandidates ${anchor} ${dir}`, () => contemporaryBlockedCandidatesTs(tw, anchor, dir, candidates), () => nativeContemporaryBlockedCandidates(tw, anchor, dir, candidates));
        }
    }

    // ── Gruppenphasen ──
    const world: GroupPhaseWorld = { sus, edges, periods: list, sameAs, contemporary, groupPhases, groupPhaseContemporary };
    const worlds: [string, GroupPhaseWorld][] = [
        ['', world],
        [' ohne Phasen-Paare', { ...world, groupPhaseContemporary: [] }],
        [' ohne Perioden', { ...world, periods: [] }],
        [' ohne Zeit-Paare', { ...world, sameAs: [], contemporary: [] }],
    ];
    // geplante Relation (ohne Id, wie die Prüfung vor dem Anlegen)
    for (const [from, to] of probes.slice(0, 3)) worlds.push([` +${from}→${to}`, { ...world, edges: [...edges, { from, to }] }]);
    for (const [name, w] of worlds) {
        compare('groupPhases', `${tag} findGroupPhaseConflict${name}`, () => findGroupPhaseConflictTs(w), () => nativeFindGroupPhaseConflict(w));
    }
    for (const [anchor] of probes.slice(0, 3)) {
        for (const dir of ['incoming', 'outgoing'] as const) {
            compare('groupPhases', `${tag} groupPhaseBlockedCandidates ${anchor} ${dir}`, () => groupPhaseBlockedCandidatesTs(world, anchor, dir, candidates), () => nativeGroupPhaseBlockedCandidates(world, anchor, dir, candidates));
        }
    }

    // ── Eingeschlossene SUs einer Gruppe ──
    const sets: ID[][] = [...memberSets.slice(0, 12), sample(3), []];
    for (const members of sets) {
        const blocked = new Set<ID>(sample(int(4)));
        const t = `${tag} findEnclosedGroupCandidates [${members.slice(0, 6).join(',')}]`;
        compare('groupCascade', t, () => findEnclosedGroupCandidatesTs(members, edges, blocked), () => nativeFindEnclosedGroupCandidates(members, edges, blocked));
        compare('groupCascade', `${t} als Menge`, () => findEnclosedGroupCandidatesTs(new Set(members), edges, new Set<ID>()), () => nativeFindEnclosedGroupCandidates(new Set(members), edges, new Set<ID>()));
    }
}

/** Stufe 1: alle Perioden-Funktionen eines Falls, Stichproben fest aus dem Fall abgeleitet. */
function comparePeriodRules(c: RulesCase, part: PeriodRulesPart, compare: Compare): void {
    const rnd = rulesRng(0x51ab1e ^ (part.list.length * 131 + part.sus.length));
    const int = (n: number): number => Math.floor(rnd() * n);
    const { list, allIds, sus, timePairs } = part;
    const edges = c.edges;
    const tag = c.label;
    const probeCount = part.probeCount ?? 12;

    // ── Perioden-Baum ──
    compare('chronology', `${tag} buildPeriodChronology`, () => buildPeriodChronologyTs(list, allIds), () => nativeBuildPeriodChronology(list, allIds));
    const chrono = buildPeriodChronologyTs(list, allIds);
    // Je Klasse EINE Liste — Aufrufer bilden die Klassen über `new Set(linkClassOf.values())`.
    compare('chronology', `${tag} Klassen als eine Liste`, () => new Set(chrono.linkClassOf.values()).size, () => {
        const built = nativeBuildPeriodChronology(list, allIds);
        return built === RULES_NONE ? built : new Set(built.linkClassOf.values()).size;
    });
    const leafScale = toChronologyTs(allIds);
    const periodIds: ID[] = [...new Set(list.map(p => p.id)), 'fremde-periode'];
    const pickPeriod = (): ID => periodIds[int(periodIds.length)];
    for (const id of periodIds.slice(0, 40)) {
        compare('chronology', `${tag} periodLinkCandidate ${id}`, () => periodLinkCandidateTs(chrono, id), () => nativePeriodLinkCandidate(chrono, id));
    }
    for (let i = 0; i < Math.min(12, periodIds.length * 2); i++) {
        const parent = pickPeriod();
        const child = pickPeriod();
        compare('chronology', `${tag} canAddSubPeriod ${parent}/${child}`, () => canAddSubPeriodTs(list, parent, child), () => nativeCanAddSubPeriod(list, parent, child));
    }

    // ── Schranken ──
    const suToPeriod = suToPeriodOf(list);
    compare('periodBounds', `${tag} intrinsicPeriodBounds`, () => intrinsicPeriodBoundsTs(sus, chrono), () => nativeIntrinsicPeriodBounds(sus, chrono));
    const intrinsic = intrinsicPeriodBoundsTs(sus, chrono);
    compare('periodBounds', `${tag} computePeriodBounds`, () => computePeriodBoundsTs(chrono, suToPeriod, edges, intrinsic), () => nativeComputePeriodBounds(chrono, suToPeriod, edges, intrinsic));
    compare('periodBounds', `${tag} computePeriodBounds ohne Schranken`, () => computePeriodBoundsTs(chrono, suToPeriod, edges), () => nativeComputePeriodBounds(chrono, suToPeriod, edges));
    compare('periodBounds', `${tag} computePeriodBounds Blatt-Skala`, () => computePeriodBoundsTs(leafScale, suToPeriod, edges, intrinsic), () => nativeComputePeriodBounds(leafScale, suToPeriod, edges, intrinsic));
    compare('periodBounds', `${tag} findPeriodViolations`, () => findPeriodViolationsTs(chrono, suToPeriod, edges, sus), () => nativeFindPeriodViolations(chrono, suToPeriod, edges, sus));

    // ── Zuweisen, Lösen, Kaskade, Umordnen ──
    const suIds: ID[] = sus.map(s => s.id);
    const pickSu = (): ID => (suIds.length === 0 || rnd() < 0.05 ? 'fremde-su' : suIds[int(suIds.length)]);
    for (let i = 0; i < probeCount; i++) {
        const su = pickSu();
        const period = pickPeriod();
        const t = `${tag} ${su}/${period}`;
        compare('periodAssign', `${t} canAssign`, () => canAssignSuToPeriodTs(su, period, chrono, suToPeriod, edges, intrinsic), () => nativeCanAssignSuToPeriod(su, period, chrono, suToPeriod, edges, intrinsic));
        compare('periodAssign', `${t} canAssign ohne Schranken`, () => canAssignSuToPeriodTs(su, period, chrono, suToPeriod, edges), () => nativeCanAssignSuToPeriod(su, period, chrono, suToPeriod, edges));
        compare('periodAssign', `${t} canRemove`, () => canRemoveSuFromPeriodTs(su, chrono, suToPeriod, edges), () => nativeCanRemoveSuFromPeriod(su, chrono, suToPeriod, edges));
        compare('periodAssign', `${t} findCascade`, () => findCascadePeriodNodesTs(su, period, chrono, suToPeriod, edges), () => nativeFindCascadePeriodNodes(su, period, chrono, suToPeriod, edges));
    }
    // fromEntries legt auch eine Id wie `__proto__` als eigenen Eintrag an (eine Zuweisung setzte den Prototyp).
    const periodById: Record<ID, { members: ID[]; subPeriodIds?: ID[] }> = Object.fromEntries(list.map(p => [p.id, p]));
    for (const id of periodIds.slice(0, 16)) {
        for (const dir of ['up', 'down'] as const) {
            compare('periodAssign', `${tag} canReorder ${id} ${dir}`, () => canReorderPeriodTs(id, dir, chrono, periodById, edges), () => nativeCanReorderPeriod(id, dir, chrono, periodById, edges));
        }
    }

    // ── Verknüpfte Subphasen ──
    const classes: ID[][] = [...new Set(chrono.linkClassOf.values())].slice(0, 6);
    classes.push([pickPeriod(), pickPeriod()], []);
    for (const cls of classes) {
        const t = `${tag} findLinkEnclosedSus [${cls.join(',')}]`;
        compare('periodLinks', t, () => findLinkEnclosedSusTs(chrono, list, cls, edges, timePairs), () => nativeFindLinkEnclosedSus(chrono, list, cls, edges, timePairs));
        compare('periodLinks', `${t} ohne Paare`, () => findLinkEnclosedSusTs(chrono, list, cls, edges, []), () => nativeFindLinkEnclosedSus(chrono, list, cls, edges, []));
    }

    // ── Geplante Relation gegen Datierungen ──
    const rep = buildSameAsRepTs(timePairs.map((p, i) => ({ id: `t${i}`, ...p })), suIds);
    const r = (id: ID): ID => rep.get(id) ?? id;
    const collapsed: Edge[] = [];
    for (const e of edges) if (r(e.from) !== r(e.to)) collapsed.push({ id: e.id, from: r(e.from), to: r(e.to) });
    const base = { sus: sus as SU[], periods: list, chrono };
    for (const [from, to] of c.probes.slice(0, probeCount)) {
        const f = r(from);
        const t = r(to);
        const label = `${tag} relationPeriod ${f}→${t}`;
        compare('relationPeriod', label, () => {
            const full = findRelationPeriodConflictTs(base, collapsed, rep, f, t);
            return full && { younger: full.younger, older: full.older, pair: full.pair };
        }, () => nativeFindRelationPeriodConflict(base, collapsed, rep, f, t));
        // mit Meldungstext über die öffentliche Funktion
        compare('relationPeriod', `${label} Text`, () => findRelationPeriodConflictTs(base, collapsed, rep, f, t), () => findRelationPeriodConflict(base, collapsed, rep, f, t));
    }

    // ── Implizite Schranken ──
    const bounds = computePeriodBoundsTs(chrono, suToPeriod, edges, intrinsic);
    const slotMax = Math.min(chrono.slots.length, 24);
    for (let slot = -1; slot <= slotMax; slot++) {
        for (const side of ['younger', 'older'] as const) {
            compare('implicitBounds', `${tag} boundPeriodForSlot ${side} ${slot}`, () => boundPeriodForSlotTs(chrono, side, slot), () => nativeBoundPeriodForSlot(chrono, side, slot));
        }
    }
    const pickSlot = (): number | null => (rnd() < 0.2 ? null : int(chrono.slots.length + 3) - 1);
    const zeitlos: (ZeitlosBounds | undefined)[] = [undefined, {}];
    for (let i = 0; i < 6; i++) {
        const lo = pickSlot();
        const hi = pickSlot();
        compare('implicitBounds', `${tag} boundsFromSlots ${lo}/${hi}`, () => boundsFromSlotsTs(chrono, lo, hi), () => nativeBoundsFromSlots(chrono, lo, hi));
        const b: ZeitlosBounds = {};
        if (rnd() < 0.7) b.olderOrEqualPeriodId = pickPeriod();
        if (rnd() < 0.4) b.olderBoundStrict = true;
        if (rnd() < 0.7) b.youngerOrEqualPeriodId = pickPeriod();
        if (rnd() < 0.4) b.youngerBoundStrict = true;
        zeitlos.push(b);
    }
    for (const b of zeitlos) {
        const t = `${tag} ${rulesCanon(b)}`;
        compare('implicitBounds', `${t} boundsInterval`, () => boundsIntervalTs(b, chrono), () => nativeBoundsInterval(b, chrono));
        const members: ID[] = [];
        const size = int(6);
        for (let k = 0; k < size; k++) members.push(pickSu());
        compare('implicitBounds', `${t} implicitGroupBounds [${members.join(',')}]`, () => implicitGroupBoundsTs(members, bounds, chrono), () => nativeImplicitGroupBounds(members, bounds, chrono));
        compare('implicitBounds', `${t} checkGroupBounds [${members.join(',')}]`, () => checkGroupBoundsTs(b, members, bounds, chrono), () => nativeCheckGroupBounds(b, members, bounds, chrono));
    }
}

/** Kleiner fester Zufallsgenerator (mulberry32) — gleiche Fälle auf jedem Gerät. */
export function rulesRng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** Perioden-Daten eines geöffneten Projekts für `buildProjectRulesCases`. */
export interface ProjectPeriodData {
    sus: BoundSu[];
    /** Perioden und Phasen in der Reihenfolge von `period.allIds`. */
    periods: Period[];
    contemporary: { id?: ID; a: ID; b: ID }[];
    /** Stufe 2: Gruppenphasen, ihre Zeitgleich-Paare und die Mitglieder der Gruppen. Fehlt = ohne. */
    groupPhases?: GroupPhase[];
    groupPhaseContemporary?: { a: ID; b: ID }[];
    groupMembers?: ID[][];
    /** Stufe 4: das Projekt als Snapshot (wie gespeichert) für die Import-Validierung. Fehlt = ohne. */
    snapshot?: unknown;
}

/**
 * Fälle aus einem geöffneten Projekt: die echten Relationen und
 * Gleichsetzungen, als Kandidaten jede n-te bestehende Relation (Duplikat),
 * ihre Umkehrung (Kreis) und zufällige SU-Paare; dazu ein kleiner fester Fall
 * mit Sonderzeichen in den Ids. Mit `periodData` laufen auch die Perioden-
 * Funktionen der Stufe 1 — auf den echten Perioden, Zuweisungen und Schranken.
 */
export function buildProjectRulesCases(suIds: ID[], edges: Edge[], pairs: SameAsPair[], probeCount = 60, periodData?: ProjectPeriodData): RulesCase[] {
    const rnd = rulesRng(20261209);
    const probes: [ID, ID][] = [];
    const step = Math.max(1, Math.floor(edges.length / Math.max(1, probeCount / 3)));
    for (let i = 0; i < edges.length && probes.length < (probeCount / 3) * 2; i += step) {
        probes.push([edges[i].from, edges[i].to], [edges[i].to, edges[i].from]);
    }
    if (suIds.length > 0) {
        for (let i = 0; i < probeCount / 3; i++) {
            probes.push([suIds[Math.floor(rnd() * suIds.length)], suIds[Math.floor(rnd() * suIds.length)]]);
        }
    }
    const odd = ['ä ö', '"q"', 'a\\b', '😀', '', 'x→y', 'ℵ', 'Zeile\n2'];
    const oddEdges: Edge[] = [];
    for (let i = 0; i + 1 < odd.length; i++) oddEdges.push({ id: `o${i}`, from: odd[i], to: odd[i + 1] } as Edge);
    oddEdges.push({ id: 'o-skip', from: odd[0], to: odd[3] } as Edge, { id: 'o-back', from: odd[5], to: odd[2] } as Edge);
    const oddPairs = [{ a: odd[3], b: odd[6] }, { a: odd[4], b: odd[0] }, { a: odd[6], b: odd[1] }] as SameAsPair[];
    const oddProbes: [ID, ID][] = [];
    for (const a of odd) for (const b of odd) oddProbes.push([a, b]);

    const cases: RulesCase[] = [
        { label: 'Projekt', edges, pairs, suOrder: suIds, probes },
        { label: 'Sonderzeichen', edges: oddEdges, pairs: oddPairs, suOrder: [...odd].reverse(), probes: oddProbes },
    ];
    if (periodData) {
        cases[0].periods = {
            list: periodData.periods,
            allIds: periodData.periods.map(p => p.id),
            sus: periodData.sus,
            timePairs: [...pairs.map(p => ({ a: p.a, b: p.b })), ...periodData.contemporary.map(p => ({ a: p.a, b: p.b }))],
            probeCount: Math.max(6, Math.floor(probeCount / 5)),
        };
        // Stufe 2 auf den echten Zeitgleichheiten und Gruppenphasen
        cases[0].classes = {
            contemporary: periodData.contemporary.map((p, i) => ({ id: p.id ?? `z${i}`, a: p.a, b: p.b })),
            groupPhases: periodData.groupPhases ?? [],
            groupPhaseContemporary: periodData.groupPhaseContemporary ?? [],
            memberSets: periodData.groupMembers ?? [],
            probeCount: Math.max(6, Math.floor(probeCount / 6)),
        };
        // Sonderzeichen auch als Perioden-Ids: Periode mit zwei verknüpften Phasen, eine nicht datierende, leere Id.
        const P = (id: ID, members: ID[], extra: Partial<Period> = {}): Period => ({ id, name: `P ${id}`, color: '#888', members, ...extra });
        const oddPeriods: Period[] = [
            P('π 1', [odd[0]]),
            P('"M"', [odd[1]], { subPeriodIds: ['M\\1', 'M→2', ''] }),
            P('M\\1', [odd[2]], { linkedToNext: true }),
            P('M→2', [odd[3], odd[5]]),
            P('', [odd[6]]),
            P('😀 ohne', [odd[7]], { undated: true }),
        ];
        cases[1].periods = {
            list: oddPeriods,
            allIds: oddPeriods.map(p => p.id),
            sus: odd.map((id, i): BoundSu => ({
                id,
                name: `SU ${id}`,
                ...(i % 3 === 0 ? { olderOrEqualPeriodId: 'π 1', olderBoundStrict: i % 2 === 0 } : {}),
                ...(i % 4 === 1 ? { youngerOrEqualPeriodId: 'M→2' } : {}),
                ...(i === 4 ? { youngerOrEqualPeriodId: '', youngerBoundStrict: true } : {}),
            })),
            timePairs: [{ a: odd[1], b: odd[4] }],
        };
        // Sonderzeichen in Zeitgleich-Paaren und Gruppenphasen; Ids, die wie die Schlüssel der Vorlage aussehen
        const GP = (id: ID, groupId: ID, members: ID[], name = `Ph ${id}`): GroupPhase => ({ id, name, groupId, members });
        cases[1].classes = {
            contemporary: [{ id: 'z"1', a: odd[0], b: odd[2] }, { id: '', a: odd[5], b: odd[7] }],
            groupPhases: [
                GP('g→1', 'G ä', [odd[0], odd[1]], 'Ä 10'),
                GP('g\u00012', 'G ä', [odd[2], odd[3]], 'Ä 9'),
                GP('', 'G ä', [odd[4]], ''),
                GP('h 1', '😀', [odd[5], odd[6]]),
                GP('h 2', '😀', [odd[7], odd[0]]),
            ],
            groupPhaseContemporary: [{ a: 'g→1', b: 'h 1' }, { a: '', b: 'h 2' }],
            memberSets: [[odd[0], odd[3]], [odd[1], odd[6], odd[4]]],
        };
        // Stufe 4: das Projekt, wie es aus einer Datei käme (JSON-Rundweg), und ein
        // kleiner Snapshot mit Sonderzeichen und Fehlern (Kreis, Doppelte, fehlende Verweise).
        if (periodData.snapshot !== undefined && periodData.snapshot !== null) {
            cases[0].snapshot = JSON.parse(JSON.stringify(periodData.snapshot)) as unknown;
        }
        cases[1].snapshot = JSON.parse(JSON.stringify({
            id: 'sonder "1"',
            name: 'Sonderzeichen ä→😀',
            sus: [
                ...odd.map((id, i) => ({ id, name: `SU ${id}`, ...(i % 3 === 0 ? { olderOrEqualPeriodId: 'π 1' } : {}) })),
                { id: odd[0], name: 'doppelt' },
                { id: 'ohne Namen' },
            ],
            edges: [...oddEdges, { id: 'o0', from: odd[1], to: odd[1] }, { id: 'weg', from: odd[0], to: 'gibt es nicht' }],
            groups: [
                { id: 'G ä', name: 'Gruppe mit sehr langem Namen', members: [odd[0], odd[1], 'fehlt'], subgroupIds: ['😀'] },
                { id: '😀', name: 'G2', members: [odd[5], odd[6]], subgroupIds: ['G ä'] },
            ],
            periods: oddPeriods,
            sameAs: [...oddPairs.map((p, i) => ({ id: `s${i}`, a: p.a, b: p.b })), { id: 's-x', a: odd[2], b: odd[3] }],
            contemporary: cases[1].classes.contemporary,
            groupPhases: cases[1].classes.groupPhases,
            groupPhaseContemporary: cases[1].classes.groupPhaseContemporary,
            linkedPhases: [{ a: 'M\\1', b: 'M→2' }],
        })) as unknown;
    }
    return cases;
}
