import type { Edge, ID, Period, SU, ZeitlosBounds } from '../types/domain';
import type { GroupBoundsCheck, SlotInterval } from './implicitBounds';
import type { LinkEnclosedSu } from './periodLinks';
import type { PeriodChronology, PeriodSpan, PeriodTreeNode } from './periodTree';
import type { IntrinsicBound, PeriodAssignmentResult, PeriodBounds, PeriodRemovalResult, PeriodReorderResult } from './periodValidation';
import type { RelationPeriodWitness } from './relationPeriods';
import { callRulesOp, flatEdges, RULES_NONE, RULES_OP, rulesActive } from './rulesEngine';

/**
 * REGELMODUL, STUFE 1 (2026-12-10): Perioden und Schranken — Brücke zu
 * `rules/src/chrono.rs` und `rules/src/periods.rs`.
 *
 * Jede Funktion hier prüft ihre Eingabe gegen den VERTRAG (Ids sind
 * Zeichenketten, Slots sichere ganze Zahlen, Listen sind Arrays, Tabellen sind
 * `Map`/`Set`) und gibt sonst `RULES_NONE` zurück — dann rechnet die
 * TypeScript-Fassung (`…Ts` in der jeweiligen Datei), und das Ergebnis ist
 * dasselbe wie vor dem Modul. Die Funktionen bauen aus der Antwort des Moduls
 * dieselben Objekte, die die TypeScript-Fassung liefert (gleiche Schlüssel,
 * gleiche Reihenfolge).
 */

export type RulesNone = typeof RULES_NONE;
const NONE: RulesNone = RULES_NONE;

/** Über dieser Zahl rechnet die TypeScript-Fassung (dort begrenzt die Aufruftiefe den Baum). */
const MAX_PERIODS = 2000;
/** Über dieser Zahl rechnet die TypeScript-Fassung (`Math.min(...liste)` hat dort eine Obergrenze). */
const MAX_CONFLICT_SUS = 50000;

const isStr = (v: unknown): v is string => typeof v === 'string';
/** Ganze Zahl, die JSON ohne Verlust trägt (−0 käme als 0 zurück). */
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && !Object.is(v, -0);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** Array aus Zeichenketten, ohne Lücken. */
export function strList(v: unknown): v is string[] {
    if (!Array.isArray(v)) return false;
    for (let i = 0; i < v.length; i++) if (typeof v[i] !== 'string') return false;
    return true;
}

// ─── Chronologie hin und zurück ─────────────────────────────────────────────

export interface ChronoWire {
    slots: string[];
    sk: string[];
    sv: number[];
    lk: string[];
    lv: number[];
    po: string[];
    fi: string[];
    fd: number[];
    fp: (string | null)[];
    fu: number[];
    fc: string[][];
    un: string[];
}

interface ChronoBuilt extends Omit<ChronoWire, 'lk' | 'lv'> {
    ln: string[];
    lc: string[][];
    ls: ([number, number] | null)[];
}

function spanWire(m: unknown): { k: string[]; v: number[] } | null {
    if (!(m instanceof Map)) return null;
    const k: string[] = [];
    const v: number[] = [];
    for (const [id, s] of m as Map<unknown, unknown>) {
        if (!isStr(id) || !isObj(s) || !isInt(s.lo) || !isInt(s.hi)) return null;
        k.push(id);
        v.push(s.lo, s.hi);
    }
    return { k, v };
}

