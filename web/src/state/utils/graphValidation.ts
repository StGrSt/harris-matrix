import type { Edge, ID } from '../types/domain';
import type { GroupPhaseConflict } from './groupPhases';
import type { SameAsPeriodConflict } from './sameAsPeriods';
import type { RelationPeriodConflict } from './relationPeriods';
import type { ContemporaryEdgeConflict } from './contemporaryEdges';
import { nativeFindForwardPath, nativeRedundantEdgeIds, nativeValidateEdge } from './rulesEngine';

/**
 * Result of validating a single edge against the current edge set.
 *
 * Redundant edges are accepted (`valid: true`) but flagged with
 * `redundant: true` and the alternative path, so the UI can mark them and
 * the renderer can later skip drawing them.
 */
export type ValidationResult =
    | { valid: true; redundant?: boolean; redundancyPath?: ID[] }
    | {
          valid: false;
          /**
           * 'group-phase-order' (2026-10-02) vergibt nicht `validateEdge`,
           * sondern `useEdgeValidation`: die Kante widerspräche der
           * Gruppenphasen-Folge (`utils/groupPhases.ts`), Klartext in `message`.
           */
          /**
           * 'same-as-period' (2026-10-08) ebenfalls aus `useEdgeValidation`:
           * die Kante machte eine Datierung über eine Gleichsetzung hinweg
           * widersprüchlich (`utils/sameAsPeriods.ts`), Klartext in `message`.
           */
          /**
           * 'period' (2026-10-31) ebenfalls aus `useEdgeValidation`: die Kante
           * stellte eine älter datierte SU über eine jünger datierte — ohne
           * Gleichsetzung (`utils/relationPeriods.ts`), Klartext in `message`.
           */
          /**
           * 'contemporary' (2026-11-18) aus `useEdgeValidation`: die Kante
           * schlösse über eine Zeitgleich-Klasse einen Kreis bzw. läge
           * innerhalb einer (`utils/contemporaryEdges.ts`).
           */
          reason: 'self-loop' | 'would-create-cycle' | 'duplicate' | 'group-phase-order' | 'same-as-period' | 'period' | 'contemporary';
          cyclePath?: ID[];
          message?: string;
          /** Strukturierter Befund zu 'group-phase-order' (2026-10-31, für Zeichnung + Maßnahmen im Relationen-Screen). */
          groupPhase?: GroupPhaseConflict;
          /** Strukturierter Befund zu 'same-as-period' (dito). */
          sameAsPeriod?: SameAsPeriodConflict;
          /** Strukturierter Befund zu 'period' (dito). */
          period?: RelationPeriodConflict;
          /** Strukturierter Befund zu 'contemporary' (dito + „Zeitgleichheit lösen“). */
          contemporary?: ContemporaryEdgeConflict;
      };

function buildForwardAdj(edges: Edge[]): Map<ID, ID[]> {
    const adj = new Map<ID, ID[]>();
    for (const e of edges) {
        const list = adj.get(e.from);
        if (list) list.push(e.to);
        else adj.set(e.from, [e.to]);
    }
    return adj;
}

/**
 * Shortest forward path `fromId → … → toId` in `edges`.
 * `excludeDirect` skips the direct `fromId→toId` step — used post-hoc when
 * that edge is already present and we want to know whether *another* path
 * also connects the endpoints.
 */
export function findForwardPath(
    edges: Edge[],
    fromId: ID,
    toId: ID,
    excludeDirect: boolean,
): ID[] | null {
    const native = nativeFindForwardPath(edges, fromId, toId, excludeDirect);
    return native !== undefined ? native : findForwardPathTs(edges, fromId, toId, excludeDirect);
}

/** TypeScript-Fassung von `findForwardPath` — Rückfall ohne Regelmodul und Vorlage des Vergleichstests (`rulesEngine.ts`). */
export function findForwardPathTs(
    edges: Edge[],
    fromId: ID,
    toId: ID,
    excludeDirect: boolean,
): ID[] | null {
    const adj = buildForwardAdj(edges);
    const parent = new Map<ID, ID | null>([[fromId, null]]);
    const queue: ID[] = [];
    for (const nbr of adj.get(fromId) ?? []) {
        if (excludeDirect && nbr === toId) continue;
        if (!parent.has(nbr)) {
            parent.set(nbr, fromId);
            queue.push(nbr);
        }
    }
    while (queue.length > 0) {
        const cur = queue.shift()!;
        if (cur === toId) {
            const path: ID[] = [];
            let node: ID | null = cur;
            while (node !== null) { path.push(node); node = parent.get(node) ?? null; }
            path.reverse();
            return path;
        }
        for (const next of adj.get(cur) ?? []) {
            if (!parent.has(next)) {
                parent.set(next, cur);
                queue.push(next);
            }
        }
    }
    return null;
}

