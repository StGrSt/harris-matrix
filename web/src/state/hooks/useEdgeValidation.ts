import { useCallback, useMemo } from 'react';
import { useAppSelector } from './redux';
import { selectEdges } from '../slices/graphSlice';
import { selectContemporaryPairs } from '../slices/contemporarySlice';
import { selectAllGroupPhases, selectGroupPhaseContemporary } from '../slices/groupSlice';
import { selectAllPeriods, selectPeriodChronology } from '../slices/periodSlice';
import { selectSameAsPairs } from '../slices/sameAsSlice';
import { selectAllSus } from '../slices/suSlice';
import {
    classifyCandidateEdges,
    findForwardPath,
    validateEdge,
    type CandidateStatus,
    type ValidationResult,
} from '../utils/graphValidation';
import { findGroupPhaseConflict, groupPhaseBlockedCandidates, type GroupPhaseConflict, type GroupPhaseWorld } from '../utils/groupPhases';
import { buildSameAsRep, collapseEdges } from '../utils/sameAs';
import { newSameAsPeriodConflicts, type SameAsPeriodConflict, type SameAsPeriodInput } from '../utils/sameAsPeriods';
import type { ContemporaryPair, Edge, GroupPhase, GroupPhaseContemporaryPair, ID, Period, SU, SameAsPair } from '../types/domain';
import type { PeriodChronology } from '../utils/periodTree';
import { findRelationPeriodConflict, type RelationPeriodBase, type RelationPeriodConflict } from '../utils/relationPeriods';
import { buildTimeWorld, contemporaryBlockedCandidates, contemporaryConflictText, contemporaryEdgeConflict, type TimeWorld } from '../utils/contemporaryEdges';

/**
 * Alles, was eine Kanten-Prüfung braucht — einmal je Render im Hook gebaut,
 * einmal je Aufruf im Thunk `validateEdgeFresh` (2026-10-31: die Maßnahmen
 * des Konflikt-Kastens im Relationen-Screen prüfen NACH einer Änderung am
 * Store erneut; das memoisierte `validate` des Hooks sähe dort noch den
 * alten Stand).
 */
export interface EdgeValidationWorld {
    rep: Map<ID, ID>;
    collapsedEdges: Edge[];
    nameById: Record<ID, string>;
    phaseWorld: GroupPhaseWorld | null;
    sapBase: SameAsPeriodInput | null;
    /** Datierungs-Prüfung ohne Gleichsetzung (2026-10-31); null = keine Perioden. */
    periodBase: RelationPeriodBase | null;
    /** Zeit-Klassen (Gleichsetzung ∪ Zeitgleich) für die Kreis-Prüfung über Zeitgleiche (2026-11-18); null ohne Zeitgleich-Paare. */
    timeWorld: TimeWorld | null;
}

export function buildEdgeValidationWorld(src: {
    edges: Edge[];
    allSus: SU[];
    sameAsPairs: SameAsPair[];
    contemporaryPairs: ContemporaryPair[];
    periods: Period[];
    groupPhases: GroupPhase[];
    groupPhaseContemporary: GroupPhaseContemporaryPair[];
    chrono: PeriodChronology;
}): EdgeValidationWorld {
    const { edges, allSus, sameAsPairs, contemporaryPairs, periods, groupPhases, groupPhaseContemporary, chrono } = src;
    const nameById: Record<ID, string> = {};
    for (const su of allSus) nameById[su.id] = su.name;
    const rep = buildSameAsRep(sameAsPairs);
    return {
        rep,
        collapsedEdges: collapseEdges(edges, rep),
        nameById,
        phaseWorld: groupPhases.length === 0
            ? null
            : { sus: allSus, edges, periods, sameAs: sameAsPairs, contemporary: contemporaryPairs, groupPhases, groupPhaseContemporary },
        sapBase: (sameAsPairs.length === 0 && contemporaryPairs.length === 0) || periods.length === 0
            ? null
            : { sus: allSus, edges, periods, sameAs: sameAsPairs, contemporary: contemporaryPairs, chrono },
        periodBase: periods.length === 0 ? null : { sus: allSus, periods, chrono },
        timeWorld: buildTimeWorld(edges, sameAsPairs, contemporaryPairs),
    };
}