/** `PeriodChronology` → Übertragungsform; null = außerhalb des Vertrags. */
export function encodeChrono(c: PeriodChronology): ChronoWire | null {
    if (!isObj(c) || !strList(c.slots) || !Array.isArray(c.flat)) return null;
    if (!(c.parentOf instanceof Map) || !(c.undated instanceof Set)) return null;
    const span = spanWire(c.span);
    const link = spanWire(c.linkSpan);
    if (!span || !link) return null;
    const po: string[] = [];
    for (const [child, parent] of c.parentOf as Map<unknown, unknown>) {
        if (!isStr(child) || !isStr(parent)) return null;
        po.push(child, parent);
    }
    const un: string[] = [];
    for (const id of c.undated as Set<unknown>) {
        if (!isStr(id)) return null;
        un.push(id);
    }
    const n = c.flat.length;
    const fi = new Array<string>(n);
    const fd = new Array<number>(n);
    const fp = new Array<string | null>(n);
    const fu = new Array<number>(n);
    const fc = new Array<string[]>(n);
    for (let i = 0; i < n; i++) {
        const node: unknown = c.flat[i];
        if (!isObj(node) || !isStr(node.id) || !isInt(node.depth) || !strList(node.childIds)) return null;
        if (node.parentId !== undefined && !isStr(node.parentId)) return null;
        fi[i] = node.id;
        fd[i] = node.depth;
        fp[i] = node.parentId ?? null;
        fu[i] = node.undated ? 1 : 0;
        fc[i] = node.childIds;
    }
    return { slots: c.slots, sk: span.k, sv: span.v, lk: link.k, lv: link.v, po, fi, fd, fp, fu, fc, un };
}

/** Antwort von `buildPeriodChronology` → `PeriodChronology` wie aus der TypeScript-Fassung. */
function decodeChrono(w: ChronoBuilt): PeriodChronology {
    const span = new Map<ID, PeriodSpan>();
    for (let i = 0; i < w.sk.length; i++) span.set(w.sk[i], { lo: w.sv[2 * i], hi: w.sv[2 * i + 1] });
    const parentOf = new Map<ID, ID>();
    for (let i = 0; i < w.po.length; i += 2) parentOf.set(w.po[i], w.po[i + 1]);
    const flat: PeriodTreeNode[] = new Array<PeriodTreeNode>(w.fi.length);
    for (let i = 0; i < w.fi.length; i++) {
        flat[i] = { id: w.fi[i], depth: w.fd[i], parentId: w.fp[i] ?? undefined, childIds: w.fc[i], ...(w.fu[i] ? { undated: true } : {}) };
    }
    const linkNext = new Map<ID, ID>();
    for (let i = 0; i < w.ln.length; i += 2) linkNext.set(w.ln[i], w.ln[i + 1]);
    const linkClassOf = new Map<ID, ID[]>();
    const linkSpan = new Map<ID, PeriodSpan>();
    for (let i = 0; i < w.lc.length; i++) {
        const cls = w.lc[i];
        const s = w.ls[i];
        for (const id of cls) {
            linkClassOf.set(id, cls);
            if (s) linkSpan.set(id, { lo: s[0], hi: s[1] });
        }
    }
    return { slots: w.slots, span, parentOf, flat, undated: new Set(w.un), linkNext, linkClassOf, linkSpan };
}

type TreePeriod = Pick<Period, 'id' | 'subPeriodIds' | 'undated' | 'linkedToNext'>;

/** Perioden-Baum (Id, Phasen, Merker); null = außerhalb des Vertrags. */
export function encodeTree(periods: readonly TreePeriod[]): { ids: string[]; sub: string[][]; fl: number[] } | null {
    if (!Array.isArray(periods) || periods.length > MAX_PERIODS) return null;
    const n = periods.length;
    const ids = new Array<string>(n);
    const sub = new Array<string[]>(n);
    const fl = new Array<number>(n);
    for (let i = 0; i < n; i++) {
        const p: unknown = periods[i];
        if (!isObj(p) || !isStr(p.id)) return null;
        const s = p.subPeriodIds;
        if (s !== undefined && s !== null && !strList(s)) return null;
        ids[i] = p.id;
        sub[i] = (s as string[] | null | undefined) ?? [];
        fl[i] = (p.undated === true ? 1 : 0) | (p.linkedToNext === true ? 2 : 0);
    }
    return { ids, sub, fl };
}

/** Perioden mit Mitgliedern in Listen-Reihenfolge; null = außerhalb des Vertrags. */
export function encodeMembers(periods: readonly Pick<Period, 'id' | 'members'>[]): { pk: string[]; pm: string[][] } | null {
    if (!Array.isArray(periods)) return null;
    const pk = new Array<string>(periods.length);
    const pm = new Array<string[]>(periods.length);
    for (let i = 0; i < periods.length; i++) {
        const p: unknown = periods[i];
        if (!isObj(p) || !isStr(p.id) || !strList(p.members)) return null;
        pk[i] = p.id;
        pm[i] = p.members;
    }
    return { pk, pm };
}

