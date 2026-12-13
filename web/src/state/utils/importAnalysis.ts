import { i18n } from '../../i18n';
import type { Edge, ID } from '../types/domain';
import type { PeriodChronology } from './periodTree';

/**
 * URSACHEN-ANALYSE FÜR IMPORT-BEFUNDE (2026-10-06: Visualisierungen,
 * z. B. von Zyklen, samt Lösungsvorschlägen — das wahrscheinlichste
 * Problem zuerst, sodass der Eingriff minimal bleibt).
 *
 * Reine Funktionen ohne DOM. Sie ÄNDERN nichts — die Bereinigung bleibt wie
 * sie ist (Zyklus-Relationen verworfen, widersprüchliche Zuweisungen
 * gelöst); hier entsteht nur die Erklärung dazu: welche EINE Relation bzw.
 * Zuweisung am wahrscheinlichsten falsch ist. Die Punktzahl ist eine
 * Heuristik, keine Beweisführung — der Nutzer entscheidet in der Quelle.
 */

export interface AnalysisNode {
    id: ID;
    name: string;
    /** Name der zugewiesenen Periode/Phase, falls vorhanden. */
    period?: string;
}

export interface CycleSuggestion {
    from: ID;
    to: ID;
    fromName: string;
    toName: string;
    /** Heuristische Punktzahl — höher = wahrscheinlicher die Ursache. */
    score: number;
    reasons: string[];
    /** Allein ihr Entfernen löst den Zyklus auf. */
    breaksAlone: boolean;
    /** Umgedreht bliebe der Graph zyklenfrei UND widerspräche keiner Datierung. */
    reversible: boolean;
}

export interface CycleAnalysis {
    kind: 'cycle';
    /** Knoten der starken Zusammenhangskomponente (für die Zeichnung gedeckelt). */
    nodes: AnalysisNode[];
    /** Relationen innerhalb des Zyklus. */
    edges: { from: ID; to: ID }[];
    /** Zu groß für die Zeichnung — `nodes`/`edges` sind leer. */
    truncated: boolean;
    /** Beste Kandidaten zuerst (höchstens fünf). */
    suggestions: CycleSuggestion[];
}

export interface PeriodConflictItem {
    suId: ID;
    name: string;
    period: string;
    /** Datierte SUs, mit denen die Zuweisung kollidiert; `direct` = unmittelbare Relation vorhanden. */
    conflicts: { id: ID; name: string; period: string; relation: 'über' | 'unter'; direct: boolean }[];
    suggestion: string;
}

export interface PeriodConflictAnalysis {
    kind: 'period-conflict';
    items: PeriodConflictItem[];
}

/**
 * Zeitgleich-Paar mit widersprüchlicher Datierung (2026-10-22: nicht
 * die Zeitgleich-Setzung entfernen, sondern melden und zu Maßnahmen auffordern):
 * je Seite die Klasse (Namen) und ihre Periode; `blocked` = nur eine Seite
 * datiert, die Übernahme auf diese SUs widerspräche aber den Relationen.
 */
export interface ContemporaryConflictItem {
    a: { names: string[]; period?: string };
    b: { names: string[]; period?: string };
    /** SU-Namen des Paars (für den Fix `drop-contemporary`). */
    pair: { a: string; b: string };
    blocked?: string[];
}

export interface ContemporaryConflictAnalysis {
    kind: 'contemporary-conflict';
    items: ContemporaryConflictItem[];
}

export type FindingAnalysis = CycleAnalysis | PeriodConflictAnalysis | ContemporaryConflictAnalysis;

/** Ab dieser Zahl von Zyklus-Relationen entfällt die Einzelprüfung je Relation. */
const CYCLE_EDGE_TEST_MAX = 80;
/** Mehr Knoten als das zeichnet die Oberfläche nicht. */
const CYCLE_DRAW_MAX = 40;
const SUGGESTION_MAX = 5;

