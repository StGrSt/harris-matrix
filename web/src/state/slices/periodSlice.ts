import { createSelector, createSlice, nanoid, type PayloadAction } from '@reduxjs/toolkit';
import type { Period, ID } from '../types/domain';
import type { PeriodState } from '../types/ui';
import { buildPeriodChronology } from '../utils/periodTree';
import { removeSu } from './suSlice';

const initialState: PeriodState = {
    byId: {},
    allIds: [],
    selectedId: null,
    inGraph: true,
};

export const periodSlice = createSlice({
    name: 'period',
    initialState,
    reducers: {
        addPeriod: {
            reducer(state, action: PayloadAction<Period & { insertAt?: number }>) {
                const { insertAt, ...p } = action.payload;
                if (state.byId[p.id]) return;
                state.byId[p.id] = p;
                if (insertAt !== undefined && insertAt >= 0 && insertAt <= state.allIds.length) {
                    state.allIds.splice(insertAt, 0, p.id);
                } else {
                    state.allIds.push(p.id);
                }
                state.selectedId = p.id;
            },
            prepare(payload: { name: string; description?: string; color: string; insertAt?: number }) {
                return {
                    payload: {
                        id: nanoid(),
                        name: payload.name.trim(),
                        description: payload.description?.trim() || undefined,
                        color: payload.color,
                        members: [],
                        subPeriodIds: [],
                        insertAt: payload.insertAt,
                    },
                };
            },
        },

        updatePeriod(state, action: PayloadAction<{ id: ID; changes: Partial<Omit<Period, 'id' | 'members'>> }>) {
            const { id, changes } = action.payload;
            if (!state.byId[id]) return;
            state.byId[id] = { ...state.byId[id], ...changes };
        },

        removePeriod(state, action: PayloadAction<ID>) {
            const id = action.payload;
            const gone = state.byId[id];
            if (!gone) return;
            // Phasen der gelöschten Periode rutschen an DEREN Stelle in die
            // Eltern-Ebene auf (nichts verschwindet still mit) — analog zum
            // Gruppen-Editor, wo Untergruppen eigenständig bleiben.
            const orphans = (gone.subPeriodIds ?? []).filter(c => state.byId[c]);
            delete state.byId[id];
            state.allIds = state.allIds.filter(x => x !== id);
            for (const p of Object.values(state.byId)) {
                if (p.subPeriodIds?.length) {
                    const idx = p.subPeriodIds.indexOf(id);
                    if (idx >= 0) p.subPeriodIds.splice(idx, 1, ...orphans);
                }
            }
            if (state.selectedId === id) state.selectedId = null;
        },

        /**
         * Periode `childId` wird PHASE von `parentId` (2026-07-27).
         * Single-Parent: das Kind wird zuvor aus jedem anderen Elternteil
         * gelöst. Zyklen lehnt der Reducer ab. Damit die Chronologie stimmt,
         * wandert das Kind in `allIds` direkt HINTER den letzten Knoten des
         * Eltern-Teilbaums — die Slot-Reihenfolge bleibt so zusammenhängend.
         */
        /**
         * `afterSiblingId` (2026-11-06, Einfüge-Zeilen): Platz unter den
         * Geschwistern — Id = dahinter, null = erstes Kind, fehlt = ans Ende.
         */
        addSubPeriod(state, action: PayloadAction<{ parentId: ID; childId: ID; afterSiblingId?: ID | null }>) {
            const { parentId, childId, afterSiblingId } = action.payload;
            if (parentId === childId) return;
            const parent = state.byId[parentId];
            const child = state.byId[childId];
            if (!parent || !child) return;
            // Zyklus? (parent darf kein Nachfahr von child sein)
            const stack = [...(child.subPeriodIds ?? [])];
            const seen = new Set<ID>();
            while (stack.length) {
                const cur = stack.pop()!;
                if (cur === parentId) return;
                if (seen.has(cur)) continue;
                seen.add(cur);
                stack.push(...(state.byId[cur]?.subPeriodIds ?? []));
            }
            for (const p of Object.values(state.byId)) {
                if (p.id !== parentId && p.subPeriodIds?.length) {
                    p.subPeriodIds = p.subPeriodIds.filter(c => c !== childId);
                }
            }
            if (!parent.subPeriodIds) parent.subPeriodIds = [];
            if (!parent.subPeriodIds.includes(childId)) {
                const sibs = parent.subPeriodIds;
                const at = afterSiblingId === null
                    ? 0
                    : afterSiblingId !== undefined && sibs.includes(afterSiblingId)
                        ? sibs.indexOf(afterSiblingId) + 1
                        : sibs.length;
                sibs.splice(at, 0, childId);
            }

            // Position in allIds: hinter dem letzten Knoten des Anker-Teilbaums
            // (Geschwister davor, sonst Eltern-Teilbaum); erstes Kind direkt
            // hinter die Mutter.
            const subtree = new Set<ID>();
            const collect = (id: ID) => {
                if (subtree.has(id)) return;
                subtree.add(id);
                for (const c of state.byId[id]?.subPeriodIds ?? []) collect(c);
            };
            if (afterSiblingId === null) subtree.add(parentId);
            else collect(afterSiblingId ?? parentId);
            subtree.delete(childId);
            const rest = state.allIds.filter(x => x !== childId);
            let insertAt = rest.length;
            for (let i = rest.length - 1; i >= 0; i--) {
                if (subtree.has(rest[i])) { insertAt = i + 1; break; }
            }
            rest.splice(insertAt, 0, childId);
            state.allIds = rest;
        },

        /** Phase aus ihrer Mutter-Periode lösen — sie wird wieder eigenständig. */
        removeSubPeriod(state, action: PayloadAction<{ parentId: ID; childId: ID }>) {
            const { parentId, childId } = action.payload;
            const parent = state.byId[parentId];
            if (!parent?.subPeriodIds) return;
            parent.subPeriodIds = parent.subPeriodIds.filter(c => c !== childId);
        },

        addPeriodMember(state, action: PayloadAction<{ periodId: ID; suId: ID }>) {
            const { periodId, suId } = action.payload;
            const period = state.byId[periodId];
            if (!period) return;
            // A SU may belong to at most one period — remove from all others first
            for (const id of state.allIds) {
                if (id !== periodId)
                    state.byId[id].members = state.byId[id].members.filter(m => m !== suId);
            }
            if (!period.members.includes(suId)) period.members.push(suId);
        },

        addPeriodMembers(state, action: PayloadAction<{ periodId: ID; suIds: ID[] }>) {
            const { periodId, suIds } = action.payload;
            const period = state.byId[periodId];
            if (!period) return;
            const existing = new Set(period.members);
            for (const suId of suIds) {
                // A SU may belong to at most one period — remove from all others first
                for (const id of state.allIds) {
                    if (id !== periodId)
                        state.byId[id].members = state.byId[id].members.filter(m => m !== suId);
                }
                if (!existing.has(suId)) { period.members.push(suId); existing.add(suId); }
            }
        },

        removePeriodMember(state, action: PayloadAction<{ periodId: ID; suId: ID }>) {
            const { periodId, suId } = action.payload;
            const period = state.byId[periodId];
            if (!period) return;
            period.members = period.members.filter(id => id !== suId);
        },

        /** Alle SU-Zuweisungen aus allen Perioden lösen — die Perioden selbst bleiben. */
        clearAllPeriodMembers(state) {
            for (const id of state.allIds) state.byId[id].members = [];
        },

        /** Alle Perioden/Phasen/Subphasen im Graph ein-/ausschalten (2026-10-29, Perioden-Editor). */
        setPeriodsInGraph(state, action: PayloadAction<boolean>) {
            state.inGraph = action.payload;
        },

        replaceAllPeriods(state, action: PayloadAction<Period[]>) {
            state.byId = {};
            state.allIds = [];
            state.selectedId = null;
            const known = new Set(action.payload.map(p => p.id));
            // Enforce: each SU belongs to at most one period/phase (first-match wins)
            const assigned = new Set<string>();
            // Enforce: single parent + keine Selbstbezüge; unbekannte Kinder raus.
            const claimed = new Set<ID>();
            for (const p of action.payload) {
                const cleanMembers = p.members.filter(id => {
                    if (assigned.has(id)) return false;
                    assigned.add(id);
                    return true;
                });
                const cleanSubs = (p.subPeriodIds ?? []).filter(c => {
                    if (c === p.id || !known.has(c) || claimed.has(c)) return false;
                    claimed.add(c);
                    return true;
                });
                state.byId[p.id] = { ...p, members: cleanMembers, subPeriodIds: cleanSubs };
                state.allIds.push(p.id);
            }
            // Zyklen kappen (Altdaten/Import): ein Knoten darf nicht sein
            // eigener Vorfahr sein — die Chronologie ist eine Ordnung.
            const parentOf = new Map<ID, ID>();
            for (const p of Object.values(state.byId)) {
                for (const c of p.subPeriodIds ?? []) parentOf.set(c, p.id);
            }
            for (const child of [...parentOf.keys()]) {
                const seen = new Set<ID>([child]);
                let cur = parentOf.get(child);
                while (cur !== undefined) {
                    if (seen.has(cur)) {
                        const parent = state.byId[parentOf.get(child)!];
                        if (parent?.subPeriodIds) {
                            parent.subPeriodIds = parent.subPeriodIds.filter(c => c !== child);
                        }
                        parentOf.delete(child);
                        break;
                    }
                    seen.add(cur);
                    cur = parentOf.get(cur);
                }
            }
        },
    },

    extraReducers: (builder) => {
        builder.addCase(removeSu, (state, action) => {
            const removedId = action.payload;
            for (const id of state.allIds) {
                state.byId[id].members = state.byId[id].members.filter(m => m !== removedId);
            }
        });
    },
});

