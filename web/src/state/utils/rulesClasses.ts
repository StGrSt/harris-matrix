import { i18n } from '../../i18n';
import type { Edge, ID, Period } from '../types/domain';
import type { ContemporaryValidationResult } from './contemporary';
import type { ContemporaryEdgeConflict, TimeWorld } from './contemporaryEdges';
import type { GroupPhaseConflict, GroupPhaseWorld } from './groupPhases';
import type { SameAsValidationResult } from './sameAs';
import type { ImpliedPeriodAssignment, SameAsPeriodConflict, SameAsPeriodInput, SameAsPeriodWitness } from './sameAsPeriods';
import { callRulesOp, flatEdges, RULES_NONE, RULES_OP, rulesActive } from './rulesEngine';
import { encodeChrono, encodeMembers, encodeSus, encodeTree, flatMap, strList, type RulesNone } from './rulesPeriods';

/**
 * REGELMODUL, STUFE 2 (2026-12-10): Gleichsetzen, Zeitgleich, Gruppenphasen —
 * Brücke zu `rules/src/classes.rs`, `same_as_periods.rs`, `group_phases.rs`.
 *
 * Wie in `rulesPeriods.ts`: jede Funktion prüft ihre Eingabe gegen den VERTRAG
 * (Ids und Namen sind Zeichenketten, Listen sind Arrays, Tabellen sind
 * `Map`/`Set`) und gibt sonst `RULES_NONE` zurück — dann rechnet die
 * TypeScript-Fassung (`…Ts`). Wo die Vorlage Texte baut (Meldungen,
 * Beschriftungen mit nach Namen sortierten Mitgliedern), liefert das Modul die
 * Fakten und der Text entsteht hier, mit denselben Schlüsseln und derselben
 * Sortierung wie in der Vorlage.
 */

const NONE: RulesNone = RULES_NONE;
const STAGE = 2;

const isStr = (v: unknown): v is string => typeof v === 'string';
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** Paare flach `[a0, b0, …]`; null = außerhalb des Vertrags. */
function flatPairs(pairs: unknown): string[] | null {
    if (!Array.isArray(pairs)) return null;
    const flat = new Array<string>(pairs.length * 2);
    for (let i = 0; i < pairs.length; i++) {
        const p: unknown = pairs[i];
        if (!isObj(p) || !isStr(p.a) || !isStr(p.b)) return null;
        flat[2 * i] = p.a;
        flat[2 * i + 1] = p.b;
    }
    return flat;
}

/** SU-Namen sind Zeichenketten (die Vorlage sortiert und verkettet sie). */
function namesOk(list: readonly unknown[]): boolean {
    for (let i = 0; i < list.length; i++) {
        const x = list[i];
        if (!isObj(x) || !isStr(x.name)) return false;
    }
    return true;
}

// ─── sameAs.ts ──────────────────────────────────────────────────────────────

export function nativeCanAddSameAsPair(pairs: unknown, edges: Edge[], a: ID, b: ID): SameAsValidationResult | RulesNone {
    if (!rulesActive(STAGE) || !isStr(a) || !isStr(b)) return NONE;
    const p = flatPairs(pairs);
    const e = p && flatEdges(edges);
    if (!p || !e) return NONE;
    const out = callRulesOp(RULES_OP.canAddSameAsPair, { p, e, a, b });
    return out === NONE ? NONE : (out as SameAsValidationResult);
}

/** Die beiden `parent`-Tabellen von `chronologicalReach` (vorwärts, rückwärts). */
export function nativeChronologicalReach(edges: Edge[], rep: Map<ID, ID>, a: ID): Map<ID, ID | null>[] | RulesNone {
    if (!rulesActive(STAGE) || !isStr(a)) return NONE;
    const r = flatMap(rep);
    const e = r && flatEdges(edges);
    if (!r || !e) return NONE;
    const out = callRulesOp(RULES_OP.chronologicalReach, { e, rep: r, a });
    if (out === NONE) return NONE;
    const w = out as { f: (string | null)[]; b: (string | null)[] };
    return [w.f, w.b].map(flat => {
        const parent = new Map<ID, ID | null>();
        for (let i = 0; i < flat.length; i += 2) parent.set(flat[i] as string, flat[i + 1]);
        return parent;
    });
}

// ─── sameAsPeriods.ts ───────────────────────────────────────────────────────

const cmpName = (a: string, b: string) => a.localeCompare(b, 'de', { numeric: true });

