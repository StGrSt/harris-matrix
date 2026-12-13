/**
 * Export-Bereich (2026-09-05): AUSWAHL → Teil-Snapshot.
 *
 * Jeder Export ist Auswahl × Inhalt × Format. Dieses Modul kennt nur die
 * erste Achse: aus einer Auswahl-Beschreibung wird eine SU-Menge, daraus
 * ein vollständiger `ProjectSnapshot` (Kanten nur innerhalb, Gruppen und
 * Perioden auf die Menge beschnitten, Chronologie-Reihenfolge und
 * Phasen-Eltern erhalten, Gleichsetzungen/Zeitgleichheiten innerhalb) —
 * und der läuft durch `validateProjectSnapshot`. Damit ist jeder Export
 * garantiert wieder importierbar, auch über den projekt-internen Import.
 *
 * Reine Funktionen, kein DOM, kein Store — auch für Node-Skripte nutzbar.
 */

import { nanoid } from '@reduxjs/toolkit';

import type { Group, ID, Period, ProjectSnapshot } from '../../state/types/domain';
import { findEnclosedGroupCandidates } from '../../state/utils/groupCascade';
import { validateProjectSnapshot, type ImportFinding } from '../../state/utils/importValidation';
import { i18n } from '../../i18n';

export type ExportSelection =
    /** Das ganze Projekt. */
    | { kind: 'all' }
    /**
     * Hülle aller gerichteten Pfade ZWISCHEN den gewählten SUs — dieselbe
     * Zwischen-Knoten-Regel wie bei Gruppen und Perioden (groupCascade).
     */
    | { kind: 'between'; suIds: ID[] }
    /** Ungerichtete Nachbarschaft bis Stufe `depth` (wie der Minigraph). */
    | { kind: 'neighborhood'; suIds: ID[]; depth: number }
    /** Eine oder mehrere Gruppen samt Untergruppen. */
    | { kind: 'groups'; groupIds: ID[] }
    /** Eine oder mehrere Perioden/Phasen samt Phasen und eingeschlossenen Unzugewiesenen. */
    | { kind: 'periods'; periodIds: ID[] };

export const SELECTION_KIND_LABEL: Record<ExportSelection['kind'], string> = {
    get all() { return i18n.t('export:kind.all'); },
    get between() { return i18n.t('export:kind.between'); },
    get neighborhood() { return i18n.t('export:kind.neighborhood'); },
    get groups() { return i18n.t('export:kind.groups'); },
    get periods() { return i18n.t('export:kind.periods'); },
};

/** Herkunfts-Vermerk, der in die Export-Datei wandert (Wrapper, nicht Snapshot). */
export interface ExportSelectionMeta {
    kind: ExportSelection['kind'];
    /** Klartext, z. B. „Zwischen SUs 101, 205". */
    label: string;
    sourceProjectId: ID;
    sourceProjectName: string;
    /** Ausgangs-Ids der Auswahl (SU-, Gruppen- oder Perioden-Ids). */
    seeds: ID[];
}

// ── Hilfen über Bäume ────────────────────────────────────────────────────

/** Alle SUs einer Gruppe inkl. (transitiver) Untergruppen. */
function transitiveGroupMembers(byId: Map<ID, Group>, groupId: ID, out = new Set<ID>(), seen = new Set<ID>()): Set<ID> {
    if (seen.has(groupId)) return out;
    seen.add(groupId);
    const g = byId.get(groupId);
    if (!g) return out;
    for (const m of g.members) out.add(m);
    for (const sub of g.subgroupIds ?? []) transitiveGroupMembers(byId, sub, out, seen);
    return out;
}

/** Alle SUs einer Periode inkl. ihrer Phasen (beliebig tief). */
function transitivePeriodMembers(byId: Map<ID, Period>, periodId: ID, out = new Set<ID>(), seen = new Set<ID>()): Set<ID> {
    if (seen.has(periodId)) return out;
    seen.add(periodId);
    const p = byId.get(periodId);
    if (!p) return out;
    for (const m of p.members) out.add(m);
    for (const sub of p.subPeriodIds ?? []) transitivePeriodMembers(byId, sub, out, seen);
    return out;
}