export const {
    addPeriod, updatePeriod, removePeriod,
    addSubPeriod, removeSubPeriod,
    addPeriodMember, addPeriodMembers, removePeriodMember,
    clearAllPeriodMembers,
    setPeriodsInGraph,
    replaceAllPeriods,
} = periodSlice.actions;

/** Perioden im Graph? Fehlendes Feld (ältere Stores) = an. */
export const selectPeriodsInGraph = (s: { period: PeriodState }) => s.period.inGraph !== false;

export default periodSlice.reducer;

export const selectAllPeriods = createSelector(
    (s: { period: PeriodState }) => s.period.byId,
    (s: { period: PeriodState }) => s.period.allIds,
    (byId, allIds) => allIds.map(id => byId[id]),
);

/**
 * Chronologie-Baum (Slot-Skala + Intervalle + Preorder) — EINE Quelle für
 * Validierung, Layout und UI (2026-07-27, Phasen). Memoisiert über den
 * Slice-State, wird also nur bei echten Änderungen neu gebaut.
 */
export const selectPeriodChronology = createSelector(
    (s: { period: PeriodState }) => s.period.byId,
    (s: { period: PeriodState }) => s.period.allIds,
    (byId, allIds) => buildPeriodChronology(allIds.map(id => byId[id]).filter(Boolean), allIds),
);

/** Nur die obersten Knoten (echte Perioden, keine Phasen) in Reihenfolge. */
export const selectTopLevelPeriods = createSelector(
    (s: { period: PeriodState }) => s.period.byId,
    selectPeriodChronology,
    (byId, chrono) => chrono.flat.filter(n => n.depth === 0).map(n => byId[n.id]).filter(Boolean),
);

/** Alle Perioden zu denen eine SU gehört (max. 1). Verwendung: useMemo(() => selectPeriodsForSu(suId), [suId]) */
export const selectPeriodsForSu = (suId: ID) =>
    createSelector(
        (s: { period: PeriodState }) => s.period.byId,
        (s: { period: PeriodState }) => s.period.allIds,
        (byId, allIds) => allIds.map(id => byId[id]).filter(p => p.members.includes(suId)),
    );
