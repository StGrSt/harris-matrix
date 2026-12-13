/**
 * GRUPPENPHASEN — Chronologie-Prüfung (pures Modul, 2026-10-02).
 *
 * Eine Gruppenphase ist eine Phase INNERHALB einer Gruppe; je Gruppe stehen
 * sie in einer festen Folge jung → alt. Daraus folgt für den Graphen: jedes
 * Mitglied einer jüngeren Gruppenphase liegt über jedem Mitglied einer
 * älteren derselben Gruppe. Diese Folge darf dem Rest des Projekts nicht
 * widersprechen. Die Layout-Engine (layer-engine ≥ 2.5.0, „Gruppenphasen")
 * verwirft widersprüchliche Zuordnungen still mit einer Meldung — hier wird
 * dieselbe Aussage schon bei der EINGABE geprüft, damit der Widerspruch gar
 * nicht erst im Projekt steht:
 *
 *   (a) Stratigrafie gegen Phasenfolge: kein Mitglied liegt stratigrafisch
 *       über einem Mitglied einer jüngeren bzw. unter einem einer älteren
 *       Gruppenphase — auch nicht über mehrere Gruppen hinweg (Untergruppen,
 *       zeitgleich gesetzte Gruppenphasen).
 *   (b) Zeitgleiche SUs stehen auf gleicher Höhe: eine Zeitgleich-Klasse kann
 *       nicht in zwei Gruppenphasen derselben Gruppe liegen.
 *   (c) Zeitgleich gesetzte Gruppenphasen (A1 = B2 und A2 = B1) dürfen sich
 *       mit Phasenfolge und Stratigrafie nicht widersprechen.
 *   (d) Perioden-Zuordnung gegen Phasenfolge: durch die Folge darf keine SU
 *       einer älteren Periode/Phase über eine SU einer jüngeren kommen.
 *
 * MODELL: ein gerichteter Graph „liegt über". Knoten sind die ZEIT-Klassen der
 * SUs (gleichgesetzte und zeitgleiche SUs = ein Knoten) plus je Gruppenphase
 * ein Kopf- und ein Fuß-Knoten (zeitgleich gesetzte Gruppenphasen teilen sich
 * beide). Kanten: Stratigrafie; Kopf → Mitglied → Fuß; Kopf → Fuß; Fuß einer
 * Gruppenphase → Kopf der nächstälteren derselben Gruppe. (a)–(c) gelten
 * genau dann, wenn dieser Graph ZYKLENFREI ist. (d) rechnet die bestehenden
 * Perioden-Schranken (`computePeriodBounds`, Slot-Skala des Perioden-Baums)
 * auf diesem Graphen statt nur auf der Stratigrafie.
 *
 * Gemeldet wird nur, was die Gruppenphasen VERURSACHEN: ein Widerspruch, der
 * auch ohne sie bestünde (Altdaten), gehört nicht hierher und blockiert die
 * Gruppenphasen-Bearbeitung nicht.
 */
import { i18n } from '../../i18n';
import type { Edge, GroupPhase, ID, Period, SU } from '../types/domain';
import { buildPeriodChronologyTs, type PeriodChronology } from './periodTree';
import { computePeriodBoundsTs, intrinsicPeriodBoundsTs, type IntrinsicBound } from './periodValidation';
import { RULES_NONE } from './rulesEngine';
import { nativeFindGroupPhaseConflict, nativeGroupPhaseBlockedCandidates } from './rulesClasses';

interface Pair { a: ID; b: ID }

/** Alles, was die Prüfung braucht — der aktuelle oder ein GEPLANTER Projektstand. */
export interface GroupPhaseWorld {
    sus: Pick<SU, 'id' | 'name' | 'youngerOrEqualPeriodId' | 'olderOrEqualPeriodId' | 'youngerBoundStrict' | 'olderBoundStrict'>[];
    edges: Pick<Edge, 'from' | 'to'>[];
    /** In chronologischer Reihenfolge (`period.allIds`), Perioden UND Phasen. */
    periods: Period[];
    sameAs: Pair[];
    contemporary: Pair[];
    /** Je Gruppe gelesen jung → alt. */
    groupPhases: GroupPhase[];
    groupPhaseContemporary: Pair[];
}

export interface GroupPhaseConflict {
    /** 'order' = (a)–(c), 'period' = (d). */
    kind: 'order' | 'period';
    /** Klartext für den Nutzer. */
    message: string;
    /**
     * Beteiligte SUs (Vertreter ihrer Zeit-Klasse): die SU-Knoten des Kreises
     * bzw. die SUs mit Perioden-Widerspruch (2026-10-31, für die Zeichnung im
     * Minigraph des Relationen-Screens und die Maßnahmen-Knöpfe).
     */
    sus: ID[];
    /** Relationen des Projekts auf dem Kreis (zwischen aufeinanderfolgenden SU-Knoten, über Zeit-Klassen gelesen); bei 'period' leer. */
    edges: ID[];
    /** Beteiligte Gruppenphasen. */
    phaseIds: ID[];
}

