import type { Edge, Group, ID, Period, SameAsPair, SU } from '../types/domain';
import { nativeBuildSameAsRep, RULES_NONE } from './rulesEngine';
import { nativeCanAddSameAsPair, nativeChronologicalReach } from './rulesClasses';

/**
 * same-as-Kernlogik (pures Modul): Äquivalenzklassen aus Paaren,
 * Klassen-Collapse für Layout/Validierung, Eingabe-Validierung.
 *
 * Semantik: gleichgesetzte SUs sind DIESELBE stratigraphische Einheit.
 * Graph-Algorithmen behandeln die Klasse als einen Knoten; die
 * SU-Datensätze selbst bleiben getrennt erhalten (nicht-destruktiv).
 */

export type SameAsValidationResult =
    | { valid: true }
    | {
          valid: false;
          reason: 'self' | 'duplicate' | 'chronological-path';
          /** Bei chronological-path: SU-ids des verbindenden Pfads. */
          path?: ID[];
      };

/**
 * suId → Repräsentant der Äquivalenzklasse. Enthält NUR Mitglieder echter
 * Klassen (≥ 2 SUs). Repräsentant ist deterministisch das Mitglied, das in
 * `suOrder` zuerst vorkommt (fehlt suOrder: erstes Auftreten in den Paaren).
 */
export function buildSameAsRep(pairs: SameAsPair[], suOrder?: ID[]): Map<ID, ID> {
    return nativeBuildSameAsRep(pairs, suOrder) ?? buildSameAsRepTs(pairs, suOrder);
}

/** TypeScript-Fassung von `buildSameAsRep` — Rückfall ohne Regelmodul und Vorlage des Vergleichstests (`rulesEngine.ts`). */
export function buildSameAsRepTs(pairs: SameAsPair[], suOrder?: ID[]): Map<ID, ID> {
    if (pairs.length === 0) return new Map();
    const parent = new Map<ID, ID>();
    const find = (x: ID): ID => {
        let root = x;
        while (parent.get(root) !== undefined) root = parent.get(root)!;
        let cur = x;
        while (cur !== root) {
            const next = parent.get(cur)!;
            parent.set(cur, root);
            cur = next;
        }
        return root;
    };
    for (const p of pairs) {
        const ra = find(p.a);
        const rb = find(p.b);
        if (ra !== rb) parent.set(rb, ra);
    }

    // Klassen einsammeln
    const members = new Map<ID, ID[]>();
    const seen = new Set<ID>();
    for (const p of pairs) {
        for (const su of [p.a, p.b]) {
            if (seen.has(su)) continue;
            seen.add(su);
            const root = find(su);
            const list = members.get(root);
            if (list) list.push(su); else members.set(root, [su]);
        }
    }

    const orderIdx = new Map<ID, number>();
    suOrder?.forEach((id, i) => orderIdx.set(id, i));
    const rep = new Map<ID, ID>();
    for (const list of members.values()) {
        if (list.length < 2) continue;
        let repId = list[0];
        if (suOrder) {
            for (const id of list) {
                if ((orderIdx.get(id) ?? Infinity) < (orderIdx.get(repId) ?? Infinity)) repId = id;
            }
        }
        for (const id of list) rep.set(id, repId);
    }
    return rep;
}

/** Mitglieder je Repräsentant (nur Klassen ≥ 2), Reihenfolge wie in `rep` konstruiert. */
export function sameAsClassMembers(rep: Map<ID, ID>): Map<ID, ID[]> {
    const out = new Map<ID, ID[]>();
    for (const [su, r] of rep) {
        const list = out.get(r);
        if (list) list.push(su); else out.set(r, [su]);
    }
    return out;
}

