import { createSelector, createSlice, nanoid, type PayloadAction } from '@reduxjs/toolkit';
import { clampGroupName, type Group, type GroupPhase, type GroupPhaseContemporaryPair, type ID } from '../types/domain';
import type { GroupState } from '../types/ui';
import { closePairsTransitively, removePairsOfMember } from '../utils/pairClosure';
import { removeSu } from './suSlice';

const initialState: GroupState = {
    byId: {},
    allIds: [],
    selectedId: null,
    phasesById: {},
    phaseIds: [],
    phaseContemporary: [],
};

// ── Pure helpers (operate on a byId map) ──────────────────────────────────────
type GroupMap = Record<ID, Group>;

/**
 * Früheres Merkmal „Zeitlosgruppe": Kennzeichen und Schranken werden bei
 * JEDER Übernahme einer Gruppe in den Slice entfernt (Anlegen, Ändern,
 * Laden) — Gruppen aus alten Projekten werden so zu gewöhnlichen Gruppen.
 * Auch die Persist-Migration (`storeCore.ts`) benutzt diese Funktion.
 */
export function withoutZeitlos(g: Group): Group {
    if (!('zeitlos' in g) && !('zeitlosBounds' in g)) return g;
    const { zeitlos: _z, zeitlosBounds: _zb, ...rest } = g;
    void _z;
    void _zb;
    return rest;
}

/** All SU ids contained in a group directly or via (transitive) subgroups. */
function collectTransitiveSus(byId: GroupMap, groupId: ID): Set<ID> {
    const out = new Set<ID>();
    const seen = new Set<ID>();
    const visit = (gid: ID) => {
        if (seen.has(gid)) return;
        seen.add(gid);
        const g = byId[gid];
        if (!g) return;
        for (const m of g.members) out.add(m);
        for (const sub of g.subgroupIds ?? []) visit(sub);
    };
    visit(groupId);
    return out;
}

/** Whether targetId is reachable from startId following subgroupIds. */
function isSubgroupReachable(byId: GroupMap, startId: ID, targetId: ID): boolean {
    const seen = new Set<ID>();
    const stack: ID[] = [startId];
    while (stack.length) {
        const cur = stack.pop()!;
        if (cur === targetId) return true;
        if (seen.has(cur)) continue;
        seen.add(cur);
        for (const sub of byId[cur]?.subgroupIds ?? []) stack.push(sub);
    }
    return false;
}

/**
 * Whether `childId` may be added as a subgroup of `parentId`:
 * not itself, not already a direct child, and no cycle (parent must not be
 * reachable from child). UI uses this to filter the group picker.
 */
export function canAddSubgroup(groups: Group[], parentId: ID, childId: ID): boolean {
    if (parentId === childId) return false;
    const byId: GroupMap = {};
    for (const g of groups) byId[g.id] = g;
    const parent = byId[parentId];
    if (!parent) return false;
    if ((parent.subgroupIds ?? []).includes(childId)) return false;
    return !isSubgroupReachable(byId, childId, parentId);
}

// ── Gruppenphasen (2026-10-02) ───────────────────────────────────────────────

const closedPhasePairs = (pairs: GroupPhaseContemporaryPair[]) =>
    closePairsTransitively(pairs, (a, b) => ({ id: nanoid(), a, b }));

/**
 * Struktur-Invarianten der Gruppenphasen nach JEDER Änderung an Gruppen
 * (Mitglieder, Baum, Löschen) wiederherstellen:
 *   - Gruppenphasen gelöschter Gruppen entfallen (samt ihren Zeitgleich-Paaren),
 *   - Mitglieder, die nicht mehr (transitiv) in der Gruppe liegen, entfallen.
 * Die Chronologie-Prüfung (Stratigrafie/Perioden gegen Phasenfolge) kann der
 * Reducer nicht leisten — sie läuft in den Thunks (`groupPhaseThunks.ts`).
 */
function pruneGroupPhases(state: GroupState) {
    if (state.phaseIds.length === 0) return;
    const dropped = new Set<ID>();
    const transitive = new Map<ID, Set<ID>>();
    for (const pid of state.phaseIds) {
        const phase = state.phasesById[pid];
        if (!phase || !state.byId[phase.groupId]) { dropped.add(pid); continue; }
        let allowed = transitive.get(phase.groupId);
        if (!allowed) transitive.set(phase.groupId, allowed = collectTransitiveSus(state.byId, phase.groupId));
        const inGroup = allowed;
        if (phase.members.some(m => !inGroup.has(m))) {
            phase.members = phase.members.filter(m => inGroup.has(m));
        }
    }
    if (dropped.size === 0) return;
    for (const pid of dropped) delete state.phasesById[pid];
    state.phaseIds = state.phaseIds.filter(id => !dropped.has(id));
    state.phaseContemporary = state.phaseContemporary.filter(p => !dropped.has(p.a) && !dropped.has(p.b));
}