const HEAD = '\u0000gp-head:';
const FOOT = '\u0000gp-foot:';

function unionFind(pairs: Pair[]): (id: ID) => ID {
    const parent = new Map<ID, ID>();
    const find = (x: ID): ID => {
        let root = x;
        for (let p = parent.get(root); p !== undefined; p = parent.get(root)) root = p;
        let cur = x;
        while (cur !== root) {
            const next = parent.get(cur)!;
            parent.set(cur, root);
            cur = next;
        }
        return root;
    };
    for (const p of pairs) {
        const ra = find(p.a), rb = find(p.b);
        if (ra !== rb) parent.set(rb, ra);
    }
    return find;
}

/** Der „liegt über"-Graph (s. Modulkopf). */
export interface GroupPhaseGraph {
    /** Knoten einer SU = Repräsentant ihrer Zeit-Klasse. */
    nodeOf: (suId: ID) => string;
    fwd: Map<string, string[]>;
    back: Map<string, string[]>;
    /** Lesbarer Name eines Knotens (SU-Name bzw. „Beginn/Ende Gruppenphase …"). */
    label: (node: string) => string;
    /** Vertreter der Zeitgleich-Klasse einer Gruppenphase (Kopf-/Fuß-Knoten tragen ihn). */
    phaseRep: (phaseId: ID) => ID;
}

function buildGraph(world: GroupPhaseWorld, withPhases: boolean): GroupPhaseGraph {
    const timeRep = unionFind([...world.sameAs, ...world.contemporary]);
    const phaseRep = unionFind(world.groupPhaseContemporary);
    const fwd = new Map<string, string[]>();
    const back = new Map<string, string[]>();
    const seen = new Set<string>();
    const link = (a: string, b: string) => {
        if (a === b) return;
        const key = a + '\u0001' + b;
        if (seen.has(key)) return;
        seen.add(key);
        const f = fwd.get(a);
        if (f) f.push(b); else fwd.set(a, [b]);
        const r = back.get(b);
        if (r) r.push(a); else back.set(b, [a]);
    };
    // Eine Kante INNERHALB einer Zeit-Klasse ist ein Altfehler der Daten —
    // sie fällt hier als Selbstkante heraus.
    for (const e of world.edges) link(timeRep(e.from), timeRep(e.to));

    const phaseNames = new Map<ID, string[]>();
    if (withPhases) {
        const lastOfGroup = new Map<ID, ID>();
        for (const p of world.groupPhases) {
            const r = phaseRep(p.id);
            const names = phaseNames.get(r);
            if (names) names.push(p.name); else phaseNames.set(r, [p.name]);
            const head = HEAD + r, foot = FOOT + r;
            link(head, foot);
            for (const m of p.members) {
                const n = timeRep(m);
                link(head, n);
                link(n, foot);
            }
            const prev = lastOfGroup.get(p.groupId);
            // Zwei zeitgleich gesetzte Phasen DERSELBEN Gruppe ergäben hier
            // Fuß → Kopf derselben Klasse, mit Kopf → Fuß also einen Zyklus.
            if (prev !== undefined) link(FOOT + phaseRep(prev), HEAD + r);
            lastOfGroup.set(p.groupId, p.id);
        }
    }

    // Ein SU-Knoten steht für seine ganze ZEIT-KLASSE (gleichgesetzt/zeitgleich).
    // Benannt wird die Klasse, nicht nur ihr Vertreter (2026-11-08: „88"
    // stand für 88 = 208, der Kreis war so nicht nachvollziehbar).
    const classNames = new Map<string, string[]>();
    for (const su of world.sus) {
        const r = timeRep(su.id);
        const list = classNames.get(r);
        if (list) list.push(su.name); else classNames.set(r, [su.name]);
    }
    const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
    const label = (node: string): string => {
        if (node.startsWith(HEAD)) return i18n.t('validation:groupPhases.head', { name: (phaseNames.get(node.slice(HEAD.length)) ?? ['?']).join(' = ') });
        if (node.startsWith(FOOT)) return i18n.t('validation:groupPhases.foot', { name: (phaseNames.get(node.slice(FOOT.length)) ?? ['?']).join(' = ') });
        const names = (classNames.get(node) ?? [node]).sort(byName);
        return names.length > 5 ? `${names.slice(0, 5).join(' = ')} = … (+${names.length - 5})` : names.join(' = ');
    };
    return { nodeOf: timeRep, fwd, back, label, phaseRep };
}

