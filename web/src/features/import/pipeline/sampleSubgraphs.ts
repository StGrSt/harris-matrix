import { i18n } from '../../../i18n';
import type { Edge, ID, ProjectSnapshot } from '../../../state/types/domain';
import { buildSameAsRep, sameAsClassMembers } from '../../../state/utils/sameAs';

/**
 * Stichproben-Teilgraphen für die Import-Vorschau (Konzept 3.4).
 *
 * Statt des Gesamtgraphen (bei Realdaten Hunderte Knoten — unlesbar und
 * teuer) werden wenige kleine, gezielt gewählte Ausschnitte gerendert,
 * zu denen der Nutzer die Chronologie fachlich bestätigen kann:
 *   1. ein Stück der LÄNGSTEN Kette (Sequenz jung → alt),
 *   2. der Knoten mit den meisten direkten Nachbarn (Hub),
 *   3. falls vorhanden: eine same-as-Klasse mit Umfeld.
 * Jede Stichprobe trägt verbalisierte Aussagen („X ist jünger als Y"),
 * die der Nutzer gegen sein Grabungswissen prüft.
 */

export interface SampleSubgraph {
    title: string;
    /** Verbalisierte Prüf-Aussagen, die der Nutzer bestätigen soll. */
    statements: string[];
    snapshot: ProjectSnapshot;
}

const MAX_SAMPLE_NODES = 12;

/** Unterhalb dieser Größe lohnt kein Sampling — Gesamtgraph direkt zeigen. */
export const SMALL_GRAPH_LIMIT = 20;

/** Anzahl an Edges beteiligter SUs (nur die erscheinen im Graph). */
export function connectedNodeCount(snapshot: ProjectSnapshot): number {
    const ids = new Set<ID>();
    for (const e of snapshot.edges) { ids.add(e.from); ids.add(e.to); }
    return ids.size;
}

/** Induzierter Teilgraph: nur SUs/Edges/Members/Paare innerhalb von `ids`. */
function induce(snapshot: ProjectSnapshot, ids: Set<ID>): ProjectSnapshot {
    return {
        id: snapshot.id,
        name: snapshot.name,
        sus: snapshot.sus.filter(s => ids.has(s.id)),
        edges: snapshot.edges.filter(e => ids.has(e.from) && ids.has(e.to)),
        groups: snapshot.groups.map(g => ({
            ...g,
            members: g.members.filter(m => ids.has(m)),
            subgroupIds: undefined,
        })).filter(g => g.members.length > 0),
        periods: snapshot.periods.map(p => ({ ...p, members: p.members.filter(m => ids.has(m)) })),
        sameAs: (snapshot.sameAs ?? []).filter(p => ids.has(p.a) && ids.has(p.b)),
    };
}

function buildAdj(edges: Edge[]): { succs: Map<ID, ID[]>; preds: Map<ID, ID[]> } {
    const succs = new Map<ID, ID[]>();
    const preds = new Map<ID, ID[]>();
    for (const e of edges) {
        const s = succs.get(e.from);
        if (s) s.push(e.to); else succs.set(e.from, [e.to]);
        const p = preds.get(e.to);
        if (p) p.push(e.from); else preds.set(e.to, [e.from]);
    }
    return { succs, preds };
}

/** Längster Pfad im DAG (jung → alt) via DP über Kahn-Topo-Ordnung. */
function longestChain(edges: Edge[]): ID[] {
    const { succs, preds } = buildAdj(edges);
    const nodes = new Set<ID>();
    for (const e of edges) { nodes.add(e.from); nodes.add(e.to); }

    const inDeg = new Map<ID, number>();
    for (const n of nodes) inDeg.set(n, preds.get(n)?.length ?? 0);
    const queue = [...nodes].filter(n => inDeg.get(n) === 0);
    const topo: ID[] = [];
    while (queue.length > 0) {
        const u = queue.shift()!;
        topo.push(u);
        for (const w of succs.get(u) ?? []) {
            const d = (inDeg.get(w) ?? 1) - 1;
            inDeg.set(w, d);
            if (d === 0) queue.push(w);
        }
    }

    const dist = new Map<ID, number>();
    const pred = new Map<ID, ID>();
    let best: ID | null = null;
    for (const u of topo) {
        const du = dist.get(u) ?? 0;
        if (best === null || du > (dist.get(best) ?? 0)) best = u;
        for (const w of succs.get(u) ?? []) {
            if (du + 1 > (dist.get(w) ?? 0)) {
                dist.set(w, du + 1);
                pred.set(w, u);
            }
        }
    }
    if (best === null) return [];
    const path: ID[] = [];
    let cur: ID | undefined = best;
    while (cur !== undefined) { path.push(cur); cur = pred.get(cur); }
    return path.reverse(); // jüngste zuerst
}

