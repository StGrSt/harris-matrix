/**
 * SU-Typen (Typen-Menü, 2026-07-24): App-weite Definitionen, wie SUs eines
 * Typs im Graphen gezeichnet werden. Zwei FESTE Typen ('Deposit' →
 * Rechteck, 'Interface' → Ellipse; Form trotzdem umstellbar) plus
 * benutzerdefinierte Typen. `SU.type` referenziert den Typ-NAMEN — das
 * Löschen eines benutzten Typs lässt die SUs unangetastet (Form fällt auf
 * Rechteck zurück).
 *
 * SUBTYPEN (2026-09-05): jeder Typ hat speicherbare Subtypen
 * (`SuTypeDef.subtypes`, z. B. Deposit → „Schicht", „Mauer") — die frühere
 * freie Deposit-Ansprache. `SU.subtype` referenziert den Subtyp-NAMEN
 * innerhalb des Typs; ein Subtyp erbt Form/Farbe des Typs, solange er keine
 * eigene hat. Löschen eines benutzten Subtyps lässt die SUs unangetastet
 * (sie zeichnen wieder wie der Typ).
 *
 * SEIT 2026-11-14 TEIL DES PROJEKTS (alle Anwender eines Projekts sehen
 * dieselben Typen): der
 * Slice hält das Menü des AKTIVEN Projekts; `loadProject` ersetzt es aus
 * `ProjectSnapshot.suTypes`, `buildProjectSnapshot` schreibt es zurück, das
 * Autosave (Ordner, App) reagiert auf Änderungen. Vorher app-weit je
 * Gerät und bewusst nicht im Snapshot — Bestand: `utils/legacySuTypes.ts`.
 */
import { createSelector, createSlice, nanoid, type PayloadAction } from '@reduxjs/toolkit';

import type { ID, SuSubtypeDef, SuTypeDef, SuTypeShape } from '../types/domain';

// KEINE FESTEN TYPEN MEHR (2026-10-31; die voreingestellten Typen
// Deposit und Interface sind entfallen): das Menü startet leer, jeder Typ ist
// benutzerdefiniert, lösch- und umbenennbar; eine SU ohne Typ zeichnet als
// Rechteck. Bestand: Persist-Migration v13 (store.ts) entfernt die alten
// festen Einträge, sofern sie unverändert waren.
export type SuTypeState = {
    byId: Record<ID, SuTypeDef>;
    allIds: ID[];
};

const initialState: SuTypeState = {
    byId: {},
    allIds: [],
};

type AddSuTypePayload = {
    name: string;
    shape: SuTypeShape;
    color?: string;
};