/** Periode und alle Nachfahren (Ids). */
function periodSubtree(byId: Map<ID, Period>, periodId: ID, out = new Set<ID>()): Set<ID> {
    if (out.has(periodId)) return out;
    out.add(periodId);
    for (const sub of byId.get(periodId)?.subPeriodIds ?? []) periodSubtree(byId, sub, out);
    return out;
}

/**
 * Gleichgesetzte und zeitgleiche Partner gehören dazu: dieselbe Einheit
 * bzw. dieselbe Zeitstellung — ohne sie wäre der Ausschnitt unvollständig.
 * Fixpunkt über Ketten (a=b, b=c).
 */
function addPartners(ids: Set<ID>, snapshot: ProjectSnapshot): void {
    const pairs = [...(snapshot.sameAs ?? []), ...(snapshot.contemporary ?? [])];
    let changed = true;
    while (changed) {
        changed = false;
        for (const p of pairs) {
            if (ids.has(p.a) && !ids.has(p.b)) { ids.add(p.b); changed = true; }
            if (ids.has(p.b) && !ids.has(p.a)) { ids.add(p.a); changed = true; }
        }
    }
}

// ── Auswahl → SU-Menge ───────────────────────────────────────────────────

export function resolveSelectionIds(snapshot: ProjectSnapshot, sel: ExportSelection): Set<ID> {
    const known = new Set(snapshot.sus.map(s => s.id));
    const ids = new Set<ID>();
    switch (sel.kind) {
        case 'all':
            return known;
        case 'between': {
            for (const id of sel.suIds) if (known.has(id)) ids.add(id);
            for (const id of findEnclosedGroupCandidates(ids, snapshot.edges, new Set())) ids.add(id);
            break;
        }
        case 'neighborhood': {
            const adj = new Map<ID, ID[]>();
            const link = (a: ID, b: ID) => {
                const l = adj.get(a);
                if (l) l.push(b); else adj.set(a, [b]);
            };
            for (const e of snapshot.edges) { link(e.from, e.to); link(e.to, e.from); }
            let frontier: ID[] = [];
            for (const id of sel.suIds) if (known.has(id)) { ids.add(id); frontier.push(id); }
            for (let level = 0; level < sel.depth && frontier.length > 0; level++) {
                const next: ID[] = [];
                for (const id of frontier) {
                    for (const other of adj.get(id) ?? []) {
                        if (ids.has(other)) continue;
                        ids.add(other);
                        next.push(other);
                    }
                }
                frontier = next;
            }
            break;
        }
        case 'groups': {
            const byId = new Map(snapshot.groups.map(g => [g.id, g]));
            for (const gid of sel.groupIds) for (const id of transitiveGroupMembers(byId, gid)) if (known.has(id)) ids.add(id);
            break;
        }
        case 'periods': {
            const byId = new Map(snapshot.periods.map(p => [p.id, p]));
            const subtree = new Set<ID>();
            for (const pid of sel.periodIds) periodSubtree(byId, pid, subtree);
            for (const pid of sel.periodIds) for (const id of transitivePeriodMembers(byId, pid)) if (known.has(id)) ids.add(id);
            // Eingeschlossene Unzugewiesene (Import-Regel):
            // liegt eine unzugewiesene SU auf einem Pfad zwischen zwei
            // Mitgliedern, gehört sie chronologisch dazu. SUs anderer Perioden
            // bleiben draußen.
            const blocked = new Set<ID>();
            for (const p of snapshot.periods) {
                if (subtree.has(p.id)) continue;
                for (const m of p.members) blocked.add(m);
            }
            for (const id of findEnclosedGroupCandidates(ids, snapshot.edges, blocked)) ids.add(id);
            break;
        }
    }
    addPartners(ids, snapshot);
    for (const id of ids) if (!known.has(id)) ids.delete(id);
    return ids;
}

// ── SU-Menge → Teil-Snapshot ─────────────────────────────────────────────

