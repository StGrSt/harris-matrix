// src/stateData/slices/suSlice.ts
import { createSelector, createSlice, nanoid, type PayloadAction } from "@reduxjs/toolkit";
import type { SU, ID } from "../types/domain";
import type { SuState } from "../types/ui";





const initialState: SuState = {
    byId: {},
    allIds: [],
    selectedId: null,
};

type AddSuPayload = {
    label: string;
    description?: string;
    type?: SU["type"];
    id?: ID;
};

type UpdateSuPayload = {
    id: ID;
    changes: Partial<Omit<SU, "id" | "createdAt">>;
};

export const suSlice = createSlice({
    name: "su",
    initialState,
    reducers: {
        addSu: {
            reducer(state, action: PayloadAction<SU>) {
                const su = action.payload;
                if (state.byId[su.id]) return; // hartes No-Op bei Duplicate
                state.byId[su.id] = su;
                state.allIds.push(su.id);
                state.selectedId = su.id;
            },
            prepare(payload: AddSuPayload) {
                return {
                    payload: {
                        id: payload.id ?? nanoid(),
                        name: payload.label.trim(),
                        description: payload.description?.trim() || undefined,
                        // Neuer Default 'Deposit' (Typen-Menü 2026-07-24);
                        // Altdaten tragen 'other' und lesen sich gleich.
                        type: payload.type,
                    } satisfies SU,
                };
            },
        },

        updateSu(state, action: PayloadAction<UpdateSuPayload>) {
            const { id, changes } = action.payload;
            const existing = state.byId[id];
            if (!existing) return;

            state.byId[id] = {
                ...existing,
                ...changes,
            };
        },

        removeSu(state, action: PayloadAction<ID>) {
            const id = action.payload;
            if (!state.byId[id]) return;

            delete state.byId[id];
            state.allIds = state.allIds.filter((x) => x !== id);
            if (state.selectedId === id) state.selectedId = state.allIds[0] ?? null;
        },

        selectSu(state, action: PayloadAction<ID | null>) {
            const id = action.payload;
            state.selectedId = id && state.byId[id] ? id : null;
        },

        upsertMany(state, action: PayloadAction<SU[]>) {
            for (const su of action.payload) {
                const exists = !!state.byId[su.id];
                state.byId[su.id] = exists
                    ? { ...state.byId[su.id], ...su }
                    : su;

                if (!exists) state.allIds.push(su.id);
            }
            if (state.selectedId === null && state.allIds.length) {
                state.selectedId = state.allIds[0];
            }
        },

        replaceAllSus(state, action: PayloadAction<SU[]>) {
            state.byId = {};
            state.allIds = [];
            state.selectedId = null;
            for (const su of action.payload) {
                state.byId[su.id] = su;
                state.allIds.push(su.id);
            }
            if (state.allIds.length) state.selectedId = state.allIds[0];
        },
    },
});

export const { addSu, updateSu, removeSu, selectSu, upsertMany, replaceAllSus } = suSlice.actions;
export default suSlice.reducer;

export const selectAllSus = createSelector(
    (s: { su: SuState }) => s.su.byId,
    (s: { su: SuState }) => s.su.allIds,
    (byId, allIds) => allIds.map((id) => byId[id])
);

export const selectSelectedSu = (s: { su: SuState }) =>
    s.su.selectedId ? s.su.byId[s.su.selectedId] : null;
