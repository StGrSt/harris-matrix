import { i18n } from '../../i18n';
import type { AppDispatch, RootState } from '../store';
import type { ID } from '../types/domain';
import { addPeriodMembers, removePeriodMember } from '../slices/periodSlice';
import { selectEdges } from '../slices/graphSlice';
import { selectAllSus, updateSu } from '../slices/suSlice';
import { contemporaryClassOf } from '../utils/contemporary';
import { buildPeriodChronology, type PeriodChronology } from '../utils/periodTree';
import { boundsFromSlots } from '../utils/implicitBounds';
import {
    canAssignSuToPeriod, canRemoveSuFromPeriod,
    findCascadePeriodNodes,
    type PeriodAssignmentResult, type PeriodRemovalResult,
    computePeriodBounds,
    boundSlot,
    intrinsicPeriodBounds,
} from '../utils/periodValidation';
import { groupPhaseConflictOf } from './groupPhaseThunks';
import { newSameAsPeriodConflicts, type SameAsPeriodInput } from '../utils/sameAsPeriods';
import type { Period, SU } from '../types/domain';

/**
 * Datierung über Gleichsetzungen hinweg (2026-10-08, in der App
 * abfangen): erzeugte die Änderung einen Widerspruch, den es vorher nicht
 * gab? Klartext oder null. Ohne Gleichsetzungen läuft nichts.
 */
function sameAsPeriodBlock(
    state: RootState,
    chrono: PeriodChronology,
    patch: { periods?: (periods: Period[]) => Period[]; sus?: (sus: SU[]) => SU[] },
): string | null {
    if (state.sameAs.pairs.length === 0 && state.contemporary.pairs.length === 0) return null;
    const periods = state.period.allIds.map(id => state.period.byId[id]).filter(Boolean);
    const sus = selectAllSus(state);
    const before: SameAsPeriodInput = { sus, edges: selectEdges(state), periods, sameAs: state.sameAs.pairs, contemporary: state.contemporary.pairs, chrono };
    const after: SameAsPeriodInput = {
        ...before,
        periods: patch.periods ? patch.periods(periods) : periods,
        sus: patch.sus ? patch.sus(sus) : sus,
    };
    const fresh = newSameAsPeriodConflicts(before, after);
    return fresh.length > 0 ? fresh[0].message : null;
}

/**
 * Klartext für abgelehnte Zuweisungen einer Mehrfach-Zuweisung: Widersprüche
 * über Gleichsetzungen mit ihrem Grund, alles andere wie bisher als
 * „Perioden-Reihenfolge würde verletzt".
 */
export function describeRejectedAssignments(
    rejected: Array<{ suId: ID } & PeriodAssignmentResult>,
    nameOf: (id: ID) => string,
): string {
    const parts: string[] = [];
    const plain = rejected.filter(r => r.valid || r.reason !== 'same-as-period').map(r => nameOf(r.suId));
    if (plain.length > 0) parts.push(i18n.t('state:period.orderViolated', { names: plain.join(', ') }));
    const msgs = new Set<string>();
    for (const r of rejected) {
        if (!r.valid && r.reason === 'same-as-period') msgs.add(`${nameOf(r.suId)}: ${r.message ?? i18n.t('state:period.sameAsDatingConflict')}`);
    }
    if (msgs.size > 0) parts.push([...msgs].join(' · '));
    return parts.join(' — ');
}

/** Perioden-Liste mit `suIds` (allein) in `periodId` — hypothetisch. */
const withAssigned = (periodId: ID, suIds: ID[]) => (periods: Period[]): Period[] => {
    const set = new Set(suIds);
    return periods.map(p => p.id === periodId
        ? { ...p, members: [...p.members.filter(m => !set.has(m)), ...suIds] }
        : { ...p, members: p.members.filter(m => !set.has(m)) });
};