function sapInput(input: SameAsPeriodInput): Record<string, unknown> | null {
    if (!isObj(input) || !Array.isArray(input.sus) || !namesOk(input.sus)) return null;
    const contemporary = input.contemporary ?? [];
    const c = encodeChrono(input.chrono);
    const sus = c && encodeSus(input.sus);
    const e = sus && flatEdges(input.edges);
    const periods = e && encodeMembers(input.periods);
    const s = periods && flatPairs(input.sameAs);
    const z = s && flatPairs(contemporary);
    if (!c || !sus || !e || !periods || !s || !z) return null;
    return { c, sus, e, pk: periods.pk, pm: periods.pm, s, z };
}

interface SapConflictWire {
    k: number;
    r: string;
    m: string[];
    a: string[];
    c: string[];
    ws: string[];
    wn: string[];
    wp: string[];
    wr: number[];
    na: number;
}

/** Ergebnis der Operation `findSameAsPeriodConflicts`: die Fakten der Konflikte und die Gruppen für die Beschriftung. */
export interface SapWire {
    c: SapConflictWire[];
    lk: string[];
    lg: string[][][];
}

export function nativeFindSameAsPeriodConflicts(input: SameAsPeriodInput): SameAsPeriodConflict[] | RulesNone {
    if (!rulesActive(STAGE)) return NONE;
    const wire = sapInput(input);
    if (!wire) return NONE;
    const out = callRulesOp(RULES_OP.findSameAsPeriodConflicts, wire);
    if (out === NONE) return NONE;
    const w = out as SapWire;
    if (w.c.length === 0) return [];
    return sapConflictsFromWire(w, new Map(input.sus.map(s => [s.id, s.name])), new Map(input.periods.map(p => [p.id, p.name])));
}

/**
 * Konflikte samt Meldung und Beschriftung aus den Fakten des Moduls. Eigene
 * Funktion, weil auch die Import-Validierung des Moduls (`rulesImport.ts`)
 * diese Fakten liefert — der Text entsteht an EINER Stelle.
 */
export function sapConflictsFromWire(w: SapWire, nameOf: ReadonlyMap<ID, string>, periodName: ReadonlyMap<ID, string>): SameAsPeriodConflict[] {
    const groupsOf = new Map<string, string[][]>();
    for (let i = 0; i < w.lk.length; i++) groupsOf.set(w.lk[i], w.lg[i]);
    const labels = new Map<string, string>();
    const labelOf = (node: string): string => {
        const groups = groupsOf.get(node);
        if (!groups) return nameOf.get(node) ?? node;
        let label = labels.get(node);
        if (label === undefined) {
            label = groups.map(g => g.map(m => nameOf.get(m) ?? m).sort(cmpName).join('=')).sort(cmpName).join(' ~ ');
            labels.set(node, label);
        }
        return label;
    };
    const pName = (pid: ID) => i18n.t('validation:q', { v: periodName.get(pid) ?? pid });
    const witnessText = (list: SameAsPeriodWitness[]) => list.slice(0, 3).map(x => `${x.label} ${pName(x.periodId)}`).join(', ') || '—';
    const assignText = (list: { suId: ID; periodId: ID }[]) => list.map(x => `${nameOf.get(x.suId) ?? x.suId} ${pName(x.periodId)}`).join(', ');

    return w.c.map((c): SameAsPeriodConflict => {
        const assignments: { suId: ID; periodId: ID }[] = [];
        for (let i = 0; i < c.a.length; i += 2) assignments.push({ suId: c.a[i], periodId: c.a[i + 1] });
        const witnesses: SameAsPeriodWitness[] = c.ws.map((suId, i) => ({
            suId,
            label: labelOf(c.wn[i]),
            periodId: c.wp[i],
            relation: c.wr[i] ? 'unter' : 'über',
        }));
        let message: string;
        if (c.k === 0) {
            message = i18n.t('validation:sameAsPeriods.emptyInterval', {
                label: labelOf(c.r),
                above: witnessText(witnesses.slice(0, c.na)),
                below: witnessText(witnesses.slice(c.na)),
            });
        } else if (c.k === 1) {
            message = i18n.t('validation:sameAsPeriods.disjoint', { label: labelOf(c.r), list: assignText(assignments) });
        } else if (c.k === 2) {
            const culprits = new Set(c.c);
            message = i18n.t('validation:sameAsPeriods.relation', {
                label: labelOf(c.r),
                list: assignText(assignments.filter(x => culprits.has(x.suId))),
                witnesses: witnessText(witnesses),
            });
        } else {
            message = i18n.t('validation:sameAsPeriods.single', { name: nameOf.get(c.r) ?? c.r, period: pName(c.a[1]) });
        }
        return { kind: c.k === 1 ? 'disjoint' : 'relation', members: c.m, assignments, culprits: c.c, witnesses, message };
    });
}

