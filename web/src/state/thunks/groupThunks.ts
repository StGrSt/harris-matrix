import type { AppDispatch, RootState } from '../store';
import type { ID } from '../types/domain';
import { addMembers, addSubgroup, canAddSubgroup } from '../slices/groupSlice';
import { selectEdges } from '../slices/graphSlice';
import { findEnclosedGroupCandidates } from '../utils/groupCascade';

/**
 * Ergebnis von planGroupMembers — Grundlage für den Konflikt-Dialog
 * (2026-07-26: gehört Knoten X einer Gruppe an und wird
 * Knoten Y derselben Gruppe zugewiesen, gehören auch alle Knoten zwischen
 * X und Y dazu; bei Konflikten macht ein Dialog darauf aufmerksam).
 */
export interface GroupMemberPlan {
    /** Gruppenfreie Zwischen-SUs — die Kaskade nimmt sie automatisch mit auf. */
    cascaded: ID[];
    /**
     * Zwischen-SUs, die ANDEREN Gruppen angehören: die Kaskade darf sie
     * nicht stehlen — ohne sie bleibt der Rahmen der Ziel-Gruppe löchrig
     * (Zyklus-Wächter → Hülle/Kontur statt geschlossenem Container).
     * Übernahme nur nach User-Bestätigung (Single-Group-Constraint löst
     * sie dann aus ihrer bisherigen Gruppe).
     */
    conflicts: { suId: ID; groupId: ID }[];
    /**
     * Gegenrichtung: die NEUEN SUs liegen zwischen Mitgliedern einer
     * FREMDEN Rahmen-Gruppe — deren Rahmen kann nach der Zuweisung nicht
     * mehr geschlossen gezeichnet werden (genau der Fall „Gruppe 17 aus
     * 12/18/19 mitten in C", Snapshots 09-02-02/10-46-45).
     */
    breaks: { suId: ID; groupId: ID }[];
}

/**
 * Plant eine Mitglieder-Zuweisung OHNE zu dispatchen. `groupId` null =
 * geplante NEUE Gruppe (Seeds sind nur die suIds). Die UI zeigt bei
 * conflicts/breaks einen Bestätigungs-Dialog und ruft erst danach
 * safeAddGroupMembers (Übernahme = Konflikt-SUs einfach mit in die
 * suIds geben — addMembers setzt den Single-Group-Constraint durch).
 */
export const planGroupMembers =
    (groupId: ID | null, suIds: ID[]) =>
    (_dispatch: AppDispatch, getState: () => RootState): GroupMemberPlan => {
        const state = getState();
        const edges = selectEdges(state);
        const group = groupId ? state.group.byId[groupId] : undefined;
        const collectSeeds = (gid: ID, into: Set<ID>, seen: Set<ID>) => {
            if (seen.has(gid)) return;
            seen.add(gid);
            const g = state.group.byId[gid];
            if (!g) return;
            for (const m of g.members) into.add(m);
            for (const sub of g.subgroupIds ?? []) collectSeeds(sub, into, seen);
        };
        // SU → direkte Gruppe (außer Ziel-Gruppe)
        const ownerOf = new Map<ID, ID>();
        for (const gid of state.group.allIds) {
            if (gid === groupId) continue;
            for (const m of state.group.byId[gid].members) {
                if (!ownerOf.has(m)) ownerOf.set(m, gid);
            }
        }
        const cascaded: ID[] = [];
        const conflicts: { suId: ID; groupId: ID }[] = [];
        // Virtuelle Gruppen: keine Kaskade, keine Rückfrage (reine Anordnung).
        const isFrame = !group || ((group.display ?? 'FRAME') === 'FRAME' && !group.virtual);
        if (isFrame) {
            const seeds = new Set<ID>(suIds);
            if (groupId) collectSeeds(groupId, seeds, new Set());
            for (const id of findEnclosedGroupCandidates(seeds, edges, new Set())) {
                const owner = ownerOf.get(id);
                if (owner === undefined) cascaded.push(id);
                else conflicts.push({ suId: id, groupId: owner });
            }
        }
        // Verwandtschaft Ziel ↔ fremde Gruppe: liegt das Ziel transitiv IN
        // der fremden Gruppe (oder umgekehrt), teilen sie Mitglieder — die
        // Zuweisung bricht deren Rahmen nicht.
        const related = (gid: ID): boolean => {
            if (!groupId) return false;
            const desc = (root: ID, target: ID): boolean => {
                const stack = [root];
                const seen = new Set<ID>();
                while (stack.length) {
                    const cur = stack.pop()!;
                    if (cur === target) return true;
                    if (seen.has(cur)) continue;
                    seen.add(cur);
                    stack.push(...(state.group.byId[cur]?.subgroupIds ?? []));
                }
                return false;
            };
            return desc(gid, groupId) || desc(groupId, gid);
        };
        const breaks: { suId: ID; groupId: ID }[] = [];
        const suIdSet = new Set(suIds);
        for (const gid of state.group.allIds) {
            if (gid === groupId || related(gid)) continue;
            const g = state.group.byId[gid];
            if ((g.display ?? 'FRAME') !== 'FRAME' || g.virtual) continue;
            const gSeeds = new Set<ID>();
            collectSeeds(gid, gSeeds, new Set());
            // Auch das UMHÄNGEN eines Mitglieds kann den Rest-Rahmen brechen
            // — die Prüfung läuft auf den Seeds OHNE die neuen SUs.
            for (const su of suIdSet) gSeeds.delete(su);
            if (gSeeds.size < 2) continue;
            const enclosed = new Set(findEnclosedGroupCandidates(gSeeds, edges, new Set()));
            for (const su of suIdSet) {
                if (enclosed.has(su)) breaks.push({ suId: su, groupId: gid });
            }
        }
        return { cascaded, conflicts, breaks };
    };