/**
 * Chronologie-Baum des aktuellen States (2026-07-27, Phasen). WICHTIG: die
 * rohe Liste `state.period.allIds` darf NICHT mehr als Skala durchgereicht
 * werden — sie enthält Perioden UND Phasen, und als flache Liste gelesen
 * bekäme jede Mutter-Periode einen eigenen Slot. Erst der Baum trennt
 * Blätter (Slots) von Bereichen.
 */
export const chronoOf = (state: RootState): PeriodChronology =>
    buildPeriodChronology(
        state.period.allIds.map(id => state.period.byId[id]).filter(Boolean),
        state.period.allIds,
    );

/** jünger/älter-als-Periode-Attribute aller SUs als intrinsische Schranken. */
const intrinsicOf = (state: RootState, chrono: PeriodChronology) =>
    intrinsicPeriodBounds(selectAllSus(state), chrono);

/** Baut die aktuelle suId → periodId Map aus dem Period-State */
export function buildSuToPeriod(state: RootState): Map<ID, ID> {
    const { allIds, byId } = state.period;
    const map = new Map<ID, ID>();
    for (const pid of allIds) {
        for (const sid of byId[pid].members) {
            if (!map.has(sid)) map.set(sid, pid);
        }
    }
    return map;
}

/** Ergebnis einer Zuweisung inkl. Zeitgleich-Propagation. */
export type PeriodAssignmentOutcome = PeriodAssignmentResult & {
    /** Zeitgleich-Partner, die die Zuweisung mit übernommen haben. */
    propagated?: ID[];
    /** Bei valid=false: der Partner, an dem die Klassen-Zuweisung scheiterte. */
    failedSuId?: ID;
};

/** Einmal je Prüf-Lauf gebaut — die Einzelprüfung kostet dann nur noch die Klasse. */
type PeriodCheckCtx = {
    state: RootState;
    edges: ReturnType<typeof selectEdges>;
    chrono: PeriodChronology;
    intrinsic: ReturnType<typeof intrinsicOf>;
    suToPeriod: Map<ID, ID>;
};
function periodCheckCtx(state: RootState): PeriodCheckCtx {
    const chrono = chronoOf(state);
    return { state, edges: selectEdges(state), chrono, intrinsic: intrinsicOf(state, chrono), suToPeriod: buildSuToPeriod(state) };
}

/**
 * Prüfung einer Zuweisung OHNE Änderung. `targets` = SU samt Zeitgleich-
 * Partnern, die die Periode noch nicht haben (Invariante „Klasse teilt
 * Periode", alles-oder-nichts). `full` = auch die teure Prüfung über
 * Gleichsetzungen — die Vorschau des SU-Pickers lässt sie weg, der
 * eigentliche Schritt prüft immer voll.
 */
function checkAssignmentWith(ctx: PeriodCheckCtx, periodId: ID, suId: ID, full: boolean): PeriodAssignmentOutcome & { targets: ID[] } {
    const { state, edges, chrono, intrinsic, suToPeriod } = ctx;
    const classIds = contemporaryClassOf(state.contemporary.pairs, suId);
    const targets = classIds.filter(id => suToPeriod.get(id) !== periodId);
    for (const id of targets) {
        const result = canAssignSuToPeriod(id, periodId, chrono, suToPeriod, edges, intrinsic);
        if (!result.valid) return id === suId ? { ...result, targets } : { ...result, failedSuId: id, targets };
    }
    // Gruppenphasen-Folge (2026-10-02): die Zuweisung darf keine SU einer
    // älteren Periode über eine SU einer jüngeren zwingen.
    if (targets.length > 0 && groupPhaseConflictOf(state, { assignPeriod: { periodId, suIds: targets } })) {
        return { valid: false, reason: 'group-phase-order', targets };
    }
    if (full && targets.length > 0) {
        const message = sameAsPeriodBlock(state, chrono, { periods: withAssigned(periodId, targets) });
        if (message) return { valid: false, reason: 'same-as-period', message, targets };
    }
    return { valid: true, targets };
}

