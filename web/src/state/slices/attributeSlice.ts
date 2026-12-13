import { createSelector, createSlice, nanoid, type PayloadAction } from '@reduxjs/toolkit';

import { ATTRIBUTE_LIMITS, type AttributeDef, type AttributeValue, type ID, type SuAttributeValues } from '../types/domain';
import type { AttributeState } from '../types/ui';
import { attributeGroupKey, coerceAttributeValue } from '../utils/attributes';
import { removeSu } from './suSlice';

/**
 * FREIE ATTRIBUTE (2026-10-31): Definitionen (projektweit) + Werte je
 * SU. Die Werte liegen HIER statt am SU-Objekt, damit das Löschen oder
 * Umtypisieren einer Definition die Werte im selben Reducer bereinigt und
 * SU-Referenzen (Layout-Vergleich, Autosave-Vergleich der SU-Slice) unberührt
 * bleiben. Ein Wert wird beim Schreiben gegen die Definition geprüft
 * (`coerceAttributeValue`) — ungültig/leer = Wert entfällt.
 *
 * Klassenweite Werte (gleichgesetzte SUs) setzt der Thunk
 * `setSuAttributeForClass`; der Reducer kennt keine Gleichsetzungen.
 */
const initialState: AttributeState = {
    defsById: {},
    defIds: [],
    values: {},
};

function dropValues(state: AttributeState, defId: ID, keep?: (v: AttributeValue) => AttributeValue | undefined) {
    for (const suId of Object.keys(state.values)) {
        const vals = state.values[suId];
        if (!(defId in vals)) continue;
        const next = keep ? keep(vals[defId]) : undefined;
        if (next === undefined) delete vals[defId];
        else vals[defId] = next;
        if (Object.keys(vals).length === 0) delete state.values[suId];
    }
}

export const attributeSlice = createSlice({
    name: 'attribute',
    initialState,
    reducers: {
        addAttributeDef: {
            reducer(state, action: PayloadAction<AttributeDef>) {
                if (state.defIds.length >= ATTRIBUTE_LIMITS.defs) return;
                const def = action.payload;
                if (state.defsById[def.id]) return;
                state.defsById[def.id] = def;
                state.defIds.push(def.id);
            },
            prepare(payload: Omit<AttributeDef, 'id'>) {
                return { payload: { id: nanoid(), ...payload } };
            },
        },

        /** Ändert Name/Typ/Optionen/Darstellung; Werte, die zum neuen Typ bzw. den neuen Optionen nicht passen, entfallen. */
        updateAttributeDef(state, action: PayloadAction<{ id: ID; changes: Partial<Omit<AttributeDef, 'id'>> }>) {
            const def = state.defsById[action.payload.id];
            if (!def) return;
            const next = { ...def, ...action.payload.changes };
            if (next.type !== 'enum') delete next.options;
            if (!next.group?.trim()) delete next.group;
            state.defsById[def.id] = next;
            if (next.type !== def.type || JSON.stringify(next.options ?? []) !== JSON.stringify(def.options ?? [])) {
                dropValues(state, def.id, v => coerceAttributeValue(next, v));
            }
        },

        removeAttributeDef(state, action: PayloadAction<ID>) {
            const id = action.payload;
            if (!state.defsById[id]) return;
            delete state.defsById[id];
            state.defIds = state.defIds.filter(x => x !== id);
            dropValues(state, id);
        },

        /**
         * Definition um eins nach oben (-1) oder unten (+1) rücken — INNERHALB ihrer
         * Attributgruppe (2026-11-24): getauscht wird mit dem nächsten Attribut
         * derselben Gruppe in dieser Richtung, die Listen zeigen je Gruppe.
         */
        moveAttributeDef(state, action: PayloadAction<{ id: ID; delta: -1 | 1 }>) {
            const i = state.defIds.indexOf(action.payload.id);
            if (i < 0) return;
            const key = attributeGroupKey(state.defsById[action.payload.id]);
            let j = i + action.payload.delta;
            while (j >= 0 && j < state.defIds.length && attributeGroupKey(state.defsById[state.defIds[j]]) !== key) j += action.payload.delta;
            if (j < 0 || j >= state.defIds.length) return;
            [state.defIds[i], state.defIds[j]] = [state.defIds[j], state.defIds[i]];
        },

        /** Attributgruppe umbenennen (`to` leer = Gruppe auflösen, Attribute bleiben). */
        renameAttributeGroup(state, action: PayloadAction<{ from: string; to: string }>) {
            const key = action.payload.from.trim().toLowerCase();
            const to = action.payload.to.trim().slice(0, ATTRIBUTE_LIMITS.groupLen);
            if (!key) return;
            for (const id of state.defIds) {
                const def = state.defsById[id];
                if (attributeGroupKey(def) !== key) continue;
                if (to) def.group = to;
                else delete def.group;
            }
        },

        /**
         * Wert an mehreren SUs setzen (`value` undefined = entfernen). Die
         * Liste ist in der Regel eine Gleichsetzungs-Klasse (Thunk).
         */
        setSuAttribute(state, action: PayloadAction<{ suIds: ID[]; defId: ID; value: AttributeValue | undefined }>) {
            const def = state.defsById[action.payload.defId];
            if (!def) return;
            const v = action.payload.value === undefined ? undefined : coerceAttributeValue(def, action.payload.value);
            for (const suId of action.payload.suIds) {
                const vals = state.values[suId];
                if (v === undefined) {
                    if (!vals) continue;
                    delete vals[def.id];
                    if (Object.keys(vals).length === 0) delete state.values[suId];
                } else {
                    (vals ?? (state.values[suId] = {}))[def.id] = v;
                }
            }
        },

        /** Projekt laden: Definitionen + Werte ersetzen (Werte nur zu bekannten Definitionen, geprüft). */
        replaceAllAttributes(state, action: PayloadAction<{ defs: AttributeDef[]; values: SuAttributeValues }>) {
            state.defsById = {};
            state.defIds = [];
            for (const d of action.payload.defs.slice(0, ATTRIBUTE_LIMITS.defs)) {
                if (state.defsById[d.id]) continue;
                state.defsById[d.id] = d;
                state.defIds.push(d.id);
            }
            const values: SuAttributeValues = {};
            for (const [suId, vals] of Object.entries(action.payload.values)) {
                const out: Record<ID, AttributeValue> = {};
                for (const [defId, raw] of Object.entries(vals)) {
                    const def = state.defsById[defId];
                    if (!def) continue;
                    const v = coerceAttributeValue(def, raw);
                    if (v !== undefined) out[defId] = v;
                }
                if (Object.keys(out).length > 0) values[suId] = out;
            }
            state.values = values;
        },
    },

    extraReducers: builder => {
        builder.addCase(removeSu, (state, action) => {
            delete state.values[action.payload];
        });
    },
});

export const {
    addAttributeDef, updateAttributeDef, removeAttributeDef, moveAttributeDef, renameAttributeGroup, setSuAttribute, replaceAllAttributes,
} = attributeSlice.actions;

export default attributeSlice.reducer;

type S = { attribute: AttributeState };

export const selectAttributeDefs = createSelector(
    (s: S) => s.attribute.defsById,
    (s: S) => s.attribute.defIds,
    (byId, ids) => ids.map(id => byId[id]).filter((d): d is AttributeDef => d !== undefined),
);

export const selectAttributeValues = (s: S) => s.attribute.values;

const EMPTY: Record<ID, AttributeValue> = {};
/** Werte EINER SU (stabile leere Referenz, wenn keine). */
export const selectSuAttributeValues = (suId: ID) => (s: S) => s.attribute.values[suId] ?? EMPTY;