function isAcyclic(nodes: Iterable<ID>, edges: readonly { from: ID; to: ID }[]): boolean {
    const indeg = new Map<ID, number>();
    for (const n of nodes) indeg.set(n, 0);
    const succ = new Map<ID, ID[]>();
    for (const e of edges) {
        indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
        if (!indeg.has(e.from)) indeg.set(e.from, 0);
        const s = succ.get(e.from);
        if (s) s.push(e.to); else succ.set(e.from, [e.to]);
    }
    const queue = [...indeg.entries()].filter(([, d]) => d === 0).map(([id]) => id);
    let seen = 0;
    while (queue.length > 0) {
        const u = queue.pop()!;
        seen++;
        for (const w of succ.get(u) ?? []) {
            const d = indeg.get(w)! - 1;
            indeg.set(w, d);
            if (d === 0) queue.push(w);
        }
    }
    return seen === indeg.size;
}

export interface AnalysisContext {
    suName: ReadonlyMap<ID, string>;
    /** SU → Periode/Phase (erste Zuweisung). */
    suToPeriod: ReadonlyMap<ID, ID>;
    periodName: ReadonlyMap<ID, string>;
    chrono: PeriodChronology;
}

/**
 * Welche Relation eines Zyklus ist am wahrscheinlichsten falsch? Punkte:
 * widerspricht der Datierung (+4), Gegenrichtung ebenfalls eingetragen (+2),
 * allein ihr Entfernen löst den Zyklus (+3).
 */
export function analyzeCycle(scc: ReadonlySet<ID>, allEdges: readonly Edge[], ctx: AnalysisContext): CycleAnalysis {
    const inner = allEdges.filter(e => scc.has(e.from) && scc.has(e.to)).map(e => ({ from: e.from, to: e.to }));
    const name = (id: ID): string => ctx.suName.get(id) ?? id;
    const periodOf = (id: ID): string | undefined => {
        const p = ctx.suToPeriod.get(id);
        return p === undefined ? undefined : ctx.periodName.get(p) ?? p;
    };
    const spanOf = (id: ID) => {
        const p = ctx.suToPeriod.get(id);
        return p === undefined ? undefined : ctx.chrono.span.get(p);
    };
    const keys = new Set(inner.map(e => `${e.from}→${e.to}`));
    const testEach = inner.length <= CYCLE_EDGE_TEST_MAX;

    const suggestions: CycleSuggestion[] = inner.map(e => {
        const reasons: string[] = [];
        let score = 0;
        const sf = spanOf(e.from), st = spanOf(e.to);
        // from = jünger: seine Periode darf nicht älter (größerer Slot) sein als die des Ziels.
        const contradictsDating = !!sf && !!st && sf.lo > st.hi;
        if (contradictsDating) {
            score += 4;
            reasons.push(i18n.t('validation:analysis.contradictsDating', {
                from: name(e.from), fromPeriod: periodOf(e.from) ?? '', to: name(e.to), toPeriod: periodOf(e.to) ?? '',
            }));
        }
        if (keys.has(`${e.to}→${e.from}`)) {
            score += 2;
            reasons.push(i18n.t('validation:analysis.reverseAlsoPresent'));
        }
        let breaksAlone = false;
        let reversible = false;
        if (testEach) {
            const rest = inner.filter(x => x !== e);
            breaksAlone = isAcyclic(scc, rest);
            if (breaksAlone) {
                score += 3;
                reasons.push(i18n.t('validation:analysis.breaksAlone'));
                const reversedOk = !(sf && st && st.lo > sf.hi);
                reversible = reversedOk && isAcyclic(scc, [...rest, { from: e.to, to: e.from }]);
                if (reversible) reasons.push(i18n.t('validation:analysis.reversible'));
            }
        }
        return { from: e.from, to: e.to, fromName: name(e.from), toName: name(e.to), score, reasons, breaksAlone, reversible };
    });
    suggestions.sort((a, b) => b.score - a.score || a.fromName.localeCompare(b.fromName, undefined, { numeric: true }));

    const truncated = scc.size > CYCLE_DRAW_MAX;
    return {
        kind: 'cycle',
        nodes: truncated ? [] : [...scc].map(id => ({ id, name: name(id), period: periodOf(id) })),
        edges: truncated ? [] : inner,
        truncated,
        suggestions: suggestions.filter(s => s.score > 0).slice(0, SUGGESTION_MAX),
    };
}

/**
 * Perioden-Konflikte erklären: zu jeder gestrichenen Zuweisung die datierten
 * Nachbarn (nächste zugewiesene SUs über/unter ihr), mit denen sie kollidiert,
 * und ein Vorschlag, WELCHE Zuweisung wahrscheinlich falsch ist — die, die
 * mit den meisten anderen kollidiert.
 */