/**
 * Validate a new edge `from → to`.
 *
 * Edge convention: from = younger (top), to = older (bottom).
 *
 * Rejected:
 *  - self-loops (from === to)
 *  - exact duplicates
 *  - cycles (BFS from `to` along forward edges — if `from` is reached, the new
 *    edge would close a loop)
 *
 * Accepted but flagged:
 *  - redundant edges — when `from → to` is already reachable via another path,
 *    the new edge is allowed and returned with `redundant: true` and the
 *    alternative `redundancyPath`.
 */
export function validateEdge(edges: Edge[], from: ID, to: ID): ValidationResult {
    return nativeValidateEdge(edges, from, to) ?? validateEdgeTs(edges, from, to);
}

/** TypeScript-Fassung von `validateEdge` — Rückfall ohne Regelmodul und Vorlage des Vergleichstests (`rulesEngine.ts`). */
export function validateEdgeTs(edges: Edge[], from: ID, to: ID): ValidationResult {
    if (from === to) return { valid: false, reason: 'self-loop' };
    if (edges.some(e => e.from === from && e.to === to)) {
        return { valid: false, reason: 'duplicate' };
    }

    const adj = buildForwardAdj(edges);

    // Cycle detection: BFS from `to` along forward edges. If we reach `from`,
    // adding from→to would close a loop.
    const parent = new Map<ID, ID | null>([[to, null]]);
    const queue: ID[] = [to];
    while (queue.length > 0) {
        const cur = queue.shift()!;
        if (cur === from) {
            const path: ID[] = [];
            let node: ID | null = cur;
            while (node !== null) { path.push(node); node = parent.get(node) ?? null; }
            path.reverse();
            return { valid: false, reason: 'would-create-cycle', cyclePath: [from, ...path] };
        }
        for (const next of adj.get(cur) ?? []) {
            if (!parent.has(next)) {
                parent.set(next, cur);
                queue.push(next);
            }
        }
    }

    // Redundancy: is `to` already reachable from `from` via existing edges?
    const altPath = findForwardPathTs(edges, from, to, false);
    if (altPath) return { valid: true, redundant: true, redundancyPath: altPath };
    return { valid: true };
}

export type CandidateStatus = 'self' | 'duplicate' | 'cycle' | 'group-phase' | 'contemporary' | 'redundant' | 'ok';

function bfsReach(adj: Map<ID, ID[]>, start: ID): Set<ID> {
    const seen = new Set<ID>([start]);
    const queue: ID[] = [start];
    for (let i = 0; i < queue.length; i++) {
        for (const next of adj.get(queue[i]) ?? []) {
            if (!seen.has(next)) { seen.add(next); queue.push(next); }
        }
    }
    return seen;
}

/**
 * Batch-Einstufung vieler Kandidaten-Kanten mit DERSELBEN Anker-SU (2026-09-04):
 * zwei Breitensuchen (Vorfahren/Nachfahren des Ankers) statt einer
 * `validateEdge`-Runde je Kandidat — die baute je Aufruf die Adjazenz neu und
 * lief zwei Suchen, im SU-Panel 2·N-mal pro Panelwechsel. Semantik identisch
 * zu `validateEdge` (Reihenfolge self → duplicate → cycle → redundant), nur
 * ohne Pfade.
 *   incoming: Kandidat → Anker (Kandidat wäre jünger)
 *   outgoing: Anker → Kandidat (Kandidat wäre älter)
 */
