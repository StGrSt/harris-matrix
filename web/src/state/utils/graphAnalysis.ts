import type { ContemporaryPair, Edge, ID } from '../types/domain';
import { buildContemporaryRep } from './contemporary';

/**
 * Analyse-Kernlogik (pures Modul, kein React/Redux): Statistiken über den
 * Harris-Matrix-DAG für den Analyse-Tab. Erwartet den bereits same-as-
 * kollabierten Graphen (collapseSameAs) — dieselbe Sicht wie Layout und
 * Validierung.
 *
 * Kanten-Konvention wie überall: from = jünger (oben), to = älter (unten).
 *
 * Alle Algorithmen sind deterministisch und lokal; die teureren Schritte
 * (Betweenness O(V·E), transitive Hülle als Bitset) sind über
 * Größen-Schranken abgesichert, damit auch sehr große Importe die Seite
 * nicht einfrieren.
 */

/** Oberhalb dieser Knotenzahl werden Betweenness/Hülle übersprungen. */
const BETWEENNESS_MAX_NODES = 4000;
const CLOSURE_MAX_NODES = 3000;

export interface DegreeEntry {
    id: ID;
    /** Anzahl direkt jüngerer Nachbarn (Kanten, die hier als `to` enden). */
    younger: number;
    /** Anzahl direkt älterer Nachbarn (Kanten, die hier als `from` starten). */
    older: number;
    total: number;
}

export interface NodeLevelInfo {
    /** Längste Kette jüngerer Vorfahren (ASAP-Ebene, 0 = ganz oben). */
    depthAbove: number;
    /** Längste Kette älterer Nachfahren. */
    depthBelow: number;
    /**
     * Chronologischer Spielraum: um wie viele Ebenen ließe sich die SU
     * innerhalb ihrer Komponente verschieben, ohne eine Relation zu
     * verletzen (0 = liegt auf einem kritischen Pfad). Zeitgleich gesetzte
     * SUs teilen sich eine Ebene — Ebenen und Spielraum werden auf dem
     * Graphen gerechnet, in dem jede Zeitgleich-Klasse EIN Knoten ist.
     */
    float: number;
    /** Index der Zusammenhangs-Komponente (0 = größte). */
    component: number;
}

export interface BetweennessEntry {
    id: ID;
    /** Brandes-Betweenness, normiert auf max = 1. */
    score: number;
    /** Anzahl (transitiv) jüngerer SUs — nur gesetzt, wenn Hülle berechnet. */
    ancestors?: number;
    /** Anzahl (transitiv) älterer SUs. */
    descendants?: number;
}

export interface GraphAnalysis {
    suCount: number;
    edgeCount: number;
    redundantEdgeCount: number;
    /** SUs ohne jede Relation. */
    isolatedCount: number;
    componentCount: number;
    /** Komponenten-Größen, absteigend. */
    componentSizes: number[];
    /** Länge der längsten Kette (= Zahl der Ebenen im tiefsten Strang). */
    levelCount: number;
    /** Knoten je ASAP-Ebene (Index = depthAbove). */
    widthProfile: number[];
    degrees: Map<ID, DegreeEntry>;
    /** Grad-Spitzenreiter (Leithorizont-Kandidaten, nur mit jüngeren UND älteren Kontakten), absteigend nach total. */
    topDegree: DegreeEntry[];
    levels: Map<ID, NodeLevelInfo>;
    /** SUs mit Spielraum 0 (kritische Pfade), nur Komponenten mit ≥ 2 Ebenen. */
    criticalCount: number;
    maxFloat: number;
    /** Histogramm: Anzahl SUs je Spielraum-Wert (Index = float). */
    floatHistogram: number[];
    /** Größter Spielraum zuerst. */
    topFloat: Array<{ id: ID; float: number }>;
    /** null = wegen Graphgröße übersprungen. */
    betweenness: Map<ID, number> | null;
    topBetweenness: BetweennessEntry[];
    /**
     * Stratigrafische Auflösung: Anteil der SU-Paare, die in einer
     * Vorher/Nachher-Beziehung stehen (0..1). null = übersprungen.
     */
    orderedPairRatio: number | null;
}

interface AdjIdx {
    ids: ID[];
    index: Map<ID, number>;
    /** down[i] = Indizes direkt älterer Nachbarn (i ist `from`). */
    down: number[][];
    /** up[i] = Indizes direkt jüngerer Nachbarn (i ist `to`). */
    up: number[][];
}