/**
 * Fügt SUs einer Gruppe hinzu — bei Rahmen-Gruppen (display 'FRAME',
 * Default) MIT Lücken-Kaskade: SUs auf gerichteten Pfaden zwischen zwei
 * Mitgliedern werden mit aufgenommen, sofern sie gruppenfrei sind
 * (Begründung in groupCascade.ts). Gibt die kaskadierten SU-ids zurück,
 * damit die UI sie melden kann.
 */
export const safeAddGroupMembers =
    (groupId: ID, suIds: ID[]) =>
    (dispatch: AppDispatch, getState: () => RootState): ID[] => {
        const state = getState();
        const group = state.group.byId[groupId];
        if (!group) return [];

        let cascaded: ID[] = [];
        if ((group.display ?? 'FRAME') === 'FRAME' && !group.virtual) {
            // Seeds = neue + bestehende Mitglieder, inkl. transitiver
            // Untergruppen-Mitglieder (auch sie spannen den Rahmen auf).
            const seeds = new Set<ID>(suIds);
            const collect = (gid: ID, seen: Set<ID>) => {
                if (seen.has(gid)) return;
                seen.add(gid);
                const g = state.group.byId[gid];
                if (!g) return;
                for (const m of g.members) seeds.add(m);
                for (const sub of g.subgroupIds ?? []) collect(sub, seen);
            };
            collect(groupId, new Set());

            // Gruppenfrei = in KEINER anderen Gruppe direktes Mitglied.
            const blocked = new Set<ID>();
            for (const gid of state.group.allIds) {
                if (gid === groupId) continue;
                for (const m of state.group.byId[gid].members) blocked.add(m);
            }
            cascaded = findEnclosedGroupCandidates(seeds, selectEdges(state), blocked);
        }

        dispatch(addMembers({ groupId, suIds: [...suIds, ...cascaded] }));
        return cascaded;
    };

/**
 * VIRTUELLE GRUPPE füllen (2026-11-06): gruppenfreie SUs werden
 * direkte Mitglieder; für SUs in einer echten Gruppe wird deren OBERSTE
 * echte Gruppe als Untergruppe eingehängt — so wird die virtuelle Gruppe
 * Obergruppe aller gewählten Elemente samt Geschwistern und Eltern.
 * Hing die echte Gruppe schon unter einer anderen
 * virtuellen, wechselt sie (eine Gruppe hat höchstens eine Mutter). Keine
 * Lücken-Kaskade, keine Rückfrage. Liefert, was eingehängt wurde.
 */
export const addToVirtualGroup =
    (groupId: ID, suIds: ID[]) =>
    (dispatch: AppDispatch, getState: () => RootState): { direct: ID[]; subgroups: ID[] } => {
        const state = getState();
        const target = state.group.byId[groupId];
        if (!target) return { direct: [], subgroups: [] };
        const parentOf = new Map<ID, ID>();
        for (const gid of state.group.allIds) {
            for (const c of state.group.byId[gid].subgroupIds ?? []) if (!parentOf.has(c)) parentOf.set(c, gid);
        }
        const ownerOf = new Map<ID, ID>();
        for (const gid of state.group.allIds) {
            if (gid === groupId) continue;
            for (const m of state.group.byId[gid].members) if (!ownerOf.has(m)) ownerOf.set(m, gid);
        }
        /** Oberste ECHTE Gruppe über `gid` — virtuelle Eltern zählen nicht als Decke. */
        const realRoot = (gid: ID): ID => {
            let cur = gid;
            for (;;) {
                const p = parentOf.get(cur);
                if (!p || state.group.byId[p]?.virtual) return cur;
                cur = p;
            }
        };
        const direct: ID[] = [];
        const roots = new Set<ID>();
        for (const su of suIds) {
            const owner = ownerOf.get(su);
            if (!owner) {
                if (!target.members.includes(su)) direct.push(su);
                continue;
            }
            roots.add(realRoot(owner));
        }
        const subgroups: ID[] = [];
        for (const r of roots) {
            if (r === groupId || (target.subgroupIds ?? []).includes(r)) continue;
            const groups = getState().group.allIds.map(id => getState().group.byId[id]);
            if (!canAddSubgroup(groups, groupId, r)) continue;
            dispatch(addSubgroup({ parentId: groupId, childId: r }));
            subgroups.push(r);
        }
        if (direct.length > 0) dispatch(addMembers({ groupId, suIds: direct }));
        return { direct, subgroups };
    };