/** Vorschau für den SU-Picker (2026-11-06): Ergebnis je Kandidat, EIN Kontext für alle. */
export const checkPeriodAssignments =
    (periodId: ID, suIds: ID[]) =>
    (_dispatch: AppDispatch, getState: () => RootState): Map<ID, PeriodAssignmentOutcome> => {
        const ctx = periodCheckCtx(getState());
        return new Map(suIds.map(id => [id, checkAssignmentWith(ctx, periodId, id, false)]));
    };

/**
 * Fügt eine SU einer Periode hinzu — nur wenn die topologische Periodenreihenfolge
 * dabei nicht verletzt wird. Zeitgleich-Partner werden mitgenommen (s.
 * `checkAssignmentWith`). Gibt das Validierungs-Ergebnis zurück, damit die
 * UI eine Fehlermeldung anzeigen kann.
 */
export const safeAddPeriodMember =
    (periodId: ID, suId: ID) =>
    (dispatch: AppDispatch, getState: () => RootState): PeriodAssignmentOutcome => {
        const ctx = periodCheckCtx(getState());
        const check = checkAssignmentWith(ctx, periodId, suId, true);
        if (!check.valid) return check;
        const { targets } = check;

        dispatch(addPeriodMembers({ periodId, suIds: targets }));

        // Cascade: assign same period to unassigned nodes between same-period neighbors
        const updated = buildSuToPeriod(getState());
        const cascadeSet = new Set<ID>();
        for (const id of targets) {
            for (const c of findCascadePeriodNodes(id, periodId, ctx.chrono, updated, ctx.edges)) {
                cascadeSet.add(c);
            }
        }
        if (cascadeSet.size > 0) {
            dispatch(addPeriodMembers({ periodId, suIds: [...cascadeSet] }));
        }
        return { valid: true, propagated: targets.filter(id => id !== suId) };
    };

/**
 * Fügt mehrere SUs einer Periode hinzu.
 * Jede SU wird einzeln geprüft; nur valide SUs werden hinzugefügt —
 * Zeitgleich-Klassen zählen dabei als EINE Einheit (alles-oder-nichts):
 * scheitert ein Partner, wird die ganze Klasse abgelehnt.
 * Gibt abgelehnte SUs mit Grund + per Cascade/Propagation mit-zugeordnete
 * SUs zurück.
 */
