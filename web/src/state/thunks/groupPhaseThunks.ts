import { i18n } from '../../i18n';
import type { AppDispatch, RootState } from '../store';
import type { GroupPhase, ID, Period } from '../types/domain';
import {
    addGroup,
    addGroupPhase,
    addGroupPhaseContemporaryPair,
    addGroupPhaseMembers,
    addMembers,
    addSubgroup,
    moveGroupPhase,
    removeGroup,
    removeGroupPhase,
    selectGroup,
    updateGroupPhase,
} from '../slices/groupSlice';
import { selectEdges } from '../slices/graphSlice';
import { selectAllSus } from '../slices/suSlice';
import { findEnclosedGroupCandidates } from '../utils/groupCascade';
import { buildBaselineGraph, findGroupPhaseConflict, reachFrom, type GroupPhaseConflict, type GroupPhaseWorld } from '../utils/groupPhases';

/**
 * GEPLANTE Änderung am Projektstand, gegen die die Gruppenphasen-Folge
 * geprüft wird, BEVOR sie in den Store geht. Jede Stelle, die Relationen,
 * Gleichsetzungen, Zeitgleichheiten oder Perioden-Zuweisungen anlegt, kann
 * damit fragen: „widerspräche das der Gruppenphasen-Folge?"
 */
export interface GroupPhasePatch {
    addEdges?: { from: ID; to: ID }[];
    addSameAs?: { a: ID; b: ID }[];
    addContemporary?: { a: ID; b: ID }[];
    /** SUs wechseln in diese Periode (Single-Period: aus allen anderen heraus). */
    assignPeriod?: { periodId: ID; suIds: ID[] };
    /** Ersetzt die Gruppenphasen komplett (Zuweisung, Umordnung). */
    groupPhases?: GroupPhase[];
    addGroupPhaseContemporary?: { a: ID; b: ID }[];
}

/** Projektstand (optional mit geplanter Änderung) als Eingabe der Chronologie-Prüfung. */
export function groupPhaseWorldOf(state: RootState, patch: GroupPhasePatch = {}): GroupPhaseWorld {
    let periods: Period[] = state.period.allIds.map(id => state.period.byId[id]).filter(Boolean);
    if (patch.assignPeriod) {
        const { periodId, suIds } = patch.assignPeriod;
        const moving = new Set(suIds);
        periods = periods.map(p => {
            if (p.id === periodId) return { ...p, members: [...p.members.filter(m => !moving.has(m)), ...suIds] };
            return p.members.some(m => moving.has(m)) ? { ...p, members: p.members.filter(m => !moving.has(m)) } : p;
        });
    }
    const edges = selectEdges(state);
    return {
        sus: selectAllSus(state),
        edges: patch.addEdges ? [...edges, ...patch.addEdges] : edges,
        periods,
        sameAs: patch.addSameAs ? [...state.sameAs.pairs, ...patch.addSameAs] : state.sameAs.pairs,
        contemporary: patch.addContemporary
            ? [...state.contemporary.pairs, ...patch.addContemporary]
            : state.contemporary.pairs,
        groupPhases: patch.groupPhases ?? state.group.phaseIds.map(id => state.group.phasesById[id]),
        groupPhaseContemporary: patch.addGroupPhaseContemporary
            ? [...state.group.phaseContemporary, ...patch.addGroupPhaseContemporary]
            : state.group.phaseContemporary,
    };
}

/**
 * Widerspräche die geplante Änderung der Gruppenphasen-Folge? null = nein.
 * Ohne Gruppenphasen sofort null — für Projekte ohne sie ändert sich nichts.
 */
export function groupPhaseConflictOf(state: RootState, patch?: GroupPhasePatch): GroupPhaseConflict | null {
    if (state.group.phaseIds.length === 0 && !patch?.groupPhases?.length) return null;
    return findGroupPhaseConflict(groupPhaseWorldOf(state, patch));
}