type AddSuSubtypePayload = {
    typeId: ID;
    name: string;
    shape?: SuTypeShape;
    color?: string;
};

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export const suTypeSlice = createSlice({
    name: 'suType',
    initialState,
    reducers: {
        addSuType: {
            reducer(state, action: PayloadAction<SuTypeDef>) {
                const def = action.payload;
                if (!def.name) return;
                const exists = state.allIds.some(id => sameName(state.byId[id].name, def.name));
                if (exists) return; // Namen sind die Referenz — keine Duplikate
                state.byId[def.id] = def;
                state.allIds.push(def.id);
            },
            prepare(payload: AddSuTypePayload) {
                return {
                    payload: {
                        id: nanoid(),
                        name: payload.name.trim(),
                        shape: payload.shape,
                        color: payload.color,
                    } satisfies SuTypeDef,
                };
            },
        },

        /**
         * Benutzerdefinierten Typ umbenennen (2026-07-26).
         * Feste Typen behalten ihren Namen (DEPOSIT_TYPE/INTERFACE_TYPE
         * sind Konstanten, an denen Migration und Subtyp-Logik hängen).
         * Da `SU.type` den NAMEN referenziert, muss der Thunk
         * `renameSuTypeEverywhere` benutzt werden — er zieht die SUs mit;
         * diese Action allein würde alle SUs des Typs verwaisen lassen.
         */
        renameSuType(state, action: PayloadAction<{ id: ID; name: string }>) {
            const def = state.byId[action.payload.id];
            const name = action.payload.name.trim();
            if (!def || !name) return;
            const clash = state.allIds.some(id => id !== def.id && sameName(state.byId[id].name, name));
            if (clash) return; // Namen sind die Referenz — keine Duplikate
            def.name = name;
        },

        removeSuType(state, action: PayloadAction<ID>) {
            const def = state.byId[action.payload];
            if (!def) return;
            delete state.byId[action.payload];
            state.allIds = state.allIds.filter(id => id !== action.payload);
        },

        setSuTypeShape(state, action: PayloadAction<{ id: ID; shape: SuTypeShape }>) {
            const def = state.byId[action.payload.id];
            if (def) def.shape = action.payload.shape;
        },

        /** Füllfarbe eines Typs setzen; undefined = zurück auf Standard. */
        setSuTypeColor(state, action: PayloadAction<{ id: ID; color?: string }>) {
            const def = state.byId[action.payload.id];
            if (def) def.color = action.payload.color;
        },

        // ── Subtypen ─────────────────────────────────────────────────────
        addSuSubtype: {
            reducer(state, action: PayloadAction<{ typeId: ID; sub: SuSubtypeDef }>) {
                const def = state.byId[action.payload.typeId];
                const sub = action.payload.sub;
                if (!def || !sub.name) return;
                if ((def.subtypes ?? []).some(s => sameName(s.name, sub.name))) return; // je Typ eindeutig
                (def.subtypes ??= []).push(sub);
            },
            prepare(payload: AddSuSubtypePayload) {
                const sub: SuSubtypeDef = { id: nanoid(), name: payload.name.trim() };
                if (payload.shape) sub.shape = payload.shape;
                if (payload.color) sub.color = payload.color;
                return { payload: { typeId: payload.typeId, sub } };
            },
        },

        /** Nur der Name im Slice — SUs zieht der Thunk `renameSuSubtypeEverywhere` mit. */
        renameSuSubtype(state, action: PayloadAction<{ typeId: ID; subtypeId: ID; name: string }>) {
            const def = state.byId[action.payload.typeId];
            const name = action.payload.name.trim();
            const sub = def?.subtypes?.find(s => s.id === action.payload.subtypeId);
            if (!def || !sub || !name) return;
            const clash = def.subtypes!.some(s => s.id !== sub.id && sameName(s.name, name));
            if (clash) return;
            sub.name = name;
        },

        removeSuSubtype(state, action: PayloadAction<{ typeId: ID; subtypeId: ID }>) {
            const def = state.byId[action.payload.typeId];
            if (!def?.subtypes) return;
            def.subtypes = def.subtypes.filter(s => s.id !== action.payload.subtypeId);
            if (def.subtypes.length === 0) delete def.subtypes;
        },

        /** Eigene Form eines Subtyps; undefined = wie der Typ. */
        setSuSubtypeShape(state, action: PayloadAction<{ typeId: ID; subtypeId: ID; shape?: SuTypeShape }>) {
            const sub = state.byId[action.payload.typeId]?.subtypes?.find(s => s.id === action.payload.subtypeId);
            if (!sub) return;
            if (action.payload.shape) sub.shape = action.payload.shape; else delete sub.shape;
        },

        /** Eigene Farbe eines Subtyps; undefined = wie der Typ. */
        setSuSubtypeColor(state, action: PayloadAction<{ typeId: ID; subtypeId: ID; color?: string }>) {
            const sub = state.byId[action.payload.typeId]?.subtypes?.find(s => s.id === action.payload.subtypeId);
            if (!sub) return;
            if (action.payload.color) sub.color = action.payload.color; else delete sub.color;
        },

        /**
         * Ganzes Typen-Menü ersetzen (2026-09-26) — für die Einstellungs-Datei
         * im Arbeitsordner (`state/fs/settingsFile.ts`): das Typen-Menü ist
         * app-weit und gehört damit auf die Festplatte, nicht in den
         * Projekt-Snapshot. Die FESTEN Typen werden immer ergänzt, falls die
         * Datei sie nicht enthält — ohne sie zeichnet die App nichts mehr.
         */
        replaceAllSuTypes(state, action: PayloadAction<SuTypeDef[]>) {
            const byId: Record<ID, SuTypeDef> = {};
            const allIds: ID[] = [];
            for (const def of action.payload) {
                if (!def?.id || !def.name) continue;
                if (byId[def.id]) continue;
                byId[def.id] = def;
                allIds.push(def.id);
            }
            state.byId = byId;
            state.allIds = allIds;
        },
    },
});

