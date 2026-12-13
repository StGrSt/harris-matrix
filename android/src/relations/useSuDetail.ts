/**
 * Abgeleitete Daten für das SU-Detail — dieselbe Lesart wie das SU-Panel der
 * Web-App: eine Gleichsetzungs-Klasse ist EINE Einheit. Relationen,
 * Zeitgleiche, Datierung und Gruppen aller Klassen-Mitglieder erscheinen wie
 * eigene; Nachbarn werden als Einheit beschriftet („2 = 38").
 *
 * Projektweite Rechnungen (Klassen, Redundanz, Kanten je SU) kommen aus dem
 * geteilten `selectSuIndex`; hier bleibt nur die Nachbarschaft der einen SU.
 */
import { useMemo } from 'react';

import { useAppSelector } from '@hma/state/hooks/redux';
import { selectContemporaryPairs } from '@hma/state/slices/contemporarySlice';
import { selectAllGroups } from '@hma/state/slices/groupSlice';
import { selectAllPeriods, selectPeriodChronology } from '@hma/state/slices/periodSlice';
import type { Group, ID, Period, SU } from '@hma/state/types/domain';
import { contemporaryClassOf } from '@hma/state/utils/contemporary';
import { ancestryOf } from '@hma/state/utils/periodTree';
import { sameAsClassLabel } from '@hma/state/utils/sameAs';
import { bySuName, selectPeriodById, selectSuIndex } from './suIndex';

export interface RelationItem {
    edgeId: ID;
    /** Alle Kanten zwischen den beiden Einheiten (Gleichsetzungs-Klassen) — eine Zeile je Einheit (2026-11-14). */
    links: { edgeId: ID; otherId: ID }[];
    /** Die SU am anderen Ende (tragende SU der Relation, nicht ihr Repräsentant). */
    otherId: ID;
    /** Einheit am anderen Ende („2 = 38" bei Gleichsetzung). */
    label: string;
    /** Nur wenn ALLE Kanten der Zeile redundant sind. */
    redundant: boolean;
}

export interface SuDetailData {
    su: SU;
    byId: Map<ID, SU>;
    /** Alle Mitglieder der Gleichsetzungs-Klasse inkl. der SU selbst. */
    unitIds: ID[];
    unitLabel: string;
    younger: RelationItem[];
    older: RelationItem[];
    sameAsMembers: SU[];
    contemporaryMembers: SU[];
    period: Period | undefined;
    periodPath: string;
    periodPathOf: (periodId: ID) => string;
    groups: Group[];
}

const byLabel = (a: RelationItem, b: RelationItem) => a.label.localeCompare(b.label, undefined, { numeric: true });

export function useSuDetail(suId: ID | null): SuDetailData | null {
    const index = useAppSelector(selectSuIndex);
    const contemporaryPairs = useAppSelector(selectContemporaryPairs);
    const periods = useAppSelector(selectAllPeriods);
    const periodById = useAppSelector(selectPeriodById);
    const chrono = useAppSelector(selectPeriodChronology);
    const groups = useAppSelector(selectAllGroups);

    return useMemo(() => {
        if (!suId) return null;
        const { byId, rep, members, redundant, edgesByNode } = index;
        const su = byId.get(suId);
        if (!su) return null;
        const unitOf = (id: ID): ID[] => members.get(rep.get(id) ?? id) ?? [id];
        const labelOf = (id: ID): string => sameAsClassLabel(unitOf(id), byId);
        const unitIds = unitOf(suId);
        const unitSet = new Set(unitIds);

        // Je Einheit am anderen Ende EINE Zeile: Kanten von/zu mehreren
        // Mitgliedern derselben Gleichsetzungs-Klasse standen sonst mehrfach da.
        const youngerBy = new Map<ID, RelationItem>();
        const olderBy = new Map<ID, RelationItem>();
        const add = (into: Map<ID, RelationItem>, edgeId: ID, other: ID) => {
            const key = rep.get(other) ?? other;
            const isRed = redundant.has(edgeId);
            const cur = into.get(key);
            if (!cur) {
                into.set(key, { edgeId, links: [{ edgeId, otherId: other }], otherId: other, label: labelOf(other), redundant: isRed });
                return;
            }
            cur.links.push({ edgeId, otherId: other });
            if (cur.redundant && !isRed) { cur.redundant = false; cur.edgeId = edgeId; cur.otherId = other; }
        };
        const seen = new Set<ID>();
        for (const id of unitIds) {
            for (const e of edgesByNode.get(id) ?? []) {
                if (seen.has(e.id)) continue;
                seen.add(e.id);
                if (unitSet.has(e.to) && !unitSet.has(e.from)) add(youngerBy, e.id, e.from);
                else if (unitSet.has(e.from) && !unitSet.has(e.to)) add(olderBy, e.id, e.to);
            }
        }
        const younger = [...youngerBy.values()].sort(byLabel);
        const older = [...olderBy.values()].sort(byLabel);

        const contemporaryIds = new Set<ID>();
        for (const id of unitIds) for (const c of contemporaryClassOf(contemporaryPairs, id)) if (!unitSet.has(c)) contemporaryIds.add(c);

        const period = periods.find(p => p.members.some(m => unitSet.has(m)));
        const nameOf = (pid: ID) => periodById.get(pid)?.name ?? pid;
        const periodPathOf = (pid: ID) => ancestryOf(chrono, pid).map(nameOf).join(' › ');

        const pick = (ids: Iterable<ID>) => [...ids].map(id => byId.get(id)).filter((s): s is SU => !!s).sort(bySuName);

        return {
            su,
            byId,
            unitIds,
            unitLabel: labelOf(suId),
            younger,
            older,
            sameAsMembers: pick(unitIds.filter(id => id !== suId)),
            contemporaryMembers: pick(contemporaryIds),
            period,
            periodPath: period ? periodPathOf(period.id) : '',
            periodPathOf,
            groups: groups.filter(g => g.members.some(m => unitSet.has(m))),
        };
    }, [suId, index, contemporaryPairs, periods, periodById, chrono, groups]);
}