/** Der Graph MIT Gruppenphasen — für Erreichbarkeits-Fragen (Kanten-Kandidaten). */
export function buildGroupPhaseGraph(world: GroupPhaseWorld): GroupPhaseGraph {
    return buildGraph(world, true);
}

/** Derselbe Graph OHNE Gruppenphasen — der Vergleichsstand („bestünde auch ohne sie"). */
export function buildBaselineGraph(world: GroupPhaseWorld): GroupPhaseGraph {
    return buildGraph(world, false);
}

/** Alle von `start` aus erreichbaren Knoten (inklusive `start`). */
export function reachFrom(adj: Map<string, string[]>, start: string): Set<string> {
    const seen = new Set<string>([start]);
    const stack = [start];
    while (stack.length > 0) {
        for (const n of adj.get(stack.pop()!) ?? []) {
            if (!seen.has(n)) { seen.add(n); stack.push(n); }
        }
    }
    return seen;
}

/** Ein Zyklus als Knotenfolge (erster = letzter Knoten), oder null. Iterativ — große Graphen. */
function findCycle(fwd: Map<string, string[]>): string[] | null {
    const state = new Map<string, 1 | 2>(); // 1 = auf dem Stapel, 2 = erledigt
    for (const root of fwd.keys()) {
        if (state.has(root)) continue;
        const path: string[] = [root];
        const iter: number[] = [0];
        state.set(root, 1);
        while (path.length > 0) {
            const cur = path[path.length - 1];
            const out = fwd.get(cur) ?? [];
            const i = iter[iter.length - 1];
            if (i >= out.length) {
                state.set(cur, 2);
                path.pop();
                iter.pop();
                continue;
            }
            iter[iter.length - 1] = i + 1;
            const next = out[i];
            const st = state.get(next);
            if (st === 1) return [...path.slice(path.indexOf(next)), next];
            if (st === undefined) {
                state.set(next, 1);
                path.push(next);
                iter.push(0);
            }
        }
    }
    return null;
}

/** Zuweisung und intrinsische Schranken auf die Knoten (Zeit-Klassen) umgelegt. */
function periodInputs(world: GroupPhaseWorld, chrono: PeriodChronology, nodeOf: (id: ID) => string) {
    const suToPeriod = new Map<ID, ID>();
    for (const p of world.periods) {
        for (const m of p.members) {
            const n = nodeOf(m);
            if (!suToPeriod.has(n)) suToPeriod.set(n, p.id);
        }
    }
    const intrinsic = new Map<ID, IntrinsicBound>();
    for (const [id, b] of intrinsicPeriodBoundsTs(world.sus, chrono)) {
        const n = nodeOf(id);
        const cur = intrinsic.get(n);
        intrinsic.set(n, {
            min: cur?.min === undefined ? b.min : b.min === undefined ? cur.min : Math.max(cur.min, b.min),
            max: cur?.max === undefined ? b.max : b.max === undefined ? cur.max : Math.min(cur.max, b.max),
        });
    }
    return { suToPeriod, intrinsic };
}

/** Knoten, deren Perioden-Zuordnung bzw. Schranken auf diesem Graphen nicht aufgehen. */
function periodConflictNodes(
    graph: GroupPhaseGraph,
    chrono: PeriodChronology,
    suToPeriod: Map<ID, ID>,
    intrinsic: Map<ID, IntrinsicBound>,
): Set<string> {
    const edges: Edge[] = [];
    for (const [from, outs] of graph.fwd) for (const to of outs) edges.push({ id: '', from, to });
    const out = new Set<string>();
    for (const [n, b] of computePeriodBoundsTs(chrono, suToPeriod, edges, intrinsic)) {
        const p = suToPeriod.get(n);
        const span = p === undefined ? undefined : chrono.span.get(p);
        if (span) {
            if (b.younger !== null && span.hi < b.younger) out.add(n);
            if (b.older !== null && span.lo > b.older) out.add(n);
        }
        if (b.younger !== null && b.older !== null && b.younger > b.older) out.add(n);
    }
    return out;
}

/**
 * Erster Widerspruch, den die Gruppenphasen in diesem Projektstand
 * verursachen — oder null. O(V + E).
 */
export function findGroupPhaseConflict(world: GroupPhaseWorld): GroupPhaseConflict | null {
    const native = nativeFindGroupPhaseConflict(world);
    return native !== RULES_NONE ? native : findGroupPhaseConflictTs(world);
}

