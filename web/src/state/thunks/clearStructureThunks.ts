/**
 * STRUKTUR LÖSCHEN NACH AUSWAHL (2026-12-02: Liste mit Kästchen statt
 * „alles oder nichts"). Je Bereich wählbar; Perioden, Gruppen, Typen und
 * Attribute zweistufig: nur die ZUORDNUNGEN zu SUs lösen (`assignments`) oder
 * den ganzen Bestand entfernen (`all`). SUs bleiben immer. Ein Aufruf = EIN
 * Undo-Schritt (alle Actions im selben Task, undoHistory.ts).
 */
import type { AppDispatch, RootState } from '../store';
import { replaceAllAttributes } from '../slices/attributeSlice';
import { replaceAllContemporary } from '../slices/contemporarySlice';
import { replaceAllEdges } from '../slices/graphSlice';
import { clearAllGroupMembers, replaceAllGroups } from '../slices/groupSlice';
import { clearAllPeriodMembers, replaceAllPeriods } from '../slices/periodSlice';
import { replaceAllSameAs } from '../slices/sameAsSlice';
import { upsertMany } from '../slices/suSlice';
import { replaceAllSuTypes } from '../slices/suTypeSlice';
import type { SU } from '../types/domain';

/** Nichts · nur Zuordnungen zu SUs · alles (Bestand samt Zuordnungen). */
export type ClearMode = 'none' | 'assignments' | 'all';

export interface ClearSelection {
    relations: boolean;
    contemporary: boolean;
    sameAs: boolean;
    periods: ClearMode;
    groups: ClearMode;
    types: ClearMode;
    attributes: ClearMode;
}

export const CLEAR_NOTHING: ClearSelection = {
    relations: false, contemporary: false, sameAs: false,
    periods: 'none', groups: 'none', types: 'none', attributes: 'none',
};
export const CLEAR_EVERYTHING: ClearSelection = {
    relations: true, contemporary: true, sameAs: true,
    periods: 'all', groups: 'all', types: 'all', attributes: 'all',
};

export const clearStructure =
    (sel: ClearSelection) =>
    (dispatch: AppDispatch, getState: () => RootState): void => {
        const state = getState();
        if (sel.relations) dispatch(replaceAllEdges([]));
        if (sel.contemporary) dispatch(replaceAllContemporary([]));
        if (sel.sameAs) dispatch(replaceAllSameAs([]));

        // Änderungen an den SUs gesammelt: Typ-Zuordnung, Datierungs-Schranken.
        const suChanges = new Map<string, SU>();
        const change = (su: SU, changes: Partial<SU>) => {
            suChanges.set(su.id, { ...(suChanges.get(su.id) ?? { id: su.id, name: su.name }), ...changes });
        };
        const sus = state.su.allIds.map(id => state.su.byId[id]);

        if (sel.periods === 'assignments') dispatch(clearAllPeriodMembers());
        if (sel.periods === 'all') {
            // Schranken zeigten sonst ins Leere (wie applyPeriodTemplate 'replace').
            for (const su of sus) {
                if (su.youngerOrEqualPeriodId === undefined && su.olderOrEqualPeriodId === undefined) continue;
                change(su, {
                    youngerOrEqualPeriodId: undefined, youngerBoundStrict: undefined,
                    olderOrEqualPeriodId: undefined, olderBoundStrict: undefined,
                });
            }
            dispatch(replaceAllPeriods([]));
        }

        // Gruppenphasen hängen an den Gruppen: Zuordnungen fallen mit den Mitgliedern, der Bestand mit den Gruppen.
        if (sel.groups === 'assignments') dispatch(clearAllGroupMembers());
        if (sel.groups === 'all') dispatch(replaceAllGroups([]));

        if (sel.types !== 'none') {
            for (const su of sus) {
                if (su.type === undefined && su.subtype === undefined) continue;
                change(su, { type: undefined, subtype: undefined });
            }
            if (sel.types === 'all') dispatch(replaceAllSuTypes([]));
        }

        if (sel.attributes === 'assignments') {
            const a = state.attribute;
            dispatch(replaceAllAttributes({ defs: a.defIds.map(id => a.defsById[id]), values: {} }));
        }
        if (sel.attributes === 'all') dispatch(replaceAllAttributes({ defs: [], values: {} }));

        if (suChanges.size > 0) dispatch(upsertMany([...suChanges.values()]));
    };