export function analyzePeriodConflicts(
    violators: ReadonlySet<ID>,
    edges: readonly Edge[],
    ctx: AnalysisContext,
): PeriodConflictAnalysis {
    const succ = new Map<ID, ID[]>();
    const pred = new Map<ID, ID[]>();
    for (const e of edges) {
        (succ.get(e.from) ?? succ.set(e.from, []).get(e.from)!).push(e.to);
        (pred.get(e.to) ?? pred.set(e.to, []).get(e.to)!).push(e.from);
    }
    const name = (id: ID): string => ctx.suName.get(id) ?? id;
    const periodOf = (id: ID): string => {
        const p = ctx.suToPeriod.get(id);
        return p === undefined ? '—' : ctx.periodName.get(p) ?? p;
    };
    const spanOf = (id: ID) => {
        const p = ctx.suToPeriod.get(id);
        return p === undefined ? undefined : ctx.chrono.span.get(p);
    };
    /** Nächste DATIERTE SUs in einer Richtung (durch undatierte hindurch). */
    const nearestAssigned = (start: ID, adj: Map<ID, ID[]>): ID[] => {
        const out: ID[] = [];
        const seen = new Set<ID>([start]);
        const queue = [start];
        while (queue.length > 0 && seen.size < 2000) {
            const u = queue.shift()!;
            for (const w of adj.get(u) ?? []) {
                if (seen.has(w)) continue;
                seen.add(w);
                if (spanOf(w)) out.push(w); else queue.push(w);
            }
        }
        return out;
    };

    const edgeKey = new Set(edges.map(e => `${e.from}→${e.to}`));
    const items: Omit<PeriodConflictItem, 'suggestion'>[] = [];
    const conflictCount = new Map<ID, number>();
    const bump = (id: ID) => conflictCount.set(id, (conflictCount.get(id) ?? 0) + 1);
    for (const v of violators) {
        const vs = spanOf(v);
        if (!vs) continue;
        const conflicts: PeriodConflictItem['conflicts'] = [];
        // Jüngere Nachbarn (über v) dürfen nicht ÄLTER datiert sein als v.
        for (const a of nearestAssigned(v, pred)) {
            const s = spanOf(a)!;
            if (s.lo > vs.hi) conflicts.push({ id: a, name: name(a), period: periodOf(a), relation: 'über', direct: edgeKey.has(`${a}→${v}`) });
        }
        // Ältere Nachbarn (unter v) dürfen nicht JÜNGER datiert sein als v.
        for (const d of nearestAssigned(v, succ)) {
            const s = spanOf(d)!;
            if (s.hi < vs.lo) conflicts.push({ id: d, name: name(d), period: periodOf(d), relation: 'unter', direct: edgeKey.has(`${v}→${d}`) });
        }
        if (conflicts.length === 0) continue;
        bump(v);
        for (const c of conflicts) bump(c.id);
        items.push({ suId: v, name: name(v), period: periodOf(v), conflicts });
    }

    return {
        kind: 'period-conflict',
        items: items.map(it => {
            const own = conflictCount.get(it.suId) ?? 0;
            const worst = it.conflicts.reduce((best, c) => ((conflictCount.get(c.id) ?? 0) > (conflictCount.get(best.id) ?? 0) ? c : best), it.conflicts[0]);
            const worstCount = conflictCount.get(worst.id) ?? 0;
            let suggestion: string;
            if (worstCount > own) {
                suggestion = i18n.t('validation:analysis.suggestOther', { name: worst.name, period: worst.period, count: worstCount, self: it.name, own });
            } else {
                suggestion = i18n.t('validation:analysis.suggestSelf', { name: it.name, period: it.period, count: it.conflicts.length });
            }
            const direct = it.conflicts.find(c => c.direct);
            if (direct) {
                suggestion += direct.relation === 'über'
                    ? i18n.t('validation:analysis.checkRelation', { from: direct.name, to: it.name })
                    : i18n.t('validation:analysis.checkRelation', { from: it.name, to: direct.name });
            }
            return { ...it, suggestion };
        }),
    };
}
