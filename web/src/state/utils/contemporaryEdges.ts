/**
 * RELATION GEGEN ZEITGLEICH-KLASSEN PRÜFEN (2026-11-18, Befund:
 * A und B sind in derselben Zeitgleich-
 * klasse, C liegt über B — die App erlaubte A → C, obwohl A nicht
 * jünger sein kann als ein Parent eines Elements seiner Zeitgleich-Klasse).
 *
 * Die Zyklus-Prüfung der Relationen (`validateEdge` auf den Gleichsetzungs-
 * Klassen) kannte Zeitgleichheit nicht. Zeitgleiche SUs sind verschiedene
 * Einheiten gleicher Entstehungszeit — chronologisch eine Einheit: über die
 * ZEIT-Klasse (Gleichsetzung ∪ Zeitgleich) darf kein Kreis entstehen und
 * keine Relation innerhalb einer Klasse (Invariante aus `contemporary.ts`,
 * bisher nur beim Anlegen eines PAARS geprüft). Rein, ohne Store.
 */
import type { ContemporaryPair, Edge, ID, SameAsPair } from '../types/domain';
import { buildSameAsRep, collapseEdges } from './sameAs';
import { RULES_NONE } from './rulesEngine';
import { nativeContemporaryBlockedCandidates, nativeContemporaryEdgeConflict } from './rulesClasses';

export interface ContemporaryEdgeConflict {
    /** Kreis in Vertretern der Zeit-Klassen, beginnend bei `from` (ein Element = Relation innerhalb einer Klasse). */
    path: ID[];
    /** Beteiligte Zeitgleich-Klassen (Mitglieder-Ids). */
    classes: ID[][];
    /** Paare dieser Klassen — „Zeitgleichheit lösen“ entfernt sie. */
    pairIds: ID[];
}

export interface TimeWorld {
    timeRep: Map<ID, ID>;
    /** Relationen auf Zeit-Klassen-Ebene (Duplikate möglich, egal für die Suche). */
    timeEdges: Edge[];
    contemporaryPairs: ContemporaryPair[];
}

/** null ohne Zeitgleich-Paare (dann ist die Gleichsetzungs-Prüfung schon vollständig). */
export function buildTimeWorld(edges: Edge[], sameAs: SameAsPair[], contemporary: ContemporaryPair[]): TimeWorld | null {
    if (contemporary.length === 0) return null;
    const timeRep = buildSameAsRep([...sameAs, ...contemporary]);
    return { timeRep, timeEdges: collapseEdges(edges, timeRep), contemporaryPairs: contemporary };
}

function forwardAdj(edges: readonly { from: ID; to: ID }[]): Map<ID, ID[]> {
    const adj = new Map<ID, ID[]>();
    for (const e of edges) {
        if (e.from === e.to) continue;
        const l = adj.get(e.from);
        if (l) l.push(e.to);
        else adj.set(e.from, [e.to]);
    }
    return adj;
}

/** Kürzester Weg start ⇝ goal (Vertreter) oder null. */
function shortestPath(adj: Map<ID, ID[]>, start: ID, goal: ID): ID[] | null {
    const parent = new Map<ID, ID | null>([[start, null]]);
    const queue: ID[] = [start];
    for (let i = 0; i < queue.length; i++) {
        const cur = queue[i];
        if (cur === goal) {
            const path: ID[] = [];
            for (let n: ID | null = cur; n !== null; n = parent.get(n) ?? null) path.push(n);
            return path.reverse();
        }
        for (const next of adj.get(cur) ?? []) {
            if (!parent.has(next)) { parent.set(next, cur); queue.push(next); }
        }
    }
    return null;
}

/**
 * Widerspricht die Relation `from → to` (from liegt über to) einer
 * Zeitgleich-Klasse? `extra` = zusätzlich geplante Relationen (Batch,
 * Original-Ids). Nur Befunde, an denen eine Zeitgleich-Klasse beteiligt
 * ist — reine Kreise meldet die Gleichsetzungs-Prüfung.
 */