/** TypeScript-Fassung von `findGroupPhaseConflict`. */
export function findGroupPhaseConflictTs(world: GroupPhaseWorld): GroupPhaseConflict | null {
    if (world.groupPhases.length === 0) return null;
    const graph = buildGraph(world, true);
    const cycle = findCycle(graph.fwd);
    const baseline = buildGraph(world, false);
    if (cycle) {
        // Bestünde der Zyklus auch ohne Gruppenphasen, ist er nicht unserer.
        if (findCycle(baseline.fwd)) return null;
        const isSu = (n: string) => !n.startsWith(HEAD) && !n.startsWith(FOOT);
        const nodes = cycle.slice(0, -1); // letzter = erster
        const phaseReps = new Set(nodes.filter(n => !isSu(n)).map(n => n.slice(HEAD.length)));
        const edgeIds: ID[] = [];
        for (let i = 0; i < nodes.length; i++) {
            const u = nodes[i], v = nodes[(i + 1) % nodes.length];
            if (!isSu(u) || !isSu(v)) continue;
            for (const e of world.edges) {
                if ('id' in e && typeof e.id === 'string' && graph.nodeOf(e.from) === u && graph.nodeOf(e.to) === v) edgeIds.push(e.id);
            }
        }
        return {
            kind: 'order',
            message: i18n.t('validation:groupPhases.orderConflict', { cycle: cycle.map(graph.label).join(' → ') }),
            sus: nodes.filter(isSu),
            edges: edgeIds,
            phaseIds: world.groupPhases.filter(p => phaseReps.has(graph.phaseRep(p.id))).map(p => p.id),
        };
    }
    if (world.periods.length === 0) return null;
    const chrono = buildPeriodChronologyTs(world.periods, world.periods.map(p => p.id));
    const { suToPeriod, intrinsic } = periodInputs(world, chrono, graph.nodeOf);
    const withPhases = periodConflictNodes(graph, chrono, suToPeriod, intrinsic);
    if (withPhases.size === 0) return null;
    const without = periodConflictNodes(baseline, chrono, suToPeriod, intrinsic);
    const all = [...withPhases].filter(n => !without.has(n));
    if (all.length === 0) return null;
    // Genannt werden die SUs; Kopf-/Fuß-Knoten nur, wenn keine SU betroffen ist.
    const susOnly = all.filter(n => !n.startsWith(HEAD) && !n.startsWith(FOOT));
    const fresh = susOnly.length > 0 ? susOnly : all;
    const names = fresh.slice(0, 5).map(graph.label).join(', ') + (fresh.length > 5 ? ` … (+${fresh.length - 5})` : '');
    const susSet = new Set(susOnly);
    return {
        kind: 'period',
        message: i18n.t('validation:groupPhases.periodConflict', { names }),
        sus: susOnly,
        edges: [],
        phaseIds: world.groupPhases.filter(p => p.members.some(m => susSet.has(graph.nodeOf(m)))).map(p => p.id),
    };
}

/**
 * Kandidaten-Kanten gegen DENSELBEN Anker (Relationen-Panel): welche würden
 * NUR wegen der Gruppenphasen-Folge einen Kreis schließen? Zwei Suchen je
 * Graph statt einer Vollprüfung je Kandidat.
 *   incoming: Kandidat → Anker (Kandidat wäre jünger)
 *   outgoing: Anker → Kandidat (Kandidat wäre älter)
 */
export function groupPhaseBlockedCandidates(
    world: GroupPhaseWorld,
    anchor: ID,
    direction: 'incoming' | 'outgoing',
    candidates: ID[],
): Set<ID> {
    const native = nativeGroupPhaseBlockedCandidates(world, anchor, direction, candidates);
    return native !== RULES_NONE ? native : groupPhaseBlockedCandidatesTs(world, anchor, direction, candidates);
}

/** TypeScript-Fassung von `groupPhaseBlockedCandidates`. */
export function groupPhaseBlockedCandidatesTs(
    world: GroupPhaseWorld,
    anchor: ID,
    direction: 'incoming' | 'outgoing',
    candidates: ID[],
): Set<ID> {
    const out = new Set<ID>();
    if (world.groupPhases.length === 0) return out;
    const graph = buildGraph(world, true);
    const baseline = buildGraph(world, false);
    const pick = (g: GroupPhaseGraph) =>
        reachFrom(direction === 'incoming' ? g.fwd : g.back, g.nodeOf(anchor));
    const blocked = pick(graph);
    const blockedAnyway = pick(baseline);
    for (const c of candidates) {
        const n = graph.nodeOf(c);
        if (n !== graph.nodeOf(anchor) && blocked.has(n) && !blockedAnyway.has(n)) out.add(c);
    }
    return out;
}
