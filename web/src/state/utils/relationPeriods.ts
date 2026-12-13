/**
 * DATIERUNGS-WIDERSPRUCH DURCH EINE NEUE RELATION (2026-10-31: eine
 * neue Relation, die eine Datierung ohne Gleichsetzung widersprüchlich macht,
 * muss die App erkennen): bis dahin kannte die Relations-
 * Prüfung Perioden nur über die Gleichsetzungs-Prüfung (`sameAsPeriods.ts`).
 *
 * Rein, O(V+E) je Prüfung: über der geplanten Relation from → to (from =
 * jünger) liegen alle SUs, die `from` erreichen (jüngere Seite U, inkl.
 * from), darunter alle von `to` erreichbaren (ältere Seite L, inkl. to).
 * Jede datierte SU hat ein Intervall auf der Slot-Skala (Zuweisung ∩
 * Schranken; Gleichsetzungs-Klasse = Schnitt ihrer Mitglieder). Widerspruch,
 * wenn eine SU der jüngeren Seite ÄLTER datiert ist als eine der älteren
 * (lo(a) > hi(b)). Paare, die schon VOR der Relation verbunden waren
 * (a erreicht b im alten Graphen), sind Altfehler der Daten und zählen nicht.
 * Gemeldet werden die Zeugen beider Seiten — die Maßnahme „Zuweisung lösen"
 * baut das SU-Panel daraus.
 */

import { i18n } from '../../i18n';
import type { Edge, ID, Period, SU } from '../types/domain';
import type { PeriodChronology } from './periodTree';
import { intrinsicPeriodBoundsTs } from './periodValidation';
import { RULES_NONE } from './rulesEngine';
import { nativeFindRelationPeriodConflict } from './rulesPeriods';

export interface RelationPeriodWitness {
    /** Vertreter-Id (Gleichsetzungs-Klasse) bzw. SU-Id. */
    suId: ID;
    /** Zugewiesene Periode des Vertreters bzw. eines Mitglieds; fehlt bei reiner Schranke. */
    periodId?: ID;
    lo: number;
    hi: number;
}

export interface RelationPeriodConflict {
    /** Jüngere Seite (über `from`), älter datiert als eine SU der älteren Seite. */
    younger: RelationPeriodWitness[];
    /** Ältere Seite (unter `to`), jünger datiert als eine SU der jüngeren Seite. */
    older: RelationPeriodWitness[];
    /** Erstes widersprüchliches Paar (a jünger, b älter). */
    pair: { a: ID; b: ID };
    /** Klartext für Meldungen. */
    message: string;
}

export interface RelationPeriodBase {
    sus: SU[];
    periods: Pick<Period, 'id' | 'name' | 'members'>[];
    chrono: PeriodChronology;
}

/** Datierungs-Intervall je Vertreter (Zuweisung ∩ Schranken, Klasse = Schnitt der Mitglieder). */
function intervals(base: RelationPeriodBase, rep: Map<ID, ID>): Map<ID, RelationPeriodWitness> {
    const out = new Map<ID, RelationPeriodWitness>();
    const bounds = intrinsicPeriodBoundsTs(base.sus, base.chrono);
    const suToPeriod = new Map<ID, ID>();
    for (const p of base.periods) for (const m of p.members) if (!suToPeriod.has(m)) suToPeriod.set(m, p.id);
    const take = (id: ID, lo: number | undefined, hi: number | undefined, periodId?: ID) => {
        if (lo === undefined && hi === undefined) return;
        const r = rep.get(id) ?? id;
        const cur = out.get(r) ?? { suId: r, lo: -Infinity, hi: Infinity };
        if (lo !== undefined && lo > cur.lo) cur.lo = lo;
        if (hi !== undefined && hi < cur.hi) cur.hi = hi;
        if (periodId !== undefined && cur.periodId === undefined) cur.periodId = periodId;
        out.set(r, cur);
    };
    for (const su of base.sus) {
        const pid = suToPeriod.get(su.id);
        const span = pid === undefined ? undefined : base.chrono.span.get(pid);
        if (span) take(su.id, span.lo, span.hi, pid);
        const b = bounds.get(su.id);
        if (b) take(su.id, b.min, b.max);
    }
    return out;
}

function reach(adj: Map<ID, ID[]>, start: ID): Set<ID> {
    const seen = new Set<ID>([start]);
    const stack = [start];
    while (stack.length > 0) {
        for (const n of adj.get(stack.pop()!) ?? []) {
            if (!seen.has(n)) { seen.add(n); stack.push(n); }
        }
    }
    return seen;
}