type BoundSu = Pick<SU, 'id' | 'youngerOrEqualPeriodId' | 'olderOrEqualPeriodId' | 'youngerBoundStrict' | 'olderBoundStrict'>;

export interface SusWire {
    s: string[];
    y: (string | null)[];
    o: (string | null)[];
    f: number[];
}

/** SUs mit Schranken-Attributen; null = außerhalb des Vertrags. */
export function encodeSus(sus: readonly BoundSu[]): SusWire | null {
    if (!Array.isArray(sus)) return null;
    const n = sus.length;
    const w: SusWire = { s: new Array<string>(n), y: new Array<string | null>(n), o: new Array<string | null>(n), f: new Array<number>(n) };
    for (let i = 0; i < n; i++) {
        const su: unknown = sus[i];
        if (!isObj(su) || !isStr(su.id)) return null;
        const y = su.youngerOrEqualPeriodId;
        const o = su.olderOrEqualPeriodId;
        if ((y !== undefined && y !== null && !isStr(y)) || (o !== undefined && o !== null && !isStr(o))) return null;
        w.s[i] = su.id;
        w.y[i] = y ?? null;
        w.o[i] = o ?? null;
        w.f[i] = (su.youngerBoundStrict ? 1 : 0) | (su.olderBoundStrict ? 2 : 0);
    }
    return w;
}

/** `Map<ID, ID>` flach `[schlüssel, wert, …]`; null = außerhalb des Vertrags. */
export function flatMap(m: unknown): string[] | null {
    if (!(m instanceof Map)) return null;
    const flat: string[] = [];
    for (const [k, v] of m as Map<unknown, unknown>) {
        if (!isStr(k) || !isStr(v)) return null;
        flat.push(k, v);
    }
    return flat;
}

/** Intrinsische Schranken; `{}` = nicht übergeben, null = außerhalb des Vertrags. */
function encodeIntrinsic(m: Map<ID, IntrinsicBound> | undefined): { ik?: string[]; iv?: (number | null)[] } | null {
    if (m === undefined || m === null) return {};
    if (!(m instanceof Map)) return null;
    const ik: string[] = [];
    const iv: (number | null)[] = [];
    for (const [k, b] of m as Map<unknown, unknown>) {
        if (!isStr(k) || !isObj(b)) return null;
        if ((b.min !== undefined && !isInt(b.min)) || (b.max !== undefined && !isInt(b.max))) return null;
        ik.push(k);
        iv.push((b.min as number | undefined) ?? null, (b.max as number | undefined) ?? null);
    }
    return { ik, iv };
}

interface PairsWire {
    k: string[];
    v: (number | null)[];
}

// ─── periodTree.ts ──────────────────────────────────────────────────────────

export function nativeBuildPeriodChronology(periods: Period[], allIds: ID[]): PeriodChronology | RulesNone {
    if (!rulesActive(1)) return NONE;
    const tree = encodeTree(periods);
    if (!tree || !strList(allIds)) return NONE;
    const out = callRulesOp(RULES_OP.buildPeriodChronology, { ...tree, all: allIds });
    return out === NONE ? NONE : decodeChrono(out as ChronoBuilt);
}

export function nativePeriodLinkCandidate(chrono: PeriodChronology, id: ID): ID | undefined | RulesNone {
    if (!rulesActive(1) || !isStr(id)) return NONE;
    const c = encodeChrono(chrono);
    if (!c) return NONE;
    const out = callRulesOp(RULES_OP.periodLinkCandidate, { c, id });
    return out === NONE ? NONE : ((out as string | null) ?? undefined);
}

export type SubPeriodCheck = { ok: true } | { ok: false; reason: 'self' | 'already-child' | 'has-parent' | 'cycle' | 'unknown' };

