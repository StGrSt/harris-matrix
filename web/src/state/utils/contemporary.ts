import type { ContemporaryPair, Edge, ID, Period, SameAsPair } from '../types/domain';
import { buildSameAsRep, buildSameAsRepTs, canAddSameAsPairTs, sameAsClassMembers } from './sameAs';
import { RULES_NONE } from './rulesEngine';
import { nativeCanAddContemporaryPair } from './rulesClasses';

/**
 * Zeitgleich-Kernlogik (pures Modul): Klassen aus Paaren, Eingabe-
 * Validierung, Perioden-Konsistenz.
 *
 * Semantik: zeitgleiche SUs sind VERSCHIEDENE Einheiten gleicher
 * Entstehungszeit. Anders als same-as wird NICHT zu einem Knoten
 * kollabiert — nur das Layout fasst die Klasse vorübergehend zu einem
 * Pseudo-Knoten zusammen (gleiche Ebene, adjazent) und spaltet ihn fürs
 * Rendering wieder auf.
 *
 * Invarianten (hier + in den Thunks erzwungen):
 *   - kein chronologischer Pfad innerhalb der ZEIT-Klasse (Vereinigung
 *     aller same-as- und Zeitgleich-Klassen der Mitglieder),
 *   - alle Mitglieder einer Zeitgleich-Klasse tragen dieselbe Perioden-
 *     Zuweisung (Zuweisung propagiert, siehe periodThunks).
 */

export type ContemporaryValidationResult =
    | {
          valid: true;
          /**
           * Einseitige Perioden-Zuweisung: diese SUs müssen beim Anlegen des
           * Paars in die Periode übernommen werden (Invariante „Klasse teilt
           * Periode"). Der Thunk validiert die Zuweisung (alles-oder-nichts).
           */
          propagate?: { periodId: ID; suIds: ID[] };
      }
    | {
          valid: false;
          reason: 'self' | 'duplicate' | 'same-class' | 'chronological-path' | 'period-conflict';
          /** Bei chronological-path: SU-ids des verbindenden Pfads. */
          path?: ID[];
      };

/**
 * suId → Repräsentant der Zeitgleich-Klasse (nur echte Klassen ≥ 2).
 * Mechanik identisch zu buildSameAsRep — Paare sind strukturgleich.
 */
export function buildContemporaryRep(
    pairs: ContemporaryPair[],
    suOrder?: ID[],
): Map<ID, ID> {
    return buildSameAsRep(pairs, suOrder);
}

/** Mitglieder je Repräsentant (nur Klassen ≥ 2). */
export function contemporaryClassMembers(rep: Map<ID, ID>): Map<ID, ID[]> {
    return sameAsClassMembers(rep);
}

/** Zeitgleich-Klasse einer SU (inkl. ihrer selbst; [suId] ohne Partner). */
export function contemporaryClassOf(pairs: ContemporaryPair[], suId: ID): ID[] {
    return classOfIn(buildContemporaryRep(pairs), suId);
}

function classOfIn(rep: Map<ID, ID>, suId: ID): ID[] {
    const r = rep.get(suId);
    if (r === undefined) return [suId];
    const members: ID[] = [];
    for (const [su, rr] of rep) if (rr === r) members.push(su);
    return members;
}

/** Erste Periode, der irgendein Klassen-Mitglied zugewiesen ist. */
export function periodOfMembers(members: ID[], periods: Period[]): ID | undefined {
    const set = new Set(members);
    for (const p of periods) {
        if (p.members.some(m => set.has(m))) return p.id;
    }
    return undefined;
}

/**
 * Prüft, ob a und b zeitgleich gesetzt werden dürfen:
 * - nicht dieselbe SU, nicht bereits als Paar vorhanden,
 * - nicht in derselben same-as-Klasse (Gleichsetzung schließt Zeitgleich-
 *   Setzung ein — das Paar wäre redundant),
 * - KEIN chronologischer Pfad innerhalb der entstehenden Zeit-Klasse
 *   (geprüft über die Vereinigung aller same-as- UND Zeitgleich-Paare —
 *   gleichzeitig kann nicht über/unter sich selbst liegen; außerdem
 *   zerbräche ein Pfad den Pseudo-Knoten des Layouts an einem Zyklus),
 * - keine widersprüchlichen Perioden-Zuweisungen der beiden Klassen;
 *   einseitige Zuweisung wird als `propagate` zurückgegeben.
 */