/** Alle SUs einer Gruppe — direkt und über Untergruppen. */
function transitiveGroupSus(state: RootState, groupId: ID): Set<ID> {
    const out = new Set<ID>();
    const seen = new Set<ID>();
    const stack = [groupId];
    while (stack.length > 0) {
        const gid = stack.pop()!;
        if (seen.has(gid)) continue;
        seen.add(gid);
        const g = state.group.byId[gid];
        if (!g) continue;
        for (const m of g.members) out.add(m);
        stack.push(...(g.subgroupIds ?? []));
    }
    return out;
}

/** Gruppenphasen-Liste, in der `suIds` der Phase `phaseId` zugeordnet sind (je SU eine Gruppenphase). */
function withMembers(phases: GroupPhase[], phaseId: ID, suIds: ID[]): GroupPhase[] {
    const incoming = new Set(suIds);
    return phases.map(p => {
        if (p.id === phaseId) {
            const have = new Set(p.members);
            return { ...p, members: [...p.members, ...suIds.filter(id => !have.has(id))] };
        }
        return p.members.some(m => incoming.has(m)) ? { ...p, members: p.members.filter(m => !incoming.has(m)) } : p;
    });
}

export interface GroupPhaseAssignOutcome {
    /** Zugeordnete SUs aus der Auswahl. */
    added: ID[];
    /**
     * Zusätzlich aufgenommen: Gruppen-Mitglieder ohne Gruppenphase, die
     * zeitgleich zu einem Mitglied sind oder auf einem Pfad zwischen zwei
     * Mitgliedern liegen (die Engine führt sie ohnehin als implizite
     * Mitglieder im Band — Zwischen-Knoten-Regel wie bei Gruppen und Perioden).
     */
    cascaded: ID[];
    /** Abgelehnt, mit Grund. */
    rejected: { suId: ID; message: string }[];
}

/**
 * SUs einer Gruppenphase zuordnen — jede einzeln gegen die Chronologie
 * geprüft (Reihenfolge der Auswahl; was schon angenommen ist, zählt für die
 * nächste mit). SUs außerhalb der Gruppe werden abgelehnt. Eine SU, die
 * bereits in einer anderen Gruppenphase liegt, wechselt.
 */
export const safeAddGroupPhaseMembers =
    (phaseId: ID, suIds: ID[]) =>
    (dispatch: AppDispatch, getState: () => RootState): GroupPhaseAssignOutcome => {
        const state = getState();
        const phase = state.group.phasesById[phaseId];
        const outcome: GroupPhaseAssignOutcome = { added: [], cascaded: [], rejected: [] };
        if (!phase) return outcome;
        const inGroup = transitiveGroupSus(state, phase.groupId);
        let phases = state.group.phaseIds.map(id => state.group.phasesById[id]);
        const already = new Set(phase.members);

        for (const suId of suIds) {
            if (already.has(suId)) continue;
            if (!inGroup.has(suId)) {
                outcome.rejected.push({ suId, message: i18n.t('state:groupPhase.notInGroup') });
                continue;
            }
            const next = withMembers(phases, phaseId, [suId]);
            const conflict = findGroupPhaseConflict(groupPhaseWorldOf(state, { groupPhases: next }));
            if (conflict) {
                outcome.rejected.push({ suId, message: conflict.message });
                continue;
            }
            phases = next;
            already.add(suId);
            outcome.added.push(suId);
        }

        // Mitnahme: nur Gruppen-Mitglieder OHNE Gruppenphase, und nur, wenn
        // das Ergebnis widerspruchsfrei bleibt (sonst bleibt es bei der Auswahl).
        if (outcome.added.length > 0) {
            const hasPhase = new Set<ID>();
            for (const p of phases) for (const m of p.members) hasPhase.add(m);
            const free = (id: ID) => inGroup.has(id) && !hasPhase.has(id);
            const members = phases.find(p => p.id === phaseId)!.members;
            const memberSet = new Set(members);
            const extra = new Set<ID>();
            for (const pair of state.contemporary.pairs) {
                if (memberSet.has(pair.a) && free(pair.b)) extra.add(pair.b);
                if (memberSet.has(pair.b) && free(pair.a)) extra.add(pair.a);
            }
            const blocked = new Set<ID>();
            for (const su of state.su.allIds) if (!free(su)) blocked.add(su);
            for (const id of findEnclosedGroupCandidates(members, selectEdges(state), blocked)) extra.add(id);
            if (extra.size > 0) {
                const next = withMembers(phases, phaseId, [...extra]);
                if (!findGroupPhaseConflict(groupPhaseWorldOf(state, { groupPhases: next }))) {
                    outcome.cascaded = [...extra];
                }
            }
            dispatch(addGroupPhaseMembers({ phaseId, suIds: [...outcome.added, ...outcome.cascaded] }));
        }
        return outcome;
    };