function buildAdj(suIds: ID[], edges: Edge[]): AdjIdx {
    const index = new Map<ID, number>();
    suIds.forEach((id, i) => index.set(id, i));
    const down: number[][] = suIds.map(() => []);
    const up: number[][] = suIds.map(() => []);
    for (const e of edges) {
        const f = index.get(e.from);
        const t = index.get(e.to);
        if (f === undefined || t === undefined) continue;
        down[f].push(t);
        up[t].push(f);
    }
    return { ids: suIds, index, down, up };
}

/** Topologische Reihenfolge (Kahn, jünger → älter). Bei Zyklus: Restknoten hinten angehängt. */
function topoOrder(adj: AdjIdx): number[] {
    const n = adj.ids.length;
    const indeg = new Array<number>(n).fill(0);
    for (let i = 0; i < n; i++) for (const _t of adj.down[i]) indeg[_t]++;
    const order: number[] = [];
    const queue: number[] = [];
    for (let i = 0; i < n; i++) if (indeg[i] === 0) queue.push(i);
    while (queue.length > 0) {
        const cur = queue.shift()!;
        order.push(cur);
        for (const t of adj.down[cur]) {
            if (--indeg[t] === 0) queue.push(t);
        }
    }
    if (order.length < n) {
        const seen = new Set(order);
        for (let i = 0; i < n; i++) if (!seen.has(i)) order.push(i);
    }
    return order;
}

/** Brandes-Betweenness (gerichtet, ungewichtet), roh (unnormiert). */
function brandesBetweenness(adj: AdjIdx): Float64Array {
    const n = adj.ids.length;
    const cb = new Float64Array(n);
    const sigma = new Float64Array(n);
    const dist = new Int32Array(n);
    const delta = new Float64Array(n);
    const preds: number[][] = new Array(n);
    const stack = new Int32Array(n);
    const queue = new Int32Array(n);
    for (let s = 0; s < n; s++) {
        if (adj.down[s].length === 0) continue;
        sigma.fill(0);
        dist.fill(-1);
        let stackTop = 0;
        let qHead = 0;
        let qTail = 0;
        sigma[s] = 1;
        dist[s] = 0;
        queue[qTail++] = s;
        while (qHead < qTail) {
            const v = queue[qHead++];
            stack[stackTop++] = v;
            for (const w of adj.down[v]) {
                if (dist[w] < 0) {
                    dist[w] = dist[v] + 1;
                    queue[qTail++] = w;
                    preds[w] = [];
                }
                if (dist[w] === dist[v] + 1) {
                    sigma[w] += sigma[v];
                    preds[w].push(v);
                }
            }
        }
        delta.fill(0);
        while (stackTop > 0) {
            const w = stack[--stackTop];
            if (w === s) continue;
            const coeff = (1 + delta[w]) / sigma[w];
            for (const v of preds[w]) delta[v] += sigma[v] * coeff;
            cb[w] += delta[w];
        }
    }
    return cb;
}