export const {
    addSuType, renameSuType, removeSuType, setSuTypeShape, setSuTypeColor,
    addSuSubtype, renameSuSubtype, removeSuSubtype, setSuSubtypeShape, setSuSubtypeColor,
    replaceAllSuTypes,
} = suTypeSlice.actions;
export default suTypeSlice.reducer;

export const selectAllSuTypes = createSelector(
    (s: { suType: SuTypeState }) => s.suType,
    (st): SuTypeDef[] => st.allIds.map(id => st.byId[id]),
);

/** Typ-Definition zu einem Namen (case-insensitiv, s. shapeOfTypeName). */
export function findSuTypeDef(defs: SuTypeDef[], typeName: string | undefined): SuTypeDef | undefined {
    if (!typeName) return undefined;
    const lower = typeName.toLowerCase();
    return defs.find(d => d.name.toLowerCase() === lower);
}

/** Subtyp-Definition innerhalb eines Typs (case-insensitiv). */
export function findSuSubtypeDef(def: SuTypeDef | undefined, subtypeName: string | undefined): SuSubtypeDef | undefined {
    if (!def?.subtypes || !subtypeName) return undefined;
    const lower = subtypeName.toLowerCase();
    return def.subtypes.find(s => s.name.toLowerCase() === lower);
}

/**
 * Zeichenform + Farbe einer SU aus Typ und Subtyp: der Subtyp gewinnt, wo
 * er eine eigene Form/Farbe hat, sonst gilt der Typ. Unbekannte/leere
 * Typen (auch das Altdaten-'other') zeichnen als Rechteck ohne Farbe.
 */
export function resolveSuStyle(
    defs: SuTypeDef[],
    typeName: string | undefined,
    subtypeName?: string,
): { shape: SuTypeShape; color?: string } {
    const def = findSuTypeDef(defs, typeName);
    if (!def) return { shape: 'RECT' };
    const sub = findSuSubtypeDef(def, subtypeName);
    return { shape: sub?.shape ?? def.shape, color: sub?.color ?? def.color };
}

/**
 * Zeichenform zu einem SU-Typ-Namen (+ optional Subtyp) — unbekannte/leere
 * Typen zeichnen als Rechteck.
 *
 * Der Namens-Abgleich ist seit 2026-08-01 CASE-INSENSITIV: Typnamen sind
 * case-insensitiv eindeutig (addSuType/renameSuType lehnen Dubletten so
 * ab), aber `SU.type` aus Altdaten/Importen kann in anderer Schreibung
 * vorliegen — vorher fiel so eine SU still aufs weiße Rechteck zurück.
 */
export function shapeOfTypeName(defs: SuTypeDef[], typeName: string | undefined, subtypeName?: string): SuTypeShape {
    return resolveSuStyle(defs, typeName, subtypeName).shape;
}

/** Füllfarbe zu einem SU-Typ-Namen (+ optional Subtyp) — undefined = Standard-Füllung. */
export function colorOfTypeName(defs: SuTypeDef[], typeName: string | undefined, subtypeName?: string): string | undefined {
    return resolveSuStyle(defs, typeName, subtypeName).color;
}