export const safeAddPeriodMembers =
    (periodId: ID, suIds: ID[]) =>
    (dispatch: AppDispatch, getState: () => RootState): {
        rejected: Array<{ suId: ID } & PeriodAssignmentResult>;
        cascaded: ID[];
        /** Zeitgleich-Partner, die die Zuweisung mit übernommen haben. */
        propagated: ID[];
    } => {
        const state    = getState();
        const edges    = selectEdges(state);
        const chrono   = chronoOf(state);
        const intrinsic = intrinsicOf(state, chrono);

        // suToPeriod einmal bauen — gilt für alle SUs (Nicht-Batch: Reihenfolge beeinflusst nicht die Map)
        const suToPeriod = buildSuToPeriod(state);

        // Auswahl um Zeitgleich-Partner erweitern (Invariante: Klasse teilt
        // Periode). Partner außerhalb der Auswahl zählen als „propagated".
        const requested = new Set(suIds);
        const classOf = new Map<ID, ID[]>();
        const expanded: ID[] = [];
        const expandedSeen = new Set<ID>();
        for (const suId of suIds) {
            const classIds = contemporaryClassOf(state.contemporary.pairs, suId);
            classOf.set(suId, classIds);
            for (const id of classIds) {
                if (expandedSeen.has(id)) continue;
                expandedSeen.add(id);
                expanded.push(id);
            }
        }

        const invalidById = new Map<ID, PeriodAssignmentResult & { valid: false }>();
        for (const id of expanded) {
            if (suToPeriod.get(id) === periodId) continue;
            const result = canAssignSuToPeriod(id, periodId, chrono, suToPeriod, edges, intrinsic);
            if (!result.valid) invalidById.set(id, result);
        }

        const accepted: ID[] = [];
        const rejected: Array<{ suId: ID } & PeriodAssignmentResult> = [];
        const acceptedSet = new Set<ID>();
        // Gruppenphasen-Folge (2026-10-02): je Klasse gegen den Stand MIT den
        // schon angenommenen geprüft; ohne Gruppenphasen entfällt die Prüfung.
        const checkGroupPhases = state.group.phaseIds.length > 0;
        for (const suId of suIds) {
            const classIds = classOf.get(suId)!;
            const failed = classIds.find(id => invalidById.has(id));
            if (failed !== undefined) {
                rejected.push({ suId, ...invalidById.get(failed)! });
                continue;
            }
            const fresh = classIds.filter(id => !acceptedSet.has(id) && suToPeriod.get(id) !== periodId);
            if (checkGroupPhases && fresh.length > 0
                && groupPhaseConflictOf(state, { assignPeriod: { periodId, suIds: [...accepted, ...fresh] } })) {
                rejected.push({ suId, valid: false, reason: 'group-phase-order' });
                continue;
            }
            if (fresh.length > 0) {
                const message = sameAsPeriodBlock(state, chrono, { periods: withAssigned(periodId, [...accepted, ...fresh]) });
                if (message) {
                    rejected.push({ suId, valid: false, reason: 'same-as-period', message });
                    continue;
                }
            }
            for (const id of fresh) {
                acceptedSet.add(id);
                accepted.push(id);
            }
        }

        const cascadeSet = new Set<ID>();
        if (accepted.length > 0) {
            dispatch(addPeriodMembers({ periodId, suIds: accepted }));

            // Cascade: unzugewiesene SUs auf Pfaden zwischen gleich-periodigen
            // Endpunkten bekommen dieselbe Periode (Map NACH dem Add neu bauen,
            // damit die frisch zugewiesenen als Endpunkte zählen).
            const updated = buildSuToPeriod(getState());
            for (const suId of accepted) {
                for (const c of findCascadePeriodNodes(suId, periodId, chrono, updated, edges)) {
                    cascadeSet.add(c);
                }
            }
            if (cascadeSet.size > 0) {
                dispatch(addPeriodMembers({ periodId, suIds: [...cascadeSet] }));
            }
        }

        return {
            rejected,
            cascaded: [...cascadeSet],
            propagated: accepted.filter(id => !requested.has(id)),
        };
    };

/** Ergebnis einer Entfernung inkl. Zeitgleich-Propagation. */
export type PeriodRemovalOutcome =
    | {
          valid: true;
          /** Zeitgleich-Partner, die mit entfernt wurden. */
          propagated?: ID[];
      }
    | (Extract<PeriodRemovalResult, { valid: false }> & {
          /** Der Partner, an dem die Klassen-Entfernung scheiterte. */
          failedSuId?: ID;
          /** Klartext mit beiden Nachbarn und der Periode (2026-11-29). */
          message: string;
      });

/**
 * Entfernt eine SU aus einer Periode — nur wenn das gültige Perioden-Intervall
 * (bestimmt durch period-zugeordnete Vorgänger und Nachfolger) nicht verletzt wird.
 *
 * ZEITGLEICH-PROPAGATION: auch die Entfernung gilt der ganzen Zeitgleich-
 * Klasse (sonst zerbricht die Invariante „Klasse teilt Periode"),
 * alles-oder-nichts.
 */