/** Eine Seite eines Perioden-Konflikts: Zeitgleich-Klasse der SU + ihre Periode (falls datiert). */
export interface ContemporaryConflictSide {
    ids: ID[];
    periodId?: ID;
}

/**
 * Beide Seiten eines (möglichen) Perioden-Konflikts beim Zeitgleich-Setzen —
 * für Meldungen mit Namen und Maßnahmen (2026-10-22). Reine Beschreibung,
 * keine Prüfung.
 */
export function contemporaryConflictSides(
    contemporary: ContemporaryPair[],
    periods: Period[],
    a: ID,
    b: ID,
): { a: ContemporaryConflictSide; b: ContemporaryConflictSide } {
    const classA = contemporaryClassOf(contemporary, a);
    const classB = contemporaryClassOf(contemporary, b);
    return {
        a: { ids: classA, periodId: periodOfMembers(classA, periods) },
        b: { ids: classB, periodId: periodOfMembers(classB, periods) },
    };
}

export function canAddContemporaryPair(
    contemporary: ContemporaryPair[],
    sameAs: SameAsPair[],
    edges: Edge[],
    periods: Period[],
    a: ID,
    b: ID,
): ContemporaryValidationResult {
    const native = nativeCanAddContemporaryPair(contemporary, sameAs, edges, periods, a, b);
    return native !== RULES_NONE ? native : canAddContemporaryPairTs(contemporary, sameAs, edges, periods, a, b);
}

/** TypeScript-Fassung von `canAddContemporaryPair`. */
export function canAddContemporaryPairTs(
    contemporary: ContemporaryPair[],
    sameAs: SameAsPair[],
    edges: Edge[],
    periods: Period[],
    a: ID,
    b: ID,
): ContemporaryValidationResult {
    if (a === b) return { valid: false, reason: 'self' };
    if (contemporary.some(p => (p.a === a && p.b === b) || (p.a === b && p.b === a))) {
        return { valid: false, reason: 'duplicate' };
    }
    const sameAsRep = buildSameAsRepTs(sameAs);
    if ((sameAsRep.get(a) ?? a) === (sameAsRep.get(b) ?? b)) {
        return { valid: false, reason: 'same-class' };
    }
    // Kombinierte Zeit-Klassen: same-as + zeitgleich zusammen bilden die
    // „gleichzeitig"-Äquivalenz; canAddSameAsPair prüft Duplikat (gleiche
    // kombinierte Klasse) und den chronologischen Pfad zwischen den Klassen.
    const combined = [...sameAs, ...contemporary];
    const check = canAddSameAsPairTs(combined, edges, a, b);
    if (!check.valid) {
        if (check.reason === 'duplicate') return { valid: false, reason: 'duplicate' };
        return { valid: false, reason: 'chronological-path', path: check.path };
    }

    // Perioden-Konsistenz der beiden Zeitgleich-Klassen.
    const contemporaryRep = buildSameAsRepTs(contemporary);
    const classA = classOfIn(contemporaryRep, a);
    const classB = classOfIn(contemporaryRep, b);
    const periodA = periodOfMembers(classA, periods);
    const periodB = periodOfMembers(classB, periods);
    if (periodA !== undefined && periodB !== undefined && periodA !== periodB) {
        return { valid: false, reason: 'period-conflict' };
    }
    if (periodA !== undefined || periodB !== undefined) {
        const periodId = (periodA ?? periodB)!;
        const assigned = new Set(
            periods.find(p => p.id === periodId)?.members ?? [],
        );
        const suIds = [...classA, ...classB].filter(id => !assigned.has(id));
        if (suIds.length > 0) return { valid: true, propagate: { periodId, suIds } };
    }
    return { valid: true };
}