export function nativeCanAddSubPeriod(periods: Period[], parentId: ID, childId: ID): SubPeriodCheck | RulesNone {
    if (!rulesActive(1) || !isStr(parentId) || !isStr(childId)) return NONE;
    const tree = encodeTree(periods);
    if (!tree) return NONE;
    const out = callRulesOp(RULES_OP.canAddSubPeriod, { ids: tree.ids, sub: tree.sub, parent: parentId, child: childId });
    return out === NONE ? NONE : (out as SubPeriodCheck);
}

// ─── periodValidation.ts ────────────────────────────────────────────────────

export function nativeIntrinsicPeriodBounds(sus: readonly BoundSu[], chrono: PeriodChronology): Map<ID, IntrinsicBound> | RulesNone {
    if (!rulesActive(1)) return NONE;
    const c = encodeChrono(chrono);
    const s = c && encodeSus(sus);
    if (!c || !s) return NONE;
    const out = callRulesOp(RULES_OP.intrinsicPeriodBounds, { c, sus: s });
    if (out === NONE) return NONE;
    const w = out as PairsWire;
    const map = new Map<ID, IntrinsicBound>();
    for (let i = 0; i < w.k.length; i++) map.set(w.k[i], { min: w.v[2 * i] ?? undefined, max: w.v[2 * i + 1] ?? undefined });
    return map;
}

/** Gemeinsame Eingabe von Schranken-Rechnung, Zuweisen, Lösen, Kaskade, Verstößen. */
function boundsInput(chrono: PeriodChronology, suToPeriod: Map<ID, ID>, edges: readonly Pick<Edge, 'from' | 'to'>[]): { c: ChronoWire; sp: string[]; e: string[] } | null {
    const c = encodeChrono(chrono);
    if (!c) return null;
    const sp = flatMap(suToPeriod);
    if (!sp) return null;
    const e = flatEdges(edges);
    return e ? { c, sp, e } : null;
}

export function nativeComputePeriodBounds(
    chrono: PeriodChronology,
    suToPeriod: Map<ID, ID>,
    edges: Edge[],
    intrinsic?: Map<ID, IntrinsicBound>,
): Map<ID, PeriodBounds> | RulesNone {
    if (!rulesActive(1)) return NONE;
    const base = boundsInput(chrono, suToPeriod, edges);
    const intr = base && encodeIntrinsic(intrinsic);
    if (!base || !intr) return NONE;
    const out = callRulesOp(RULES_OP.computePeriodBounds, { ...base, ...intr });
    if (out === NONE) return NONE;
    const w = out as PairsWire;
    const map = new Map<ID, PeriodBounds>();
    for (let i = 0; i < w.k.length; i++) map.set(w.k[i], { younger: w.v[2 * i], older: w.v[2 * i + 1] });
    return map;
}

export function nativeCanAssignSuToPeriod(
    suId: ID,
    targetPeriodId: ID,
    chrono: PeriodChronology,
    suToPeriod: Map<ID, ID>,
    edges: Edge[],
    intrinsic?: Map<ID, IntrinsicBound>,
): PeriodAssignmentResult | RulesNone {
    if (!rulesActive(1) || !isStr(suId) || !isStr(targetPeriodId)) return NONE;
    const base = boundsInput(chrono, suToPeriod, edges);
    const intr = base && encodeIntrinsic(intrinsic);
    if (!base || !intr) return NONE;
    const out = callRulesOp(RULES_OP.canAssignSuToPeriod, { ...base, ...intr, su: suId, p: targetPeriodId });
    return out === NONE ? NONE : (out as PeriodAssignmentResult);
}

export function nativeCanRemoveSuFromPeriod(suId: ID, chrono: PeriodChronology, suToPeriod: Map<ID, ID>, edges: Edge[]): PeriodRemovalResult | RulesNone {
    if (!rulesActive(1) || !isStr(suId)) return NONE;
    const base = boundsInput(chrono, suToPeriod, edges);
    if (!base) return NONE;
    const out = callRulesOp(RULES_OP.canRemoveSuFromPeriod, { ...base, su: suId });
    return out === NONE ? NONE : (out as PeriodRemovalResult);
}

