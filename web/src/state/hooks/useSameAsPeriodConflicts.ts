/**
 * Bestehende Datierungs-Widersprüche über Gleichsetzungen (2026-10-08) für
 * die Oberfläche — SU-Panel und Gleichsetzungs-Editor zeigen sie mit
 * Lösungsknopf. Rechnet nur, wenn es Gleichsetzungen und Perioden gibt.
 */
import { useMemo } from 'react';

import { useAppSelector } from './redux';
import { selectEdges } from '../slices/graphSlice';
import { selectAllPeriods, selectPeriodChronology } from '../slices/periodSlice';
import { selectSameAsPairs } from '../slices/sameAsSlice';
import { selectContemporaryPairs } from '../slices/contemporarySlice';
import { selectAllSus } from '../slices/suSlice';
import { findSameAsPeriodConflicts, type SameAsPeriodConflict } from '../utils/sameAsPeriods';

export function useSameAsPeriodConflicts(): SameAsPeriodConflict[] {
    const sus = useAppSelector(selectAllSus);
    const edges = useAppSelector(selectEdges);
    const periods = useAppSelector(selectAllPeriods);
    const sameAs = useAppSelector(selectSameAsPairs);
    const contemporary = useAppSelector(selectContemporaryPairs);
    const chrono = useAppSelector(selectPeriodChronology);
    return useMemo(
        () => ((sameAs.length === 0 && contemporary.length === 0) || periods.length === 0
            ? []
            : findSameAsPeriodConflicts({ sus, edges, periods, sameAs, contemporary, chrono })),
        [sus, edges, periods, sameAs, contemporary, chrono],
    );
}
