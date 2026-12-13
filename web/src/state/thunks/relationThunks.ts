/**
 * Kanten-Prüfung auf dem FRISCHEN Store-Stand (2026-10-31): die Maßnahmen des
 * Konflikt-Kastens im Relationen-Screen (Relation löschen, Zuweisung lösen,
 * Gruppenphase lösen) ändern den Store und wollen die geplante Relation
 * DANACH erneut prüfen und ggf. anlegen — im selben Klick, nicht erst nach
 * dem nächsten Render. Das memoisierte `validate` des Hooks
 * `useEdgeValidation` sähe dort noch den alten Stand.
 */

import type { AppDispatch, RootState } from '../store';
import { selectContemporaryPairs } from '../slices/contemporarySlice';
import { addEdge, selectEdges } from '../slices/graphSlice';
import { selectAllGroupPhases, selectGroupPhaseContemporary } from '../slices/groupSlice';
import { selectAllPeriods, selectPeriodChronology } from '../slices/periodSlice';
import { selectSameAsPairs } from '../slices/sameAsSlice';
import { selectAllSus } from '../slices/suSlice';
import { buildEdgeValidationWorld, validateEdgeIn } from '../hooks/useEdgeValidation';
import type { ValidationResult } from '../utils/graphValidation';
import type { ID } from '../types/domain';

export const validateEdgeFresh =
    (from: ID, to: ID) =>
    (_dispatch: AppDispatch, getState: () => RootState): ValidationResult => {
        const state = getState();
        const world = buildEdgeValidationWorld({
            edges: selectEdges(state),
            allSus: selectAllSus(state),
            sameAsPairs: selectSameAsPairs(state),
            contemporaryPairs: selectContemporaryPairs(state),
            periods: selectAllPeriods(state),
            groupPhases: selectAllGroupPhases(state),
            groupPhaseContemporary: selectGroupPhaseContemporary(state),
            chrono: selectPeriodChronology(state),
        });
        return validateEdgeIn(world, from, to);
    };

/** Prüft frisch und legt die Relation an, wenn sie zulässig ist (auch wenn redundant). */
export const addEdgeIfValid =
    (from: ID, to: ID) =>
    (dispatch: AppDispatch): { result: ValidationResult; edgeId: ID | null } => {
        const result = dispatch(validateEdgeFresh(from, to));
        if (!result.valid) return { result, edgeId: null };
        const action = dispatch(addEdge(from, to, 'earlierThan'));
        return { result, edgeId: action.payload.id };
    };