export function contemporaryEdgeConflict(
    tw: TimeWorld,
    from: ID,
    to: ID,
    extra: readonly { from: ID; to: ID }[] = [],
): ContemporaryEdgeConflict | null {
    const native = nativeContemporaryEdgeConflict(tw, from, to, extra);
    return native !== RULES_NONE ? native : contemporaryEdgeConflictTs(tw, from, to, extra);
}

/** TypeScript-Fassung von `contemporaryEdgeConflict`. */
export function contemporaryEdgeConflictTs(
    tw: TimeWorld,
    from: ID,
    to: ID,
    extra: readonly { from: ID; to: ID }[] = [],
): ContemporaryEdgeConflict | null {
    const r = (id: ID) => tw.timeRep.get(id) ?? id;
    const f = r(from);
    const t = r(to);
    let path: ID[] | null;
    if (f === t) {
        path = [f];
    } else {
        const edges = extra.length === 0 ? tw.timeEdges : [...tw.timeEdges, ...extra.map(e => ({ from: r(e.from), to: r(e.to) }))];
        const back = shortestPath(forwardAdj(edges), t, f);
        path = back ? [f, ...back.slice(0, -1)] : null;
    }
    if (!path) return null;
    const onPath = new Set(path);
    const pairs = tw.contemporaryPairs.filter(p => onPath.has(r(p.a)));
    if (pairs.length === 0) return null;
    const byRep = new Map<ID, Set<ID>>();
    for (const p of pairs) {
        const set = byRep.get(r(p.a)) ?? new Set<ID>();
        set.add(p.a);
        set.add(p.b);
        byRep.set(r(p.a), set);
    }
    return { path, classes: [...byRep.values()].map(s => [...s]), pairIds: pairs.map(p => p.id) };
}

/**
 * Kandidaten gegen eine Anker-SU (Picker): wessen Relation mit dem Anker
 * einer Zeitgleich-Klasse widerspräche? `incoming`: Kandidat liegt über dem
 * Anker; `outgoing`: darunter. Zwei Breitensuchen statt einer je Kandidat.
 */
export function contemporaryBlockedCandidates(tw: TimeWorld, anchor: ID, direction: 'incoming' | 'outgoing', candidates: ID[]): Set<ID> {
    const native = nativeContemporaryBlockedCandidates(tw, anchor, direction, candidates);
    return native !== RULES_NONE ? native : contemporaryBlockedCandidatesTs(tw, anchor, direction, candidates);
}

/** TypeScript-Fassung von `contemporaryBlockedCandidates`. */
export function contemporaryBlockedCandidatesTs(tw: TimeWorld, anchor: ID, direction: 'incoming' | 'outgoing', candidates: ID[]): Set<ID> {
    const r = (id: ID) => tw.timeRep.get(id) ?? id;
    const a = r(anchor);
    const adj = new Map<ID, ID[]>();
    for (const e of tw.timeEdges) {
        if (e.from === e.to) continue;
        // incoming (c → a) schließt einen Kreis, wenn a ⇝ c; outgoing (a → c), wenn c ⇝ a.
        const [x, y] = direction === 'incoming' ? [e.from, e.to] : [e.to, e.from];
        const l = adj.get(x);
        if (l) l.push(y);
        else adj.set(x, [y]);
    }
    const seen = new Set<ID>([a]);
    const queue: ID[] = [a];
    for (let i = 0; i < queue.length; i++) {
        for (const n of adj.get(queue[i]) ?? []) if (!seen.has(n)) { seen.add(n); queue.push(n); }
    }
    const out = new Set<ID>();
    for (const c of candidates) if (seen.has(r(c))) out.add(c);
    return out;
}

/** Lesbarer Kreis: Klassen als „332 ~ 344", sonst der Name; geschlossen mit dem ersten Glied. */
export function contemporaryConflictText(c: ContemporaryEdgeConflict, nameOf: (id: ID) => string, timeRep: Map<ID, ID>): string {
    const label = (rep: ID) => {
        const cls = c.classes.find(m => m.some(id => (timeRep.get(id) ?? id) === rep));
        return cls ? cls.map(nameOf).join(' ~ ') : nameOf(rep);
    };
    const ring = c.path.length === 1 ? [c.path[0], c.path[0]] : [...c.path, c.path[0]];
    return ring.map(label).join(' → ');
}
