import type { Edge, ID, Period, SU } from '../types/domain';
import { buildPeriodChronology, buildPeriodChronologyTs, type PeriodChronology } from './periodTree';
import { RULES_NONE, rulesActive } from './rulesEngine';
import {
    nativeCanAssignSuToPeriod,
    nativeCanRemoveSuFromPeriod,
    nativeCanReorderPeriod,
    nativeComputePeriodBounds,
    nativeFindCascadePeriodNodes,
    nativeIntrinsicPeriodBounds,
} from './rulesPeriods';

/**
 * PHASEN (2026-07-27): Die Rechen-Skala sind nicht mehr die Perioden-ids,
 * sondern die BLÄTTER des Perioden-Baums („Slots", periodTree.ts). Jede
 * Periode/Phase belegt darauf ein Intervall. Damit die zahlreichen
 * Aufrufstellen unverändert bleiben können, akzeptieren die Funktionen hier
 * WAHLWEISE die alte flache Liste `ID[]` oder eine fertige `PeriodChronology`.
 * Aus einer flachen Liste wird eine triviale Chronologie gebaut, in der jede
 * Periode ein Blatt ist — dann rechnet alles Zahl für Zahl wie vorher.
 */
export type PeriodScale = ID[] | PeriodChronology;

const isChronology = (s: PeriodScale): s is PeriodChronology =>
    !Array.isArray(s) && typeof s === 'object' && 'slots' in s;

/** Normalisiert die Skala; flache Listen werden zu Blatt-Chronologien. */
export function toChronology(scale: PeriodScale): PeriodChronology {
    if (isChronology(scale)) return scale;
    const fake: Period[] = scale.map(id => ({ id, name: '', color: '', members: [] }));
    return buildPeriodChronology(fake, scale);
}

/** `toChronology` ohne Regelmodul — für die TypeScript-Fassungen (`…Ts`). */
export function toChronologyTs(scale: PeriodScale): PeriodChronology {
    if (isChronology(scale)) return scale;
    const fake: Period[] = scale.map(id => ({ id, name: '', color: '', members: [] }));
    return buildPeriodChronologyTs(fake, scale);
}

/**
 * Skala für das Regelmodul (Stufe 1, 2026-12-10); null = Modul aus oder die
 * Skala ist weder Liste noch Chronologie — dann rechnet die TypeScript-Fassung.
 */
function moduleScale(scale: PeriodScale): PeriodChronology | null {
    if (!rulesActive(1) || scale === null || typeof scale !== 'object') return null;
    return Array.isArray(scale) || isChronology(scale) ? toChronology(scale) : null;
}

/** Anzahl der Slots (frühere „Anzahl Perioden"). */
const slotCount = (c: PeriodChronology) => c.slots.length;

/**
 * Intrinsische Perioden-Schranke einer SU (Index-Skala, 0 = jüngste):
 * min = „älter oder gleich Periode[min]", max = „jünger oder gleich
 * Periode[max]" — aus den SU-Attributen olderOrEqualPeriodId /
 * youngerOrEqualPeriodId (2026-07-26: SUs ohne eindeutige
 * Periode trotzdem in einen Bereich bringen).
 */
export interface IntrinsicBound {
    min?: number;
    max?: number;
}

/**
 * Slot einer Schranke (Index-Skala, 0 = jüngster Slot):
 * - „jünger/gleich P" → hi(P) (höchstens so alt wie das Älteste in P),
 *   „jünger ALS P" (strict) → lo(P) − 1 (jünger als alles in P);
 * - „älter/gleich P" → lo(P), „älter ALS P" → hi(P) + 1.
 * Liegt das Ergebnis außerhalb der Skala (jünger als die jüngste Periode),
 * bleibt es so stehen — die Schranken-Rechnung meldet dann einen
 * Widerspruch. Unbekannte/nicht datierende Perioden → undefined.
 */
