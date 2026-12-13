/**
 * KONFLIKTE BEIM ANLEGEN EINER RELATION — ZEICHNUNG + MASSNAHMEN (2026-10-31):
 * Meldungen zu Redundanzen und Zyklen werden gezeichnet, ebenso Konflikte mit
 * Gruppen oder Perioden/Phasen/Subphasen — mit Lösungsvorschlägen wie
 * „Relation A → B löschen" oder „Periodenzuordnung löschen".
 *
 * Rein (kein React, kein Store): aus dem Prüfergebnis (`ValidationResult`)
 * wird ein `RelationConflict` — welche SUs und Relationen der Minigraph
 * zeigen und hervorheben soll, der Text, und eine Liste von Maßnahmen, die
 * das SU-Panel ausführt (`SuPanelForm › applySuggestion`). Zyklus-Maßnahmen
 * werden mit `analyzeCycle` aus der Import-Analyse gewichtet (Datierungs-
 * Widerspruch, Gegenrichtung, allein lösend) — dieselbe Heuristik wie im
 * Import-Wizard.
 *
 * Gleichgesetzte und Zeitgleiche (mit Warnung/Maßnahme, falls es
 * welche gibt): Relationen hängen an einzelnen
 * SUs, gelten aber für die ganze Gleichsetzungs-Klasse — eine Maßnahme
 * „Relation löschen" nennt darum alle Relationen zwischen den beiden
 * Einheiten (`edgeIds`), und `planCut` liefert zusätzlich gleichlaufende
 * Relationen zeitgleicher Partner zur Auswahl. Das Lösen einer Perioden-
 * Zuweisung nimmt zeitgleiche Partner mit derselben Zuweisung mit
 * (`dropPeriodAssignment`) — die Maßnahme nennt sie.
 */

import { i18n } from '../../i18n';
import type { ContemporaryPair, Edge, GroupPhase, ID, Period, SU } from '../../state/types/domain';
import { contemporaryClassOf } from '../../state/utils/contemporary';
import { validateEdge, type ValidationResult } from '../../state/utils/graphValidation';
import { analyzeCycle, type AnalysisContext, type CycleAnalysis } from '../../state/utils/importAnalysis';
import type { PeriodChronology } from '../../state/utils/periodTree';
import { buildSameAsRep, collapseEdges, sameAsClassLabel } from '../../state/utils/sameAs';

export type RelationConflictKind = 'cycle' | 'redundant' | 'group-phase' | 'same-as-period' | 'period' | 'contemporary';

export interface PlannedRelation {
    /** Jüngere SU (oben). */
    from: ID;
    /** Ältere SU (unten). */
    to: ID;
    /** Gesetzt, wenn die Relation schon im Bestand ist (redundante Relation, angeklickt oder gerade angelegt). */
    edgeId?: ID;
}

export type ConflictSuggestion =
    | {
          kind: 'drop-edge';
          label: string;
          /** Alle Relationen zwischen den beiden Einheiten (Gleichsetzungs-Klassen). */
          edgeIds: ID[];
          from: ID;
          to: ID;
          /** Indizien aus der Zyklus-Analyse (leer = kein Indiz). */
          reasons: string[];
          /** Wahrscheinlichste Ursache (höchste Punktzahl). */
          likely: boolean;
          /** Danach die geplante Relation anlegen. */
          thenAdd: boolean;
      }
    | { kind: 'reverse'; label: string }
    | { kind: 'drop-period'; label: string; suId: ID; alsoContemporary: ID[]; likely: boolean; thenAdd: boolean }
    | { kind: 'drop-group-phase'; label: string; suId: ID; phaseId: ID; thenAdd: boolean }
    | { kind: 'drop-planned'; label: string; edgeId: ID }
    /** Zeitgleich-Klasse(n) auflösen (alle Paare), danach die geplante Relation anlegen (2026-11-18). */
    | { kind: 'drop-contemporary'; label: string; pairIds: ID[]; thenAdd: boolean };

export interface RelationConflict {
    kind: RelationConflictKind;
    planned: PlannedRelation;
    /** SUs, die der Minigraph zeigen soll (Ausgangsmenge, Stufe 0). */
    nodes: ID[];
    /** Relationen, die der Minigraph hervorhebt. */
    edges: ID[];
    title: string;
    message: string;
    suggestions: ConflictSuggestion[];
    /** Hinweise zu Gleichgesetzten/Zeitgleichen, die die Maßnahmen mitbetreffen. */
    notes: string[];
    /**
     * Nur bei 'cycle': der Kreis als Ring (`CycleDiagram`, 2026-10-31:
     * statt des Minigraphen, der den Kreis nicht
     * schließen kann). Knoten in Kreis-Reihenfolge, Kanten inkl. geplanter.
     */
    cycle?: CycleAnalysis;
}