export const safeRemovePeriodMember =
    (periodId: ID, suId: ID) =>
    (dispatch: AppDispatch, getState: () => RootState): PeriodRemovalOutcome => {
        const state      = getState();
        const edges      = selectEdges(state);
        const chrono     = chronoOf(state);
        const suToPeriod = buildSuToPeriod(state);

        const classIds = contemporaryClassOf(state.contemporary.pairs, suId);
        const targets = classIds.filter(id => suToPeriod.get(id) === periodId);
        for (const id of targets) {
            const result = canRemoveSuFromPeriod(id, chrono, suToPeriod, edges);
            if (!result.valid) {
                const suName = (x: ID) => state.su.byId[x]?.name ?? x;
                const message = i18n.t('state:period.removeBetween', {
                    su: suName(result.suId),
                    younger: suName(result.youngerId),
                    older: suName(result.olderId),
                    period: state.period.byId[result.periodId]?.name ?? result.periodId,
                });
                return id === suId ? { ...result, message } : { ...result, message, failedSuId: id };
            }
        }
        for (const id of targets) {
            dispatch(removePeriodMember({ periodId, suId: id }));
        }
        return { valid: true, propagated: targets.filter(id => id !== suId) };
    };

/**
 * Perioden-SCHRANKE einer SU setzen/leeren (2026-07-26,
 * „jünger/älter als Periode") — MIT PROPAGATION auf verbundene SUs:
 * „älter/gleich Q" gilt zwingend auch für alle NACHFAHREN (die sind noch
 * älter), „jünger/gleich P" für alle VORFAHREN. Übertragen wird nur auf
 * unzugewiesene SUs ohne bereits strengere Schranke; die Konsistenz der
 * Übertragenen ist durch die transitive Schranken-Rechnung garantiert
 * (ein Widerspruch schlüge schon bei der Ausgangs-SU fehl). Alle Updates
 * laufen in EINEM Task → EIN Undo-Schritt.
 *
 * ZEITGLEICH-ÜBERNAHME (2026-07-27, auch bei zeitgleich
 * übernehmen): Die Schranke gilt der ganzen Zeitgleich-Klasse — gleichzeitig
 * entstandene Einheiten teilen ihre chronologische Einordnung, genau wie
 * schon bei der festen Perioden-Zuweisung. ALLES-ODER-NICHTS: scheitert die
 * Prüfung für ein Klassen-Mitglied, wird bei KEINEM gesetzt (sonst wäre die
 * Klassen-Invariante per Teil-Erfolg verletzbar).
 *
 * Das Ziel darf seit 2026-07-27 auch eine PHASE sein — die Schranken-
 * Rechnung nimmt dann deren Slot-Intervall (jünger/gleich → `hi`,
 * älter/gleich → `lo`, siehe periodTree.ts).
 */
