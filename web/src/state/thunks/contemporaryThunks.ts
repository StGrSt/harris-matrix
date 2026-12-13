import type { AppDispatch, RootState } from '../store';
import type { ID } from '../types/domain';
import { addContemporaryPair } from '../slices/contemporarySlice';
import { addPeriodMembers } from '../slices/periodSlice';
import {
    canAddContemporaryPair,
    contemporaryConflictSides,
    type ContemporaryValidationResult,
} from '../utils/contemporary';
import { canAssignSuToPeriod, intrinsicPeriodBounds } from '../utils/periodValidation';
import { buildPeriodChronology } from '../utils/periodTree';
import { selectAllSus } from '../slices/suSlice';
import { buildSuToPeriod } from './periodThunks';
import { groupPhaseConflictOf } from './groupPhaseThunks';
import { newSameAsPeriodConflicts, type SameAsPeriodInput, sameAsPeriodConflictKeys } from '../utils/sameAsPeriods';

/**
 * Zeitgleich-Paar sicher anlegen: chronologische Prüfung (kein Pfad in der
 * Zeit-Klasse), Perioden-Konsistenz, und — bei einseitiger Zuweisung —
 * Übernahme der Periode auf die Partner (alles-oder-nichts: schlägt die
 * Übernahme für ein Mitglied fehl, wird das Paar NICHT angelegt).
 *
 * Gibt das Validierungs-Ergebnis zurück (inkl. `propagate`), damit die UI
 * Fehlermeldung bzw. Übernahme-Hinweis anzeigen kann.
 *
 * Seit 2026-10-02 zusätzlich gegen die GRUPPENPHASEN-Folge geprüft
 * (`reason: 'group-phase'`, Klartext in `message`): zeitgleiche SUs stehen
 * auf gleicher Höhe und können nicht in zwei Gruppenphasen derselben Gruppe
 * liegen (die Engine verwürfe das Paar).
 */
export type SafeContemporaryResult =
    | Exclude<ContemporaryValidationResult, { reason: 'self' | 'duplicate' | 'same-class' | 'chronological-path' | 'period-conflict' }>
    | { valid: false; reason: 'self' | 'duplicate' | 'same-class' | 'chronological-path'; path?: ID[] }
    | {
          valid: false;
          reason: 'period-conflict';
          /**
           * Beide Seiten mit Klasse und Periode (2026-10-22: melden und
           * Maßnahmen anbieten) — die Oberfläche bietet daraus
           * „Zuweisung lösen" je datierter Seite an.
           */
          sides: ReturnType<typeof contemporaryConflictSides>;
          /** Gesetzt, wenn nur EINE Seite datiert ist, die Übernahme auf diese SUs aber der Chronologie widerspräche. */
          blocked?: ID[];
          /**
           * Widerspruch über die ZEIT-KLASSE (2026-11-08, `sameAsPeriods` mit
           * Zeitgleichheiten): die Relationen aller Klassen-Mitglieder lassen
           * die Datierung nicht zu — Klartext mit Zeugen.
           */
          message?: string;
          path?: undefined;
      }
    | { valid: false; reason: 'group-phase'; message: string; path?: undefined };

/**
 * Konflikte des UNVERÄNDERTEN Stands (2026-12-01): gelten für alle Kandidaten
 * einer Wähler-Prüfung gleich — je Daten-Stand (Identität der Slices) einmal.
 */
let baseConflicts: { su: unknown; graph: unknown; period: unknown; sameAs: unknown; contemporary: unknown; keys: Set<string> } | null = null;
function baseConflictKeys(state: RootState, before: SameAsPeriodInput): Set<string> {
    const b = baseConflicts;
    if (b && b.su === state.su && b.graph === state.graph && b.period === state.period && b.sameAs === state.sameAs && b.contemporary === state.contemporary) return b.keys;
    const keys = sameAsPeriodConflictKeys(before);
    baseConflicts = { su: state.su, graph: state.graph, period: state.period, sameAs: state.sameAs, contemporary: state.contemporary, keys };
    return keys;
}