export function nativeImpliedPeriodAssignments(input: SameAsPeriodInput): ImpliedPeriodAssignment[] | RulesNone {
    if (!rulesActive(STAGE)) return NONE;
    const wire = sapInput(input);
    if (!wire) return NONE;
    const out = callRulesOp(RULES_OP.impliedPeriodAssignments, wire);
    if (out === NONE) return NONE;
    const w = out as { s: string[]; p: string[]; v: number[] };
    return w.s.map((suId, i) => ({ suId, periodId: w.p[i], via: w.v[i] ? 'bounds' : 'class' }));
}

// ─── contemporary.ts ────────────────────────────────────────────────────────

export function nativeCanAddContemporaryPair(
    contemporary: unknown,
    sameAs: unknown,
    edges: Edge[],
    periods: Period[],
    a: ID,
    b: ID,
): ContemporaryValidationResult | RulesNone {
    if (!rulesActive(STAGE) || !isStr(a) || !isStr(b)) return NONE;
    const c = flatPairs(contemporary);
    const s = c && flatPairs(sameAs);
    const e = s && flatEdges(edges);
    const p = e && encodeMembers(periods);
    if (!c || !s || !e || !p) return NONE;
    const out = callRulesOp(RULES_OP.canAddContemporaryPair, { c, s, e, pk: p.pk, pm: p.pm, a, b });
    return out === NONE ? NONE : (out as ContemporaryValidationResult);
}

// ─── contemporaryEdges.ts ───────────────────────────────────────────────────

function timeWorldWire(tw: TimeWorld): { rep: string[]; e: string[] } | null {
    if (!isObj(tw)) return null;
    const rep = flatMap(tw.timeRep);
    const e = rep && flatEdges(tw.timeEdges);
    return rep && e ? { rep, e } : null;
}

export function nativeContemporaryEdgeConflict(
    tw: TimeWorld,
    from: ID,
    to: ID,
    extra: readonly { from: ID; to: ID }[],
): ContemporaryEdgeConflict | null | RulesNone {
    if (!rulesActive(STAGE) || !isStr(from) || !isStr(to)) return NONE;
    const base = timeWorldWire(tw);
    const p = base && flatPairs(tw.contemporaryPairs);
    const x = p && flatEdges(extra);
    if (!base || !p || !x) return NONE;
    const out = callRulesOp(RULES_OP.contemporaryEdgeConflict, { ...base, p, from, to, x });
    if (out === NONE) return NONE;
    if (out === null) return null;
    const w = out as { path: string[]; classes: string[][]; pairs: number[] };
    return { path: w.path, classes: w.classes, pairIds: w.pairs.map(i => tw.contemporaryPairs[i].id) };
}

export function nativeContemporaryBlockedCandidates(tw: TimeWorld, anchor: ID, direction: 'incoming' | 'outgoing', candidates: ID[]): Set<ID> | RulesNone {
    if (!rulesActive(STAGE) || !isStr(anchor) || !strList(candidates)) return NONE;
    if (direction !== 'incoming' && direction !== 'outgoing') return NONE;
    const base = timeWorldWire(tw);
    if (!base) return NONE;
    const out = callRulesOp(RULES_OP.contemporaryBlockedCandidates, { ...base, anchor, inc: direction === 'incoming', c: candidates });
    return out === NONE ? NONE : new Set(out as string[]);
}

// ─── groupPhases.ts ─────────────────────────────────────────────────────────

/** Relationen, Zeit-Paare und Gruppenphasen eines Stands; `withNames`: die Namen der Gruppenphasen müssen Zeichenketten sein. */
function phaseWorldWire(world: GroupPhaseWorld, withNames: boolean): Record<string, unknown> | null {
    if (!isObj(world) || !Array.isArray(world.groupPhases)) return null;
    const e = flatEdges(world.edges);
    const s = e && flatPairs(world.sameAs);
    const z = s && flatPairs(world.contemporary);
    const gc = z && flatPairs(world.groupPhaseContemporary);
    if (!e || !s || !z || !gc) return null;
    const n = world.groupPhases.length;
    const gi = new Array<string>(n);
    const gg = new Array<string>(n);
    const gm = new Array<string[]>(n);
    for (let i = 0; i < n; i++) {
        const p: unknown = world.groupPhases[i];
        if (!isObj(p) || !isStr(p.id) || !isStr(p.groupId) || !strList(p.members)) return null;
        if (withNames && !isStr(p.name)) return null;
        gi[i] = p.id;
        gg[i] = p.groupId;
        gm[i] = p.members;
    }
    return { e, s, z, gi, gg, gm, gc };
}

