import { i18n } from '../../i18n';
import { nanoid } from '@reduxjs/toolkit';

import type { AppDispatch, RootState } from '../store';
import { addEdge } from '../slices/graphSlice';
import { addGroup, addSubgroup } from '../slices/groupSlice';
import { addPeriod, addSubPeriod, removePeriod, updatePeriod } from '../slices/periodSlice';
import { addSameAsPair } from '../slices/sameAsSlice';
import { addSu, updateSu } from '../slices/suSlice';
import { addSuSubtype, addSuType, findSuTypeDef } from '../slices/suTypeSlice';
import type { Group, ID, Period } from '../types/domain';
import type { EntityMergePlan } from '../utils/entityMerge';
import type { GraphCandidate, MergeOptions, MergePlan } from '../utils/graphMerge';
import { planMerge } from '../utils/graphMerge';
import { safeAddContemporaryPair } from './contemporaryThunks';
import { safeAddGroupMembers } from './groupThunks';
import { safeAddPeriodMembers } from './periodThunks';
import { safePeriodStructureChange } from './periodLinkThunks';

/**
 * Graph-Merge gegen den AKTUELLEN Store planen (pure Berechnung, keine
 * Mutation) — z. B. für Live-Vorschau im Foto-Import.
 */
export const planGraphMerge =
    (candidate: GraphCandidate, options: MergeOptions) =>
    (_dispatch: AppDispatch, getState: () => RootState): MergePlan => {
        const state = getState();
        return planMerge(
            {
                sus: state.su.allIds.map(id => state.su.byId[id]),
                edges: state.graph.edgeIds.map(id => state.graph.edgesById[id]),
                // Zeitgleich-Paare zählen für die Merge-Validierung wie
                // Gleichsetzungen: eine Kandidaten-Kante zwischen zeitgleich
                // gesetzten SUs kollabiert zum Self-Loop (→ verworfen), und
                // Zyklen-Checks laufen gegen die ZEIT-Klassen. Neue Paare
                // erzeugt der Merge dadurch nicht.
                sameAs: [...state.sameAs.pairs, ...state.contemporary.pairs],
                contemporary: state.contemporary.pairs,
                periods: state.period.allIds.map(id => state.period.byId[id]),
            },
            candidate,
            options,
        );
    };

/**
 * Einen (vom Nutzer bestätigten) Merge-Plan in den Store übernehmen.
 * Die Slice-Reducer bleiben zweite Verteidigungslinie (No-Op bei
 * Duplikaten) — der Plan wurde aber bereits vollständig validiert.
 * Neue SUs bringen Beschreibung/Typ/Subtyp aus dem Kandidaten mit
 * (2026-09-14); vorhandene SUs werden nicht verändert. Zeitgleich-Paare
 * gehen über `safeAddContemporaryPair` (Perioden-Übernahme auf Partner,
 * alles-oder-nichts) — Abgelehnte werden gezählt zurückgegeben.
 */
export const applyGraphMergePlan =
    (plan: MergePlan) =>
    (dispatch: AppDispatch): { contemporaryAdded: number; contemporaryRejected: number } => {
        for (const su of plan.newSus) {
            dispatch(addSu({ label: su.name, id: su.id, description: su.description, type: su.type }));
            if (su.subtype) dispatch(updateSu({ id: su.id, changes: { subtype: su.subtype } }));
            if (su.meta) dispatch(updateSu({ id: su.id, changes: { meta: su.meta } }));
        }
        for (const e of plan.newEdges) {
            dispatch(addEdge(e.from, e.to, 'earlierThan'));
        }
        for (const p of plan.newSameAs) {
            dispatch(addSameAsPair({ a: p.a, b: p.b }));
        }
        let contemporaryAdded = 0;
        let contemporaryRejected = 0;
        for (const p of plan.newContemporary ?? []) {
            const res = dispatch(safeAddContemporaryPair(p.a, p.b));
            if (res.valid) contemporaryAdded++; else contemporaryRejected++;
        }
        return { contemporaryAdded, contemporaryRejected };
    };

const PALETTE = [
    '#e8590c', '#2f9e44', '#1971c2', '#9c36b5', '#f08c00',
    '#0c8599', '#c2255c', '#5f3dc4', '#66a80f', '#d9480f',
    '#3b5bdb', '#087f5b',
];