/**
 * Datierungs-Widerspruch der geplanten Kante OHNE Gleichsetzung (2026-10-31):
 * eine älter datierte SU käme über eine jünger datierte. `edges` =
 * kollabierte Kanten des Prüfstands (bei Batches samt schon akzeptierten).
 */
export function periodConflictIn(w: EdgeValidationWorld, edges: Edge[], from: ID, to: ID): RelationPeriodConflict | null {
    if (!w.periodBase) return null;
    return findRelationPeriodConflict(w.periodBase, edges, w.rep, w.rep.get(from) ?? from, w.rep.get(to) ?? to);
}

/**
 * Kreis über eine Zeitgleich-Klasse (2026-11-18): `planned` = zusätzlich
 * geplante Relationen (Batch). Ergebnis als fertiges ValidationResult.
 */
export function contemporaryConflictIn(w: EdgeValidationWorld, from: ID, to: ID, planned: readonly { from: ID; to: ID }[] = []): ValidationResult | null {
    if (!w.timeWorld) return null;
    const c = contemporaryEdgeConflict(w.timeWorld, from, to, planned);
    if (!c) return null;
    const text = contemporaryConflictText(c, id => w.nameById[id] ?? id, w.timeWorld.timeRep);
    return { valid: false, reason: 'contemporary', message: text, contemporary: c };
}

/** Gruppenphasen-Widerspruch der geplanten Kanten (zusätzlich zum Bestand). */
export function phaseConflictIn(w: EdgeValidationWorld, planned: { from: ID; to: ID }[]): GroupPhaseConflict | null {
    if (!w.phaseWorld) return null;
    return findGroupPhaseConflict({ ...w.phaseWorld, edges: [...w.phaseWorld.edges, ...planned] });
}

/**
 * Datierung über Gleichsetzungen hinweg (2026-10-08): macht die geplante
 * Kante eine Zuweisung widersprüchlich, die es vorher nicht war?
 * Ohne Gleichsetzungen läuft die Prüfung nicht.
 */
export function sameAsPeriodConflictIn(w: EdgeValidationWorld, planned: { from: ID; to: ID }[]): SameAsPeriodConflict | null {
    if (!w.sapBase) return null;
    const fresh = newSameAsPeriodConflicts(w.sapBase, { ...w.sapBase, edges: [...w.sapBase.edges, ...planned] });
    return fresh.length > 0 ? fresh[0] : null;
}

/** Eine Kante gegen den Stand `w` prüfen (same-as-bewusst, Gruppenphasen, Datierung über Gleichsetzungen). */
export function validateEdgeIn(w: EdgeValidationWorld, from: ID, to: ID): ValidationResult {
    const f = w.rep.get(from) ?? from;
    const t = w.rep.get(to) ?? to;
    const result = validateEdge(w.collapsedEdges, f, t);
    if (!result.valid && result.reason === 'would-create-cycle' && result.cyclePath) {
        return {
            ...result,
            // Lesbare Darstellung für die UI: "SU-101 → SU-103 → SU-101"
            message: result.cyclePath.map(id => w.nameById[id] ?? id).join(' → '),
        };
    }
    if (result.valid) {
        const cc = contemporaryConflictIn(w, from, to);
        if (cc) return cc;
        const gp = phaseConflictIn(w, [{ from, to }]);
        if (gp) return { valid: false, reason: 'group-phase-order', message: gp.message, groupPhase: gp };
        const sap = sameAsPeriodConflictIn(w, [{ from, to }]);
        if (sap) return { valid: false, reason: 'same-as-period', message: sap.message, sameAsPeriod: sap };
        const pc = periodConflictIn(w, w.collapsedEdges, from, to);
        if (pc) return { valid: false, reason: 'period', message: pc.message, period: pc };
    }
    return result;
}