export function buildSubSnapshot(snapshot: ProjectSnapshot, ids: ReadonlySet<ID>, name: string): ProjectSnapshot {
    const sus = snapshot.sus.filter(s => ids.has(s.id));
    const edges = snapshot.edges.filter(e => ids.has(e.from) && ids.has(e.to));

    // Gruppen: behalten, wenn (transitiv) ein Mitglied im Ausschnitt liegt;
    // Untergruppen-Verweise nur auf behaltene Gruppen.
    const groupById = new Map(snapshot.groups.map(g => [g.id, g]));
    const keptGroups = new Set<ID>();
    for (const g of snapshot.groups) {
        for (const m of transitiveGroupMembers(groupById, g.id)) {
            if (ids.has(m)) { keptGroups.add(g.id); break; }
        }
    }
    const groups: Group[] = snapshot.groups
        .filter(g => keptGroups.has(g.id))
        .map(g => {
            const subgroupIds = (g.subgroupIds ?? []).filter(id => keptGroups.has(id));
            const out: Group = { ...g, members: g.members.filter(id => ids.has(id)) };
            if (subgroupIds.length > 0) out.subgroupIds = subgroupIds; else delete out.subgroupIds;
            return out;
        });

    // Perioden: Reihenfolge = Chronologie, also filtern statt neu ordnen;
    // eine Mutter ohne eigene Mitglieder bleibt, wenn eine Phase Mitglieder
    // hat (transitive Mitgliedschaft).
    const periodById = new Map(snapshot.periods.map(p => [p.id, p]));
    const keptPeriods = new Set<ID>();
    for (const p of snapshot.periods) {
        for (const m of transitivePeriodMembers(periodById, p.id)) {
            if (ids.has(m)) { keptPeriods.add(p.id); break; }
        }
    }
    const periods: Period[] = snapshot.periods
        .filter(p => keptPeriods.has(p.id))
        .map(p => {
            const subPeriodIds = (p.subPeriodIds ?? []).filter(id => keptPeriods.has(id));
            const out: Period = { ...p, members: p.members.filter(id => ids.has(id)) };
            if (subPeriodIds.length > 0) out.subPeriodIds = subPeriodIds; else delete out.subPeriodIds;
            return out;
        });

    // Perioden-Schranken einer SU zeigen auf Perioden; fehlt die Periode im
    // Ausschnitt, würde der Import `period-bound-ref` melden → weglassen.
    const susOut = sus.map(s => {
        if ((s.youngerOrEqualPeriodId && !keptPeriods.has(s.youngerOrEqualPeriodId))
            || (s.olderOrEqualPeriodId && !keptPeriods.has(s.olderOrEqualPeriodId))) {
            const c = { ...s };
            if (c.youngerOrEqualPeriodId && !keptPeriods.has(c.youngerOrEqualPeriodId)) {
                delete c.youngerOrEqualPeriodId;
                delete c.youngerBoundStrict;
            }
            if (c.olderOrEqualPeriodId && !keptPeriods.has(c.olderOrEqualPeriodId)) {
                delete c.olderOrEqualPeriodId;
                delete c.olderBoundStrict;
            }
            return c;
        }
        return s;
    });

    return {
        id: nanoid(),
        name,
        sus: susOut,
        edges,
        groups,
        periods,
        sameAs: (snapshot.sameAs ?? []).filter(p => ids.has(p.a) && ids.has(p.b)),
        contemporary: (snapshot.contemporary ?? []).filter(p => ids.has(p.a) && ids.has(p.b)),
        ...subGroupPhases(snapshot, ids, keptGroups),
        ...subAttributes(snapshot, ids),
    };
}

/** Freie Attribute (2026-10-31): alle Definitionen, Werte nur der SUs im Ausschnitt. */
function subAttributes(snapshot: ProjectSnapshot, ids: ReadonlySet<ID>): Pick<ProjectSnapshot, 'attributes' | 'suAttributes'> {
    if (!snapshot.attributes || snapshot.attributes.length === 0) return {};
    const values = Object.fromEntries(Object.entries(snapshot.suAttributes ?? {}).filter(([suId]) => ids.has(suId)));
    return {
        attributes: snapshot.attributes,
        ...(Object.keys(values).length > 0 ? { suAttributes: values } : {}),
    };
}