export function nativeCanReorderPeriod(
    periodId: ID,
    direction: 'up' | 'down',
    chrono: PeriodChronology,
    periodById: Record<ID, { members: ID[]; subPeriodIds?: ID[] }>,
    edges: Edge[],
): PeriodReorderResult | RulesNone {
    if (!rulesActive(1) || !isStr(periodId) || !isObj(periodById) || Array.isArray(periodById)) return NONE;
    const c = encodeChrono(chrono);
    const e = c && flatEdges(edges);
    if (!c || !e) return NONE;
    const pk: string[] = [];
    const pm: string[][] = [];
    const ps: string[][] = [];
    for (const key of Object.keys(periodById)) {
        const v: unknown = periodById[key];
        if (v === undefined || v === null) continue;
        if (!isObj(v)) return NONE;
        const members = v.members ?? [];
        const sub = v.subPeriodIds ?? [];
        if (!strList(members) || !strList(sub)) return NONE;
        pk.push(key);
        pm.push(members);
        ps.push(sub);
    }
    // Die Vorlage liest `periodById[id]` — das findet auch Geerbtes
    // (`__proto__`, `constructor`, `toString` …) und nicht Aufzählbares. Das
    // Modul kennt nur die eigenen aufzählbaren Einträge: jede Id, die die
    // Vorlage nachschlagen kann und die anders aufgelöst würde → TypeScript.
    const inherited = (id: unknown): boolean =>
        typeof id === 'string' && !Object.prototype.propertyIsEnumerable.call(periodById, id) && (periodById as Record<string, unknown>)[id] !== undefined;
    if (inherited(periodId)) return NONE;
    for (const n of chrono.flat) if (inherited(n.id)) return NONE;
    for (const sub of ps) for (const id of sub) if (inherited(id)) return NONE;
    const out = callRulesOp(RULES_OP.canReorderPeriod, { c, id: periodId, up: direction === 'up', down: direction === 'down', pk, pm, ps, e });
    return out === NONE ? NONE : (out as PeriodReorderResult);
}

export function nativeFindCascadePeriodNodes(suId: ID, periodId: ID, chrono: PeriodChronology, suToPeriod: Map<ID, ID>, edges: Edge[]): ID[] | RulesNone {
    if (!rulesActive(1) || !isStr(suId) || !isStr(periodId)) return NONE;
    const base = boundsInput(chrono, suToPeriod, edges);
    if (!base) return NONE;
    const out = callRulesOp(RULES_OP.findCascadePeriodNodes, { ...base, su: suId, p: periodId });
    return out === NONE ? NONE : (out as ID[]);
}

// ─── periodLinks.ts ─────────────────────────────────────────────────────────

export function nativeFindPeriodViolations(chrono: PeriodChronology, suToPeriod: Map<ID, ID>, edges: Edge[], sus: readonly BoundSu[]): Set<ID> | RulesNone {
    if (!rulesActive(1)) return NONE;
    const base = boundsInput(chrono, suToPeriod, edges);
    const s = base && encodeSus(sus);
    if (!base || !s) return NONE;
    const out = callRulesOp(RULES_OP.findPeriodViolations, { ...base, sus: s });
    return out === NONE ? NONE : new Set(out as ID[]);
}

export function nativeFindLinkEnclosedSus(
    chrono: PeriodChronology,
    periods: readonly Period[],
    linkClass: ID[],
    edges: Edge[],
    timePairs: readonly { a: ID; b: ID }[],
): LinkEnclosedSu[] | RulesNone {
    if (!rulesActive(1) || !strList(linkClass) || !Array.isArray(timePairs)) return NONE;
    const c = encodeChrono(chrono);
    const members = c && encodeMembers(periods);
    const e = members && flatEdges(edges);
    if (!c || !members || !e) return NONE;
    const tp = new Array<string>(timePairs.length * 2);
    for (let i = 0; i < timePairs.length; i++) {
        const p: unknown = timePairs[i];
        if (!isObj(p) || !isStr(p.a) || !isStr(p.b)) return NONE;
        tp[2 * i] = p.a;
        tp[2 * i + 1] = p.b;
    }
    const out = callRulesOp(RULES_OP.findLinkEnclosedSus, { c, ...members, cls: linkClass, e, tp });
    if (out === NONE) return NONE;
    const w = out as { s: string[]; f: (string | null)[]; t: string[] };
    return w.s.map((suId, i): LinkEnclosedSu => {
        const from = w.f[i];
        return from === null ? { suId, targetId: w.t[i] } : { suId, fromPeriodId: from, targetId: w.t[i] };
    });
}