export interface ConflictWorld {
    sus: SU[];
    edges: Edge[];
    periods: Period[];
    chrono: PeriodChronology;
    /** Gleichsetzungs-Vertreter (nur Klassen-Mitglieder). */
    rep: Map<ID, ID>;
    contemporaryPairs: ContemporaryPair[];
    groupPhases: GroupPhase[];
}

/** Hilfsfunktionen auf einem Projektstand. */
function helpers(w: ConflictWorld) {
    const byId = new Map(w.sus.map(s => [s.id, s]));
    const repOf = (id: ID) => w.rep.get(id) ?? id;
    const membersOf = new Map<ID, ID[]>();
    for (const s of w.sus) {
        const r = repOf(s.id);
        const list = membersOf.get(r);
        if (list) list.push(s.id);
        else membersOf.set(r, [s.id]);
    }
    const nameOf = (id: ID) => byId.get(id)?.name ?? id;
    /** Anzeigename der Einheit („2=38" bzw. „74"). */
    const unitLabel = (id: ID) => {
        const members = membersOf.get(repOf(id)) ?? [id];
        return members.length > 1 ? sameAsClassLabel(members, byId) : nameOf(id);
    };
    const suToPeriod = new Map<ID, ID>();
    for (const p of w.periods) for (const m of p.members) if (!suToPeriod.has(m)) suToPeriod.set(m, p.id);
    const periodName = new Map(w.periods.map(p => [p.id, p.name]));
    const periodOf = (id: ID) => suToPeriod.get(id);
    /** Relationen zwischen zwei Einheiten (Richtung from → to). */
    const edgesBetween = (from: ID, to: ID) => {
        const f = repOf(from), tt = repOf(to);
        return w.edges.filter(e => repOf(e.from) === f && repOf(e.to) === tt);
    };
    /** Zeitgleiche Partner außerhalb der eigenen Gleichsetzungs-Klasse. */
    const contemporaryPartners = (id: ID) => {
        const own = new Set(membersOf.get(repOf(id)) ?? [id]);
        return contemporaryClassOf(w.contemporaryPairs, id).filter(x => !own.has(x));
    };
    return { byId, repOf, membersOf, nameOf, unitLabel, suToPeriod, periodName, periodOf, edgesBetween, contemporaryPartners };
}

type H = ReturnType<typeof helpers>;

function dropEdge(h: H, from: ID, to: ID, reasons: string[], likely: boolean, thenAdd: boolean): ConflictSuggestion | null {
    const edgeIds = h.edgesBetween(from, to).map(e => e.id);
    if (edgeIds.length === 0) return null;
    const label = i18n.t('relations:conflict.dropEdge', { from: h.unitLabel(from), to: h.unitLabel(to) })
        + (edgeIds.length > 1 ? i18n.t('relations:conflict.dropEdgeMany', { count: edgeIds.length }) : '');
    return { kind: 'drop-edge', label, edgeIds, from, to, reasons, likely, thenAdd };
}

function dropPeriod(h: H, w: ConflictWorld, suId: ID, likely: boolean, thenAdd: boolean): ConflictSuggestion | null {
    const pid = h.periodOf(suId);
    if (pid === undefined) return null;
    // `dropPeriodAssignment` nimmt zeitgleiche Partner mit DERSELBEN Zuweisung mit.
    const alsoContemporary = contemporaryClassOf(w.contemporaryPairs, suId).filter(x => x !== suId && h.periodOf(x) === pid);
    const label = i18n.t('relations:conflict.dropPeriod', { name: h.nameOf(suId), period: h.periodName.get(pid) ?? pid })
        + (alsoContemporary.length > 0 ? i18n.t('relations:conflict.dropPeriodAlso', { names: alsoContemporary.map(h.nameOf).join(', ') }) : '');
    return { kind: 'drop-period', label, suId, alsoContemporary, likely, thenAdd };
}

