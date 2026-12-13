/**
 * TRANSITIVE SCHLIESSUNG von Gleichsetzungen und Zeitgleichheiten
 * (2026-09-15: A~B und B~C ⇒ auch A~C — Transitivität, in der
 * Datenstruktur festgehalten).
 *
 * Bisher hielten die Slices nur die eingegebenen Paare; die Klassen
 * ergaben sich erst beim Rechnen (buildSameAsRep). Seit heute ist die
 * Paarliste selbst abgeschlossen: jede Klasse steht als VOLLSTÄNDIGER Satz
 * ihrer Paare im Store (n Mitglieder → n·(n−1)/2 Paare). Erzwungen in den
 * Reducern (add, replaceAll) und einmalig per Persist-Migration v11.
 * Löschen ist klassenbewusst (`removePairsOfMember`): ein Mitglied verlässt
 * die Klasse mit ALLEN seinen Paaren — sonst bliebe es transitiv verbunden.
 */
import type { ID } from '../types/domain';
import { buildSameAsRep, sameAsClassMembers } from './sameAs';

interface Pair { id: ID; a: ID; b: ID }

const keyOf = (a: ID, b: ID) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** Paarliste transitiv schließen: fehlende Paare je Klasse ergänzen (vorhandene bleiben, Reihenfolge stabil). */
export function closePairsTransitively<T extends Pair>(pairs: T[], make: (a: ID, b: ID) => T): T[] {
    if (pairs.length < 2) return pairs;
    const have = new Set(pairs.map(p => keyOf(p.a, p.b)));
    const out = [...pairs];
    for (const members of sameAsClassMembers(buildSameAsRep(pairs)).values()) {
        for (let i = 0; i < members.length; i++) {
            for (let j = i + 1; j < members.length; j++) {
                const k = keyOf(members[i], members[j]);
                if (have.has(k)) continue;
                have.add(k);
                out.push(make(members[i], members[j]));
            }
        }
    }
    return out.length === pairs.length ? pairs : out;
}

/** Alle Paare entfernen, an denen `member` beteiligt ist — das Mitglied verlässt seine Klasse. */
export function removePairsOfMember<T extends Pair>(pairs: T[], member: ID): T[] {
    return pairs.filter(p => p.a !== member && p.b !== member);
}