export const groupSlice = createSlice({
    name: 'group',
    initialState,
    reducers: {
        addGroup: {
            reducer(state, action: PayloadAction<Group>) {
                const g = withoutZeitlos(action.payload);
                if (state.byId[g.id]) return;
                state.byId[g.id] = g;
                state.allIds.push(g.id);
                state.selectedId = g.id;
            },
            prepare(payload: { name: string; fullName?: string; description?: string; color: string; category?: Group['category']; visible?: boolean; display?: Group['display']; virtual?: boolean }) {
                const name = clampGroupName(payload.name);
                const full = (payload.fullName ?? payload.name).trim();
                return {
                    payload: {
                        id: nanoid(),
                        name,
                        ...(full && full !== name ? { fullName: full } : {}),
                        description: payload.description?.trim() || undefined,
                        color: payload.color,
                        category: payload.category ?? 'group',
                        members: [],
                        visible: payload.visible ?? true,
                        display: payload.display ?? 'FRAME',
                        ...(payload.virtual ? { virtual: true } : {}),
                    } satisfies Group,
                };
            },
        },

        updateGroup(state, action: PayloadAction<{ id: ID; changes: Partial<Omit<Group, 'id' | 'members'>> }>) {
            const { id, changes } = action.payload;
            if (!state.byId[id]) return;
            const next = { ...state.byId[id], ...changes };
            // `name` = Anzeigename (≤ 12), `fullName` = voller Name (2026-10-06).
            // Kommt nur `name` und ist er länger, bleibt der volle Text in `fullName`.
            if (typeof changes.fullName === 'string') next.fullName = changes.fullName.trim() || undefined;
            if (typeof changes.name === 'string') {
                const given = changes.name.trim();
                next.name = clampGroupName(given);
                if (given !== next.name && typeof changes.fullName !== 'string') next.fullName = given;
            }
            if (!next.fullName || next.fullName === next.name) delete next.fullName;
            state.byId[id] = withoutZeitlos(next);
        },

        removeGroup(state, action: PayloadAction<ID>) {
            const id = action.payload;
            if (!state.byId[id]) return;
            delete state.byId[id];
            state.allIds = state.allIds.filter(x => x !== id);
            if (state.selectedId === id) state.selectedId = null;
            // Drop dangling references from other groups' subgroup lists.
            for (const gid of state.allIds) {
                const g = state.byId[gid];
                if (g.subgroupIds?.length) {
                    g.subgroupIds = g.subgroupIds.filter(x => x !== id);
                }
            }
            pruneGroupPhases(state);
        },

        selectGroup(state, action: PayloadAction<ID | null>) {
            const id = action.payload;
            state.selectedId = id && state.byId[id] ? id : null;
        },

        addMember(state, action: PayloadAction<{ groupId: ID; suId: ID }>) {
            const { groupId, suId } = action.payload;
            const group = state.byId[groupId];
            if (!group) return;
            // Single-Group-Constraint: SU darf in höchstens einer Gruppe sein.
            for (const otherId of state.allIds) {
                if (otherId === groupId) continue;
                const other = state.byId[otherId];
                if (other.members.includes(suId)) {
                    other.members = other.members.filter(id => id !== suId);
                }
            }
            if (!group.members.includes(suId)) group.members.push(suId);
            pruneGroupPhases(state);
        },

        addMembers(state, action: PayloadAction<{ groupId: ID; suIds: ID[] }>) {
            const { groupId, suIds } = action.payload;
            const group = state.byId[groupId];
            if (!group) return;
            // Single-Group-Constraint: SUs aus allen anderen Gruppen entfernen
            const incoming = new Set(suIds);
            for (const otherId of state.allIds) {
                if (otherId === groupId) continue;
                const other = state.byId[otherId];
                other.members = other.members.filter(id => !incoming.has(id));
            }
            const existing = new Set(group.members);
            for (const suId of suIds) {
                if (!existing.has(suId)) { group.members.push(suId); existing.add(suId); }
            }
            pruneGroupPhases(state);
        },

        removeMember(state, action: PayloadAction<{ groupId: ID; suId: ID }>) {
            const { groupId, suId } = action.payload;
            const group = state.byId[groupId];
            if (!group) return;
            group.members = group.members.filter(id => id !== suId);
            pruneGroupPhases(state);
        },

        /**
         * Add group `childId` as an element of group `parentId` (nesting).
         * Silently no-ops on invalid input or if it would create a cycle.
         * Dedup: any direct member of the parent that the child already
         * contains (transitively) is removed from the parent's direct list.
         */
        addSubgroup(state, action: PayloadAction<{ parentId: ID; childId: ID }>) {
            const { parentId, childId } = action.payload;
            if (parentId === childId) return;
            const parent = state.byId[parentId];
            const child = state.byId[childId];
            if (!parent || !child) return;
            if ((parent.subgroupIds ?? []).includes(childId)) return;
            // Cycle guard: parent must not already be reachable from child.
            if (isSubgroupReachable(state.byId, childId, parentId)) return;

            // Single-Parent-Constraint: childId aus anderen Subgroup-Listen
            // entfernen, damit jede Gruppe höchstens einen Parent hat. Sonst
            // bekommt das ELK-Hierarchie-Layout Diamond-Probleme.
            for (const otherId of state.allIds) {
                if (otherId === parentId) continue;
                const other = state.byId[otherId];
                if (other.subgroupIds?.includes(childId)) {
                    other.subgroupIds = other.subgroupIds.filter(id => id !== childId);
                }
            }

            if (!parent.subgroupIds) parent.subgroupIds = [];
            parent.subgroupIds.push(childId);

            // Dedup: drop now-redundant direct memberships.
            const transitive = collectTransitiveSus(state.byId, childId);
            parent.members = parent.members.filter(m => !transitive.has(m));
            pruneGroupPhases(state);
        },

        removeSubgroup(state, action: PayloadAction<{ parentId: ID; childId: ID }>) {
            const { parentId, childId } = action.payload;
            const parent = state.byId[parentId];
            if (!parent?.subgroupIds) return;
            parent.subgroupIds = parent.subgroupIds.filter(id => id !== childId);
            pruneGroupPhases(state);
        },

        /**
         * Alle SU-Zuweisungen aus allen Gruppen lösen — Gruppen und ihre
         * Untergruppen-Struktur bleiben bestehen.
         */
        clearAllGroupMembers(state) {
            for (const id of state.allIds) state.byId[id].members = [];
            pruneGroupPhases(state);
        },

        setAllVisible(state, action: PayloadAction<boolean>) {
            const visible = action.payload;
            for (const id of state.allIds) {
                state.byId[id].visible = visible;
            }
        },

        /** Alle Gruppen (auch Untergruppen) in EINE Farbe (2026-11-06: für Projekte ohne individuelle Farben). */
        setAllColors(state, action: PayloadAction<string>) {
            const color = action.payload;
            for (const id of state.allIds) {
                state.byId[id].color = color;
            }
        },

        replaceAllGroups(state, action: PayloadAction<Group[]>) {
            state.byId = {};
            state.allIds = [];
            state.selectedId = null;
            for (const raw of action.payload) {
                const g = withoutZeitlos(raw);
                state.byId[g.id] = g;
                state.allIds.push(g.id);
            }
            // Gruppenphasen gehören zum alten Bestand — der Aufrufer setzt
            // sie danach mit `replaceAllGroupPhases` neu.
            state.phasesById = {};
            state.phaseIds = [];
            state.phaseContemporary = [];
        },

        // ── Gruppenphasen ────────────────────────────────────────────────
        // Die Reducer halten nur die STRUKTUR (Gruppe existiert, Mitglied
        // liegt in der Gruppe, je SU eine Gruppenphase). Ob eine Zuweisung,
        // Umordnung oder Zeitgleichsetzung der Chronologie widerspricht,
        // prüfen die Thunks in `groupPhaseThunks.ts` — die UI ruft NUR sie.

        /** Neue Gruppenphase, als ÄLTESTE ihrer Gruppe (ans Ende). */
        addGroupPhase: {
            reducer(state, action: PayloadAction<GroupPhase>) {
                const p = action.payload;
                if (state.phasesById[p.id] || !state.byId[p.groupId] || !p.name) return;
                state.phasesById[p.id] = p;
                state.phaseIds.push(p.id);
            },
            prepare(payload: { groupId: ID; name: string; fullName?: string; color?: string; visible?: boolean }) {
                const phase: GroupPhase = {
                    id: nanoid(),
                    name: clampGroupName(payload.name),
                    groupId: payload.groupId,
                    members: [],
                    visible: payload.visible ?? true,
                };
                // Voller Name nur, wenn er vom (gekürzten) Anzeigenamen abweicht (wie Group.fullName).
                const full = payload.fullName ?? payload.name;
                if (full !== phase.name) phase.fullName = full;
                if (payload.color) phase.color = payload.color;
                return { payload: phase };
            },
        },

        updateGroupPhase(
            state,
            action: PayloadAction<{ id: ID; changes: Partial<Pick<GroupPhase, 'name' | 'description' | 'color' | 'visible'>> }>,
        ) {
            const { id, changes } = action.payload;
            const phase = state.phasesById[id];
            if (!phase) return;
            if (typeof changes.name === 'string') {
                const full = changes.name.trim();
                const name = clampGroupName(full);
                if (name) {
                    phase.name = name;
                    if (full !== name) phase.fullName = full; else delete phase.fullName;
                }
            }
            if ('description' in changes) {
                const d = changes.description?.trim();
                if (d) phase.description = d; else delete phase.description;
            }
            if ('color' in changes) {
                if (changes.color) phase.color = changes.color; else delete phase.color;
            }
            if (typeof changes.visible === 'boolean') phase.visible = changes.visible;
        },

        removeGroupPhase(state, action: PayloadAction<ID>) {
            const id = action.payload;
            if (!state.phasesById[id]) return;
            delete state.phasesById[id];
            state.phaseIds = state.phaseIds.filter(x => x !== id);
            state.phaseContemporary = removePairsOfMember(state.phaseContemporary, id);
        },

        /** Mit der jüngeren ('up') bzw. älteren ('down') Nachbarin DERSELBEN Gruppe tauschen. */
        moveGroupPhase(state, action: PayloadAction<{ id: ID; direction: 'up' | 'down' }>) {
            const { id, direction } = action.payload;
            const phase = state.phasesById[id];
            if (!phase) return;
            const siblings = state.phaseIds.filter(pid => state.phasesById[pid]?.groupId === phase.groupId);
            const other = siblings[siblings.indexOf(id) + (direction === 'up' ? -1 : 1)];
            if (other === undefined) return;
            const i = state.phaseIds.indexOf(id);
            const j = state.phaseIds.indexOf(other);
            state.phaseIds[i] = other;
            state.phaseIds[j] = id;
        },

        addGroupPhaseMembers(state, action: PayloadAction<{ phaseId: ID; suIds: ID[] }>) {
            const { phaseId, suIds } = action.payload;
            const phase = state.phasesById[phaseId];
            if (!phase) return;
            // Nur SUs der Gruppe (direkt oder über Untergruppen).
            const allowed = collectTransitiveSus(state.byId, phase.groupId);
            const incoming = new Set(suIds.filter(id => allowed.has(id)));
            if (incoming.size === 0) return;
            // Je SU höchstens EINE Gruppenphase (so liest es auch die Engine).
            for (const pid of state.phaseIds) {
                if (pid === phaseId) continue;
                const other = state.phasesById[pid];
                if (other.members.some(m => incoming.has(m))) {
                    other.members = other.members.filter(m => !incoming.has(m));
                }
            }
            const existing = new Set(phase.members);
            for (const id of incoming) if (!existing.has(id)) phase.members.push(id);
        },

        removeGroupPhaseMember(state, action: PayloadAction<{ phaseId: ID; suId: ID }>) {
            const phase = state.phasesById[action.payload.phaseId];
            if (!phase) return;
            phase.members = phase.members.filter(m => m !== action.payload.suId);
        },

        addGroupPhaseContemporaryPair: {
            reducer(state, action: PayloadAction<GroupPhaseContemporaryPair>) {
                const { a, b } = action.payload;
                const pa = state.phasesById[a], pb = state.phasesById[b];
                if (!pa || !pb || a === b || pa.groupId === pb.groupId) return;
                if (state.phaseContemporary.some(p => (p.a === a && p.b === b) || (p.a === b && p.b === a))) return;
                state.phaseContemporary.push(action.payload);
                state.phaseContemporary = closedPhasePairs(state.phaseContemporary);
            },
            prepare(payload: { a: ID; b: ID }) {
                return { payload: { id: nanoid(), a: payload.a, b: payload.b } };
            },
        },

        /** Gruppenphase verlässt ihre Zeitgleich-Klasse (alle ihre Paare entfallen). */
        removeGroupPhaseContemporaryMember(state, action: PayloadAction<ID>) {
            state.phaseContemporary = removePairsOfMember(state.phaseContemporary, action.payload);
        },

        /**
         * Kompletten Satz ersetzen (Projekt laden) — NACH `replaceAllGroups`.
         * Die Struktur wird bereinigt (unbekannte Gruppe, gruppenfremde oder
         * doppelt zugeordnete Mitglieder, ungültige Paare); die Chronologie
         * hat `validateProjectSnapshot` vorher geprüft.
         */
        replaceAllGroupPhases(
            state,
            action: PayloadAction<{ phases: GroupPhase[]; contemporary: GroupPhaseContemporaryPair[] }>,
        ) {
            state.phasesById = {};
            state.phaseIds = [];
            const taken = new Set<ID>();
            for (const raw of action.payload.phases) {
                if (state.phasesById[raw.id] || !state.byId[raw.groupId]) continue;
                const allowed = collectTransitiveSus(state.byId, raw.groupId);
                const members: ID[] = [];
                for (const m of raw.members ?? []) {
                    if (!allowed.has(m) || taken.has(m)) continue;
                    taken.add(m);
                    members.push(m);
                }
                state.phasesById[raw.id] = { ...raw, members };
                state.phaseIds.push(raw.id);
            }
            const seen = new Set<string>();
            state.phaseContemporary = closedPhasePairs(action.payload.contemporary.filter(p => {
                const pa = state.phasesById[p.a], pb = state.phasesById[p.b];
                if (!pa || !pb || p.a === p.b || pa.groupId === pb.groupId) return false;
                const key = p.a < p.b ? `${p.a}|${p.b}` : `${p.b}|${p.a}`;
                if (seen.has(key)) return false;
                seen.add(key);
                return true;
            }));
        },
    },

    extraReducers: (builder) => {
        // Wenn eine SU gelöscht wird, aus allen Gruppen entfernen
        builder.addCase(removeSu, (state, action) => {
            const removedId = action.payload;
            for (const id of state.allIds) {
                state.byId[id].members = state.byId[id].members.filter(m => m !== removedId);
            }
            pruneGroupPhases(state);
        });
    },
});