/** Hinweise zu Gleichgesetzten/Zeitgleichen an den Enden der geplanten Relation. */
function notesFor(h: H, planned: PlannedRelation): string[] {
    const notes: string[] = [];
    for (const id of [planned.from, planned.to]) {
        const members = h.membersOf.get(h.repOf(id)) ?? [id];
        if (members.length > 1) notes.push(i18n.t('relations:conflict.noteSameAs', { name: h.nameOf(id), unit: h.unitLabel(id) }));
        const partners = h.contemporaryPartners(id);
        if (partners.length > 0) notes.push(i18n.t('relations:conflict.noteContemporary', { name: h.nameOf(id), names: partners.map(h.nameOf).join(', ') }));
    }
    return notes;
}

/** Relationen des Projekts entlang einer Knotenfolge (Einheiten-weise). */
function edgesAlong(h: H, path: readonly ID[], closed: boolean): ID[] {
    const out: ID[] = [];
    const n = path.length;
    for (let i = 0; i < (closed ? n : n - 1); i++) {
        for (const e of h.edgesBetween(path[i], path[(i + 1) % n])) out.push(e.id);
    }
    return out;
}

/**
 * Befund + Maßnahmen zur geplanten Relation. `null`, wenn das Ergebnis
 * keinen zeichenbaren Konflikt trägt (gültig ohne Redundanz, Duplikat,
 * Self-Loop).
 */
