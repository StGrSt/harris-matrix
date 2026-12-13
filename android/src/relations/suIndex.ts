/**
 * Projektweiter SU-Index, EINMAL je Zustand berechnet und von allen SU-Details,
 * dem Pager und den Auswahl-Rastern geteilt (2026-11-02, Anlass: träge
 * Bedienung). Vorher rechnete jedes SU-Detail Gleichsetzungs-Klassen und die
 * transitive Redundanz des ganzen Graphen für sich neu — mit drei gleichzeitig
 * gemounteten Seiten im Pager dreimal je Wisch.
 */
import { createSelector } from '@reduxjs/toolkit';

import { selectEdges } from '@hma/state/slices/graphSlice';
import { selectAllPeriods } from '@hma/state/slices/periodSlice';
import { selectSameAsPairs } from '@hma/state/slices/sameAsSlice';
import { selectAllSus } from '@hma/state/slices/suSlice';
import type { Edge, ID, Period, SU } from '@hma/state/types/domain';
import { computeRedundantEdgeIdsAcrossSameAs } from '@hma/state/utils/graphValidation';
import { buildSameAsRep, sameAsClassMembers } from '@hma/state/utils/sameAs';

/**
 * Numerisch-bewusster Namensvergleich („2" vor „10"). Ein Collator statt
 * `localeCompare(…, { numeric })`: letzteres baut je Vergleich einen Collator
 * auf — gemessen 30× langsamer (2000 Namen: 19 ms statt 0,6 ms in Node).
 */
const collator = typeof Intl !== 'undefined' && typeof Intl.Collator === 'function' ? new Intl.Collator(undefined, { numeric: true }) : null;
export const bySuName = (a: { name: string }, b: { name: string }) =>
    collator ? collator.compare(a.name, b.name) : a.name.localeCompare(b.name, undefined, { numeric: true });

/** Alle SUs nach Name sortiert — neu nur, wenn sich SUs ändern (nicht bei Kanten/Gleichsetzungen). */
export const selectSortedSus = createSelector([selectAllSus], sus => [...sus].sort(bySuName));

export interface SuIndex {
    byId: Map<ID, SU>;
    /** Alle SUs nach Name sortiert — Reihenfolge der Raster und des Pagers. */
    sorted: SU[];
    /** Gleichsetzung: SU → Repräsentant, Repräsentant → Mitglieder. */
    rep: Map<ID, ID>;
    members: Map<ID, ID[]>;
    /** Transitiv redundante Kanten (über Gleichsetzungs-Klassen). */
    redundant: Set<ID>;
    /** Kanten je Endpunkt (from UND to), für die Nachbarschaft einer SU ohne Lauf über alle Kanten. */
    edgesByNode: Map<ID, Edge[]>;
}

export const selectSuIndex = createSelector([selectAllSus, selectSortedSus, selectEdges, selectSameAsPairs], (sus, sorted, edges, pairs): SuIndex => {
    const byId = new Map(sus.map(s => [s.id, s] as const));
    const rep = buildSameAsRep(pairs, sus.map(s => s.id));
    const members = sameAsClassMembers(rep);
    const redundant = computeRedundantEdgeIdsAcrossSameAs(edges, rep);
    const edgesByNode = new Map<ID, Edge[]>();
    const push = (id: ID, e: Edge) => {
        const list = edgesByNode.get(id);
        if (list) list.push(e);
        else edgesByNode.set(id, [e]);
    };
    for (const e of edges) {
        push(e.from, e);
        if (e.to !== e.from) push(e.to, e);
    }
    return { byId, sorted, rep, members, redundant, edgesByNode };
});

export const selectPeriodById = createSelector([selectAllPeriods], (periods): Map<ID, Period> => new Map(periods.map(p => [p.id, p] as const)));