export interface EntityMergeSummary {
    groupsCreated: number;
    periodsCreated: number;
    groupMembers: number;
    /** Durch die Lücken-Kaskade mit aufgenommene SUs. */
    groupCascaded: number;
    periodMembers: number;
    /** Von der Chronologie-Validierung abgelehnte Zuweisungen. */
    periodRejected: number;
    /**
     * Verknüpfte Subphasen (2026-10-08): Klartext-Meldungen — neue Phasen,
     * die eine bestehende Verknüpfung widersprüchlich machten (nicht
     * angelegt), verschobene Partner, nicht übernommene Verknüpfungen.
     */
    periodLinkNotes: string[];
    typesCreated: number;
    subtypesCreated: number;
}

/** Letzter Index in `allIds`, den der Teilbaum von `rootId` belegt. */
function subtreeEnd(state: RootState['period'], rootId: ID): number {
    const ids = new Set<ID>();
    const collect = (id: ID) => {
        if (ids.has(id)) return;
        ids.add(id);
        for (const c of state.byId[id]?.subPeriodIds ?? []) collect(c);
    };
    collect(rootId);
    let last = -1;
    state.allIds.forEach((id, i) => { if (ids.has(id)) last = i; });
    return last;
}

/**
 * Gruppen/Perioden/Typen eines Import-Kandidaten übernehmen (Plan aus
 * `planEntityMerge`). Muss NACH `applyGraphMergePlan` laufen (die neuen
 * SUs müssen im Store sein); die Undo-Middleware bündelt alles zu EINEM
 * Schritt, solange es im selben Task passiert.
 *
 * Neue Entitäten werden mit frischen ids angelegt (roh dispatchte
 * Reducer-Payloads, damit Kinder ihre Eltern per id finden); Mitglieder
 * gehen über dieselben Thunks wie die Editoren (Kaskade, Validierung).
 */
