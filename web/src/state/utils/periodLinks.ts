/**
 * ZEITLICHE VALIDIERUNG VERKNÜPFTER SUBPHASEN (2026-10-08).
 * Rein, ohne Store.
 *
 * Eine Verknüpfung (`Period.linkedToNext`) ist seit layer-engine 3.0.0
 * phasenerhaltend: jede Klassen-Phase behält ihre Spanne, nur Schranken auf
 * eine Klassen-Phase beziehen sich auf den ganzen Block (`linkSpan`) — „jünger
 * als C3.1" zählt danach ab dem Beginn von C2.3. Das Verknüpfen, Lösen oder
 * jede Baum-Änderung, die den Partner verschiebt, kann bestehende Zuweisungen
 * widersprüchlich machen. Darum: Widersprüche VORHER/NACHHER vergleichen,
 * gemeldet wird nur, was die Änderung verursacht.
 *
 * Zweiter Teil: SUs auf Pfaden ZWISCHEN Mitgliedern verschiedener Klassen-
 * Phasen gehören zur Klasse (Engine: implizite Mitglieder). Unzugewiesene und
 * solche, die nur an einer Mutter (Periode / Mutter-Phase) hängen, schlägt
 * `findLinkEnclosedSus` zur Übernahme vor; was nur räumlich zwischen den
 * Blöcken stünde, rückt die Engine über oder unter den verknüpften Block.
 */

import type { Edge, ID, Period, SU } from '../types/domain';
import { buildPeriodChronology, type PeriodChronology } from './periodTree';
import { computePeriodBoundsTs, intrinsicPeriodBoundsTs } from './periodValidation';
import { RULES_NONE } from './rulesEngine';
import { nativeFindLinkEnclosedSus, nativeFindPeriodViolations } from './rulesPeriods';
import { findSameAsPeriodConflicts } from './sameAsPeriods';

type BoundSu = Pick<SU, 'id' | 'name' | 'youngerOrEqualPeriodId' | 'olderOrEqualPeriodId' | 'youngerBoundStrict' | 'olderBoundStrict'>;

/** suId → periodId (erste Zuweisung gewinnt, wie `buildSuToPeriod`). */
export function suToPeriodOf(periods: readonly Period[]): Map<ID, ID> {
    const out = new Map<ID, ID>();
    for (const p of periods) for (const m of p.members) if (!out.has(m)) out.set(m, p.id);
    return out;
}

/**
 * Zugewiesene SUs, deren Zuweisung außerhalb dessen liegt, was Relationen und
 * Schranken erlauben (dieselbe Rechnung wie `canAssignSuToPeriod`), samt
 * SUs, deren eigene Schranken leer werden. Nicht datierende Zuweisungen zählen nicht.
 */
export function findPeriodViolations(
    chrono: PeriodChronology,
    suToPeriod: Map<ID, ID>,
    edges: Edge[],
    sus: readonly BoundSu[],
): Set<ID> {
    const native = nativeFindPeriodViolations(chrono, suToPeriod, edges, sus);
    return native !== RULES_NONE ? native : findPeriodViolationsTs(chrono, suToPeriod, edges, sus);
}

/** TypeScript-Fassung von `findPeriodViolations`. */
export function findPeriodViolationsTs(
    chrono: PeriodChronology,
    suToPeriod: Map<ID, ID>,
    edges: Edge[],
    sus: readonly BoundSu[],
): Set<ID> {
    const intrinsic = intrinsicPeriodBoundsTs([...sus], chrono);
    const bounds = computePeriodBoundsTs(chrono, suToPeriod, edges, intrinsic);
    const out = new Set<ID>();
    for (const [suId, b] of bounds) {
        if (b.younger !== null && b.older !== null && b.younger > b.older) { out.add(suId); continue; }
        const pid = suToPeriod.get(suId);
        const span = pid === undefined ? undefined : chrono.span.get(pid);
        if (!span) continue;
        if ((b.younger !== null && span.hi < b.younger) || (b.older !== null && span.lo > b.older)) out.add(suId);
    }
    return out;
}

