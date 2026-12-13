import type { ID, SameAsPair } from '../types/domain';
import { buildSameAsRep, sameAsClassMembers } from './sameAs';

/**
 * Gleichsetzungs-Klasse(n) zu SUs auflösen: alle Mitglieder aller Klassen der
 * übergebenen SUs, in SU-Reihenfolge, ohne Doppelte; SUs ohne Klasse bleiben
 * allein. GRUNDSATZ (2026-10-31: gleichgesetzte SEs haben alles
 * gleich): jede einwertige Zuweisung (Typ/Subtyp, Attribut-Werte)
 * läuft über diese Menge, nie nur über die angeklickte SU.
 */
export function expandSameAsClasses(suIds: ID[], pairs: SameAsPair[], suOrder: ID[]): ID[] {
    if (pairs.length === 0) return [...new Set(suIds)];
    const rep = buildSameAsRep(pairs, suOrder);
    const members = sameAsClassMembers(rep);
    const out = new Set<ID>();
    for (const id of suIds) {
        const r = rep.get(id);
        const cls = r !== undefined ? members.get(r) : undefined;
        if (cls) for (const m of cls) out.add(m);
        else out.add(id);
    }
    const idx = new Map(suOrder.map((id, i) => [id, i]));
    return [...out].sort((a, b) => (idx.get(a) ?? 0) - (idx.get(b) ?? 0));
}

/** Dasselbe auf dem Store-Zustand. */
export function sameAsClassOf(state: { su: { allIds: ID[] }; sameAs: { pairs: SameAsPair[] } }, suIds: ID[]): ID[] {
    return expandSameAsClasses(suIds, state.sameAs.pairs, state.su.allIds);
}