/** Popcount über ein Uint32Array-Bitset. */
function popcount(row: Uint32Array): number {
    let count = 0;
    for (let i = 0; i < row.length; i++) {
        let v = row[i];
        v = v - ((v >>> 1) & 0x55555555);
        v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
        count += (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
    }
    return count;
}

/**
 * Transitive Hülle als Bitsets (reverse Topo-DP). Liefert je Knoten die
 * Anzahl transitiver Nachfahren entlang `down` — für Vorfahren mit
 * vertauschten Adjazenzlisten aufrufen.
 */
function closureCounts(adj: AdjIdx, order: number[], useUp: boolean): Uint32Array {
    const n = adj.ids.length;
    const words = Math.ceil(n / 32) || 1;
    const rows: Uint32Array[] = new Array(n);
    const counts = new Uint32Array(n);
    const lists = useUp ? adj.up : adj.down;
    const walk = useUp ? order : [...order].reverse();
    for (const i of walk) {
        const row = new Uint32Array(words);
        for (const c of lists[i]) {
            row[c >>> 5] |= 1 << (c & 31);
            const childRow = rows[c];
            if (childRow) for (let w = 0; w < words; w++) row[w] |= childRow[w];
        }
        rows[i] = row;
        counts[i] = popcount(row);
    }
    return counts;
}

/**
 * Zeitgleich-Klassen zu je EINEM Knoten zusammengefasst (Ids = Repräsentanten
 * bzw. die SU selbst). Kanten werden umgelegt, Self-Loops entfallen.
 * `classOf[i]` = Index des Klassen-Knotens der SU i.
 */
function condenseContemporary(
    suIds: ID[],
    edges: Edge[],
    pairs: ContemporaryPair[],
): { adj: AdjIdx; classOf: Int32Array } {
    const suIdSet = new Set(suIds);
    const rep = buildContemporaryRep(
        pairs.filter(p => suIdSet.has(p.a) && suIdSet.has(p.b)),
        suIds,
    );
    if (rep.size === 0) {
        const classOf = new Int32Array(suIds.length);
        for (let i = 0; i < suIds.length; i++) classOf[i] = i;
        return { adj: buildAdj(suIds, edges), classOf };
    }
    const classIds: ID[] = [];
    const classIndex = new Map<ID, number>();
    const classOf = new Int32Array(suIds.length);
    suIds.forEach((id, i) => {
        const r = rep.get(id) ?? id;
        let c = classIndex.get(r);
        if (c === undefined) {
            c = classIds.length;
            classIds.push(r);
            classIndex.set(r, c);
        }
        classOf[i] = c;
    });
    const classEdges: Edge[] = [];
    for (const e of edges) {
        const from = rep.get(e.from) ?? e.from;
        const to = rep.get(e.to) ?? e.to;
        if (from === to) continue;
        classEdges.push({ ...e, from, to });
    }
    return { adj: buildAdj(classIds, classEdges), classOf };
}

export function analyzeGraph(
    suIds: ID[],
    edges: Edge[],
    redundantEdgeIds: Set<ID>,
    contemporaryPairs: ContemporaryPair[] = [],
): GraphAnalysis {
    const adj = buildAdj(suIds, edges);
    const n = suIds.length;
    const order = topoOrder(adj);

    // Grade
    const degrees = new Map<ID, DegreeEntry>();
    for (let i = 0; i < n; i++) {
        degrees.set(suIds[i], {
            id: suIds[i],
            younger: adj.up[i].length,
            older: adj.down[i].length,
            total: adj.up[i].length + adj.down[i].length,
        });
    }
    // Nur SUs mit Verbindungen nach oben UND unten (2026-10-13): ein
    // Leithorizont trennt Jüngeres von Älterem.
    const topDegree = [...degrees.values()]
        .filter(d => d.younger > 0 && d.older > 0)
        .sort((a, b) => b.total - a.total)
        .slice(0, 10);

    // Ebenen, Komponenten, Spielraum: auf dem Graphen der Zeitgleich-Klassen
    // (jede Klasse EIN Knoten; ohne Paare identisch mit dem SU-Graphen).
    const { adj: cadj, classOf } = condenseContemporary(suIds, edges, contemporaryPairs);
    const cn = cadj.ids.length;
    const corder = topoOrder(cadj);

    // Komponenten (ungerichtet, BFS); Größe = Zahl der SUs, nicht der Klassen
    const componentOf = new Int32Array(cn).fill(-1);
    const rawSizes: number[] = [];
    for (let i = 0; i < cn; i++) {
        if (componentOf[i] >= 0) continue;
        const c = rawSizes.length;
        const queue = [i];
        componentOf[i] = c;
        while (queue.length > 0) {
            const cur = queue.pop()!;
            for (const nb of cadj.down[cur]) if (componentOf[nb] < 0) { componentOf[nb] = c; queue.push(nb); }
            for (const nb of cadj.up[cur]) if (componentOf[nb] < 0) { componentOf[nb] = c; queue.push(nb); }
        }
        rawSizes.push(0);
    }
    for (let i = 0; i < n; i++) rawSizes[componentOf[classOf[i]]]++;
    // Komponenten nach Größe absteigend umnummerieren (0 = größte)
    const compOrder = rawSizes.map((size, c) => ({ c, size })).sort((a, b) => b.size - a.size);
    const compRemap = new Int32Array(rawSizes.length);
    compOrder.forEach((entry, rank) => { compRemap[entry.c] = rank; });
    const componentSizes = compOrder.map(e => e.size);

    // Ebenen: ASAP (depthAbove) + Tiefe darunter (depthBelow), per Topo-DP
    const depthAbove = new Int32Array(cn);
    const depthBelow = new Int32Array(cn);
    for (const i of corder) {
        for (const t of cadj.down[i]) {
            if (depthAbove[i] + 1 > depthAbove[t]) depthAbove[t] = depthAbove[i] + 1;
        }
    }
    for (let k = corder.length - 1; k >= 0; k--) {
        const i = corder[k];
        for (const t of cadj.down[i]) {
            if (depthBelow[t] + 1 > depthBelow[i]) depthBelow[i] = depthBelow[t] + 1;
        }
    }
    // längste Kette je Komponente → Spielraum
    const compLevels = new Int32Array(rawSizes.length);
    for (let i = 0; i < cn; i++) {
        const chain = depthAbove[i] + depthBelow[i] + 1;
        if (chain > compLevels[componentOf[i]]) compLevels[componentOf[i]] = chain;
    }
    const levels = new Map<ID, NodeLevelInfo>();
    const floatHistogram: number[] = [];
    const floats: Array<{ id: ID; float: number }> = [];
    let criticalCount = 0;
    let maxFloat = 0;
    let levelCount = 0;
    const widthProfile: number[] = [];
    for (let i = 0; i < n; i++) {
        const c = classOf[i];
        const compChain = compLevels[componentOf[c]];
        const float = compChain - 1 - depthAbove[c] - depthBelow[c];
        levels.set(suIds[i], {
            depthAbove: depthAbove[c],
            depthBelow: depthBelow[c],
            float,
            component: compRemap[componentOf[c]],
        });
        if (compChain > 1) {
            if (float === 0) criticalCount++;
            else floats.push({ id: suIds[i], float });
        }
        if (float > maxFloat) maxFloat = float;
        floatHistogram[float] = (floatHistogram[float] ?? 0) + 1;
        if (compChain > levelCount) levelCount = compChain;
        widthProfile[depthAbove[c]] = (widthProfile[depthAbove[c]] ?? 0) + 1;
    }
    for (let i = 0; i < floatHistogram.length; i++) floatHistogram[i] = floatHistogram[i] ?? 0;
    for (let i = 0; i < widthProfile.length; i++) widthProfile[i] = widthProfile[i] ?? 0;
    floats.sort((a, b) => b.float - a.float);

    // Betweenness + transitive Hülle (mit Größen-Schranken)
    let betweenness: Map<ID, number> | null = null;
    let topBetweenness: BetweennessEntry[] = [];
    let orderedPairRatio: number | null = null;
    let ancestorCounts: Uint32Array | null = null;
    let descendantCounts: Uint32Array | null = null;

    if (n > 0 && n <= CLOSURE_MAX_NODES) {
        descendantCounts = closureCounts(adj, order, false);
        ancestorCounts = closureCounts(adj, order, true);
        let ordered = 0;
        for (let i = 0; i < n; i++) ordered += descendantCounts[i];
        const totalPairs = (n * (n - 1)) / 2;
        orderedPairRatio = totalPairs > 0 ? ordered / totalPairs : 0;
    }

    if (n > 0 && n <= BETWEENNESS_MAX_NODES && edges.length > 0) {
        const cb = brandesBetweenness(adj);
        let max = 0;
        for (let i = 0; i < n; i++) if (cb[i] > max) max = cb[i];
        betweenness = new Map();
        for (let i = 0; i < n; i++) {
            betweenness.set(suIds[i], max > 0 ? cb[i] / max : 0);
        }
        topBetweenness = suIds
            .map((id, i) => ({
                id,
                score: max > 0 ? cb[i] / max : 0,
                ancestors: ancestorCounts ? ancestorCounts[i] : undefined,
                descendants: descendantCounts ? descendantCounts[i] : undefined,
            }))
            .filter(e => e.score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, 10);
    }

    let isolatedCount = 0;
    for (const d of degrees.values()) if (d.total === 0) isolatedCount++;

    let redundantEdgeCount = 0;
    for (const e of edges) if (redundantEdgeIds.has(e.id)) redundantEdgeCount++;

    return {
        suCount: n,
        edgeCount: edges.length,
        redundantEdgeCount,
        isolatedCount,
        componentCount: componentSizes.length,
        componentSizes,
        levelCount,
        widthProfile,
        degrees,
        topDegree,
        levels,
        criticalCount,
        maxFloat,
        floatHistogram,
        topFloat: floats.slice(0, 10),
        betweenness,
        topBetweenness,
        orderedPairRatio,
    };
}