export function boundSlot(
    scale: PeriodScale,
    side: 'younger' | 'older',
    periodId: ID | undefined,
    strict: boolean | undefined,
): number | undefined {
    if (periodId === undefined) return undefined;
    // Verknüpfte Phase: Bezug ist der Block samt Verknüpfung (layer-engine ≥ 2.11.0).
    const chrono = toChronology(scale);
    const span = chrono.linkSpan.get(periodId) ?? chrono.span.get(periodId);
    if (!span) return undefined;
    if (side === 'younger') return strict ? span.lo - 1 : span.hi;
    return strict ? span.hi + 1 : span.lo;
}

/**
 * SU-Attribute → intrinsische Schranken (unbekannte Refs ignoriert).
 *
 * Die Schranken dürfen seit 2026-07-27 auch auf eine PHASE zeigen. Bei einem
 * Knoten mit Phasen zählt jeweils die SCHWÄCHSTE noch wahre Aussage:
 * „jünger/gleich B" heißt höchstens so alt wie das ÄLTESTE in B (hi),
 * „älter/gleich B" heißt mindestens so alt wie das JÜNGSTE in B (lo).
 */
export function intrinsicPeriodBounds(
    sus: Pick<SU, 'id' | 'youngerOrEqualPeriodId' | 'olderOrEqualPeriodId' | 'youngerBoundStrict' | 'olderBoundStrict'>[],
    scale: PeriodScale,
): Map<ID, IntrinsicBound> {
    const chrono = moduleScale(scale);
    if (chrono) {
        const native = nativeIntrinsicPeriodBounds(sus, chrono);
        if (native !== RULES_NONE) return native;
    }
    return intrinsicPeriodBoundsTs(sus, scale);
}

/** TypeScript-Fassung von `intrinsicPeriodBounds`. */
export function intrinsicPeriodBoundsTs(
    sus: Pick<SU, 'id' | 'youngerOrEqualPeriodId' | 'olderOrEqualPeriodId' | 'youngerBoundStrict' | 'olderBoundStrict'>[],
    scale: PeriodScale,
): Map<ID, IntrinsicBound> {
    const chrono = toChronologyTs(scale);
    const out = new Map<ID, IntrinsicBound>();
    for (const su of sus) {
        const max = boundSlot(chrono, 'younger', su.youngerOrEqualPeriodId, su.youngerBoundStrict);
        const min = boundSlot(chrono, 'older', su.olderOrEqualPeriodId, su.olderBoundStrict);
        if (min === undefined && max === undefined) continue;
        out.set(su.id, { min, max });
    }
    return out;
}

export type PeriodAssignmentResult =
    | { valid: true }
    | {
          valid: false;
          /**
           * 'group-phase-order' (2026-10-02) vergibt nicht dieses Modul, sondern
           * `periodThunks`: die Zuweisung widerspräche der Gruppenphasen-Folge
           * (`utils/groupPhases.ts`).
           */
          /**
           * 'same-as-period' (2026-10-08) ebenfalls aus `periodThunks`: die
           * Zuweisung widerspräche über eine Gleichsetzung hinweg der
           * Chronologie (`utils/sameAsPeriods.ts`), Klartext in `message`.
           */
          reason: 'unknown-period' | 'younger-su-has-older-period' | 'older-su-has-younger-period' | 'group-phase-order' | 'same-as-period';
          message?: string;
      };

export type PeriodRemovalResult =
    | { valid: true }
    | {
          valid: false;
          /**
           * Die SU liegt ZWISCHEN einer jüngeren und einer älteren SU DERSELBEN
           * Periode (2026-11-29: vorher 'constrained-by-younger' ohne Zeugen —
           * die Meldung nannte nur eine Seite und keine Periode).
           */
          reason: 'between-same-period';
          suId: ID;
          periodId: ID;
          youngerId: ID;
          olderId: ID;
      };

export type PeriodReorderResult =
    | { valid: true }
    | { valid: false; reason: 'edge-crosses-swap' };

// ─── Shared helpers ───────────────────────────────────────────────────────────

/** BFS — gibt alle von `start` aus erreichbaren Knoten zurueck (start selbst nicht enthalten) */
function reachable(start: ID, adj: Map<ID, ID[]>): Set<ID> {
    const visited = new Set<ID>();
    const queue: ID[] = [start];
    while (queue.length) {
        const cur = queue.shift()!;
        for (const next of adj.get(cur) ?? []) {
            if (!visited.has(next)) {
                visited.add(next);
                queue.push(next);
            }
        }
    }
    return visited;
}