/**
 * Prüfung OHNE Änderung (2026-11-06, SU-Picker färbt Kandidaten): Klartext
 * des Widerspruchs oder null. Mitglieder der Phase: null.
 */
export const checkGroupPhaseMember =
    (phaseId: ID, suId: ID) =>
    (_dispatch: AppDispatch, getState: () => RootState): string | null => {
        const state = getState();
        const phase = state.group.phasesById[phaseId];
        if (!phase || phase.members.includes(suId)) return null;
        if (!transitiveGroupSus(state, phase.groupId).has(suId)) return i18n.t('state:groupPhase.notInGroup');
        const phases = state.group.phaseIds.map(id => state.group.phasesById[id]);
        const conflict = findGroupPhaseConflict(groupPhaseWorldOf(state, { groupPhases: withMembers(phases, phaseId, [suId]) }));
        return conflict ? conflict.message : null;
    };

/** Gruppenphase in der Folge ihrer Gruppe verschieben — nur, wenn die neue Folge widerspruchsfrei ist. */
export const safeMoveGroupPhase =
    (id: ID, direction: 'up' | 'down') =>
    (dispatch: AppDispatch, getState: () => RootState): GroupPhaseConflict | null => {
        const state = getState();
        const phase = state.group.phasesById[id];
        if (!phase) return null;
        const ids = [...state.group.phaseIds];
        const siblings = ids.filter(pid => state.group.phasesById[pid]?.groupId === phase.groupId);
        const other = siblings[siblings.indexOf(id) + (direction === 'up' ? -1 : 1)];
        if (other === undefined) return null;
        const i = ids.indexOf(id), j = ids.indexOf(other);
        ids[i] = other;
        ids[j] = id;
        const conflict = findGroupPhaseConflict(
            groupPhaseWorldOf(state, { groupPhases: ids.map(pid => state.group.phasesById[pid]) }),
        );
        if (conflict) return conflict;
        dispatch(moveGroupPhase({ id, direction }));
        return null;
    };

// ── Untergruppen → Gruppenphasen (2026-11-07, Anlass: Datensatz mit
// „Obergruppe + Untergruppen", wo fachlich Gruppenphasen gemeint waren) ────

export interface SubgroupConversionPlan {
    /** Umwandelbare Untergruppen in chronologischer Folge jung → alt (Index 0 = jüngste). */
    ordered: { groupId: ID; name: string; suIds: ID[] }[];
    /** Nicht umwandelbar, mit Grund. */
    rejected: { groupId: ID; message: string }[];
    /** Widerspruch des Gesamtplans (Kreis in der Folge oder Chronologie-Verstoß); null = umsetzbar. */
    conflict: string | null;
}

