/**
 * PROBELAUF EINER ABLAGE (2026-11-29; jede Stufe prüft für sich, das
 * Ergebnis soll trotzdem übersichtlich sein).
 *
 * Eine Ablage im Graphen ändert bis zu vier Zuordnungen auf einmal (Periode,
 * Gruppe, Gruppenphase, Zeitgleich-Klasse), und jede hat ihre eigene Prüfung.
 * Damit der User VOR dem Ausführen sieht, was davon nicht geht — und dann
 * alles lassen kann —, laufen hier DIESELBEN Thunks in DERSELBEN Reihenfolge
 * wie in `GraphView › applyDrop` auf einem Wegwerf-Store mit dem aktuellen
 * Stand (`createTrialStore`). Der echte Store, Undo und das Layout bleiben
 * unberührt; das Ergebnis nennt je Stufe die abgelehnten SUs samt Grund.
 *
 * Abweichung vom echten Lauf: Zwischen-SUs fremder Gruppen werden hier NICHT
 * mit übernommen (das entscheidet der User erst im Gruppen-Dialog).
 */
import { createTrialStore, type AppDispatch, type RootState } from '../../state/storeCore';
import { removeContemporaryMember } from '../../state/slices/contemporarySlice';
import { addSubgroup, removeGroupPhaseMember, removeMember, removeSubgroup } from '../../state/slices/groupSlice';
import { safeAddContemporaryPair, type SafeContemporaryResult } from '../../state/thunks/contemporaryThunks';
import { safeAddGroupPhaseMembers } from '../../state/thunks/groupPhaseThunks';
import { safeAddGroupMembers } from '../../state/thunks/groupThunks';
import { safeAddPeriodMembers, safeRemovePeriodMember } from '../../state/thunks/periodThunks';
import type { ContemporaryPair, ID, SameAsPair } from '../../state/types/domain';
import type { PeriodAssignmentResult } from '../../state/utils/periodValidation';
import { buildSameAsRep } from '../../state/utils/sameAs';
import type { ClassDropPlan, GroupDropPlan, PeriodDropPlan, PhaseDropPlan } from './groupDrag';

export interface DropParts {
    plan: GroupDropPlan;
    period: PeriodDropPlan | null;
    cls: ClassDropPlan | null;
    phase: PhaseDropPlan | null;
}

export interface DropTrialResult {
    /** Periode der Ablagestelle: abgelehnte SUs samt Prüfergebnis. */
    periodRejected: Array<{ suId: ID } & PeriodAssignmentResult>;
    /** Periode entfernen: SUs, deren Periode datierte Nachbarn festlegen. */
    periodKept: ID[];
    phaseRejected: { suId: ID; message: string }[];
    classRejected: { suId: ID; result: Extract<SafeContemporaryResult, { valid: false }> }[];
}

/**
 * SUs, deren Zeitgleich-Paare entfallen, wenn diese KNOTEN ihre Klasse
 * verlassen. Ein Knoten kann eine Gleichsetzungs-Klasse sein — die Paare
 * hängen dann an irgendeinem ihrer Mitglieder.
 */
export function susLeavingClasses(
    nodeIds: ID[],
    allSuIds: ID[],
    sameAsPairs: SameAsPair[],
    contemporaryPairs: ContemporaryPair[],
): ID[] {
    const rep = buildSameAsRep(sameAsPairs, allSuIds);
    const nodes = new Set(nodeIds);
    const inPair = new Set(contemporaryPairs.flatMap(p => [p.a, p.b]));
    return allSuIds.filter(id => inPair.has(id) && nodes.has(rep.get(id) ?? id));
}