/**
 * Adjacency maps from edges.
 *
 * Edge convention: from = younger (top), to = older (bottom).
 */
function buildAdj(edges: Edge[]): {
    youngerOf: Map<ID, ID[]>; // nodeId → younger neighbors (reverse: to → from)
    olderOf:   Map<ID, ID[]>; // nodeId → older neighbors (forward: from → to)
} {
    const youngerOf = new Map<ID, ID[]>();
    const olderOf   = new Map<ID, ID[]>();
    for (const e of edges) {
        // e.from = younger, e.to = older
        const o = olderOf.get(e.from);
        if (o) o.push(e.to); else olderOf.set(e.from, [e.to]);
        const y = youngerOf.get(e.to);
        if (y) y.push(e.from); else youngerOf.set(e.to, [e.from]);
    }
    return { youngerOf, olderOf };
}

/**
 * Perioden-Schranken einer SU — abgeleitet aus den ERREICHBAREN Nachbarn
 * (die eigene Zuordnung zählt nicht).
 *
 * Period index: 0 = youngest, higher = older.
 *
 * - younger: max Perioden-Index unter jüngeren erreichbaren SUs
 *   (jüngere dürfen keine ältere Periode haben als wir) — null = keine Schranke
 * - older:   min Perioden-Index unter älteren erreichbaren SUs
 *   (ältere dürfen keine jüngere Periode haben) — null = keine Schranke
 */
export interface PeriodBounds {
    younger: number | null;
    older: number | null;
}

/**
 * Batch: Schranken ALLER an Edges beteiligten SUs in O(V+E) via DP über die
 * topologische Ordnung (statt BFS pro SU). Einzige Quelle der Schranken-
 * Logik — Zuweisungs-Validierung (getValidPeriodRange) und Graph-Darstellung
 * (Ghost-Platzierung unzugewiesener SUs) nutzen dieselbe Funktion.
 *
 * SUs ohne Edges fehlen in der Map (Schranken dann beidseitig null).
 * Knoten in Zyklen (invalide Daten) werden übersprungen.
 */
export function computePeriodBounds(
    scale: PeriodScale,
    suToPeriod: Map<ID, ID>,
    edges: Edge[],
    /**
     * Intrinsische Schranken aus den SU-Attributen jünger/gleich bzw.
     * älter/gleich Periode (intrinsicPeriodBounds) — sie zählen wie
     * Zuweisungen: propagieren transitiv UND begrenzen die SU selbst.
     */
    intrinsic?: Map<ID, IntrinsicBound>,
): Map<ID, PeriodBounds> {
    const chrono = moduleScale(scale);
    if (chrono) {
        const native = nativeComputePeriodBounds(chrono, suToPeriod, edges, intrinsic);
        if (native !== RULES_NONE) return native;
    }
    return computePeriodBoundsTs(scale, suToPeriod, edges, intrinsic);
}