/**
 * PLAN (ohne Änderung): Welche der direkten Untergruppen von `parentId`
 * lassen sich in Gruppenphasen der Obergruppe umwandeln, in welcher Folge,
 * und bleibt das Ergebnis widerspruchsfrei?
 *
 * Umwandelbar ist eine Untergruppe nur, wenn sie direkte Untergruppe ist,
 * selbst keine Untergruppen und keine Gruppenphasen hat, Mitglieder besitzt
 * und keines davon schon in einer Gruppenphase liegt. Die Folge ergibt sich
 * aus der Stratigrafie: liegt eine SU von A über einer SU von B (Pfad
 * jung → alt), ist A die jüngere Gruppenphase. Gelesen wird über ZEIT-
 * KLASSEN (gleichgesetzte/zeitgleiche SUs = ein Knoten), wie in der
 * Gesamtprüfung. Liegt eine Zeit-Klasse in ZWEI Kandidaten (SU von A
 * zeitgleich mit SU von B), ist die Umwandlung unmöglich — die Meldung
 * nennt die beiden SUs (2026-11-08).
 * Widersprüchliche Paare (A über B UND B über A) → Kreis → kein Plan.
 * Zuletzt prüft `findGroupPhaseConflict` den ganzen Stand mit den neuen
 * Phasen.
 */