interface PhaseLabelWire {
    t: number;
    i: number[];
    s: string;
}

export function nativeFindGroupPhaseConflict(world: GroupPhaseWorld): GroupPhaseConflict | null | RulesNone {
    if (!rulesActive(STAGE)) return NONE;
    const base = phaseWorldWire(world, true);
    if (!base || !Array.isArray(world.sus) || !namesOk(world.sus)) return NONE;
    const sus = encodeSus(world.sus);
    const tree = sus && encodeTree(world.periods);
    const members = tree && encodeMembers(world.periods);
    if (!sus || !tree || !members) return NONE;
    const out = callRulesOp(RULES_OP.findGroupPhaseConflict, { ...base, sus, t: { ...tree, all: tree.ids }, pm: members.pm });
    if (out === NONE) return NONE;
    if (out === null) return null;
    const w = out as { k: number; sus: string[]; ei: number[]; ph: number[]; lab: PhaseLabelWire[]; n: number };

    const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
    const phaseName = (f: PhaseLabelWire) => (f.i.length > 0 ? f.i.map(i => world.groupPhases[i].name) : ['?']).join(' = ');
    const label = (f: PhaseLabelWire): string => {
        if (f.t === 1) return i18n.t('validation:groupPhases.head', { name: phaseName(f) });
        if (f.t === 2) return i18n.t('validation:groupPhases.foot', { name: phaseName(f) });
        const names = (f.i.length > 0 ? f.i.map(i => world.sus[i].name) : [f.s]).sort(byName);
        return names.length > 5 ? `${names.slice(0, 5).join(' = ')} = … (+${names.length - 5})` : names.join(' = ');
    };
    const phaseIds = w.ph.map(i => world.groupPhases[i].id);
    if (w.k === 0) {
        const edgeIds: ID[] = [];
        for (const i of w.ei) {
            const e = world.edges[i];
            if ('id' in e && typeof e.id === 'string') edgeIds.push(e.id);
        }
        return {
            kind: 'order',
            message: i18n.t('validation:groupPhases.orderConflict', { cycle: w.lab.map(label).join(' → ') }),
            sus: w.sus,
            edges: edgeIds,
            phaseIds,
        };
    }
    const names = w.lab.map(label).join(', ') + (w.n > 5 ? ` … (+${w.n - 5})` : '');
    return { kind: 'period', message: i18n.t('validation:groupPhases.periodConflict', { names }), sus: w.sus, edges: [], phaseIds };
}

export function nativeGroupPhaseBlockedCandidates(
    world: GroupPhaseWorld,
    anchor: ID,
    direction: 'incoming' | 'outgoing',
    candidates: ID[],
): Set<ID> | RulesNone {
    if (!rulesActive(STAGE) || !isStr(anchor) || !strList(candidates)) return NONE;
    if (direction !== 'incoming' && direction !== 'outgoing') return NONE;
    const base = phaseWorldWire(world, false);
    if (!base) return NONE;
    const out = callRulesOp(RULES_OP.groupPhaseBlockedCandidates, { ...base, anchor, inc: direction === 'incoming', c: candidates });
    return out === NONE ? NONE : new Set(out as string[]);
}

// ─── groupCascade.ts ────────────────────────────────────────────────────────

export function nativeFindEnclosedGroupCandidates(memberIds: Iterable<ID>, edges: { from: ID; to: ID }[], blockedIds: ReadonlySet<ID>): ID[] | RulesNone {
    if (!rulesActive(STAGE)) return NONE;
    if (!Array.isArray(memberIds) && !(memberIds instanceof Set)) return NONE;
    if (!(blockedIds instanceof Set)) return NONE;
    const m = [...(memberIds as Iterable<unknown>)];
    const b = [...(blockedIds as Set<unknown>)];
    if (!strList(m) || !strList(b)) return NONE;
    const e = flatEdges(edges);
    if (!e) return NONE;
    const out = callRulesOp(RULES_OP.findEnclosedGroupCandidates, { m, e, b });
    return out === NONE ? NONE : (out as ID[]);
}