/** TypeScript-Fassung von `computePeriodBounds`. */
export function computePeriodBoundsTs(
    scale: PeriodScale,
    suToPeriod: Map<ID, ID>,
    edges: Edge[],
    intrinsic?: Map<ID, IntrinsicBound>,
): Map<ID, PeriodBounds> {
    const chrono = toChronologyTs(scale);
    // Zuweisung → Intervall auf der Slot-Skala. Hängt die SU direkt an einer
    // Periode MIT Phasen, ist das ein echter Bereich; für die Nachbarn zählt
    // jeweils die schwächste noch wahre Aussage: `lo` propagiert abwärts
    // (Nachfahren sind mindestens so alt), `hi` aufwärts (Vorfahren höchstens).
    const loOf = (suId: ID): number | undefined => {
        const p = suToPeriod.get(suId);
        return p === undefined ? undefined : chrono.span.get(p)?.lo;
    };
    const hiOf = (suId: ID): number | undefined => {
        const p = suToPeriod.get(suId);
        return p === undefined ? undefined : chrono.span.get(p)?.hi;
    };

    const nodes = new Set<ID>();
    const succs = new Map<ID, ID[]>(); // from(young) → to(old)
    const preds = new Map<ID, ID[]>();
    for (const e of edges) {
        nodes.add(e.from);
        nodes.add(e.to);
        const s = succs.get(e.from);
        if (s) s.push(e.to); else succs.set(e.from, [e.to]);
        const p = preds.get(e.to);
        if (p) p.push(e.from); else preds.set(e.to, [e.from]);
    }

    // Kahn-Topo (jüngste zuerst)
    const inDeg = new Map<ID, number>();
    for (const n of nodes) inDeg.set(n, preds.get(n)?.length ?? 0);
    const topo: ID[] = [];
    const queue = [...nodes].filter(n => inDeg.get(n) === 0);
    while (queue.length) {
        const u = queue.shift()!;
        topo.push(u);
        for (const w of succs.get(u) ?? []) {
            const d = (inDeg.get(w) ?? 1) - 1;
            inDeg.set(w, d);
            if (d === 0) queue.push(w);
        }
    }

    // Abwärts: younger(w) = max über Vorgänger u von (younger(u), lo(u),
    // intrinsic.min(u)) — „älter/gleich P" macht auch alle Nachfahren
    // mindestens so alt. Bei einer Zuweisung auf einen Bereich (Periode mit
    // Phasen) zählt `lo`: mehr lässt sich über die Nachfahren nicht sagen.
    const younger = new Map<ID, number>(); // fehlend = keine Schranke
    for (const u of topo) {
        const c = Math.max(younger.get(u) ?? -1, loOf(u) ?? -1, intrinsic?.get(u)?.min ?? -1);
        if (c < 0) continue;
        for (const w of succs.get(u) ?? []) {
            const cur = younger.get(w);
            if (cur === undefined || c > cur) younger.set(w, c);
        }
    }
    // Aufwärts: older(u) = min über Nachfolger w von (older(w), hi(w),
    // intrinsic.max(w)) — spiegelbildlich zählt hier `hi`.
    const older = new Map<ID, number>();
    for (let i = topo.length - 1; i >= 0; i--) {
        const w = topo[i];
        const c = Math.min(older.get(w) ?? Infinity, hiOf(w) ?? Infinity, intrinsic?.get(w)?.max ?? Infinity);
        if (c === Infinity) continue;
        for (const u of preds.get(w) ?? []) {
            const cur = older.get(u);
            if (cur === undefined || c < cur) older.set(u, c);
        }
    }

    const out = new Map<ID, PeriodBounds>();
    for (const n of nodes) {
        out.set(n, { younger: younger.get(n) ?? null, older: older.get(n) ?? null });
    }
    // Intrinsische Schranken begrenzen die SU auch SELBST (anders als die
    // eigene Zuweisung, die bewusst nicht in die eigenen Schranken zählt) —
    // und gelten auch für SUs ganz ohne Kanten.
    if (intrinsic) {
        for (const [id, b] of intrinsic) {
            const cur = out.get(id) ?? { younger: null, older: null };
            out.set(id, {
                younger: b.min !== undefined ? Math.max(cur.younger ?? -1, b.min) : cur.younger,
                older: b.max !== undefined ? Math.min(cur.older ?? Infinity, b.max) : cur.older,
            });
        }
    }
    return out;
}

/**
 * Valid period range for a SU — offene Schranken werden auf die Skalen-Enden
 * geklappt (0 bzw. letzte Periode).
 */
function getValidPeriodRange(
    suId: ID,
    scale: PeriodScale,
    suToPeriod: Map<ID, ID>,
    edges: Edge[],
    intrinsic?: Map<ID, IntrinsicBound>,
): { minIdx: number; maxIdx: number } {
    const chrono = toChronologyTs(scale);
    const bounds = computePeriodBoundsTs(chrono, suToPeriod, edges, intrinsic).get(suId);
    return {
        minIdx: bounds?.younger ?? 0,
        maxIdx: bounds?.older ?? slotCount(chrono) - 1,
    };
}

// ─── Public validation functions ─────────────────────────────────────────────