export const planSubgroupsToPhases =
    (parentId: ID, subgroupIds: ID[]) =>
    (_dispatch: AppDispatch, getState: () => RootState): SubgroupConversionPlan => {
        const state = getState();
        const parent = state.group.byId[parentId];
        const plan: SubgroupConversionPlan = { ordered: [], rejected: [], conflict: null };
        if (!parent) return plan;
        const direct = new Set(parent.subgroupIds ?? []);
        const phases = state.group.phaseIds.map(id => state.group.phasesById[id]);
        const phaseOfSu = new Map<ID, GroupPhase>();
        for (const p of phases) for (const m of p.members) phaseOfSu.set(m, p);
        const nameOf = (id: ID) => state.su.byId[id]?.name ?? id;

        const candidates: { groupId: ID; name: string; suIds: ID[] }[] = [];
        for (const gid of subgroupIds) {
            const g = state.group.byId[gid];
            if (!g || !direct.has(gid)) {
                plan.rejected.push({ groupId: gid, message: i18n.t('state:groupPhase.convertNotDirect') });
                continue;
            }
            if (g.subgroupIds?.length) {
                plan.rejected.push({ groupId: gid, message: i18n.t('state:groupPhase.convertHasSubgroups') });
                continue;
            }
            if (phases.some(p => p.groupId === gid)) {
                plan.rejected.push({ groupId: gid, message: i18n.t('state:groupPhase.convertHasPhases') });
                continue;
            }
            const suIds = [...transitiveGroupSus(state, gid)];
            if (suIds.length === 0) {
                plan.rejected.push({ groupId: gid, message: i18n.t('state:groupPhase.convertEmpty') });
                continue;
            }
            const taken = suIds.find(id => phaseOfSu.has(id));
            if (taken) {
                plan.rejected.push({
                    groupId: gid,
                    message: i18n.t('state:groupPhase.convertInPhase', { su: nameOf(taken), phase: phaseOfSu.get(taken)!.name }),
                });
                continue;
            }
            candidates.push({ groupId: gid, name: g.name, suIds });
        }
        if (candidates.length === 0) return plan;

        const byName = (x: { name: string }, y: { name: string }) => x.name.localeCompare(y.name, undefined, { numeric: true });
        // Zeit-Klassen (gleichgesetzt/zeitgleich) wie in der Gesamtprüfung.
        const world = groupPhaseWorldOf(state);
        const graph = buildBaselineGraph(world);
        // Eine Klasse in zwei Kandidaten: SU von A zeitgleich mit SU von B → unmöglich.
        const classOwner = new Map<string, { groupId: ID; name: string; suId: ID }>();
        for (const c of candidates) {
            for (const suId of c.suIds) {
                const node = graph.nodeOf(suId);
                const other = classOwner.get(node);
                if (other && other.groupId !== c.groupId) {
                    plan.conflict = i18n.t('state:groupPhase.convertSharedClass', {
                        a: nameOf(other.suId), ga: other.name, b: nameOf(suId), gb: c.name,
                    });
                    plan.ordered = candidates.sort(byName);
                    return plan;
                }
                if (!other) classOwner.set(node, { groupId: c.groupId, name: c.name, suId });
            }
        }
        // Folge aus der Stratigrafie: Erreichbarkeit jung → alt über Zeit-Klassen.
        const reachOlder = (start: ID[]): Set<string> => {
            const seen = new Set<string>();
            for (const id of start) for (const n of reachFrom(graph.fwd, graph.nodeOf(id))) seen.add(n);
            return seen;
        };
        const reach = new Map(candidates.map(c => [c.groupId, reachOlder(c.suIds)]));
        const younger = new Map<ID, Set<ID>>(candidates.map(c => [c.groupId, new Set()])); // A → {B: A über B}
        for (const a of candidates) {
            const own = new Set(a.suIds.map(id => graph.nodeOf(id)));
            for (const b of candidates) {
                if (a === b) continue;
                const r = reach.get(a.groupId)!;
                // reachFrom enthält den Start selbst — eigene Klassen nicht zählen
                if (b.suIds.some(id => { const n = graph.nodeOf(id); return !own.has(n) && r.has(n); })) younger.get(a.groupId)!.add(b.groupId);
            }
        }
        // Kahn mit Namens-Tiebreak; Rest = Kreis.
        const indeg = new Map<ID, number>(candidates.map(c => [c.groupId, 0]));
        for (const [, olders] of younger) for (const b of olders) indeg.set(b, (indeg.get(b) ?? 0) + 1);
        let ready = candidates.filter(c => indeg.get(c.groupId) === 0).sort(byName);
        const ordered: typeof candidates = [];
        const done = new Set<ID>();
        while (ready.length > 0) {
            const cur = ready.shift()!;
            ordered.push(cur);
            done.add(cur.groupId);
            for (const b of younger.get(cur.groupId)!) {
                indeg.set(b, indeg.get(b)! - 1);
                if (indeg.get(b) === 0) ready.push(candidates.find(c => c.groupId === b)!);
            }
            ready = ready.sort(byName);
        }
        if (ordered.length < candidates.length) {
            plan.conflict = i18n.t('state:groupPhase.convertCycle', {
                names: candidates.filter(c => !done.has(c.groupId)).map(c => c.name).join(', '),
            });
            plan.ordered = candidates.sort(byName);
            return plan;
        }
        plan.ordered = ordered;

        // Gesamtprüfung: bestehende Gruppenphasen + die neuen (ans Ende, jung → alt).
        const planned: GroupPhase[] = ordered.map(c => ({
            id: `plan:${c.groupId}`,
            name: c.name,
            groupId: parentId,
            members: c.suIds,
        }));
        const conflict = findGroupPhaseConflict({ ...world, groupPhases: [...phases, ...planned] });
        if (conflict) plan.conflict = conflict.message;
        return plan;
    };

/**
 * Untergruppen in Gruppenphasen der Obergruppe UMWANDELN: je Untergruppe eine
 * Gruppenphase mit Name, Farbe und Beschreibung der Untergruppe; ihre SUs
 * werden direkte Mitglieder der Obergruppe und Mitglieder der neuen
 * Gruppenphase; die Untergruppe wird gelöscht. Nur, wenn der Plan ohne
 * Widerspruch ist (sonst keine Änderung).
 */