export function classifyCandidateEdges(
    edges: Edge[],
    anchor: ID,
    direction: 'incoming' | 'outgoing',
    candidates: ID[],
): Map<ID, CandidateStatus> {
    const fwd = buildForwardAdj(edges);
    const back = new Map<ID, ID[]>();
    const direct = new Set<ID>();
    for (const e of edges) {
        const list = back.get(e.to);
        if (list) list.push(e.from);
        else back.set(e.to, [e.from]);
        if (direction === 'incoming' && e.to === anchor) direct.add(e.from);
        if (direction === 'outgoing' && e.from === anchor) direct.add(e.to);
    }
    const down = bfsReach(fwd, anchor);  // vom Anker aus erreichbar (älter)
    const up = bfsReach(back, anchor);   // erreichen den Anker (jünger)
    const cycleSet = direction === 'incoming' ? down : up;
    const redundantSet = direction === 'incoming' ? up : down;

    const out = new Map<ID, CandidateStatus>();
    for (const c of candidates) {
        if (c === anchor) out.set(c, 'self');
        else if (direct.has(c)) out.set(c, 'duplicate');
        else if (cycleSet.has(c)) out.set(c, 'cycle');
        else if (redundantSet.has(c)) out.set(c, 'redundant');
        else out.set(c, 'ok');
    }
    return out;
}

/**
 * IDs of all edges whose endpoints are also connected by an alternative
 * forward path in the same set — i.e. the redundant edges of the DAG
 * (transitive reduction). The renderer skips these; the UI can grey them out.
 */
/**
 * Redundanz AUF KLASSEN-EBENE (2026-10-18: eine Relation war im Minigraph ein
 * Großeltern-Weg, im Relationen-Screen aber nicht als redundant markiert).
 * Gleichgesetzte SUs sind eine Einheit — darum zählt eine Relation als
 * redundant, wenn ihr Klassen-Paar rep(from) → rep(to) im kollabierten
 * Graphen auch indirekt besteht (z. B. A=…=B → C → D=…=E). Genau
 * so entscheidet der Adapter (`collapseSameAs` + `computeRedundantEdgeIds`),
 * was gezeichnet wird; Relationen-Screen und Projekt-Übersicht müssen
 * dasselbe sagen. Ohne Gleichsetzungen identisch mit `computeRedundantEdgeIds`.
 * Kanten INNERHALB einer Klasse (from und to gleichgesetzt) gelten als
 * redundant — sie entfallen beim Kollabieren ohnehin.
 */
export function computeRedundantEdgeIdsAcrossSameAs(edges: Edge[], rep: Map<ID, ID>): Set<ID> {
    if (rep.size === 0) return computeRedundantEdgeIds(edges);
    return nativeRedundantEdgeIds(edges, rep) ?? computeRedundantEdgeIdsAcrossSameAsTs(edges, rep);
}

/** TypeScript-Fassung von `computeRedundantEdgeIdsAcrossSameAs` — Rückfall ohne Regelmodul und Vorlage des Vergleichstests. */
export function computeRedundantEdgeIdsAcrossSameAsTs(edges: Edge[], rep: Map<ID, ID>): Set<ID> {
    if (rep.size === 0) return computeRedundantEdgeIdsTs(edges);
    const repOf = (id: ID) => rep.get(id) ?? id;
    return transitiveRedundancy(edges.map(e => ({ id: e.id, from: repOf(e.from), to: repOf(e.to) })), true);
}

export function computeRedundantEdgeIds(edges: Edge[]): Set<ID> {
    return nativeRedundantEdgeIds(edges) ?? computeRedundantEdgeIdsTs(edges);
}

/** TypeScript-Fassung von `computeRedundantEdgeIds` — Rückfall ohne Regelmodul und Vorlage des Vergleichstests. */
export function computeRedundantEdgeIdsTs(edges: Edge[]): Set<ID> {
    return transitiveRedundancy(edges, false);
}

/**
 * TRANSITIVE REDUNDANZ IN EINEM DURCHGANG (2026-10-22: Navigation in
 * der App bei 5000 SUs zeitweise langsam — gemessen: die alte Fassung
 * mit einer Breitensuche JE KANTE brauchte auf H5000_2 [5000 SUs, 7526
 * Kanten] 1,5 s, und sie lief beim Aufbau der Projekt-Übersicht, des
 * Relationen-Screens, der Analyse und des Exports). Jetzt: topologische
 * Ordnung, je Knoten die Menge aller über ≥ 1 Kante erreichbaren Knoten als
 * Bitmenge, von unten nach oben vereinigt — O(E · V/32). Eine Kante u→v ist
 * redundant, wenn v von einem ANDEREN Nachfolger von u aus erreichbar ist,
 * d. h. in der Vereinigung der Erreichbarkeits-Mengen aller Nachfolger liegt
 * (im DAG kann v nicht in seiner eigenen liegen). Knoten in Zyklen (ungültige
 * Daten) kommen in keine topologische Ordnung; ihre Kanten prüft wie bisher
 * eine Breitensuche. `selfLoopRedundant`: Kanten innerhalb einer
 * Gleichsetzungs-Klasse (from = to nach dem Kollabieren) zählen als redundant.
 * Ergebnis auf H5000_2 identisch zur alten Fassung (36 bzw. 0), 1,5 s → ms.
 */