/**
 * Prueft ob eine SU einer Periode zugeordnet werden darf.
 *
 * Regel: aelterer Node kann keine juengere Periode haben als juengerer Node.
 *
 * Edge convention: from = younger (top), to = older (bottom)
 * Period index:    0 = youngest, higher = older
 */
export function canAssignSuToPeriod(
    suId: ID,
    targetPeriodId: ID,
    scale: PeriodScale,
    suToPeriod: Map<ID, ID>,
    edges: Edge[],
    /** jünger/älter-als-Periode-Attribute (intrinsicPeriodBounds) — optional. */
    intrinsic?: Map<ID, IntrinsicBound>,
): PeriodAssignmentResult {
    const chrono = moduleScale(scale);
    if (chrono) {
        const native = nativeCanAssignSuToPeriod(suId, targetPeriodId, chrono, suToPeriod, edges, intrinsic);
        if (native !== RULES_NONE) return native;
    }
    return canAssignSuToPeriodTs(suId, targetPeriodId, scale, suToPeriod, edges, intrinsic);
}

/** TypeScript-Fassung von `canAssignSuToPeriod`. */
export function canAssignSuToPeriodTs(
    suId: ID,
    targetPeriodId: ID,
    scale: PeriodScale,
    suToPeriod: Map<ID, ID>,
    edges: Edge[],
    intrinsic?: Map<ID, IntrinsicBound>,
): PeriodAssignmentResult {
    const chrono = toChronologyTs(scale);
    // Nicht datierend (2026-10-06): keine Chronologie, also keine Schranke.
    if (chrono.undated.has(targetPeriodId)) return { valid: true };
    const target = chrono.span.get(targetPeriodId);
    if (!target) return { valid: false, reason: 'unknown-period' };

    const { minIdx, maxIdx } = getValidPeriodRange(suId, chrono, suToPeriod, edges, intrinsic);

    // Ziel ist ein INTERVALL (Periode mit Phasen) — zulässig, sobald es den
    // erlaubten Bereich SCHNEIDET. Bei phasenlosen Perioden ist lo == hi und
    // die Prüfung ist identisch zur früheren Index-Prüfung.
    if (target.hi < minIdx) return { valid: false, reason: 'younger-su-has-older-period' };
    if (target.lo > maxIdx) return { valid: false, reason: 'older-su-has-younger-period' };

    return { valid: true };
}

/**
 * Prueft ob die Perioden-Zuordnung einer SU entfernt werden darf.
 *
 * Removal is only blocked if the SU sits between two neighbors that have
 * the SAME period as the SU being removed. Removing it would create a gap
 * in a contiguous period chain.
 *
 * Exception: SUs with no incoming edges (youngest) or no outgoing edges
 * (oldest) can always be removed — they're at the edge of the DAG.
 */
export function canRemoveSuFromPeriod(
    suId: ID,
    scale: PeriodScale,
    suToPeriod: Map<ID, ID>,
    edges: Edge[],
): PeriodRemovalResult {
    const chrono = moduleScale(scale);
    if (chrono) {
        const native = nativeCanRemoveSuFromPeriod(suId, chrono, suToPeriod, edges);
        if (native !== RULES_NONE) return native;
    }
    return canRemoveSuFromPeriodTs(suId, scale, suToPeriod, edges);
}