// ─── relationPeriods.ts ─────────────────────────────────────────────────────

export interface RelationPeriodFacts {
    younger: RelationPeriodWitness[];
    older: RelationPeriodWitness[];
    pair: { a: ID; b: ID };
}

interface WitnessWire {
    s: string[];
    p: (string | null)[];
    v: (number | null)[];
}

function decodeWitnesses(w: WitnessWire): RelationPeriodWitness[] {
    return w.s.map((suId, i) => {
        const wit: RelationPeriodWitness = { suId, lo: w.v[2 * i] ?? -Infinity, hi: w.v[2 * i + 1] ?? Infinity };
        const period = w.p[i];
        if (period !== null) wit.periodId = period;
        return wit;
    });
}

/** Zeugen und erstes Paar des Widerspruchs (ohne Meldungstext); null = kein Widerspruch. */
export function nativeFindRelationPeriodConflict(
    base: { sus: readonly BoundSu[]; periods: readonly Pick<Period, 'id' | 'members'>[]; chrono: PeriodChronology },
    edges: readonly Pick<Edge, 'from' | 'to'>[],
    rep: Map<ID, ID>,
    from: ID,
    to: ID,
): RelationPeriodFacts | null | RulesNone {
    if (!rulesActive(1) || !isObj(base) || !isStr(from) || !isStr(to)) return NONE;
    if (!Array.isArray(base.sus) || base.sus.length > MAX_CONFLICT_SUS) return NONE;
    const members = encodeMembers(base.periods);
    const c = members && encodeChrono(base.chrono);
    const sus = c && encodeSus(base.sus);
    const e = sus && flatEdges(edges);
    const r = e && flatMap(rep);
    if (!members || !c || !sus || !e || !r) return NONE;
    const out = callRulesOp(RULES_OP.findRelationPeriodConflict, { c, sus, ...members, e, rep: r, from, to });
    if (out === NONE) return NONE;
    if (out === null) return null;
    const w = out as { younger: WitnessWire; older: WitnessWire; a: string; b: string };
    return { younger: decodeWitnesses(w.younger), older: decodeWitnesses(w.older), pair: { a: w.a, b: w.b } };
}

// ─── implicitBounds.ts ──────────────────────────────────────────────────────

/** `ZeitlosBounds` → Übertragungsform; null im Feld `b` = keine Angabe; undefined = außerhalb des Vertrags. */
function encodeZeitlos(b: ZeitlosBounds | undefined): { o: string | null; os: boolean; y: string | null; ys: boolean } | null | undefined {
    if (b === undefined || b === null) return null;
    if (!isObj(b)) return undefined;
    const o: unknown = b.olderOrEqualPeriodId;
    const y: unknown = b.youngerOrEqualPeriodId;
    if ((o !== undefined && o !== null && !isStr(o)) || (y !== undefined && y !== null && !isStr(y))) return undefined;
    return { o: (o as string | null | undefined) ?? null, os: !!b.olderBoundStrict, y: (y as string | null | undefined) ?? null, ys: !!b.youngerBoundStrict };
}

/** Antwort `[älter/gleich, jünger/gleich]` → `ZeitlosBounds` wie `boundsFromSlots`. */
function decodeZeitlos(pair: [string | null, string | null]): ZeitlosBounds | undefined {
    const out: ZeitlosBounds = {};
    if (pair[0] !== null) out.olderOrEqualPeriodId = pair[0];
    if (pair[1] !== null) out.youngerOrEqualPeriodId = pair[1];
    return out.olderOrEqualPeriodId === undefined && out.youngerOrEqualPeriodId === undefined ? undefined : out;
}