export const applyEntityMergePlan =
    (plan: EntityMergePlan, candidate: { groups: Group[]; periods: Period[] }) =>
    (dispatch: AppDispatch, getState: () => RootState): EntityMergeSummary => {
        const summary: EntityMergeSummary = {
            groupsCreated: 0, periodsCreated: 0, groupMembers: 0, groupCascaded: 0,
            periodMembers: 0, periodRejected: 0, periodLinkNotes: [], typesCreated: 0, subtypesCreated: 0,
        };
        const candGroup = new Map(candidate.groups.map(g => [g.id, g]));
        const candPeriod = new Map(candidate.periods.map(p => [p.id, p]));

        // ── Typen zuerst (SUs verweisen per Name, Reihenfolge egal) ─────────
        for (const t of plan.newTypes) {
            dispatch(addSuType({ name: t.name, shape: t.shape ?? 'RECT', color: t.color }));
            summary.typesCreated++;
        }
        for (const s of plan.newSubtypes) {
            const def = findSuTypeDef(Object.values(getState().suType.byId), s.typeName);
            if (!def) continue;
            dispatch(addSuSubtype({ typeId: def.id, name: s.name, shape: s.shape, color: s.color }));
            summary.subtypesCreated++;
        }

        // ── Gruppen: Preorder (Plan ist in Preorder aufgelöst) ──────────────
        const groupIdOf = new Map<ID, ID>(); // Kandidaten-id → Store-id
        plan.groups.forEach((r, i) => {
            if (r.targetId !== null) { groupIdOf.set(r.candidateId, r.targetId); return; }
            const c = candGroup.get(r.candidateId);
            if (!c) return;
            const id = nanoid();
            const group: Group = {
                id,
                name: c.name,
                color: c.color || PALETTE[(i + 5) % PALETTE.length],
                category: 'group',
                members: [],
                visible: c.visible ?? true,
                display: c.display ?? 'FRAME',
                ...(c.virtual ? { virtual: true } : {}),
            };
            if (c.description) group.description = c.description;
            dispatch({ type: addGroup.type, payload: group });
            groupIdOf.set(r.candidateId, id);
            summary.groupsCreated++;
            // Untergruppe einer (neuen oder vorhandenen) Mutter — nur NEUE
            // Gruppen werden eingehängt; vorhandene nicht umgehängt.
            const parent = r.parentCandidateId !== undefined ? groupIdOf.get(r.parentCandidateId) : undefined;
            if (parent) dispatch(addSubgroup({ parentId: parent, childId: id }));
        });
        for (const [candId, suIds] of plan.groupMembers) {
            const gid = groupIdOf.get(candId);
            if (!gid) continue;
            const cascaded = dispatch(safeAddGroupMembers(gid, suIds));
            summary.groupMembers += suIds.length;
            summary.groupCascaded += cascaded.length;
        }

        // ── Perioden: oberste Ebene mit Anker in der Chronologie ─────────────
        const periodIdOf = new Map<ID, ID>();
        /** Neue Phasen, die im Import verknüpft sind — nach dem Aufbau des Baums setzen. */
        const linkWanted: { id: ID; name: string }[] = [];
        const resolution = new Map(plan.periods.map(r => [r.candidateId, r]));
        const createPeriod = (candId: ID, insertAt: number | undefined, parentStoreId: ID | undefined): ID | undefined => {
            const r = resolution.get(candId);
            const c = candPeriod.get(candId);
            if (!r || !c) return undefined;
            let id: ID;
            if (r.targetId !== null) {
                id = r.targetId;
            } else {
                id = nanoid();
                const period: Period & { insertAt?: number } = {
                    id,
                    name: c.name,
                    color: c.color || PALETTE[getState().period.allIds.length % PALETTE.length],
                    members: [],
                    subPeriodIds: [],
                    insertAt,
                };
                if (c.description) period.description = c.description;
                dispatch({ type: addPeriod.type, payload: period });
                if (parentStoreId) {
                    // Zeitlich geprüft (verknüpfte Subphasen): eine neue Phase kann
                    // den Partner einer Verknüpfung verschieben. Bei Widerspruch
                    // wird sie (samt Kindern) NICHT angelegt.
                    const res = dispatch(safePeriodStructureChange(addSubPeriod({ parentId: parentStoreId, childId: id })));
                    if (!res.ok) {
                        dispatch(removePeriod(id));
                        summary.periodLinkNotes.push(i18n.t('state:merge.periodNotCreated', { name: c.name, reason: res.message }));
                        return undefined;
                    }
                    if (res.linkNote) summary.periodLinkNotes.push(res.linkNote);
                }
                summary.periodsCreated++;
                if (c.linkedToNext) linkWanted.push({ id, name: c.name });
            }
            periodIdOf.set(candId, id);
            for (const k of plan.periodChildren.get(candId) ?? []) createPeriod(k, undefined, id);
            return id;
        };
        // Anker: neue Wurzel hinter die letzte davor aufgelöste vorhandene,
        // sonst vor die nächste danach aufgelöste, sonst ans Ende.
        const existingRootTarget = (candId: ID): ID | null => resolution.get(candId)?.targetId ?? null;
        plan.periodRoots.forEach((candId, i) => {
            const target = existingRootTarget(candId);
            let insertAt: number | undefined;
            if (target === null) {
                const st = getState().period;
                let prev: ID | null = null;
                for (let j = i - 1; j >= 0; j--) {
                    const t = existingRootTarget(plan.periodRoots[j]) ?? periodIdOf.get(plan.periodRoots[j]) ?? null;
                    if (t && st.byId[t]) { prev = t; break; }
                }
                if (prev !== null) {
                    insertAt = subtreeEnd(st, prev) + 1;
                } else {
                    for (let j = i + 1; j < plan.periodRoots.length; j++) {
                        const t = existingRootTarget(plan.periodRoots[j]);
                        if (t && st.byId[t]) {
                            const idx = st.allIds.indexOf(t);
                            insertAt = idx >= 0 ? idx : undefined;
                            break;
                        }
                    }
                }
            }
            createPeriod(candId, insertAt, undefined);
        });
        // Verknüpfungen erst, wenn der Baum steht (der Partner wird abgeleitet),
        // und vor den Zuweisungen (die gegen die verknüpfte Chronologie prüfen).
        for (const w of linkWanted) {
            const res = dispatch(safePeriodStructureChange(updatePeriod({ id: w.id, changes: { linkedToNext: true } })));
            if (!res.ok) summary.periodLinkNotes.push(i18n.t('state:merge.periodLinkNotApplied', { name: w.name, reason: res.message }));
        }
        for (const [candId, suIds] of plan.periodMembers) {
            const pid = periodIdOf.get(candId);
            if (!pid) continue;
            const res = dispatch(safeAddPeriodMembers(pid, suIds));
            summary.periodMembers += suIds.length - res.rejected.length;
            summary.periodRejected += res.rejected.length;
        }

        return summary;
    };