/** TypeScript-Fassung von `canRemoveSuFromPeriod`. */
export function canRemoveSuFromPeriodTs(
    suId: ID,
    scale: PeriodScale,
    suToPeriod: Map<ID, ID>,
    edges: Edge[],
): PeriodRemovalResult {
    if (slotCount(toChronologyTs(scale)) === 0) return { valid: true };

    const currentPeriod = suToPeriod.get(suId);
    if (!currentPeriod) return { valid: true }; // not assigned, nothing to remove

    const { youngerOf, olderOf } = buildAdj(edges);

    // Exception: no incoming edges (youngest sink) or no outgoing edges (oldest source)
    const hasYounger = (youngerOf.get(suId)?.length ?? 0) > 0;
    const hasOlder = (olderOf.get(suId)?.length ?? 0) > 0;
    if (!hasYounger || !hasOlder) return { valid: true };

    // Check: does a younger neighbor AND an older neighbor both have the same period?
    let youngerId: ID | null = null;
    for (const yId of reachable(suId, youngerOf)) {
        if (suToPeriod.get(yId) === currentPeriod) { youngerId = yId; break; }
        if (suToPeriod.has(yId)) break; // different period found, stop
    }

    let olderId: ID | null = null;
    for (const oId of reachable(suId, olderOf)) {
        if (suToPeriod.get(oId) === currentPeriod) { olderId = oId; break; }
        if (suToPeriod.has(oId)) break; // different period found, stop
    }

    if (youngerId !== null && olderId !== null) {
        return { valid: false, reason: 'between-same-period', suId, periodId: currentPeriod, youngerId, olderId };
    }

    return { valid: true };
}

/**
 * Prueft ob zwei benachbarte Perioden getauscht werden duerfen.
 *
 * direction='up'   → period wird juenger (kleiner Index)
 * direction='down' → period wird aelter  (groesser Index)
 */
export function canReorderPeriod(
    periodId: ID,
    direction: 'up' | 'down',
    scale: PeriodScale,
    periodById: Record<ID, { members: ID[]; subPeriodIds?: ID[] }>,
    edges: Edge[],
): PeriodReorderResult {
    const chrono = moduleScale(scale);
    if (chrono) {
        const native = nativeCanReorderPeriod(periodId, direction, chrono, periodById, edges);
        if (native !== RULES_NONE) return native;
    }
    return canReorderPeriodTs(periodId, direction, scale, periodById, edges);
}

/** TypeScript-Fassung von `canReorderPeriod`. */
export function canReorderPeriodTs(
    periodId: ID,
    direction: 'up' | 'down',
    scale: PeriodScale,
    periodById: Record<ID, { members: ID[]; subPeriodIds?: ID[] }>,
    edges: Edge[],
): PeriodReorderResult {
    const chrono = toChronologyTs(scale);
    // Getauscht wird mit dem GESCHWISTER-Knoten (2026-07-27): Phasen bewegen
    // sich innerhalb ihrer Mutter-Periode, Perioden auf der obersten Ebene.
    // Ein Tausch über Eltern-Grenzen hinweg wäre keine Umordnung, sondern ein
    // Umhängen — dafür gibt es addSubPeriod/removeSubPeriod.
    const parentId = chrono.parentOf.get(periodId);
    const siblings = chrono.flat
        .filter(n => n.parentId === parentId)
        .map(n => n.id);
    const idx = siblings.indexOf(periodId);
    if (idx < 0) return { valid: true };

    const adjIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (adjIdx < 0 || adjIdx >= siblings.length) return { valid: true };

    const adjId = siblings[adjIdx];
    // Mitglieder des ganzen TEILBAUMS zählen — eine Periode bewegt ihre
    // Phasen mit, deren Mitglieder müssen die Prüfung also mittragen.
    const subtreeMembers = (rootId: ID): Set<ID> => {
        const out = new Set<ID>();
        const stack = [rootId];
        const seen = new Set<ID>();
        while (stack.length) {
            const cur = stack.pop()!;
            if (seen.has(cur)) continue;
            seen.add(cur);
            for (const m of periodById[cur]?.members ?? []) out.add(m);
            stack.push(...(periodById[cur]?.subPeriodIds ?? []));
        }
        return out;
    };
    const idMembers  = subtreeMembers(periodId);
    const adjMembers = subtreeMembers(adjId);

    if (idMembers.size === 0 || adjMembers.size === 0) return { valid: true };

    // After swap: one period becomes older, the other younger.
    // Violation: a younger-period member is an ancestor (older) of an older-period member.
    // With edge convention from=younger→to=older:
    // olderOf follows from→to = toward older nodes
    const { olderOf } = buildAdj(edges);

    // After swap, determine which set becomes the "younger" and which the "older" period
    const youngerMembers = direction === 'down' ? adjMembers : idMembers;
    const olderMembers   = direction === 'down' ? idMembers  : adjMembers;

    // Violation: a member of the new-younger-period can reach a member of the new-older-period
    // via olderOf direction (meaning younger-period member is actually younger in the DAG
    // than older-period member — that's fine). But the other way round is the problem:
    // if an older-period member reaches a younger-period member going toward older,
    // it means the older-period member is younger in the DAG → contradiction.
    for (const startId of youngerMembers) {
        for (const reachId of reachable(startId, olderOf)) {
            if (olderMembers.has(reachId)) {
                return { valid: false, reason: 'edge-crosses-swap' };
            }
        }
    }

    return { valid: true };
}