/**
 * Widersprüche über ZEIT-KLASSEN (Gleichsetzungen + Zeitgleichheiten = eine
 * Einheit, wie in `groupPhases.ts`): dieselbe Rechnung wie für
 * Gleichsetzungen (`findSameAsPeriodConflicts`, zusammengefasster Graph),
 * Ergebnis als Schlüssel je Konflikt → betroffene SUs.
 */
function timeClassConflicts(
    chrono: PeriodChronology,
    periods: readonly Period[],
    edges: Edge[],
    sus: readonly BoundSu[],
    timePairs: readonly { a: ID; b: ID }[],
): Map<string, ID[]> {
    const out = new Map<string, ID[]>();
    if (timePairs.length === 0) return out;
    const conflicts = findSameAsPeriodConflicts({ sus: [...sus], edges, periods: [...periods], sameAs: [...timePairs], chrono });
    for (const c of conflicts) {
        const key = `${c.kind}|${[...c.members].sort().join(',')}|${c.assignments.map(a => `${a.suId}:${a.periodId}`).sort().join(',')}`;
        out.set(key, c.culprits.length > 0 ? c.culprits : c.members);
    }
    return out;
}

/**
 * Widersprüche, die die Perioden-Änderung `before` → `after` NEU erzeugt
 * (SU-Ids). Beide Listen in Chronologie-Reihenfolge (`allIds`). `timePairs`
 * = Gleichsetzungs- und Zeitgleich-Paare: ihre Klassen zählen als EINE
 * Einheit (Relationen gemeinsam, eine Datierung).
 */
export function newPeriodViolations(
    before: readonly Period[],
    after: readonly Period[],
    edges: Edge[],
    sus: readonly BoundSu[],
    timePairs: readonly { a: ID; b: ID }[] = [],
): ID[] {
    const chronoB = buildPeriodChronology([...before], before.map(p => p.id));
    const chronoA = buildPeriodChronology([...after], after.map(p => p.id));
    const old = findPeriodViolations(chronoB, suToPeriodOf(before), edges, sus);
    const now = findPeriodViolations(chronoA, suToPeriodOf(after), edges, sus);
    const out = new Set([...now].filter(id => !old.has(id)));
    const oldC = timeClassConflicts(chronoB, before, edges, sus, timePairs);
    for (const [key, ids] of timeClassConflicts(chronoA, after, edges, sus, timePairs)) {
        if (!oldC.has(key)) for (const id of ids) out.add(id);
    }
    return [...out];
}

/** Gibt es irgendwo eine Verknüpfung? (sonst ändert eine Baum-Aktion daran nichts) */
export const hasPeriodLinks = (periods: readonly Period[]) => periods.some(p => p.linkedToNext);

export interface LinkEnclosedSu {
    suId: ID;
    /** Bisherige Zuweisung (Mutter der Klasse) oder undefined. */
    fromPeriodId?: ID;
    /** Vorgeschlagene Klassen-Phase. */
    targetId: ID;
}

/**
 * SUs auf gerichteten Pfaden zwischen Mitgliedern VERSCHIEDENER Phasen der
 * Klasse `linkClass` (Mitglieder samt Subphasen), die selbst nicht zur Klasse
 * gehören und übernommen werden können: unzugewiesen oder an einem Vorfahren
 * einer Klassen-Phase. Ziel: die Klassen-Phase unter dieser Mutter, sonst die
 * erste der Klasse. Andere Zuweisungen auf solchen Pfaden sind schon vor der
 * Verknüpfung Widersprüche (die Spanne dazwischen gehört allein der Klasse).
 */
export function findLinkEnclosedSus(
    chrono: PeriodChronology,
    periods: readonly Period[],
    linkClass: ID[],
    edges: Edge[],
    /** Gleichsetzungs- + Zeitgleich-Paare: Klassen zählen als EIN Knoten. */
    timePairs: readonly { a: ID; b: ID }[] = [],
): LinkEnclosedSu[] {
    const native = nativeFindLinkEnclosedSus(chrono, periods, linkClass, edges, timePairs);
    return native !== RULES_NONE ? native : findLinkEnclosedSusTs(chrono, periods, linkClass, edges, timePairs);
}