export function tryDrop(state: RootState, { plan, period, cls, phase }: DropParts): DropTrialResult {
    const store = createTrialStore(state);
    const dispatch = store.dispatch as AppDispatch;
    const out: DropTrialResult = { periodRejected: [], periodKept: [], phaseRejected: [], classRejected: [] };

    // 1) Alte Zeitgleich-Klasse verlassen.
    if (cls && cls.leave.length > 0) {
        const s = store.getState();
        for (const id of susLeavingClasses(cls.leave, s.su.allIds, s.sameAs.pairs, s.contemporary.pairs)) {
            dispatch(removeContemporaryMember(id));
        }
    }

    // 2) Periode.
    if (period?.periodId) {
        out.periodRejected = dispatch(safeAddPeriodMembers(period.periodId, period.suIds)).rejected;
    } else if (period) {
        for (const r of period.remove) {
            if (!dispatch(safeRemovePeriodMember(r.periodId, r.suId)).valid) out.periodKept.push(r.suId);
        }
    }

    // 3) Gruppe.
    if (plan.kind !== 'none') {
        if (plan.targetId) {
            for (const childId of plan.attach) dispatch(addSubgroup({ parentId: plan.targetId, childId }));
            const suIds = plan.moves.map(m => m.suId);
            if (suIds.length > 0) dispatch(safeAddGroupMembers(plan.targetId, suIds));
        } else {
            for (const d of plan.detach) dispatch(removeSubgroup({ parentId: d.parentId, childId: d.childId }));
            for (const m of plan.moves) if (m.from) dispatch(removeMember({ groupId: m.from, suId: m.suId }));
        }
    }

    // 4) Gruppenphase.
    if (phase) {
        for (const r of phase.remove) dispatch(removeGroupPhaseMember({ phaseId: r.phaseId, suId: r.suId }));
        if (phase.phaseId && phase.suIds.length > 0) {
            out.phaseRejected = dispatch(safeAddGroupPhaseMembers(phase.phaseId, phase.suIds)).rejected;
        }
    }

    // 5) Neuer Zeitgleich-Klasse beitreten.
    if (cls?.anchorId) {
        for (const suId of cls.join) {
            const result = dispatch(safeAddContemporaryPair(cls.anchorId, suId));
            if (!result.valid) out.classRejected.push({ suId, result });
        }
    }
    return out;
}

/** Gibt es etwas, das nicht geht? */
export function trialHasIssues(r: DropTrialResult): boolean {
    return r.periodRejected.length + r.periodKept.length + r.phaseRejected.length + r.classRejected.length > 0;
}

/**
 * Die Ablage ohne das Abgelehnte — damit „Rest übernehmen" keine Fehlermeldungen
 * für Dinge wiederholt, die der Dialog schon genannt hat. Pläne ohne Rest werden null.
 */
export function withoutRejected(parts: DropParts, r: DropTrialResult): DropParts {
    let { period, cls, phase } = parts;
    if (period?.periodId) {
        const bad = new Set(r.periodRejected.map(x => x.suId));
        const suIds = period.suIds.filter(id => !bad.has(id));
        period = suIds.length > 0 ? { ...period, suIds } : null;
    } else if (period) {
        const bad = new Set(r.periodKept);
        const remove = period.remove.filter(x => !bad.has(x.suId));
        period = remove.length > 0 ? { ...period, remove, suIds: remove.map(x => x.suId) } : null;
    }
    if (phase?.phaseId) {
        const bad = new Set(r.phaseRejected.map(x => x.suId));
        const suIds = phase.suIds.filter(id => !bad.has(id));
        phase = suIds.length > 0 || phase.remove.length > 0 ? { ...phase, suIds, phaseId: suIds.length > 0 ? phase.phaseId : null } : null;
    }
    if (cls) {
        const bad = new Set(r.classRejected.map(x => x.suId));
        const join = cls.join.filter(id => !bad.has(id));
        cls = join.length > 0 || cls.leave.length > 0
            ? { ...cls, join, anchorId: join.length > 0 ? cls.anchorId : null, targetLinkId: join.length > 0 ? cls.targetLinkId : null }
            : null;
    }
    return { plan: parts.plan, period, cls, phase };
}