/**
 * Find nodes between two same-period endpoints and collect them for cascade assignment.
 *
 * Given a node that just got period P assigned, search up (younger) and down (older)
 * for other nodes with period P. All unassigned nodes ON PATHS between them get P too.
 *
 * Zwei Phasen pro Richtung: (1) durch unzugewiesene Knoten expandieren
 * (zugewiesene — gleich oder fremd — werden nicht durchquert), (2) rückwärts
 * von den gleich-periodigen Treffern markieren. Nur Knoten, die WIRKLICH auf
 * einem Pfad zu einem Treffer liegen, kaskadieren — Sackgassen-Äste nicht.
 */
export function findCascadePeriodNodes(
    suId: ID,
    periodId: ID,
    scale: PeriodScale,
    suToPeriod: Map<ID, ID>,
    edges: Edge[],
): ID[] {
    const chrono = moduleScale(scale);
    if (chrono) {
        const native = nativeFindCascadePeriodNodes(suId, periodId, chrono, suToPeriod, edges);
        if (native !== RULES_NONE) return native;
    }
    return findCascadePeriodNodesTs(suId, periodId, scale, suToPeriod, edges);
}

/** TypeScript-Fassung von `findCascadePeriodNodes`. */
export function findCascadePeriodNodesTs(
    suId: ID,
    periodId: ID,
    scale: PeriodScale,
    suToPeriod: Map<ID, ID>,
    edges: Edge[],
): ID[] {
    const { youngerOf, olderOf } = buildAdj(edges);
    // Die Kaskade arbeitet auf der Zuweisungs-IDENTITÄT (gleicher Knoten),
    // nicht auf Indizes — Phasen ändern daran nichts. Nur die Existenz-Prüfung
    // läuft über die Chronologie.
    if (!toChronologyTs(scale).span.has(periodId)) return [];

    function searchDirection(adj: Map<ID, ID[]>): ID[] {
        // Phase 1: erreichbare UNZUGEWIESENE Knoten (Interior) einsammeln
        const interior = new Set<ID>();
        const visited = new Set<ID>([suId]);
        const queue: ID[] = [suId];
        while (queue.length > 0) {
            const cur = queue.shift()!;
            for (const nbr of adj.get(cur) ?? []) {
                if (visited.has(nbr)) continue;
                visited.add(nbr);
                if (suToPeriod.get(nbr) === undefined) {
                    interior.add(nbr);
                    queue.push(nbr);
                }
                // zugewiesene Knoten (gleiche wie fremde Periode) nicht durchqueren
            }
        }

        // Phase 2: „gut" = hat einen gleich-periodigen Nachbarn oder erreicht
        // über gute Interior-Knoten einen. Rückwärts von den Treffern.
        const good = new Set<ID>();
        const stack: ID[] = [];
        const reverse = new Map<ID, ID[]>(); // w → Vorgänger u (innerhalb Interior)
        for (const u of interior) {
            for (const w of adj.get(u) ?? []) {
                if (suToPeriod.get(w) === periodId) {
                    if (!good.has(u)) { good.add(u); stack.push(u); }
                } else if (interior.has(w)) {
                    const r = reverse.get(w);
                    if (r) r.push(u); else reverse.set(w, [u]);
                }
            }
        }
        while (stack.length > 0) {
            const w = stack.pop()!;
            for (const u of reverse.get(w) ?? []) {
                if (!good.has(u)) { good.add(u); stack.push(u); }
            }
        }
        return [...good];
    }

    return [...new Set([...searchDirection(youngerOf), ...searchDirection(olderOf)])];
}
