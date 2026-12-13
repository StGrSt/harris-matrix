/**
 * Lücken-Kaskade für Rahmen-Gruppen (Group.display 'FRAME'):
 *
 * SUs, die auf einem gerichteten Pfad ZWISCHEN zwei Gruppen-Mitgliedern
 * liegen (also einen Vorfahren UND einen Nachfahren in der Gruppe haben),
 * landen im Layout zwangsläufig innerhalb des Gruppen-Rahmens — als
 * Fremd-Knoten wären sie dort irreführend, und der Container wäre wegen
 * des Mitglied→Außen→Mitglied-Pfads nicht einmal zyklenfrei layoutbar
 * (Zyklus-Wächter in buildHarrisLayout). Solche SUs werden deshalb der
 * Gruppe MIT zugeordnet — aber nur, wenn sie GRUPPENFREI sind: aus anderen
 * Gruppen wird nichts gestohlen.
 */
import type { ID } from '../types/domain';
import { RULES_NONE } from './rulesEngine';
import { nativeFindEnclosedGroupCandidates } from './rulesClasses';

/**
 * Alle Knoten mit Mitglieds-Vorfahr UND Mitglieds-Nachfahr, die nicht
 * selbst Mitglied und nicht blockiert sind. Pfade dürfen durch Mitglieder
 * und blockierte Knoten hindurchlaufen — blockierte werden nur nicht
 * ZUGEORDNET.
 */
export function findEnclosedGroupCandidates(
    memberIds: Iterable<ID>,
    edges: { from: ID; to: ID }[],
    blockedIds: ReadonlySet<ID>,
): ID[] {
    const native = nativeFindEnclosedGroupCandidates(memberIds, edges, blockedIds);
    return native !== RULES_NONE ? native : findEnclosedGroupCandidatesTs(memberIds, edges, blockedIds);
}

/** TypeScript-Fassung von `findEnclosedGroupCandidates`. */
export function findEnclosedGroupCandidatesTs(
    memberIds: Iterable<ID>,
    edges: { from: ID; to: ID }[],
    blockedIds: ReadonlySet<ID>,
): ID[] {
    const members = new Set(memberIds);
    if (members.size < 2) return [];
    const fwd = new Map<ID, ID[]>();
    const bwd = new Map<ID, ID[]>();
    for (const e of edges) {
        let f = fwd.get(e.from);
        if (!f) fwd.set(e.from, f = []);
        f.push(e.to);
        let b = bwd.get(e.to);
        if (!b) bwd.set(e.to, b = []);
        b.push(e.from);
    }
    const reach = (adj: Map<ID, ID[]>): Set<ID> => {
        const seen = new Set<ID>(members);
        const stack = [...members];
        while (stack.length > 0) {
            for (const n of adj.get(stack.pop()!) ?? []) {
                if (!seen.has(n)) {
                    seen.add(n);
                    stack.push(n);
                }
            }
        }
        return seen;
    };
    const below = reach(fwd);
    const above = reach(bwd);
    const out: ID[] = [];
    for (const n of below) {
        if (above.has(n) && !members.has(n) && !blockedIds.has(n)) out.push(n);
    }
    return out;
}