export const setPeriodBound =
    (
        suId: ID,
        kind: 'youngerOrEqual' | 'olderOrEqual',
        periodId: ID | null,
        /** „jünger ALS" / „älter ALS" statt „…/gleich" (2026-10-08). */
        strict = false,
    ) =>
    (dispatch: AppDispatch, getState: () => RootState): {
        valid: boolean;
        propagated: ID[];
        /** Zeitgleich-Partner, welche die Schranke mit übernommen haben. */
        contemporaries?: ID[];
        /** Bei valid=false: das Klassen-Mitglied, an dem es scheiterte. */
        failedSuId?: ID;
        /** Bei valid=false: Klartext (Widerspruch über eine Gleichsetzung). */
        message?: string;
    } => {
        const state = getState();
        const chrono = chronoOf(state);
        const su = state.su.byId[suId];
        if (!su) return { valid: false, propagated: [] };
        const strictFlag = periodId !== null && strict ? true : undefined;
        const changes =
            kind === 'youngerOrEqual'
                ? { youngerOrEqualPeriodId: periodId ?? undefined, youngerBoundStrict: strictFlag }
                : { olderOrEqualPeriodId: periodId ?? undefined, olderBoundStrict: strictFlag };
        const edges = selectEdges(state);
        const suToPeriod = buildSuToPeriod(state);

        // Zeitgleich-Klasse: die Schranke gilt allen Mitgliedern.
        const classIds = contemporaryClassOf(state.contemporary.pairs, suId);
        const boundTargets = classIds.length > 0 ? classIds : [suId];

        if (periodId !== null) {
            // Widerspricht die Schranke Relationen, Gegen-Schranke oder
            // fester Zuweisung? Dieselbe Schranken-Quelle wie überall —
            // geprüft für JEDES Klassen-Mitglied (alles-oder-nichts).
            const sus = selectAllSus(state);
            const intrinsic = intrinsicPeriodBounds(
                sus.map(s => (boundTargets.includes(s.id) ? { ...s, ...changes } : s)),
                chrono,
            );
            const bounds = computePeriodBounds(chrono, suToPeriod, edges, intrinsic);
            for (const id of boundTargets) {
                const b = bounds.get(id);
                const minIdx = b?.younger ?? 0;
                const maxIdx = b?.older ?? chrono.slots.length - 1;
                const pid = suToPeriod.get(id);
                const span = pid !== undefined ? chrono.span.get(pid) : undefined;
                // Feste Zuweisung ist ein INTERVALL — sie muss den erlaubten
                // Bereich noch schneiden, sonst widerspricht die Schranke ihr.
                if (minIdx > maxIdx || (span && (span.hi < minIdx || span.lo > maxIdx))) {
                    return { valid: false, propagated: [], failedSuId: id };
                }
            }
            // Über Gleichsetzungen hinweg (2026-10-08).
            const targets = new Set(boundTargets);
            const message = sameAsPeriodBlock(state, chrono, {
                sus: list => list.map(s => (targets.has(s.id) ? { ...s, ...changes } : s)),
            });
            if (message) return { valid: false, propagated: [], message };
        }
        for (const id of boundTargets) dispatch(updateSu({ id, changes }));
        const propagated: ID[] = [];
        if (periodId !== null) {
            // Vergleichswert der Schranke auf der Slot-Skala: „älter/gleich"
            // zählt ab dem jüngsten Slot des Ziels, „jünger/gleich" bis zum
            // ältesten — bei einer phasenlosen Periode ist das derselbe Index.
            // „…ALS" (strict) verschiebt den Vergleichswert um einen Slot
            // über die Periode hinaus (`boundSlot`).
            const side = kind === 'olderOrEqual' ? 'older' : 'younger';
            const idxOfP = boundSlot(chrono, side, periodId, strict) ?? 0;
            // älter/gleich → abwärts (from→to = jünger→älter); jünger/gleich → aufwärts
            const adj = new Map<ID, ID[]>();
            for (const e of edges) {
                const [a, b] = kind === 'olderOrEqual' ? [e.from, e.to] : [e.to, e.from];
                const list = adj.get(a);
                if (list) list.push(b);
                else adj.set(a, [b]);
            }
            // Ausgangspunkte der Propagation sind ALLE Klassen-Mitglieder —
            // sie tragen die Schranke jetzt gemeinsam.
            const seen = new Set<ID>(boundTargets);
            const stack = [...boundTargets];
            while (stack.length) {
                const cur = stack.pop()!;
                for (const nxt of adj.get(cur) ?? []) {
                    if (!seen.has(nxt)) {
                        seen.add(nxt);
                        stack.push(nxt);
                    }
                }
            }
            for (const id of boundTargets) seen.delete(id);
            for (const id of seen) {
                const target = state.su.byId[id];
                if (!target) continue;
                if (suToPeriod.has(id)) continue; // fest zugewiesen — Schranke überflüssig
                const cur =
                    kind === 'olderOrEqual' ? target.olderOrEqualPeriodId : target.youngerOrEqualPeriodId;
                if (cur !== undefined) {
                    const curIdx = boundSlot(
                        chrono,
                        side,
                        cur,
                        kind === 'olderOrEqual' ? target.olderBoundStrict : target.youngerBoundStrict,
                    );
                    const stricter =
                        curIdx !== undefined &&
                        (kind === 'olderOrEqual' ? curIdx >= idxOfP : curIdx <= idxOfP);
                    if (stricter) continue;
                }
                dispatch(
                    updateSu({
                        id,
                        changes:
                            kind === 'olderOrEqual'
                                ? { olderOrEqualPeriodId: periodId, olderBoundStrict: strictFlag }
                                : { youngerOrEqualPeriodId: periodId, youngerBoundStrict: strictFlag },
                    }),
                );
                propagated.push(id);
            }
        }
        return {
            valid: true,
            propagated,
            contemporaries: boundTargets.filter(id => id !== suId),
        };
    };

