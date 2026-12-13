/**
 * Verknüpfte Subphasen mit zeitlicher Validierung (2026-10-08). Die UI ruft
 * nur diese Thunks; Prüf-Logik: `utils/periodLinks.ts`.
 */

import { i18n } from '../../i18n';
import type { UnknownAction } from '@reduxjs/toolkit';
import type { AppDispatch, RootState } from '../store';
import type { ID, Period } from '../types/domain';
import periodReducer, { updatePeriod } from '../slices/periodSlice';
import { selectEdges } from '../slices/graphSlice';
import { selectAllSus } from '../slices/suSlice';
import { buildPeriodChronology, periodLinkCandidate } from '../utils/periodTree';
import { findLinkEnclosedSus, hasPeriodLinks, newPeriodViolations, type LinkEnclosedSu } from '../utils/periodLinks';
import { safeAddPeriodMembers } from './periodThunks';

const periodsOf = (s: RootState['period']): Period[] => s.allIds.map(id => s.byId[id]).filter(Boolean);

/** Gleichsetzungen + Zeitgleichheiten: Klassen gelten als EINE zeitliche Einheit. */
const timePairsOf = (state: RootState) => [...state.sameAs.pairs, ...state.contemporary.pairs];

/** Ergebnis einer geprüften Struktur-Änderung. */
export type PeriodStructureOutcome =
    | { ok: true; /** Klartext, wenn sich Verknüpfungs-Partner verschoben haben oder weggefallen sind. */ linkNote?: string }
    | { ok: false; violations: ID[]; message: string };

/**
 * Verknüpfungen, deren Partner sich durch die Änderung verschiebt oder
 * wegfällt (der Partner wird abgeleitet, nicht gespeichert) — als Klartext.
 */
function linkChangeNote(before: Period[], after: Period[]): string | undefined {
    const cb = buildPeriodChronology(before, before.map(p => p.id));
    const ca = buildPeriodChronology(after, after.map(p => p.id));
    const name = (id: ID) => (after.find(p => p.id === id) ?? before.find(p => p.id === id))?.name ?? id;
    const parts: string[] = [];
    for (const [a, b] of cb.linkNext) {
        const now = ca.linkNext.get(a);
        if (now === b) continue;
        parts.push(now
            ? i18n.t('state:periodLink.partnerMoved', { a: name(a), b: name(b), now: name(now) })
            : i18n.t('state:periodLink.partnerGone', { a: name(a), b: name(b) }));
    }
    return parts.length > 0 ? parts.join(' · ') : undefined;
}

function violationMessage(state: RootState, ids: ID[]): string {
    const names = ids.map(id => state.su.byId[id]?.name ?? id);
    const shown = names.slice(0, 12).join(', ') + (names.length > 12 ? ` … (+${names.length - 12})` : '');
    return i18n.t('state:periodLink.violation', { count: ids.length, names: shown });
}

/** Perioden-State nach `action`, ohne ihn zu übernehmen. */
const simulate = (state: RootState, action: UnknownAction) => periodReducer(state.period, action);

/**
 * Struktur-Änderung am Perioden-Baum (Verknüpfung lösen, Phase lösen/
 * einhängen, löschen, „nicht datierend") nur, wenn sie keine NEUEN Datierungs-
 * Widersprüche erzeugt. Ohne Verknüpfungen (vorher wie nachher) wird wie
 * bisher ungeprüft ausgeführt.
 */
export const safePeriodStructureChange =
    (action: UnknownAction) =>
    (dispatch: AppDispatch, getState: () => RootState): PeriodStructureOutcome => {
        const state = getState();
        const before = periodsOf(state.period);
        const after = periodsOf(simulate(state, action));
        if (!hasPeriodLinks(before) && !hasPeriodLinks(after)) {
            dispatch(action);
            return { ok: true };
        }
        const violations = newPeriodViolations(before, after, selectEdges(state), selectAllSus(state), timePairsOf(state));
        if (violations.length > 0) return { ok: false, violations, message: violationMessage(state, violations) };
        dispatch(action);
        return { ok: true, linkNote: linkChangeNote(before, after) };
    };

export type PeriodLinkPlan =
    | { ok: false; message: string; violations?: ID[] }
    | { ok: true; partnerId: ID; linkClass: ID[]; enclosed: LinkEnclosedSu[] };

/**
 * Prüft das Verknüpfen von `periodId` mit seiner Folge-Phase, ohne etwas zu
 * ändern: Partner, neue Widersprüche, SUs zwischen den Klassen-Phasen.
 */
export const planPeriodLink =
    (periodId: ID) =>
    (_dispatch: AppDispatch, getState: () => RootState): PeriodLinkPlan => {
        const state = getState();
        const before = periodsOf(state.period);
        const chronoB = buildPeriodChronology(before, state.period.allIds);
        const partnerId = periodLinkCandidate(chronoB, periodId);
        if (!partnerId) return { ok: false, message: i18n.t('state:periodLink.noPartner') };
        const afterState = simulate(state, updatePeriod({ id: periodId, changes: { linkedToNext: true } }));
        const after = periodsOf(afterState);
        const edges = selectEdges(state);
        const violations = newPeriodViolations(before, after, edges, selectAllSus(state), timePairsOf(state));
        if (violations.length > 0) return { ok: false, violations, message: violationMessage(state, violations) };
        const chronoA = buildPeriodChronology(after, afterState.allIds);
        const linkClass = chronoA.linkClassOf.get(periodId) ?? [periodId, partnerId];
        return { ok: true, partnerId, linkClass, enclosed: findLinkEnclosedSus(chronoA, after, linkClass, edges, timePairsOf(state)) };
    };

/**
 * Verknüpft (nach `planPeriodLink`) und übernimmt auf Wunsch die SUs
 * dazwischen in ihre Klassen-Phase — über `safeAddPeriodMembers`, also mit
 * Chronologie-Prüfung, Kaskade und Zeitgleich-Propagation. Ein Task = ein
 * Undo-Schritt.
 */
export const applyPeriodLink =
    (periodId: ID, takeOver: LinkEnclosedSu[]) =>
    (dispatch: AppDispatch): { rejected: ID[]; message?: string } => {
        const plan = dispatch(planPeriodLink(periodId));
        if (!plan.ok) return { rejected: [], message: plan.message };
        dispatch(updatePeriod({ id: periodId, changes: { linkedToNext: true } }));
        const byTarget = new Map<ID, ID[]>();
        for (const t of takeOver) {
            const l = byTarget.get(t.targetId);
            if (l) l.push(t.suId); else byTarget.set(t.targetId, [t.suId]);
        }
        const rejected: ID[] = [];
        for (const [target, ids] of byTarget) {
            const res = dispatch(safeAddPeriodMembers(target, ids));
            rejected.push(...res.rejected.map(r => r.suId));
        }
        return { rejected };
    };