/**
 * Hook für Kanten-Validierung gegen den aktuellen Graph-State.
 * Gibt eine `validate(from, to)`-Funktion zurück.
 *
 * - Erkennt Self-Loops
 * - Erkennt Zyklen via BFS (nur betroffener Teilgraph)
 * - same-as-bewusst: gleichgesetzte SUs werden auf ihren Klassen-
 *   Repräsentanten kollabiert — eine Relation zwischen Gleichgesetzten ist
 *   ein Self-Loop, Zyklen/Duplikate gelten auf Klassenebene
 * - Reichert das Ergebnis mit lesbaren SU-Namen im cyclePath an
 * - GRUPPENPHASEN (2026-10-02): eine sonst gültige Relation wird abgelehnt
 *   (`reason: 'group-phase-order'`), wenn sie der Gruppenphasen-Folge
 *   widerspräche (`utils/groupPhases.ts`). Ohne Gruppenphasen im Projekt
 *   läuft diese Prüfung nicht.
 *
 * Nutzbar in allen Eingabe-Komponenten (Panel, Foto, Sprache).
 */
export function useEdgeValidation() {
    const edges = useAppSelector(selectEdges);
    const allSus = useAppSelector(selectAllSus);
    const sameAsPairs = useAppSelector(selectSameAsPairs);
    const contemporaryPairs = useAppSelector(selectContemporaryPairs);
    const periods = useAppSelector(selectAllPeriods);
    const groupPhases = useAppSelector(selectAllGroupPhases);
    const groupPhaseContemporary = useAppSelector(selectGroupPhaseContemporary);

    const chrono = useAppSelector(selectPeriodChronology);
    const world = useMemo(
        () => buildEdgeValidationWorld({ edges, allSus, sameAsPairs, contemporaryPairs, periods, groupPhases, groupPhaseContemporary, chrono }),
        [edges, allSus, sameAsPairs, contemporaryPairs, periods, groupPhases, groupPhaseContemporary, chrono],
    );
    const { rep, collapsedEdges, nameById, phaseWorld } = world;

    const phaseConflict = useCallback(
        (planned: { from: ID; to: ID }[]) => phaseConflictIn(world, planned),
        [world],
    );
    const sameAsPeriodConflict = useCallback(
        (planned: { from: ID; to: ID }[]) => sameAsPeriodConflictIn(world, planned),
        [world],
    );

    const validate = useCallback(
        (from: ID, to: ID): ValidationResult => validateEdgeIn(world, from, to),
        [world],
    );

    /**
     * Mehrere Kandidaten-Kanten als BATCH validieren (Reihenfolge = Eingabe).
     *
     * Sequenziell MIT den bereits akzeptierten Kandidaten: zwei einzeln
     * gültige Kanten können erst ZUSAMMEN einen Zyklus schließen (S1→T1 und
     * S2→T2 bei bestehenden Pfaden T1→S2 und T2→S1) — Einzel-`validate` je
     * Paar würde beide durchlassen. Auch Redundanz wird gegen die schon
     * akzeptierten Kandidaten gemessen.
     *
     * `finalRedundancy` (2026-11-28, Mehrfach-Ziehen im Graphen): Redundanz
     * NACH dem Lauf gegen ALLE akzeptierten Kandidaten — sonst hängt sie an
     * der Reihenfolge (A→B besteht, geplant A→Z und B→Z: A→Z ist redundant,
     * sequenziell aber nur, wenn B→Z zuerst geprüft wurde).
     */
    const validateMany = useCallback(
        (pairs: ReadonlyArray<{ from: ID; to: ID }>, opts?: { finalRedundancy?: boolean }): ValidationResult[] => {
            const working = [...collapsedEdges];
            const accepted: { from: ID; to: ID }[] = [];
            let draftSeq = 0;
            const draftOf = new Map<number, string>();
            const results = pairs.map(({ from, to }, index): ValidationResult => {
                const f = rep.get(from) ?? from;
                const t = rep.get(to) ?? to;
                const result = validateEdge(working, f, t);
                if (result.valid) {
                    const cc = contemporaryConflictIn(world, from, to, accepted);
                    if (cc) return cc;
                    const gp = phaseConflict([...accepted, { from, to }]);
                    if (gp) return { valid: false, reason: 'group-phase-order', message: gp.message, groupPhase: gp };
                    const sap = sameAsPeriodConflict([...accepted, { from, to }]);
                    if (sap) return { valid: false, reason: 'same-as-period', message: sap.message, sameAsPeriod: sap };
                    const pc = periodConflictIn(world, working, from, to);
                    if (pc) return { valid: false, reason: 'period', message: pc.message, period: pc };
                    const draftId = `__draft-${draftSeq++}`;
                    draftOf.set(index, draftId);
                    working.push({ id: draftId, from: f, to: t });
                    accepted.push({ from, to });
                }
                if (!result.valid && result.reason === 'would-create-cycle' && result.cyclePath) {
                    return {
                        ...result,
                        message: result.cyclePath.map(id => nameById[id] ?? id).join(' → '),
                    };
                }
                return result;
            });
            if (!opts?.finalRedundancy) return results;
            return results.map((res, index) => {
                const draftId = draftOf.get(index);
                if (!draftId || !res.valid) return res;
                const self = working.find(e => e.id === draftId)!;
                const alt = findForwardPath(working.filter(e => e.id !== draftId), self.from, self.to, false);
                if (alt) return { valid: true, redundant: true, redundancyPath: alt };
                return res.redundant ? { valid: true } : res;
            });
        },
        [world, collapsedEdges, rep, nameById, phaseConflict, sameAsPeriodConflict]
    );

    /**
     * Viele Kandidaten gegen DIESELBE Anker-SU einstufen (SU-Panel-Picker):
     * zwei Breitensuchen statt 2·N `validate`-Aufrufe. same-as-bewusst wie
     * `validate`; Ergebnis je ORIGINAL-Kandidaten-Id.
     *
     * Gruppenphasen: Kandidaten, die NUR wegen der Phasenfolge einen Kreis
     * schlössen, bekommen 'group-phase' (zwei weitere Suchen, keine
     * Vollprüfung je Kandidat — die Perioden-Seite der Prüfung sieht darum
     * erst `validate` beim Anlegen).
     */
    const classifyCandidates = useCallback(
        (anchor: ID, direction: 'incoming' | 'outgoing', candidates: ID[]): Map<ID, CandidateStatus> => {
            const reps = candidates.map(c => rep.get(c) ?? c);
            const byRep = classifyCandidateEdges(collapsedEdges, rep.get(anchor) ?? anchor, direction, reps);
            const blocked = phaseWorld
                ? groupPhaseBlockedCandidates(phaseWorld, anchor, direction, candidates)
                : null;
            // Kreis über eine Zeitgleich-Klasse (2026-11-18: auch in der SU-Auswahl farblich gekennzeichnet).
            const contemp = world.timeWorld
                ? contemporaryBlockedCandidates(world.timeWorld, anchor, direction, candidates)
                : null;
            const out = new Map<ID, CandidateStatus>();
            candidates.forEach((c, i) => {
                const st = byRep.get(reps[i]) ?? 'ok';
                const free = st === 'ok' || st === 'redundant';
                out.set(c, free && contemp?.has(c) ? 'contemporary' : free && blocked?.has(c) ? 'group-phase' : st);
            });
            return out;
        },
        [collapsedEdges, rep, phaseWorld, world]
    );

    return { validate, validateMany, classifyCandidates };
}