/**
 * SCHRANKEN IMPLIZIT SETZEN (2026-11-19): die Schranken einer nicht
 * datierten SU auf den Bereich setzen, der aus ihren Relationen zu datierten
 * Nachbarn (und vorhandenen Schranken) ohnehin folgt — jüngere Schranke
 * „älter/gleich", ältere Schranke „jünger/gleich". Läuft je Seite über
 * `setPeriodBound` (Prüfung, Zeitgleich-Übernahme, Propagation); eine Seite,
 * die schon genau so steht oder aus den Daten nicht folgt, bleibt unberührt.
 */
export const setImplicitPeriodBounds =
    (suId: ID) =>
    (dispatch: AppDispatch, getState: () => RootState): {
        /** Die SU ist fest datiert — Schranken wären überflüssig. */
        dated: boolean;
        /** Gesetzte Seiten mit ihrer Periode/Phase. */
        set: { kind: 'youngerOrEqual' | 'olderOrEqual'; periodId: ID }[];
        /** Eine Seite ließ sich nicht setzen (Widerspruch). */
        failed: boolean;
    } => {
        const state = getState();
        const su = state.su.byId[suId];
        const suToPeriod = buildSuToPeriod(state);
        if (!su || suToPeriod.has(suId)) return { dated: !!su, set: [], failed: false };
        const chrono = chronoOf(state);
        const b = computePeriodBounds(chrono, suToPeriod, selectEdges(state), intrinsicOf(state, chrono)).get(suId);
        const target = boundsFromSlots(chrono, b?.younger ?? null, b?.older ?? null);
        const set: { kind: 'youngerOrEqual' | 'olderOrEqual'; periodId: ID }[] = [];
        let failed = false;
        if (target?.olderOrEqualPeriodId !== undefined
            && boundSlot(chrono, 'older', su.olderOrEqualPeriodId, su.olderBoundStrict) !== b?.younger) {
            const r = dispatch(setPeriodBound(suId, 'olderOrEqual', target.olderOrEqualPeriodId, false));
            if (r.valid) set.push({ kind: 'olderOrEqual', periodId: target.olderOrEqualPeriodId }); else failed = true;
        }
        if (target?.youngerOrEqualPeriodId !== undefined
            && boundSlot(chrono, 'younger', su.youngerOrEqualPeriodId, su.youngerBoundStrict) !== b?.older) {
            const r = dispatch(setPeriodBound(suId, 'youngerOrEqual', target.youngerOrEqualPeriodId, false));
            if (r.valid) set.push({ kind: 'youngerOrEqual', periodId: target.youngerOrEqualPeriodId }); else failed = true;
        }
        return { dated: false, set, failed };
    };

/**
 * Zuweisung einer SU LÖSEN, ohne Chronologie-Prüfung (2026-10-08) — der
 * Lösungsknopf bei Datierungs-Widersprüchen über Gleichsetzungen: Lösen
 * entfernt nur eine Aussage, erzeugt also keinen neuen Widerspruch. Die
 * Zeitgleich-Partner mit derselben Zuweisung gehen mit (Invariante „Klasse
 * teilt Periode"). Ein Task = ein Undo-Schritt.
 */
export const dropPeriodAssignment =
    (suId: ID) =>
    (dispatch: AppDispatch, getState: () => RootState): { removed: ID[] } => {
        const state = getState();
        const suToPeriod = buildSuToPeriod(state);
        const periodId = suToPeriod.get(suId);
        if (periodId === undefined) return { removed: [] };
        const cls = contemporaryClassOf(state.contemporary.pairs, suId);
        const removed = cls.filter(id => suToPeriod.get(id) === periodId);
        for (const id of removed) dispatch(removePeriodMember({ periodId, suId: id }));
        return { removed };
    };