function transitiveRedundancy(edges: { id: ID; from: ID; to: ID }[], selfLoopRedundant: boolean): Set<ID> {
    const redundant = new Set<ID>();
    const index = new Map<ID, number>();
    const idOf = (id: ID): number => {
        let i = index.get(id);
        if (i === undefined) { i = index.size; index.set(id, i); }
        return i;
    };
    const succ: number[][] = [];
    const indeg: number[] = [];
    const ensure = (i: number) => { while (succ.length <= i) { succ.push([]); indeg.push(0); } };
    for (const e of edges) {
        if (e.from === e.to) { if (selfLoopRedundant) redundant.add(e.id); continue; }
        const a = idOf(e.from), b = idOf(e.to);
        ensure(Math.max(a, b));
        if (!succ[a].includes(b)) { succ[a].push(b); indeg[b]++; }
    }
    const n = succ.length;
    // Kahn: Reihenfolge jung → alt; was übrig bleibt, hängt in einem Zyklus.
    const topo: number[] = [];
    const queue: number[] = [];
    const deg = indeg.slice();
    for (let i = 0; i < n; i++) if (deg[i] === 0) queue.push(i);
    for (let qi = 0; qi < queue.length; qi++) {
        const u = queue[qi];
        topo.push(u);
        for (const w of succ[u]) if (--deg[w] === 0) queue.push(w);
    }
    const inTopo = new Uint8Array(n);
    for (const u of topo) inTopo[u] = 1;
    // Erreichbarkeits-Bitmengen von unten (alt) nach oben (jung).
    const words = (n + 31) >>> 5;
    const reach: (Uint32Array | null)[] = new Array(n).fill(null);
    const union: (Uint32Array | null)[] = new Array(n).fill(null);
    for (let ti = topo.length - 1; ti >= 0; ti--) {
        const u = topo[ti];
        const r = new Uint32Array(words);
        const un = new Uint32Array(words);
        for (const w of succ[u]) {
            const rw = reach[w];
            if (rw) for (let k = 0; k < words; k++) un[k] |= rw[k];
        }
        r.set(un);
        for (const w of succ[u]) r[w >>> 5] |= 1 << (w & 31);
        reach[u] = r;
        union[u] = un;
    }
    // Rückfall für Zyklus-Knoten: Breitensuche ohne die direkte Kante.
    const reachableIndirectly = (from: number, target: number): boolean => {
        const visited = new Uint8Array(n);
        const stack: number[] = [];
        for (const w of succ[from]) if (w !== target) stack.push(w);
        while (stack.length > 0) {
            const cur = stack.pop()!;
            if (cur === target) return true;
            if (visited[cur]) continue;
            visited[cur] = 1;
            for (const w of succ[cur]) if (!visited[w]) stack.push(w);
        }
        return false;
    };
    for (const e of edges) {
        if (e.from === e.to) continue;
        const a = index.get(e.from)!, b = index.get(e.to)!;
        const un = union[a];
        const hit = inTopo[a] && un
            ? (un[b >>> 5] & (1 << (b & 31))) !== 0
            : reachableIndirectly(a, b);
        if (hit) redundant.add(e.id);
    }
    return redundant;
}

/**
 * Shortest alternative path that makes a direct edge `fromId → toId` redundant.
 * Returns the node IDs along the bypass (e.g. `[A, B, C]` for `A→B→C` making
 * `A→C` redundant), or `null` if no alternative path exists.
 */
export function findRedundancyPath(edges: Edge[], fromId: ID, toId: ID): ID[] | null {
    return findForwardPath(edges, fromId, toId, true);
}