export const convertSubgroupsToPhases =
    (parentId: ID, subgroupIds: ID[]) =>
    (dispatch: AppDispatch, getState: () => RootState): SubgroupConversionPlan => {
        const plan = dispatch(planSubgroupsToPhases(parentId, subgroupIds));
        if (plan.conflict || plan.ordered.length === 0) return plan;
        const state = getState();
        for (const item of plan.ordered) {
            const g = state.group.byId[item.groupId];
            if (!g) continue;
            // Anzeigename der Untergruppe wird Anzeigename der Phase; der volle Name
            // geht getrennt mit (2026-11-08: Phasen hießen alle gleich, z. B. „Schnitt3_Obj." —
            // der volle Name war auf 12 Zeichen gekürzt worden).
            const created = dispatch(addGroupPhase({ groupId: parentId, name: g.name, fullName: g.fullName, color: g.color }));
            if (g.description) dispatch(updateGroupPhase({ id: created.payload.id, changes: { description: g.description } }));
            // Erst Mitglied der Obergruppe (Single-Group löst sie aus der
            // Untergruppe), dann in die Gruppenphase, dann die leere Untergruppe weg.
            dispatch(addMembers({ groupId: parentId, suIds: item.suIds }));
            dispatch(addGroupPhaseMembers({ phaseId: created.payload.id, suIds: item.suIds }));
            dispatch(removeGroup(item.groupId));
        }
        return plan;
    };

/** Vorschau der Rückumwandlung je Gruppenphase (Dialog im Gruppen-Editor). */
export interface PhaseRevertItem {
    phaseId: ID;
    name: string;
    color: string;
    /** Mitglieder, die direkte Mitglieder der Gruppe sind → wandern in die neue Untergruppe. */
    direct: number;
    /** Untergruppen der Gruppe, die ganz aus Mitgliedern dieser Phase bestehen → werden unter die neue Untergruppe gehängt. */
    wholeSubgroups: string[];
    /** Mitglieder in Untergruppen, die nur teilweise zur Phase gehören → bleiben, wo sie sind. */
    kept: number;
    /** Zeitgleichsetzungen mit Gruppenphasen anderer Gruppen — entfallen. */
    pairs: number;
}

/**
 * Plan der RÜCKUMWANDLUNG Gruppenphasen → Untergruppen („Objekte"; 2026-11-10:
 * Gruppenphasen lassen sich wieder in Objekte
 * zurückverwandeln). Je Gruppenphase der Gruppe: direkte Mitglieder der Gruppe gehen
 * in die neue Untergruppe; Untergruppen, deren SUs ALLE zur Phase gehören,
 * werden unter die neue Untergruppe gehängt (so kommt eine vorher über
 * „Untergruppe zuordnen" eingehängte Untergruppe zurück); SUs in nur teilweise
 * passenden Untergruppen bleiben dort. Zeitgleichsetzungen der Phase entfallen
 * (Gruppen kennen keine). Keine Chronologie-Prüfung nötig: die Phasenfolge
 * war eine Zusatzbedingung, die wegfällt.
 */
export const planPhasesToSubgroups =
    (parentId: ID, phaseIds: ID[]) =>
    (_dispatch: AppDispatch, getState: () => RootState): PhaseRevertItem[] => {
        const state = getState();
        const parent = state.group.byId[parentId];
        if (!parent) return [];
        const directMembers = new Set(parent.members);
        const subgroups = (parent.subgroupIds ?? [])
            .map(id => state.group.byId[id])
            .filter((g): g is NonNullable<typeof g> => Boolean(g))
            .map(g => ({ id: g.id, name: g.name, sus: transitiveGroupSus(state, g.id) }));
        const out: PhaseRevertItem[] = [];
        for (const pid of phaseIds) {
            const p = state.group.phasesById[pid];
            if (!p || p.groupId !== parentId) continue;
            const members = new Set(p.members);
            const whole = subgroups.filter(sg => sg.sus.size > 0 && [...sg.sus].every(id => members.has(id)));
            const covered = new Set<ID>();
            for (const sg of whole) for (const id of sg.sus) covered.add(id);
            const direct = p.members.filter(id => directMembers.has(id)).length;
            const kept = p.members.filter(id => !directMembers.has(id) && !covered.has(id)).length;
            const pairs = state.group.phaseContemporary.filter(x => x.a === pid || x.b === pid).length;
            out.push({ phaseId: pid, name: p.name, color: p.color ?? parent.color, direct, wholeSubgroups: whole.map(sg => sg.name), kept, pairs });
        }
        return out;
    };