export function buildRelationConflict(w: ConflictWorld, planned: PlannedRelation, result: ValidationResult): RelationConflict | null {
    const h = helpers(w);
    const notes = notesFor(h, planned);
    const titleOpts = { from: h.unitLabel(planned.from), to: h.unitLabel(planned.to) };

    if (result.valid) {
        if (!result.redundant || !result.redundancyPath) return null;
        const path = result.redundancyPath;
        const suggestions: ConflictSuggestion[] = [];
        if (planned.edgeId) {
            suggestions.push({ kind: 'drop-planned', label: i18n.t('relations:conflict.dropPlanned', titleOpts), edgeId: planned.edgeId });
        }
        // ALLE Stränge zwischen oberster und unterster beteiligter Einheit
        // (2026-10-31): jeder Knoten, der von `from` erreichbar ist UND
        // `to` erreicht, liegt auf einem Pfad; jede Relation zwischen zwei
        // solchen Knoten ebenso. Ohne die geplante Relation selbst.
        const collapsed = collapseEdges(w.edges.filter(e => e.id !== planned.edgeId), w.rep);
        const strand = nodesBetween(collapsed, h.repOf(planned.from), h.repOf(planned.to));
        const strandEdges = collapsed
            .filter(e => strand.has(e.from) && strand.has(e.to))
            .flatMap(e => h.edgesBetween(e.from, e.to).map(x => x.id));
        return {
            kind: 'redundant',
            planned,
            nodes: dedupe([...strand, ...path, planned.from, planned.to]),
            edges: dedupe([...strandEdges, ...edgesAlong(h, path, false), ...(planned.edgeId ? [planned.edgeId] : [])]),
            title: i18n.t('relations:conflict.titleRedundant', titleOpts),
            message: i18n.t('relations:conflict.redundantMessage', { path: path.map(h.unitLabel).join(' → ') }),
            suggestions,
            notes,
        };
    }

    if (result.reason === 'would-create-cycle' && result.cyclePath) {
        // cyclePath: Vertreter-Ids, erster = letzter Knoten.
        const cycle = result.cyclePath[0] === result.cyclePath[result.cyclePath.length - 1]
            ? result.cyclePath.slice(0, -1)
            : result.cyclePath;
        const scc = new Set(cycle);
        const collapsed = collapseEdges(w.edges, w.rep);
        const draft: Edge = { id: '__planned', from: h.repOf(planned.from), to: h.repOf(planned.to) };
        const ctx: AnalysisContext = {
            suName: new Map(w.sus.map(s => [s.id, h.unitLabel(s.id)])),
            suToPeriod: periodsByRep(h, w),
            periodName: h.periodName,
            chrono: w.chrono,
        };
        const analysis = analyzeCycle(scc, [...collapsed, draft], ctx);
        const suggestions: ConflictSuggestion[] = [];
        const covered = new Set<string>();
        for (let i = 0; i < analysis.suggestions.length; i++) {
            const s = analysis.suggestions[i];
            covered.add(`${s.from}→${s.to}`);
            if (s.from === draft.from && s.to === draft.to) continue;
            const sug = dropEdge(h, s.from, s.to, s.reasons, i === 0, true);
            if (sug) suggestions.push(sug);
        }
        // Übrige Kreis-Relationen ohne Indiz, in Pfad-Reihenfolge.
        for (let i = 0; i < cycle.length; i++) {
            const a = cycle[i], b = cycle[(i + 1) % cycle.length];
            if (covered.has(`${a}→${b}`) || (a === draft.from && b === draft.to)) continue;
            const sug = dropEdge(h, a, b, [], false, true);
            if (sug) suggestions.push(sug);
        }
        // Umgekehrt zulässig? Mit Hinweis, wenn die Umkehrung redundant wäre
        // (2026-10-31: erlaubt, aber redundant — darauf wird
        // hingewiesen). Datierung prüft erst das Anlegen.
        const rev = validateEdge(collapsed, draft.to, draft.from);
        if (rev.valid) {
            suggestions.push({
                kind: 'reverse',
                label: i18n.t('relations:conflict.reverse', { from: h.unitLabel(planned.to), to: h.unitLabel(planned.from) })
                    + (rev.redundant ? i18n.t('relations:conflict.reverseRedundant') : ''),
            });
        }
        // Ring: Knoten in Kreis-Reihenfolge, Kanten des Kreises inkl. geplanter;
        // keine Verdächtigen-Markierung (kein „wahrscheinlich").
        const ring: CycleAnalysis = {
            kind: 'cycle',
            nodes: cycle.map(id => {
                const pid = ctx.suToPeriod.get(id);
                return { id, name: h.unitLabel(id), period: pid === undefined ? undefined : h.periodName.get(pid) ?? pid };
            }),
            edges: [...collapsed, draft].filter(e => scc.has(e.from) && scc.has(e.to)).map(e => ({ from: e.from, to: e.to })),
            truncated: false,
            suggestions: [],
        };
        return {
            kind: 'cycle',
            planned,
            nodes: dedupe([...cycle, planned.from, planned.to]),
            edges: edgesAlong(h, cycle, true),
            title: i18n.t('relations:conflict.titleCycle', titleOpts),
            message: i18n.t('relations:conflict.cycleMessage', { path: [...cycle, cycle[0]].map(h.unitLabel).join(' → ') }),
            suggestions,
            notes,
            cycle: ring,
        };
    }

    if (result.reason === 'same-as-period' && result.sameAsPeriod) {
        const c = result.sameAsPeriod;
        const suggestions: ConflictSuggestion[] = [];
        for (const id of c.culprits) {
            const s = dropPeriod(h, w, id, true, true);
            if (s) suggestions.push(s);
        }
        const seen = new Set(c.culprits);
        for (const wit of c.witnesses) {
            if (seen.has(wit.suId)) continue;
            seen.add(wit.suId);
            const s = dropPeriod(h, w, wit.suId, false, true);
            if (s) suggestions.push({ ...s, label: i18n.t('relations:conflict.insteadPrefix') + s.label });
        }
        const witnessIds = c.witnesses.map(x => x.suId);
        const edges: ID[] = [];
        for (const m of c.members) for (const x of witnessIds) edges.push(...h.edgesBetween(m, x).map(e => e.id), ...h.edgesBetween(x, m).map(e => e.id));
        return {
            kind: 'same-as-period',
            planned,
            nodes: dedupe([...c.members, ...witnessIds, planned.from, planned.to]),
            edges: dedupe(edges),
            title: i18n.t('relations:conflict.titleSameAsPeriod', titleOpts),
            message: c.message,
            suggestions,
            notes,
        };
    }

    if (result.reason === 'period' && result.period) {
        const c = result.period;
        const suggestions: ConflictSuggestion[] = [];
        for (const wit of c.younger) {
            const s = dropPeriod(h, w, wit.suId, false, true);
            if (s) suggestions.push(s);
        }
        for (const wit of c.older) {
            const s = dropPeriod(h, w, wit.suId, false, true);
            if (s) suggestions.push(s);
        }
        // Stränge: Zeuge oben → from, to → Zeuge unten (ohne die geplante Relation).
        const collapsed = collapseEdges(w.edges, w.rep);
        const fromRep = h.repOf(planned.from), toRep = h.repOf(planned.to);
        const strand = new Set<ID>([fromRep, toRep]);
        for (const wit of c.younger) for (const id of nodesBetween(collapsed, wit.suId, fromRep)) strand.add(id);
        for (const wit of c.older) for (const id of nodesBetween(collapsed, toRep, wit.suId)) strand.add(id);
        const strandEdges = collapsed
            .filter(e => strand.has(e.from) && strand.has(e.to))
            .flatMap(e => h.edgesBetween(e.from, e.to).map(x => x.id));
        return {
            kind: 'period',
            planned,
            nodes: dedupe([...strand, ...c.younger.map(x => x.suId), ...c.older.map(x => x.suId), planned.from, planned.to]),
            edges: dedupe(strandEdges),
            title: i18n.t('relations:conflict.titlePeriod', titleOpts),
            message: c.message,
            suggestions,
            notes,
        };
    }

    if (result.reason === 'contemporary' && result.contemporary) {
        const c = result.contemporary;
        // Zeit-Klassen: Gleichsetzung (aus rep) ∪ Zeitgleich.
        const timeRep = buildSameAsRep([
            ...[...w.rep.entries()].map(([a, b]) => ({ id: '', a, b })),
            ...w.contemporaryPairs,
        ]);
        const tr = (id: ID) => timeRep.get(id) ?? id;
        const classLabel = (m: ID[]) => m.map(h.nameOf).join(' ~ ');
        const suggestions: ConflictSuggestion[] = [{
            kind: 'drop-contemporary',
            label: i18n.t('relations:conflict.dropContemporary', { list: c.classes.map(classLabel).join(', ') }),
            pairIds: c.pairIds,
            thenAdd: true,
        }];
        // Relationen entlang des Kreises (zwischen aufeinanderfolgenden Zeit-Klassen) als Alternativen.
        const ring = c.path.length > 1 ? [...c.path, c.path[0]] : [];
        const along: Edge[] = [];
        for (let i = 0; i + 1 < ring.length; i++) {
            const a = ring[i], b = ring[i + 1];
            if (i === 0) continue; // der erste Schritt ist die geplante Relation
            along.push(...w.edges.filter(e => tr(e.from) === a && tr(e.to) === b));
        }
        const seenPairs = new Set<string>();
        for (const e of along) {
            const key = `${h.repOf(e.from)}→${h.repOf(e.to)}`;
            if (seenPairs.has(key)) continue;
            seenPairs.add(key);
            const sug = dropEdge(h, e.from, e.to, [], false, true);
            if (sug) suggestions.push({ ...sug, label: i18n.t('relations:conflict.insteadPrefix') + sug.label });
        }
        return {
            kind: 'contemporary',
            planned,
            nodes: dedupe([...c.classes.flat(), ...along.flatMap(e => [e.from, e.to]), planned.from, planned.to]),
            edges: dedupe(along.map(e => e.id)),
            title: i18n.t('relations:conflict.titleContemporary', titleOpts),
            message: i18n.t('relations:conflict.contemporaryMessage', { path: result.message ?? '' }),
            suggestions,
            notes,
        };
    }

    if (result.reason === 'group-phase-order' && result.groupPhase) {
        const gp = result.groupPhase;
        const suggestions: ConflictSuggestion[] = [];
        // Kreis-Relationen (nur bei 'order'), Einheiten-weise zusammengefasst.
        const pairSeen = new Set<string>();
        for (const eid of gp.edges) {
            const e = w.edges.find(x => x.id === eid);
            if (!e) continue;
            const key = `${h.repOf(e.from)}→${h.repOf(e.to)}`;
            if (pairSeen.has(key)) continue;
            pairSeen.add(key);
            const s = dropEdge(h, e.from, e.to, [], false, true);
            if (s) suggestions.push(s);
        }
        // Die Knoten der Prüfung sind Vertreter von ZEIT-Klassen (gleichgesetzt +
        // zeitgleich) — für Zeichnung und Maßnahmen alle Mitglieder nennen, sonst
        // fehlt die SU, an der die Relation tatsächlich hängt.
        const timeMembers = (id: ID) => dedupe(contemporaryClassOf(w.contemporaryPairs, id).flatMap(x => h.membersOf.get(h.repOf(x)) ?? [x]));
        const involved = dedupe(gp.sus.flatMap(timeMembers));
        const susSet = new Set(involved);
        const edgeEnds = gp.edges.flatMap(eid => { const e = w.edges.find(x => x.id === eid); return e ? [e.from, e.to] : []; });
        for (const pid of gp.phaseIds) {
            const phase = w.groupPhases.find(p => p.id === pid);
            if (!phase) continue;
            for (const m of phase.members) {
                if (!susSet.has(m)) continue;
                suggestions.push({
                    kind: 'drop-group-phase',
                    label: i18n.t('relations:conflict.dropGroupPhase', { name: h.nameOf(m), phase: phase.fullName ?? phase.name }),
                    suId: m,
                    phaseId: pid,
                    thenAdd: true,
                });
            }
        }
        if (gp.kind === 'period') {
            for (const id of gp.sus) {
                const s = dropPeriod(h, w, id, false, true);
                if (s) suggestions.push(s);
            }
        }
        return {
            kind: 'group-phase',
            planned,
            nodes: dedupe([...involved, ...edgeEnds, planned.from, planned.to]),
            edges: gp.edges,
            title: i18n.t('relations:conflict.titleGroupPhase', titleOpts),
            message: gp.message,
            suggestions,
            notes,
        };
    }

    return null;
}