/** Kanten auf Klassen-Repräsentanten umgelegt: Self-Loops raus, from→to dedupliziert (erste gewinnt). */
export function collapseEdges(edges: Edge[], rep: Map<ID, ID>): Edge[] {
    if (rep.size === 0) return edges;
    const out: Edge[] = [];
    const seen = new Set<string>();
    for (const e of edges) {
        const from = rep.get(e.from) ?? e.from;
        const to = rep.get(e.to) ?? e.to;
        if (from === to) continue;
        const key = `${from}→${to}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(from === e.from && to === e.to ? e : { ...e, from, to });
    }
    return out;
}

export interface CollapsedProject {
    sus: SU[];
    edges: Edge[];
    groups: Group[];
    periods: Period[];
    /** originalId → Repräsentant (nur Klassen-Mitglieder). */
    rep: Map<ID, ID>;
}

const MAX_MERGED_NAME = 60;

/**
 * Projekt-Daten mit kollabierten Klassen — Input für Layout/Preview.
 * Ohne Paare werden die Original-Referenzen unverändert durchgereicht
 * (wichtig für den Layout-Cache).
 */
/**
 * Name eines zusammengefassten Knotens: „103=104" (Mitglieder in der
 * übergebenen Reihenfolge) oder — seit 2026-10-08 — nur die per
 * `SU.sameAsLabel` gewählte SU. Gekürzt auf MAX_MERGED_NAME. Einzige Quelle,
 * auch für die Live-Beschriftung im Graph (`liveColors.ts`).
 */
export function sameAsClassLabel(members: ID[], byId: Map<ID, Pick<SU, 'name' | 'sameAsLabel'>>): string {
    const primary = members.find(id => byId.get(id)?.sameAsLabel);
    let name = primary !== undefined
        ? byId.get(primary)?.name ?? primary
        : members.map(id => byId.get(id)?.name ?? id).join('=');
    if (name.length > MAX_MERGED_NAME) name = `${name.slice(0, MAX_MERGED_NAME - 1)}…`;
    return name;
}

export function collapseSameAs(
    sus: SU[],
    edges: Edge[],
    groups: Group[],
    periods: Period[],
    pairs: SameAsPair[],
): CollapsedProject {
    const suIds = sus.map(s => s.id);
    const suIdSet = new Set(suIds);
    const validPairs = pairs.filter(p => suIdSet.has(p.a) && suIdSet.has(p.b));
    const rep = buildSameAsRep(validPairs, suIds);
    if (rep.size === 0) return { sus, edges, groups, periods, rep };

    const byId = new Map(sus.map(s => [s.id, s]));
    const classMembers = sameAsClassMembers(rep);
    const orderIdx = new Map(suIds.map((id, i) => [id, i]));

    const collapsedSus: SU[] = [];
    for (const su of sus) {
        const r = rep.get(su.id);
        if (r === undefined) { collapsedSus.push(su); continue; }
        if (r !== su.id) continue; // Nicht-Repräsentanten entfallen
        const members = [...(classMembers.get(r) ?? [])]
            .sort((a, b) => (orderIdx.get(a) ?? 0) - (orderIdx.get(b) ?? 0));
        collapsedSus.push({ ...su, name: sameAsClassLabel(members, byId) });
    }

    const remapMembers = (members: ID[]): ID[] => {
        const out: ID[] = [];
        const seen = new Set<ID>();
        for (const m of members) {
            const r = rep.get(m) ?? m;
            if (seen.has(r)) continue;
            seen.add(r);
            out.push(r);
        }
        return out;
    };
    // Perioden: Klasse darf nach dem Collapse nur in EINER Periode auftauchen
    // (Single-Period auf Klassenebene) — erste gewinnt.
    const assigned = new Set<ID>();
    const collapsedPeriods = periods.map(p => {
        const members = remapMembers(p.members).filter(m => {
            if (assigned.has(m)) return false;
            assigned.add(m);
            return true;
        });
        return { ...p, members };
    });

    return {
        sus: collapsedSus,
        edges: collapseEdges(edges, rep),
        groups: groups.map(g => ({ ...g, members: remapMembers(g.members) })),
        periods: collapsedPeriods,
        rep,
    };
}

/** BFS: existiert im (unkollabierten) Edge-Graph ein Pfad zwischen den Klassen von a und b — egal in welcher Richtung? */
function findPathBetweenClasses(
    edges: Edge[],
    rep: Map<ID, ID>,
    a: ID,
    b: ID,
): ID[] | null {
    const repOf = (x: ID) => rep.get(x) ?? x;
    const target = repOf(b);
    // beide Richtungen getrennt prüfen (gerichteter Pfad in irgendeiner Richtung)
    for (const dir of ['forward', 'backward'] as const) {
        const adj = new Map<ID, ID[]>();
        for (const e of edges) {
            const from = dir === 'forward' ? e.from : e.to;
            const to = dir === 'forward' ? e.to : e.from;
            const l = adj.get(from);
            if (l) l.push(to); else adj.set(from, [to]);
        }
        // Start: alle Mitglieder der Klasse von a
        const parent = new Map<ID, ID | null>();
        const queue: ID[] = [];
        const startRep = repOf(a);
        for (const [su, r] of rep) if (r === startRep) { parent.set(su, null); queue.push(su); }
        if (!parent.has(a)) { parent.set(a, null); queue.push(a); }
        while (queue.length > 0) {
            const cur = queue.shift()!;
            if (repOf(cur) === target && parent.get(cur) !== null) {
                const path: ID[] = [];
                let n: ID | null = cur;
                while (n !== null) { path.push(n); n = parent.get(n) ?? null; }
                return path.reverse();
            }
            for (const next of adj.get(cur) ?? []) {
                if (parent.has(next)) continue;
                parent.set(next, cur);
                queue.push(next);
                // Klassen-Sprung: erreicht man ein Klassenmitglied, sind alle
                // anderen Mitglieder derselben Klasse ebenfalls erreicht.
                const r = rep.get(next);
                if (r !== undefined) {
                    for (const [su, r2] of rep) {
                        if (r2 === r && !parent.has(su)) { parent.set(su, next); queue.push(su); }
                    }
                }
            }
        }
    }
    return null;
}

/**
 * Chronologische Reichweite der Klasse von `a` — EINE Suche für alle
 * Kandidaten (2026-12-01, SU-Wähler „gleich"/„zeitgleich": die Prüfung je
 * Kandidat suchte den Pfad jedes Mal neu). Regel wie
 * `findPathBetweenClasses`: gerichteter Pfad in einer der beiden Richtungen,
 * jede Klasse aus `rep` zählt als EIN Knoten. `pathTo(b)` liefert den Weg
 * (SU-ids ab einem Mitglied der Klasse von a), null = nicht verbunden bzw.
 * dieselbe Klasse.
 */
export function chronologicalReach(edges: Edge[], rep: Map<ID, ID>, a: ID): { connected: (b: ID) => boolean; pathTo: (b: ID) => ID[] | null } {
    const native = nativeChronologicalReach(edges, rep, a);
    return reachOf(native !== RULES_NONE ? native : reachParentsTs(edges, rep, a));
}

/** TypeScript-Fassung von `chronologicalReach`. */
export function chronologicalReachTs(edges: Edge[], rep: Map<ID, ID>, a: ID): { connected: (b: ID) => boolean; pathTo: (b: ID) => ID[] | null } {
    return reachOf(reachParentsTs(edges, rep, a));
}

/** Die beiden Suchbäume (vorwärts, rückwärts): Knoten → Vorgänger, null = Start. */
export function reachParentsTs(edges: Edge[], rep: Map<ID, ID>, a: ID): Map<ID, ID | null>[] {
    const members = new Map<ID, ID[]>();
    for (const [su, r] of rep) {
        const l = members.get(r);
        if (l) l.push(su); else members.set(r, [su]);
    }
    const startRep = rep.get(a);
    const start = startRep !== undefined ? members.get(startRep) ?? [a] : [a];
    const parents: Map<ID, ID | null>[] = [];
    for (const dir of ['forward', 'backward'] as const) {
        const adj = new Map<ID, ID[]>();
        for (const e of edges) {
            const from = dir === 'forward' ? e.from : e.to;
            const to = dir === 'forward' ? e.to : e.from;
            const l = adj.get(from);
            if (l) l.push(to); else adj.set(from, [to]);
        }
        const parent = new Map<ID, ID | null>();
        const queue: ID[] = [];
        for (const su of start) { parent.set(su, null); queue.push(su); }
        if (!parent.has(a)) { parent.set(a, null); queue.push(a); }
        for (let i = 0; i < queue.length; i++) {
            const cur = queue[i];
            for (const next of adj.get(cur) ?? []) {
                if (parent.has(next)) continue;
                parent.set(next, cur);
                queue.push(next);
                // Klassen-Sprung: mit einem Mitglied sind alle Mitglieder erreicht.
                const r = rep.get(next);
                if (r === undefined) continue;
                for (const su of members.get(r) ?? []) {
                    if (!parent.has(su)) { parent.set(su, next); queue.push(su); }
                }
            }
        }
        parents.push(parent);
    }
    return parents;
}

/** Abfragen auf den Suchbäumen — gemeinsam für Modul und TypeScript-Fassung. */
function reachOf(parents: Map<ID, ID | null>[]): { connected: (b: ID) => boolean; pathTo: (b: ID) => ID[] | null } {
    const hit = (b: ID) => parents.find(p => (p.get(b) ?? null) !== null);
    return {
        connected: b => hit(b) !== undefined,
        pathTo: b => {
            const parent = hit(b);
            if (!parent) return null;
            const path: ID[] = [];
            let n: ID | null = b;
            while (n !== null) { path.push(n); n = parent.get(n) ?? null; }
            return path.reverse();
        },
    };
}

/**
 * Prüft, ob a und b gleichgesetzt werden dürfen:
 * - nicht dieselbe SU / nicht bereits in derselben Klasse
 * - KEIN chronologischer Pfad zwischen den beiden Klassen (eine SU kann
 *   nicht jünger oder älter als sie selbst sein)
 */
export function canAddSameAsPair(
    pairs: SameAsPair[],
    edges: Edge[],
    a: ID,
    b: ID,
): SameAsValidationResult {
    const native = nativeCanAddSameAsPair(pairs, edges, a, b);
    return native !== RULES_NONE ? native : canAddSameAsPairTs(pairs, edges, a, b);
}

/** TypeScript-Fassung von `canAddSameAsPair`. */
export function canAddSameAsPairTs(
    pairs: SameAsPair[],
    edges: Edge[],
    a: ID,
    b: ID,
): SameAsValidationResult {
    if (a === b) return { valid: false, reason: 'self' };
    const rep = buildSameAsRepTs(pairs);
    if ((rep.get(a) ?? a) === (rep.get(b) ?? b)) return { valid: false, reason: 'duplicate' };
    const path = findPathBetweenClasses(edges, rep, a, b);
    if (path) return { valid: false, reason: 'chronological-path', path };
    return { valid: true };
}