/** Rückumwandlung ausführen (s. `planPhasesToSubgroups`); Auswahl im Editor bleibt auf der Gruppe. */
export const convertPhasesToSubgroups =
    (parentId: ID, phaseIds: ID[]) =>
    (dispatch: AppDispatch, getState: () => RootState): PhaseRevertItem[] => {
        const plan = dispatch(planPhasesToSubgroups(parentId, phaseIds));
        for (const item of plan) {
            const state = getState();
            const parent = state.group.byId[parentId];
            const p = state.group.phasesById[item.phaseId];
            if (!parent || !p) continue;
            const members = new Set(p.members);
            const created = dispatch(addGroup({
                name: p.name, fullName: p.fullName, description: p.description,
                color: p.color ?? parent.color, visible: p.visible, category: 'group',
            }));
            const childId = created.payload.id;
            dispatch(addSubgroup({ parentId, childId }));
            // Ganz passende Untergruppen zuerst umhängen (Single-Parent: aus der Gruppe heraus),
            // dann die direkten Mitglieder (Single-Group: aus der Gruppe heraus).
            for (const sgId of parent.subgroupIds ?? []) {
                if (sgId === childId) continue;
                const sus = transitiveGroupSus(state, sgId);
                if (sus.size > 0 && [...sus].every(id => members.has(id))) dispatch(addSubgroup({ parentId: childId, childId: sgId }));
            }
            const direct = p.members.filter(id => parent.members.includes(id));
            if (direct.length > 0) dispatch(addMembers({ groupId: childId, suIds: direct }));
            dispatch(removeGroupPhase(item.phaseId));
        }
        if (plan.length > 0) dispatch(selectGroup(parentId));
        return plan;
    };

export type GroupPhaseContemporaryResult =
    | { valid: true }
    | { valid: false; reason: 'self' | 'same-group' | 'duplicate' | 'conflict'; message: string };

/**
 * Zwei Gruppenphasen zeitgleich setzen. Abgelehnt: dieselbe Gruppenphase,
 * zwei Phasen derselben Gruppe (sie liegen untereinander), ein schon
 * bestehendes Paar, und jedes Paar, das zusammen mit den bestehenden Paaren,
 * den Phasenfolgen und der Stratigrafie einen Widerspruch ergibt
 * (z. B. A1 = B2 und A2 = B1).
 */
export const safeAddGroupPhaseContemporary =
    (a: ID, b: ID) =>
    (dispatch: AppDispatch, getState: () => RootState): GroupPhaseContemporaryResult => {
        const state = getState();
        const pa = state.group.phasesById[a], pb = state.group.phasesById[b];
        if (!pa || !pb || a === b) {
            return { valid: false, reason: 'self', message: i18n.t('state:groupPhase.selfContemporary') };
        }
        if (pa.groupId === pb.groupId) {
            return { valid: false, reason: 'same-group', message: i18n.t('state:groupPhase.sameGroupContemporary') };
        }
        if (state.group.phaseContemporary.some(p => (p.a === a && p.b === b) || (p.a === b && p.b === a))) {
            return { valid: false, reason: 'duplicate', message: i18n.t('state:groupPhase.alreadyContemporary') };
        }
        const conflict = groupPhaseConflictOf(state, { addGroupPhaseContemporary: [{ a, b }] });
        if (conflict) return { valid: false, reason: 'conflict', message: conflict.message };
        dispatch(addGroupPhaseContemporaryPair({ a, b }));
        return { valid: true };
    };