/** TypeScript-Fassung von `findLinkEnclosedSus`. */
export function findLinkEnclosedSusTs(
    chrono: PeriodChronology,
    periods: readonly Period[],
    linkClass: ID[],
    edges: Edge[],
    timePairs: readonly { a: ID; b: ID }[] = [],
): LinkEnclosedSu[] {
    // Zeit-Klassen zusammenfassen (Union-Find): Pfade laufen über die Klasse.
    const parent = new Map<ID, ID>();
    const find = (x: ID): ID => {
        let r = x;
        while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
        parent.set(x, r);
        return r;
    };
    for (const p of timePairs) {
        const a = find(p.a), b = find(p.b);
        if (a !== b) parent.set(b, a);
    }
    const classMembers = new Map<ID, ID[]>();
    for (const x of parent.keys()) {
        const r = find(x);
        const l = classMembers.get(r);
        if (l) { if (!l.includes(x)) l.push(x); } else classMembers.set(r, [x]);
    }
    const expand = (r: ID): ID[] => classMembers.get(r) ?? [r];
    const byId = new Map(periods.map(p => [p.id, p]));
    const childIds = new Map(chrono.flat.map(n => [n.id, n.childIds]));
    const subtree = (id: ID): ID[] => {
        const out: ID[] = [];
        const stack = [id];
        while (stack.length) {
            const cur = stack.pop()!;
            out.push(cur);
            stack.push(...(childIds.get(cur) ?? []));
        }
        return out;
    };
    const inClass = new Set<ID>();
    const membersOf = linkClass.map(pid => {
        const m: ID[] = [];
        for (const id of subtree(pid)) {
            inClass.add(id);
            m.push(...(byId.get(id)?.members ?? []).map(find));
        }
        return m;
    });
    const older = new Map<ID, ID[]>();
    const younger = new Map<ID, ID[]>();
    for (const e of edges) {
        const f = find(e.from), t = find(e.to);
        if (f === t) continue;
        (older.get(f) ?? older.set(f, []).get(f)!).push(t);
        (younger.get(t) ?? younger.set(t, []).get(t)!).push(f);
    }
    const reach = (starts: ID[], adj: Map<ID, ID[]>): Set<ID> => {
        const seen = new Set<ID>();
        const stack = [...starts];
        while (stack.length) {
            const cur = stack.pop()!;
            for (const n of adj.get(cur) ?? []) if (!seen.has(n)) { seen.add(n); stack.push(n); }
        }
        return seen;
    };
    const below = membersOf.map(m => reach(m, older));   // älter als ein Mitglied von Phase i
    const above = membersOf.map(m => reach(m, younger)); // jünger als ein Mitglied von Phase j

    const suToPeriod = suToPeriodOf(periods);
    const ancestorsOf = (id: ID): ID[] => {
        const out: ID[] = [];
        for (let c = chrono.parentOf.get(id); c !== undefined && !out.includes(c); c = chrono.parentOf.get(c)) out.push(c);
        return out;
    };
    const classAnc = linkClass.map(ancestorsOf);
    const out: LinkEnclosedSu[] = [];
    const seen = new Set<ID>();
    for (let i = 0; i < linkClass.length; i++) {
        for (const r of below[i]) {
            if (!above.some((set, j) => j !== i && set.has(r))) continue;
            for (const s of expand(r)) {
                if (seen.has(s)) continue;
                seen.add(s);
                const pid = suToPeriod.get(s);
                if (pid !== undefined && inClass.has(pid)) continue;          // schon drin
                if (pid !== undefined && chrono.undated.has(pid)) continue;   // nicht datierend: bleibt
                if (pid === undefined) { out.push({ suId: s, targetId: linkClass[0] }); continue; }
                const k = classAnc.findIndex(a => a.includes(pid));
                if (k < 0) continue;                                          // fremd zugewiesen: Widerspruch, meldet die Schranken-Prüfung
                out.push({ suId: s, fromPeriodId: pid, targetId: linkClass[k] });
            }
        }
    }
    return out;
}