export function nativeBoundPeriodForSlot(chrono: PeriodChronology, side: 'younger' | 'older', slot: number): ID | undefined | RulesNone {
    if (!rulesActive(1) || !isInt(slot)) return NONE;
    const c = encodeChrono(chrono);
    if (!c) return NONE;
    const out = callRulesOp(RULES_OP.boundPeriodForSlot, { c, y: side === 'younger', slot });
    return out === NONE ? NONE : ((out as string | null) ?? undefined);
}

export function nativeBoundsInterval(bounds: ZeitlosBounds | undefined, chrono: PeriodChronology): SlotInterval | RulesNone {
    if (!rulesActive(1)) return NONE;
    const b = encodeZeitlos(bounds);
    const c = b !== undefined && encodeChrono(chrono);
    if (b === undefined || !c) return NONE;
    const out = callRulesOp(RULES_OP.boundsInterval, { c, b });
    if (out === NONE) return NONE;
    const [lo, hi] = out as [number, number];
    return { lo, hi };
}

export function nativeBoundsFromSlots(chrono: PeriodChronology, lo: number | null, hi: number | null): ZeitlosBounds | undefined | RulesNone {
    if (!rulesActive(1) || (lo !== null && !isInt(lo)) || (hi !== null && !isInt(hi))) return NONE;
    const c = encodeChrono(chrono);
    if (!c) return NONE;
    const out = callRulesOp(RULES_OP.boundsFromSlots, { c, lo, hi });
    return out === NONE ? NONE : decodeZeitlos(out as [string | null, string | null]);
}

/** Schranken der Mitglieder flach `[younger0, older0, …]`; null = außerhalb des Vertrags. */
function memberBounds(memberIds: readonly ID[], suBounds: ReadonlyMap<ID, PeriodBounds>): (number | null)[] | null {
    if (!Array.isArray(memberIds) || !(suBounds instanceof Map)) return null;
    const m = new Array<number | null>(memberIds.length * 2);
    for (let i = 0; i < memberIds.length; i++) {
        const b: unknown = suBounds.get(memberIds[i]);
        if (b !== undefined && b !== null && !isObj(b)) return null;
        const younger: unknown = b?.younger;
        const older: unknown = b?.older;
        if ((younger !== undefined && younger !== null && !isInt(younger)) || (older !== undefined && older !== null && !isInt(older))) return null;
        m[2 * i] = (younger as number | null | undefined) ?? null;
        m[2 * i + 1] = (older as number | null | undefined) ?? null;
    }
    return m;
}

export function nativeImplicitGroupBounds(memberIds: readonly ID[], suBounds: ReadonlyMap<ID, PeriodBounds>, chrono: PeriodChronology): ZeitlosBounds | undefined | RulesNone {
    if (!rulesActive(1)) return NONE;
    const m = memberBounds(memberIds, suBounds);
    const c = m && encodeChrono(chrono);
    if (!m || !c) return NONE;
    const out = callRulesOp(RULES_OP.implicitGroupBounds, { c, m });
    if (out === NONE) return NONE;
    return out === null ? undefined : decodeZeitlos(out as [string | null, string | null]);
}

export function nativeCheckGroupBounds(
    bounds: ZeitlosBounds | undefined,
    memberIds: readonly ID[],
    suBounds: ReadonlyMap<ID, PeriodBounds>,
    chrono: PeriodChronology,
): GroupBoundsCheck | RulesNone {
    if (!rulesActive(1) || !strList(memberIds)) return NONE;
    // `!bounds` der Vorlage: jede „falsche" Angabe heißt „keine Schranken".
    const b = bounds ? encodeZeitlos(bounds) : null;
    const m = b !== undefined && memberBounds(memberIds, suBounds);
    const c = m && encodeChrono(chrono);
    if (b === undefined || !m || !c) return NONE;
    const out = callRulesOp(RULES_OP.checkGroupBounds, { c, b, ids: memberIds, m });
    return out === NONE ? NONE : (out as GroupBoundsCheck);
}