/** Prüfung OHNE Änderung (2026-11-06, SU-Picker färbt Kandidaten) — dieselben Regeln wie `safeAddContemporaryPair`. */
export const checkContemporaryPair =
    (a: ID, b: ID) =>
    (_dispatch: AppDispatch, getState: () => RootState): SafeContemporaryResult => {
        const state = getState();
        const edges = state.graph.edgeIds.map(id => state.graph.edgesById[id]);
        const periods = state.period.allIds.map(id => state.period.byId[id]);
        const result = canAddContemporaryPair(
            state.contemporary.pairs,
            state.sameAs.pairs,
            edges,
            periods,
            a,
            b,
        );
        if (!result.valid) {
            if (result.reason === 'period-conflict') {
                return { valid: false, reason: 'period-conflict', sides: contemporaryConflictSides(state.contemporary.pairs, periods, a, b) };
            }
            return { valid: false, reason: result.reason, path: result.path };
        }

        if (result.propagate) {
            const suToPeriod = buildSuToPeriod(state);
            // SKALA: Perioden-BAUM statt flacher Liste (2026-08-03) — sonst
            // steht eine Mutter-Periode als eigener Slot neben ihren Phasen
            // und jede Schranken-Prüfung rechnet daneben.
            const chrono = buildPeriodChronology(periods, state.period.allIds);
            const intrinsic = intrinsicPeriodBounds(selectAllSus(state), chrono);
            for (const suId of result.propagate.suIds) {
                const check = canAssignSuToPeriod(
                    suId,
                    result.propagate.periodId,
                    chrono,
                    suToPeriod,
                    edges,
                    intrinsic,
                );
                if (!check.valid) {
                    return {
                        valid: false,
                        reason: 'period-conflict',
                        sides: contemporaryConflictSides(state.contemporary.pairs, periods, a, b),
                        blocked: result.propagate.suIds,
                    };
                }
            }
        }

        // ZEIT-KLASSE gegen Datierung (2026-11-08): Schranken der Relationen
        // aller Mitglieder gelten gemeinsam — eine Klasse, über der Älteres
        // liegt als unter ihr, oder deren Datierung außerhalb der Schranken
        // liegt, wird abgelehnt.
        if (periods.length > 0) {
            const sus = selectAllSus(state);
            const chrono = buildPeriodChronology(periods, state.period.allIds);
            const before: SameAsPeriodInput = { sus, edges, periods, sameAs: state.sameAs.pairs, contemporary: state.contemporary.pairs, chrono };
            const periodsAfter = result.propagate
                ? periods.map(p => p.id === result.propagate!.periodId
                    ? { ...p, members: [...p.members, ...result.propagate!.suIds.filter(id => !p.members.includes(id))] }
                    : p)
                : periods;
            const fresh = newSameAsPeriodConflicts(before, { ...before, periods: periodsAfter, contemporary: [...state.contemporary.pairs, { a, b }] }, baseConflictKeys(state, before));
            if (fresh.length > 0) {
                return {
                    valid: false,
                    reason: 'period-conflict',
                    sides: contemporaryConflictSides(state.contemporary.pairs, periods, a, b),
                    message: fresh[0].message,
                };
            }
        }

        const conflict = groupPhaseConflictOf(state, {
            addContemporary: [{ a, b }],
            assignPeriod: result.propagate,
        });
        if (conflict) return { valid: false, reason: 'group-phase', message: conflict.message };
        return result;
    };

export const safeAddContemporaryPair =
    (a: ID, b: ID) =>
    (dispatch: AppDispatch): SafeContemporaryResult => {
        const result = dispatch(checkContemporaryPair(a, b));
        if (!result.valid) return result;
        dispatch(addContemporaryPair({ a, b }));
        if (result.propagate) {
            dispatch(addPeriodMembers({
                periodId: result.propagate.periodId,
                suIds: result.propagate.suIds,
            }));
        }
        return result;
    };