/** SU → Periode, auch für Vertreter-Ids (irgendein Mitglied der Klasse datiert). */
function periodsByRep(h: H, w: ConflictWorld): Map<ID, ID> {
    const out = new Map<ID, ID>();
    for (const p of w.periods) {
        for (const m of p.members) {
            if (!out.has(m)) out.set(m, p.id);
            const r = h.repOf(m);
            if (!out.has(r)) out.set(r, p.id);
        }
    }
    return out;
}

function dedupe(ids: ID[]): ID[] {
    return [...new Set(ids)];
}

/** Alle Knoten auf irgendeinem gerichteten Pfad a → … → b (inkl. a und b, wenn es einen gibt). */
function nodesBetween(edges: readonly Edge[], a: ID, b: ID): Set<ID> {
    const fwd = new Map<ID, ID[]>();
    const back = new Map<ID, ID[]>();
    for (const e of edges) {
        (fwd.get(e.from) ?? fwd.set(e.from, []).get(e.from)!).push(e.to);
        (back.get(e.to) ?? back.set(e.to, []).get(e.to)!).push(e.from);
    }
    const reach = (adj: Map<ID, ID[]>, start: ID) => {
        const seen = new Set<ID>([start]);
        const stack = [start];
        while (stack.length > 0) {
            for (const n of adj.get(stack.pop()!) ?? []) {
                if (!seen.has(n)) { seen.add(n); stack.push(n); }
            }
        }
        return seen;
    };
    const down = reach(fwd, a);
    if (!down.has(b)) return new Set();
    const up = reach(back, b);
    return new Set([...down].filter(id => up.has(id)));
}