export const {
    addGroup, updateGroup, removeGroup, selectGroup,
    addMember, addMembers, removeMember,
    addSubgroup, removeSubgroup,
    clearAllGroupMembers,
    setAllVisible,
    setAllColors,
    replaceAllGroups,
    addGroupPhase, updateGroupPhase, removeGroupPhase, moveGroupPhase,
    addGroupPhaseMembers, removeGroupPhaseMember,
    addGroupPhaseContemporaryPair, removeGroupPhaseContemporaryMember,
    replaceAllGroupPhases,
} = groupSlice.actions;

export default groupSlice.reducer;

export const selectAllGroups = createSelector(
    (s: { group: GroupState }) => s.group.byId,
    (s: { group: GroupState }) => s.group.allIds,
    (byId, allIds) => allIds.map(id => byId[id]),
);

/** Alle Gruppen zu denen eine SU gehört. Verwendung: useMemo(() => selectGroupsForSu(suId), [suId]) */
export const selectGroupsForSu = (suId: ID) =>
    createSelector(
        (s: { group: GroupState }) => s.group.byId,
        (s: { group: GroupState }) => s.group.allIds,
        (byId, allIds) => allIds.map(id => byId[id]).filter(g => g.members.includes(suId)),
    );

/** Alle SU-ids einer Gruppe — direkt UND über (transitive) Untergruppen. */
export const selectEffectiveMembers = (groupId: ID) =>
    createSelector(
        (s: { group: GroupState }) => s.group.byId,
        (byId) => [...collectTransitiveSus(byId, groupId)],
    );

/** Alle Gruppenphasen; je Gruppe gelesen jung → alt. */
export const selectAllGroupPhases = createSelector(
    (s: { group: GroupState }) => s.group.phasesById,
    (s: { group: GroupState }) => s.group.phaseIds,
    (byId, ids) => ids.map(id => byId[id]),
);

/** Zeitgleich gesetzte Gruppenphasen (transitiv abgeschlossen). */
export const selectGroupPhaseContemporary = (s: { group: GroupState }) => s.group.phaseContemporary;