/**
 * Widerspruch der geplanten Relation `from → to` (Vertreter-Ids) gegen die
 * Datierungen; `edges` = kollabierte Kanten OHNE die geplante.
 */
export function findRelationPeriodConflict(
    base: RelationPeriodBase,
    edges: Pick<Edge, 'from' | 'to'>[],
    rep: Map<ID, ID>,
    from: ID,
    to: ID,
): RelationPeriodConflict | null {
    const native = nativeFindRelationPeriodConflict(base, edges, rep, from, to);
    if (native === RULES_NONE) return findRelationPeriodConflictTs(base, edges, rep, from, to);
    if (native === null) return null;
    const { younger, older, pair } = native;
    return describeConflict(base, younger, older, pair, younger.find(w => w.suId === pair.a), older.find(w => w.suId === pair.b));
}

/** Meldungstext zum Widerspruch — gemeinsam für Modul und TypeScript-Fassung. */
function describeConflict(
    base: RelationPeriodBase,
    younger: RelationPeriodWitness[],
    older: RelationPeriodWitness[],
    pair: { a: ID; b: ID },
    witnessA: RelationPeriodWitness | undefined,
    witnessB: RelationPeriodWitness | undefined,
): RelationPeriodConflict {
    const name = (id: ID) => base.sus.find(s => s.id === id)?.name ?? id;
    const periodName = (w: RelationPeriodWitness | undefined) =>
        w?.periodId !== undefined
            ? base.periods.find(p => p.id === w.periodId)?.name ?? w.periodId
            : i18n.t('validation:relationPeriod.byBound');
    const extra = younger.length * older.length - 1;
    return {
        younger,
        older,
        pair,
        message: i18n.t('validation:relationPeriod.message', {
            a: name(pair.a), pa: periodName(witnessA), b: name(pair.b), pb: periodName(witnessB),
        }) + (extra > 0 ? i18n.t('validation:relationPeriod.more', { count: extra }) : ''),
    };
}

/** TypeScript-Fassung von `findRelationPeriodConflict`. */
export function findRelationPeriodConflictTs(
    base: RelationPeriodBase,
    edges: Pick<Edge, 'from' | 'to'>[],
    rep: Map<ID, ID>,
    from: ID,
    to: ID,
): RelationPeriodConflict | null {
    if (base.periods.length === 0) return null;
    const iv = intervals(base, rep);
    if (iv.size === 0) return null;
    const fwd = new Map<ID, ID[]>();
    const back = new Map<ID, ID[]>();
    for (const e of edges) {
        (fwd.get(e.from) ?? fwd.set(e.from, []).get(e.from)!).push(e.to);
        (back.get(e.to) ?? back.set(e.to, []).get(e.to)!).push(e.from);
    }
    const upper = [...reach(back, from)].map(id => iv.get(id)).filter((w): w is RelationPeriodWitness => !!w);
    const lower = [...reach(fwd, to)].map(id => iv.get(id)).filter((w): w is RelationPeriodWitness => !!w);
    if (upper.length === 0 || lower.length === 0) return null;
    const minHiLower = Math.min(...lower.map(w => w.hi));
    const maxLoUpper = Math.max(...upper.map(w => w.lo));
    if (maxLoUpper <= minHiLower) return null;
    // Nur Paare, die erst durch die neue Relation verbunden werden.
    const reachCache = new Map<ID, Set<ID>>();
    const already = (a: ID, b: ID) => {
        let r = reachCache.get(a);
        if (!r) { r = reach(fwd, a); reachCache.set(a, r); }
        return r.has(b);
    };
    const younger: RelationPeriodWitness[] = [];
    const older = new Map<ID, RelationPeriodWitness>();
    let pair: { a: ID; b: ID } | null = null;
    for (const a of upper) {
        if (a.lo <= minHiLower) continue;
        let hit = false;
        for (const b of lower) {
            if (b.hi >= a.lo || already(a.suId, b.suId)) continue;
            hit = true;
            older.set(b.suId, b);
            if (!pair) pair = { a: a.suId, b: b.suId };
        }
        if (hit) younger.push(a);
    }
    if (!pair) return null;
    return describeConflict(base, younger, [...older.values()], pair, iv.get(pair.a), iv.get(pair.b));
}
