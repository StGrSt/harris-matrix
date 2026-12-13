import { createSelector, createSlice, nanoid, type PayloadAction } from '@reduxjs/toolkit';

import type { ID, SameAsPair } from '../types/domain';
import type { SameAsState } from '../types/ui';
import { closePairsTransitively, removePairsOfMember } from '../utils/pairClosure';
import { removeSu } from './suSlice';

/**
 * Gleichsetzungen („same as"). Der Slice hält die Paare — seit 2026-09-15
 * TRANSITIV ABGESCHLOSSEN (A=B, B=C ⇒ auch A=C als Paar;
 * `utils/pairClosure.ts`). Klassen, Collapse und die Pfad-Validierung
 * leben in `state/utils/sameAs.ts`. Die chronologische Prüfung passiert im
 * Thunk `safeAddSameAsPair` (braucht Edges aus dem graph-Slice).
 */
const closed = (pairs: SameAsPair[]) =>
    closePairsTransitively(pairs, (a, b) => ({ id: nanoid(), a, b }));

const initialState: SameAsState = {
    pairs: [],
};

export const sameAsSlice = createSlice({
    name: 'sameAs',
    initialState,
    reducers: {
        addSameAsPair: {
            reducer(state, action: PayloadAction<SameAsPair>) {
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

        /** Nur für Zweier-Klassen sinnvoll — in größeren Klassen bliebe das Paar transitiv verbunden (dann `removeSameAsMember`). */
        removeSameAsPair(state, action: PayloadAction<ID>) {
            state.pairs = state.pairs.filter(p => p.id !== action.payload);
        },

        /** SU verlässt ihre same-as-Klasse: alle ihre Paare entfallen, der Rest bleibt eine Klasse. */
        removeSameAsMember(state, action: PayloadAction<ID>) {
            state.pairs = removePairsOfMember(state.pairs, action.payload);
        },

        replaceAllSameAs(state, action: PayloadAction<SameAsPair[]>) {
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

export const { addSameAsPair, removeSameAsPair, removeSameAsMember, replaceAllSameAs } = sameAsSlice.actions;

export default sameAsSlice.reducer;

export const selectSameAsPairs = (s: { sameAs: SameAsState }) => s.sameAs.pairs;

/** Paare, an denen eine SU direkt beteiligt ist. Verwendung: useMemo(() => selectSameAsPairsForSu(suId), [suId]) */
export const selectSameAsPairsForSu = (suId: ID) =>
    createSelector(
        (s: { sameAs: SameAsState }) => s.sameAs.pairs,
        pairs => pairs.filter(p => p.a === suId || p.b === suId),
    );
