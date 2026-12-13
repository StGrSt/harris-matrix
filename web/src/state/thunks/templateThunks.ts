/**
 * VORLAGEN ANWENDEN (2026-10-31): Perioden-Baum, Attribut-Definitionen und
 * Typen-Menü aus einer gespeicherten Vorlage in den Store übernehmen. Jeder Thunk ist
 * EIN Undo-Schritt und liefert Zahlen für die Meldung.
 */
import { nanoid } from '@reduxjs/toolkit';

import type { AppDispatch, RootState } from '../store';
import { addAttributeDef } from '../slices/attributeSlice';
import { replaceAllPeriods } from '../slices/periodSlice';
import { updateSu } from '../slices/suSlice';
import { ensureSuTypeDefs } from './suTypeThunks';
import { attributeNameTaken } from '../utils/attributes';
import {
    countPeriodNodes,
    templateToPeriods,
    type AttributeTemplate,
    type PeriodTemplate,
    type SuTypeTemplate,
} from '../utils/templates';

export type PeriodTemplateMode = 'append' | 'replace';

/**
 * Perioden-Vorlage anwenden. `append`: die Vorlage kommt als ÄLTESTE Perioden
 * hinter die vorhandenen (Chronologie = Reihenfolge, jüngste zuerst).
 * `replace`: alle Perioden samt Zuweisungen weg, Datierungs-Schranken der SUs
 * auf die alten Perioden werden gelöscht (sonst zeigten sie ins Leere).
 */
export const applyPeriodTemplate =
    (tpl: PeriodTemplate, mode: PeriodTemplateMode) =>
    (dispatch: AppDispatch, getState: () => RootState): { added: number; removed: number; boundsCleared: number } => {
        const state = getState();
        const existing = state.period.allIds.map(id => state.period.byId[id]);
        const fresh = templateToPeriods(tpl, () => nanoid());
        let boundsCleared = 0;
        if (mode === 'replace') {
            const oldIds = new Set(existing.map(p => p.id));
            for (const id of state.su.allIds) {
                const su = state.su.byId[id];
                const clearYounger = su.youngerOrEqualPeriodId !== undefined && oldIds.has(su.youngerOrEqualPeriodId);
                const clearOlder = su.olderOrEqualPeriodId !== undefined && oldIds.has(su.olderOrEqualPeriodId);
                if (!clearYounger && !clearOlder) continue;
                boundsCleared++;
                dispatch(updateSu({
                    id,
                    changes: {
                        ...(clearYounger ? { youngerOrEqualPeriodId: undefined, youngerBoundStrict: undefined } : {}),
                        ...(clearOlder ? { olderOrEqualPeriodId: undefined, olderBoundStrict: undefined } : {}),
                    },
                }));
            }
            dispatch(replaceAllPeriods(fresh));
            return { added: countPeriodNodes(tpl), removed: existing.length, boundsCleared };
        }
        dispatch(replaceAllPeriods([...existing, ...fresh]));
        return { added: countPeriodNodes(tpl), removed: 0, boundsCleared: 0 };
    };

/** Attribut-Definitionen ergänzen; vorhandene Namen (ohne Groß/Klein) bleiben unverändert. */
export const applyAttributeTemplate =
    (tpl: AttributeTemplate) =>
    (dispatch: AppDispatch, getState: () => RootState): { added: number; skipped: number } => {
        let added = 0;
        let skipped = 0;
        for (const def of tpl.attributes) {
            const s = getState().attribute;
            const defs = s.defIds.map(id => s.defsById[id]);
            if (attributeNameTaken(defs, def.name)) { skipped++; continue; }
            dispatch(addAttributeDef(def));
            added++;
        }
        return { added, skipped };
    };

/** Typen-Menü ergänzen (fehlende Typen/Subtypen anlegen, vorhandene unangetastet). */
export const applySuTypeTemplate =
    (tpl: SuTypeTemplate) =>
    (dispatch: AppDispatch): { typesCreated: number; subtypesCreated: number } =>
        dispatch(ensureSuTypeDefs(tpl.types));
