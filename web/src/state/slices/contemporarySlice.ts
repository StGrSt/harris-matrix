import { createSelector, createSlice, nanoid, type PayloadAction } from '@reduxjs/toolkit';

import type { ContemporaryPair, ID } from '../types/domain';
import type { ContemporaryState } from '../types/ui';
import { closePairsTransitively, removePairsOfMember } from '../utils/pairClosure';
import { removeSu } from './suSlice';

/**
 * Zeitgleichheiten („ist zeitgleich zu"). Der Slice hält die Paare —
 * seit 2026-09-15 TRANSITIV ABGESCHLOSSEN (A~B, B~C ⇒ auch A~C als Paar;
 * `utils/pairClosure.ts`). Klassen und Validierung leben in
 * `state/utils/contemporary.ts`. Die chronologische Prüfung + Perioden-
 * Propagation passiert im Thunk `safeAddContemporaryPair` (braucht
 * Edges/sameAs/Perioden).
 */
const closed = (pairs: ContemporaryPair[]) =>
    closePairsTransitively(pairs, (a, b) => ({ id: nanoid(), a, b }));

const initialState: ContemporaryState = {
    pairs: [],
    inGraph: true,
};

export const contemporarySlice = createSlice({
    name: 'contemporary',
    initialState,
    reducers: {
        addContemporaryPair: {
            reducer(state, action: PayloadAction<ContemporaryPair>) {
                const { a, b } = action.payload;
                if (a === b) return;
                if (state.pairs.some(p => (p.a === a && p.b === b) || (p.a === b && p.b === a))) return;
                state.pairs.push(action.payload);
                state.pairs = closed(state.pairs);
            },
            prepare(payload: { a: ID; b: ID }) {
                return { payload: { id: nanoid(), a: payload.a, b: payload.b } };
            },
        },

        /** Nur für Zweier-Klassen sinnvoll — in größeren Klassen bliebe das Paar transitiv verbunden (dann `removeContemporaryMember`). */
        removeContemporaryPair(state, action: PayloadAction<ID>) {
            state.pairs = state.pairs.filter(p => p.id !== action.payload);
        },

        /** SU verlässt ihre Zeitgleich-Klasse: alle ihre Paare entfallen, der Rest bleibt eine Klasse. */
        removeContemporaryMember(state, action: PayloadAction<ID>) {
            state.pairs = removePairsOfMember(state.pairs, action.payload);
        },

        /** Zeitgleich-Klassen im Graph ein-/ausschalten (2026-10-29, Zeitgleich-Editor). */
        setContemporaryInGraph(state, action: PayloadAction<boolean>) {
            state.inGraph = action.payload;
        },

        replaceAllContemporary(state, action: PayloadAction<ContemporaryPair[]>) {
            const seen = new Set<string>();
            state.pairs = closed(action.payload.filter(p => {
                if (p.a === p.b) return false;
                const key = p.a < p.b ? `${p.a}|${p.b}` : `${p.b}|${p.a}`;
                if (seen.has(key)) return false;
                seen.add(key);
                return true;
            }));
        },
    },

    extraReducers: builder => {
        builder.addCase(removeSu, (state, action) => {
            const id = action.payload;
            state.pairs = state.pairs.filter(p => p.a !== id && p.b !== id);
        });
    },
});

export const { addContemporaryPair, removeContemporaryPair, removeContemporaryMember, setContemporaryInGraph, replaceAllContemporary } =
    contemporarySlice.actions;

/** Zeitgleich-Klassen im Graph? Fehlendes Feld (ältere Stores) = an. */
export const selectContemporaryInGraph = (s: { contemporary: ContemporaryState }) => s.contemporary.inGraph !== false;

export default contemporarySlice.reducer;

export const selectContemporaryPairs = (s: { contemporary: ContemporaryState }) =>
    s.contemporary.pairs;

/** Paare, an denen eine SU direkt beteiligt ist. Verwendung: useMemo(() => selectContemporaryPairsForSu(suId), [suId]) */
export const selectContemporaryPairsForSu = (suId: ID) =>
    createSelector(
        (s: { contemporary: ContemporaryState }) => s.contemporary.pairs,
        pairs => pairs.filter(p => p.a === suId || p.b === suId),
    );