// ─── Schneidewerkzeug ─────────────────────────────────────────────────────

export interface CutRelation {
    id: ID;
    from: ID;
    to: ID;
    label: string;
}

export interface CutPlan {
    /** Einheit → Einheit (Anzeige). */
    fromLabel: string;
    toLabel: string;
    /** Relationen zwischen den beiden Einheiten (Gleichsetzungs-Klassen). */
    direct: CutRelation[];
    /** Gleichlaufende Relationen zeitgleicher Partner (Partner-Einheit → selbes Ziel bzw. Quelle → Partner-Einheit). */
    contemporary: CutRelation[];
}

/**
 * Was ein Schnitt durch die gezeichnete Kante `fromRep → toRep` löschen
 * könnte: alle Relationen zwischen den beiden Einheiten, dazu zur Auswahl
 * die gleichlaufenden Relationen zeitgleicher Partner (2026-10-31).
 * `null`, wenn es dort keine Relation gibt.
 */
export function planCut(w: ConflictWorld, fromRep: ID, toRep: ID): CutPlan | null {
    const h = helpers(w);
    const toCut = (e: Edge): CutRelation => ({ id: e.id, from: e.from, to: e.to, label: `${h.nameOf(e.from)} → ${h.nameOf(e.to)}` });
    const direct = h.edgesBetween(fromRep, toRep).map(toCut);
    if (direct.length === 0) return null;
    const directIds = new Set(direct.map(d => d.id));
    const contemporary: CutRelation[] = [];
    const seen = new Set<ID>();
    const add = (e: Edge) => {
        if (directIds.has(e.id) || seen.has(e.id)) return;
        seen.add(e.id);
        contemporary.push(toCut(e));
    };
    for (const p of h.contemporaryPartners(fromRep)) for (const e of h.edgesBetween(p, toRep)) add(e);
    for (const p of h.contemporaryPartners(toRep)) for (const e of h.edgesBetween(fromRep, p)) add(e);
    return { fromLabel: h.unitLabel(fromRep), toLabel: h.unitLabel(toRep), direct, contemporary };
}