/**
 * Gruppenphasen im Ausschnitt: die der behaltenen Gruppen, Mitglieder auf die
 * Auswahl beschnitten; Gruppenphasen ohne Mitglied im Ausschnitt entfallen
 * (samt ihren Zeitgleich-Paaren) — die Folge der übrigen bleibt.
 */
function subGroupPhases(
    snapshot: ProjectSnapshot,
    ids: ReadonlySet<ID>,
    keptGroups: ReadonlySet<ID>,
): Pick<ProjectSnapshot, 'groupPhases' | 'groupPhaseContemporary'> {
    const phases = (snapshot.groupPhases ?? [])
        .filter(p => keptGroups.has(p.groupId))
        .map(p => ({ ...p, members: p.members.filter(id => ids.has(id)) }))
        .filter(p => p.members.length > 0);
    if (phases.length === 0) return {};
    const kept = new Set(phases.map(p => p.id));
    const pairs = (snapshot.groupPhaseContemporary ?? []).filter(p => kept.has(p.a) && kept.has(p.b));
    return pairs.length > 0 ? { groupPhases: phases, groupPhaseContemporary: pairs } : { groupPhases: phases };
}

// ── Gesamt: Auswahl → validierter Teil-Snapshot ──────────────────────────

export interface PreparedExport {
    /** Validierter (bereinigter) Teil-Snapshot; null, wenn nichts übrig bleibt. */
    snapshot: ProjectSnapshot | null;
    findings: ImportFinding[];
    ids: Set<ID>;
    meta: ExportSelectionMeta;
}

/** Klartext der Auswahl für Dateiname und Herkunfts-Vermerk. */
export function describeSelection(snapshot: ProjectSnapshot, sel: ExportSelection): string {
    const suName = (id: ID) => snapshot.sus.find(s => s.id === id)?.name ?? id;
    const list = (names: string[]) => (names.length > 4 ? `${names.slice(0, 4).join(', ')} +${names.length - 4}` : names.join(', '));
    switch (sel.kind) {
        case 'all': return i18n.t('export:kind.all');
        case 'between': return i18n.t('export:describe.between', { list: list(sel.suIds.map(suName)) });
        case 'neighborhood': return i18n.t('export:describe.neighborhood', { depth: sel.depth, list: list(sel.suIds.map(suName)) });
        case 'groups': return i18n.t('export:describe.groups', { list: list(sel.groupIds.map(id => snapshot.groups.find(g => g.id === id)?.name ?? id)) });
        case 'periods': return i18n.t('export:describe.periods', { list: list(sel.periodIds.map(id => snapshot.periods.find(p => p.id === id)?.name ?? id)) });
    }
}

function seedsOf(sel: ExportSelection): ID[] {
    switch (sel.kind) {
        case 'all': return [];
        case 'between':
        case 'neighborhood': return sel.suIds;
        case 'groups': return sel.groupIds;
        case 'periods': return sel.periodIds;
    }
}

export function prepareExport(snapshot: ProjectSnapshot, sel: ExportSelection): PreparedExport {
    const label = describeSelection(snapshot, sel);
    const meta: ExportSelectionMeta = {
        kind: sel.kind,
        label,
        sourceProjectId: snapshot.id,
        sourceProjectName: snapshot.name,
        seeds: seedsOf(sel),
    };
    const ids = resolveSelectionIds(snapshot, sel);
    if (ids.size === 0) return { snapshot: null, findings: [], ids, meta };
    const name = sel.kind === 'all' ? snapshot.name : `${snapshot.name} – ${label}`;
    const sub = buildSubSnapshot(snapshot, ids, name);
    const { cleaned, findings } = validateProjectSnapshot(sub);
    return { snapshot: cleaned, findings, ids, meta };
}