export function pickSampleSubgraphs(snapshot: ProjectSnapshot): SampleSubgraph[] {
    const nameOf = new Map(snapshot.sus.map(s => [s.id, s.name]));
    const name = (id: ID) => i18n.t('importPipeline:quoted', { name: nameOf.get(id) ?? id });
    const samples: SampleSubgraph[] = [];
    const edges = snapshot.edges;
    if (edges.length === 0) return samples;

    // ── 1. Sequenz: Stück der längsten Kette ────────────────────────────────
    const chain = longestChain(edges).slice(0, 6);
    const chainSet = new Set(chain);
    if (chain.length >= 2) {
        samples.push({
            title: i18n.t('importPipeline:sample.sequenceTitle', { count: chain.length }),
            statements: [
                i18n.t('importPipeline:sample.sequenceYoungest', { name: name(chain[0]) }),
                chain.slice(0, -1).map((id, i) => i18n.t('importPipeline:sample.youngerThan', { a: name(id), b: name(chain[i + 1]) })).join('; ') + '.',
            ],
            snapshot: induce(snapshot, chainSet),
        });
    }

    // ── 2. Hub: Knoten mit den meisten direkten Nachbarn ────────────────────
    const { succs, preds } = buildAdj(edges);
    let hub: ID | null = null;
    let hubDeg = 0;
    for (const [id] of nameOf) {
        const deg = (succs.get(id)?.length ?? 0) + (preds.get(id)?.length ?? 0);
        // bevorzugt ein Hub, der nicht schon in der Ketten-Stichprobe steckt
        if (deg > hubDeg || (deg === hubDeg && hub !== null && chainSet.has(hub) && !chainSet.has(id))) {
            hub = id;
            hubDeg = deg;
        }
    }
    if (hub !== null && hubDeg >= 3) {
        const younger = (preds.get(hub) ?? []).slice(0, 4);
        const older = (succs.get(hub) ?? []).slice(0, 4);
        const ids = new Set<ID>([hub, ...younger, ...older]);
        const statements: string[] = [];
        if (younger.length > 0) {
            statements.push(i18n.t('importPipeline:sample.hubYounger', { count: younger.length, list: younger.map(name).join(', '), hub: name(hub) }));
        }
        if (older.length > 0) {
            statements.push(i18n.t('importPipeline:sample.hubOlder', { count: older.length, list: older.map(name).join(', '), hub: name(hub) }));
        }
        samples.push({
            title: i18n.t('importPipeline:sample.hubTitle', { hub: nameOf.get(hub) ?? hub, count: hubDeg }),
            statements,
            snapshot: induce(snapshot, ids),
        });
    }

    // ── 3. same-as: eine Klasse mit Umfeld ──────────────────────────────────
    const pairs = snapshot.sameAs ?? [];
    if (pairs.length > 0) {
        const rep = buildSameAsRep(pairs);
        const firstClass = [...sameAsClassMembers(rep).values()][0] ?? [];
        if (firstClass.length >= 2) {
            const ids = new Set<ID>(firstClass);
            for (const member of firstClass) {
                for (const nbr of [...(succs.get(member) ?? []), ...(preds.get(member) ?? [])]) {
                    if (ids.size >= MAX_SAMPLE_NODES) break;
                    ids.add(nbr);
                }
            }
            samples.push({
                title: i18n.t('importPipeline:sample.sameAsTitle'),
                statements: [
                    i18n.t('importPipeline:sample.sameAsStatement', { list: firstClass.map(name).join(i18n.t('importPipeline:and')) }),
                ],
                snapshot: induce(snapshot, ids),
            });
        }
    }

    return samples;
}
