/**
 * PERIODEN-BAUM UND CHRONOLOGIE-SKALA (2026-07-27: Perioden
 * können Phasen enthalten, ähnlich wie Gruppen Untergruppen).
 *
 * Eine Periode kann Unter-Perioden (PHASEN) tragen — `Period.subPeriodIds`,
 * strukturell wie `Group.subgroupIds`, aber mit SINGLE-PARENT-Constraint:
 * eine Phase hängt an höchstens einer Mutter-Periode (Chronologie ist eine
 * Ordnung, kein DAG).
 *
 * ── Warum eine eigene Skala? ────────────────────────────────────────────
 * Vor den Phasen war die Chronologie schlicht `period.allIds` mit Index 0 =
 * jüngste; JEDE Index-Rechnung im Projekt hängt daran (Schranken in
 * periodValidation, Zonen/Partitionen in periodZones, der Balken-Einschub
 * in carvePeriodBands, die Bänder in periodBands). Mit Phasen ist eine
 * Periode kein Punkt mehr, sondern ein BEREICH.
 *
 * Deshalb: die Rechen-Skala sind die BLÄTTER des Baums in chronologischer
 * Reihenfolge — „Slots". Eine phasenlose Periode ist selbst ein Blatt und
 * belegt genau einen Slot; eine Periode MIT Phasen belegt das Intervall
 * ihrer Phasen-Slots. Jeder Knoten (Periode wie Phase) bekommt so ein
 * Intervall `[lo, hi]` auf der Slot-Skala:
 *
 *      Slots:      0      1      2      3      4      5
 *      Blätter:   [A]   [B1]   [B2]   [B3]   [C1]   [C2]
 *      Perioden:   A     +------ B ------+   +--- C ---+
 *      span(A)  = [0,0]   span(B) = [1,3]     span(C) = [4,5]
 *      span(B2) = [2,2]
 *
 * Für Projekte OHNE Phasen ist jede Periode ein Blatt, `slots` ist identisch
 * mit `allIds` und `span` bildet jeden Index auf sich selbst ab — die
 * bestehende Rechnung bleibt damit Zahl für Zahl dieselbe (Rückwärts-
 * kompatibilität ohne Sonderfall im Code).
 *
 * ── Semantik der Intervalle in der Schranken-Rechnung ───────────────────
 * Eine SU, die direkt an einer Periode MIT Phasen hängt, ist „irgendwo in
 * B" (Entscheidung 2026-07-27: beides erlaubt, Periode wie Phase).
 * Für ihre Nachbarn ist das die SCHWÄCHSTE Aussage, die noch stimmt:
 *   - nach unten (Nachfahren sind älter): sie müssen mindestens `lo` sein,
 *   - nach oben  (Vorfahren sind jünger): sie dürfen höchstens `hi` sein.
 * Deshalb propagiert `lo` abwärts und `hi` aufwärts (s. computePeriodBounds).
 */

import type { ID, Period } from '../types/domain';
import { RULES_NONE } from './rulesEngine';
import { nativeBuildPeriodChronology, nativeCanAddSubPeriod, nativePeriodLinkCandidate } from './rulesPeriods';

export interface PeriodSpan {
    /** Erster belegter Slot (jüngster). */
    lo: number;
    /** Letzter belegter Slot (ältester). */
    hi: number;
}

export interface PeriodTreeNode {
    id: ID;
    /** 0 = oberste Ebene (Periode), 1 = Phase, 2 = Unter-Phase … */
    depth: number;
    /** Mutter-Periode, falls es eine Phase ist. */
    parentId?: ID;
    /** Direkte Phasen in chronologischer Reihenfolge. */
    childIds: ID[];
    /** Nicht datierend — selbst oder über eine Mutter (kein Slot, kein Band). */
    undated?: boolean;
}

export interface PeriodChronology {
    /**
     * Chronologisch geordnete BLÄTTER (Phasen bzw. phasenlose Perioden) —
     * die Skala, auf der alle Index-Rechnungen laufen. Index 0 = jüngste.
     */
    slots: ID[];
    /** Jede Periode UND jede Phase → ihr Intervall auf der Slot-Skala. */
    span: Map<ID, PeriodSpan>;
    /** Phase → Mutter-Periode. */
    parentOf: Map<ID, ID>;
    /**
     * Alle Knoten in Anzeige-Reihenfolge (Preorder: Periode, dann ihre
     * Phasen) mit Tiefe — Grundlage der Baum-Darstellung im Editor.
     */
    flat: PeriodTreeNode[];
    /** Knoten ohne Slot (nicht datierend, samt Phasen) — stehen in `flat`, nicht in `span`. */
    undated: Set<ID>;
    /**
     * Verknüpfte Subphasen (`Period.linkedToNext`, 2026-10-08): Phase → ihr
     * gültiger Partner (nächste Phase gleicher Tiefe in der Vorordnung).
     * Nur Einträge, deren Partner die Regeln der Engine erfüllt.
     */
    linkNext: Map<ID, ID>;
    /** Phase → alle Phasen ihrer Verknüpfungs-Klasse (Vorordnung), nur für verknüpfte. */
    linkClassOf: Map<ID, ID[]>;
    /**
     * Verknüpfte Phase → Vereinigung der Spannen ihrer Klasse. NUR für
     * Datierungsschranken (Engine: „Phase: ihr Block samt Subphasen und
     * Verknüpfung", `boundSlot`). Zuweisungen rechnen mit `span` — seit
     * layer-engine 3.0.0 behält jede Klassen-Phase ihre eigenen Zellen.
     */
    linkSpan: Map<ID, PeriodSpan>;
}

/**
 * Baut die Chronologie aus den Perioden und der Reihenfolge `allIds`.
 *
 * `allIds` bleibt die maßgebliche Reihenfolge — sie enthält Perioden UND
 * Phasen. Wurzeln sind alle Knoten, die in keinem `subPeriodIds` vorkommen;
 * ihre Reihenfolge untereinander (und die der Phasen) folgt `allIds`.
 * Zyklen und Mehrfach-Elternschaft werden defensiv aufgelöst (erster
 * Elternteil gewinnt) — der Slice verhindert sie, Altdaten und Importe
 * dürfen aber nicht zum Absturz führen.
 */
export function buildPeriodChronology(periods: Period[], allIds: ID[]): PeriodChronology {
    const native = nativeBuildPeriodChronology(periods, allIds);
    return native !== RULES_NONE ? native : buildPeriodChronologyTs(periods, allIds);
}

/** TypeScript-Fassung (Rückfall ohne Regelmodul, Vorlage des Vergleichstests). */
export function buildPeriodChronologyTs(periods: Period[], allIds: ID[]): PeriodChronology {
    const byId = new Map(periods.map(p => [p.id, p]));
    // Reihenfolge: erst wie in allIds, dann eventuelle Nachzügler.
    const order: ID[] = [];
    const seenOrder = new Set<ID>();
    for (const id of allIds) {
        if (byId.has(id) && !seenOrder.has(id)) { order.push(id); seenOrder.add(id); }
    }
    for (const p of periods) {
        if (!seenOrder.has(p.id)) { order.push(p.id); seenOrder.add(p.id); }
    }
    const rank = new Map(order.map((id, i) => [id, i]));

    // Eltern-Zuordnung (erster Treffer gewinnt — Single-Parent).
    const parentOf = new Map<ID, ID>();
    for (const id of order) {
        for (const childId of byId.get(id)?.subPeriodIds ?? []) {
            if (!byId.has(childId) || childId === id) continue;
            if (!parentOf.has(childId)) parentOf.set(childId, id);
        }
    }
    // Zyklen kappen: ein Knoten darf nicht sein eigener Vorfahr sein.
    for (const [child] of [...parentOf]) {
        const seen = new Set<ID>([child]);
        let cur = parentOf.get(child);
        while (cur !== undefined) {
            if (seen.has(cur)) { parentOf.delete(child); break; }
            seen.add(cur);
            cur = parentOf.get(cur);
        }
    }

    const childIdsOf = (id: ID): ID[] =>
        (byId.get(id)?.subPeriodIds ?? [])
            .filter(c => byId.has(c) && parentOf.get(c) === id)
            .sort((a, b) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0));

    const roots = order.filter(id => !parentOf.has(id));

    const slots: ID[] = [];
    const span = new Map<ID, PeriodSpan>();
    const flat: PeriodTreeNode[] = [];
    const undated = new Set<ID>();

    const walk = (id: ID, depth: number, inheritedUndated = false) => {
        const children = childIdsOf(id);
        // Nicht datierend (2026-10-06): bleibt im Baum (Editor, Zuweisung),
        // bekommt aber keinen Slot — die Mitglieder sind für jede Index-
        // Rechnung unzugewiesen. Vererbt sich auf die Phasen.
        const un = inheritedUndated || byId.get(id)?.undated === true;
        flat.push({ id, depth, parentId: parentOf.get(id), childIds: children, ...(un ? { undated: true } : {}) });
        if (un) {
            undated.add(id);
            for (const c of children) walk(c, depth + 1, true);
            return;
        }
        if (children.length === 0) {
            const i = slots.length;
            slots.push(id);
            span.set(id, { lo: i, hi: i });
            return;
        }
        const lo = slots.length;
        for (const c of children) walk(c, depth + 1);
        span.set(id, { lo, hi: slots.length - 1 });
    };
    for (const r of roots) walk(r, 0);

    // Verknüpfte Subphasen: Partner bestimmen, Klassen bilden. Seit
    // layer-engine 3.0.0 PHASENERHALTEND: jede Klassen-Phase behält ihre
    // Spanne (`span` unverändert), nur die Lücke zwischen den Blöcken entfällt
    // in der Zeichnung. Die Vereinigung gilt allein für Schranken (`linkSpan`).
    const linkNext = new Map<ID, ID>();
    for (const n of flat) {
        if (byId.get(n.id)?.linkedToNext !== true) continue;
        const b = linkPartnerInFlat(flat, n.id, parentOf);
        if (b) linkNext.set(n.id, b);
    }
    const linkClassOf = new Map<ID, ID[]>();
    const linkSpan = new Map<ID, PeriodSpan>();
    if (linkNext.size > 0) {
        const linkedFrom = new Set(linkNext.values());
        for (const n of flat) {
            if (!linkNext.has(n.id) || linkedFrom.has(n.id)) continue; // Kettenanfang
            const cls: ID[] = [n.id];
            let cur = linkNext.get(n.id);
            while (cur !== undefined && !cls.includes(cur)) { cls.push(cur); cur = linkNext.get(cur); }
            let lo = Infinity, hi = -Infinity;
            for (const id of cls) {
                const s = span.get(id);
                if (s) { lo = Math.min(lo, s.lo); hi = Math.max(hi, s.hi); }
            }
            for (const id of cls) {
                linkClassOf.set(id, cls);
                if (lo <= hi) linkSpan.set(id, { lo, hi });
            }
        }
    }

    return { slots, span, parentOf, flat, undated, linkNext, linkClassOf, linkSpan };
}

/**
 * Partner einer verknüpften Phase nach den Regeln der Engine (layer-engine
 * 2.11.0, `linkedPhases`): die nächste Phase GLEICHER Tiefe derselben Periode
 * in der Vorordnung; dazwischen nur Subphasen von `id` oder Vorfahren des
 * Partners. Perioden (Tiefe 0) und nicht datierende Knoten haben keinen.
 */
function linkPartnerInFlat(flat: PeriodTreeNode[], id: ID, parentOf: Map<ID, ID>): ID | undefined {
    const i = flat.findIndex(n => n.id === id);
    const a = flat[i];
    if (!a || a.depth < 1 || a.undated) return undefined;
    let j = i + 1;
    while (j < flat.length && flat[j].depth > a.depth) j++; // eigene Subphasen
    const between: ID[] = [];
    for (; j < flat.length; j++) {
        const n = flat[j];
        if (n.depth === 0) return undefined;                  // andere Periode
        if (n.depth === a.depth) {
            if (n.undated) return undefined;
            const anc = new Set<ID>();
            for (let c = parentOf.get(n.id); c !== undefined && !anc.has(c); c = parentOf.get(c)) anc.add(c);
            return between.every(x => anc.has(x)) ? n.id : undefined;
        }
        if (n.depth > a.depth) return undefined;              // fremde Subphase
        between.push(n.id);
    }
    return undefined;
}

/** Möglicher Partner, falls `id` verknüpft würde (Editor) — unabhängig vom Flag. */
export function periodLinkCandidate(chrono: PeriodChronology, id: ID): ID | undefined {
    const native = nativePeriodLinkCandidate(chrono, id);
    return native !== RULES_NONE ? native : periodLinkCandidateTs(chrono, id);
}

/** TypeScript-Fassung von `periodLinkCandidate`. */
export function periodLinkCandidateTs(chrono: PeriodChronology, id: ID): ID | undefined {
    return linkPartnerInFlat(chrono.flat, id, chrono.parentOf);
}

/** Ids aller nicht datierenden Knoten samt ihrer Phasen (ohne Chronologie-Bau). */
export function undatedPeriodIds(periods: readonly Pick<Period, 'id' | 'subPeriodIds' | 'undated'>[]): Set<ID> {
    const byId = new Map(periods.map(p => [p.id, p]));
    const out = new Set<ID>();
    const stack = periods.filter(p => p.undated).map(p => p.id);
    while (stack.length > 0) {
        const id = stack.pop()!;
        if (out.has(id)) continue;
        out.add(id);
        stack.push(...(byId.get(id)?.subPeriodIds ?? []));
    }
    return out;
}

/**
 * Perioden ohne die nicht datierenden (samt Phasen); Verweise darauf in
 * `subPeriodIds` werden entfernt. Für Engine-Übergabe und Prüfbericht.
 */
export function withoutUndatedPeriods<T extends Pick<Period, 'id' | 'subPeriodIds' | 'undated'>>(periods: readonly T[]): T[] {
    const un = undatedPeriodIds(periods);
    if (un.size === 0) return [...periods];
    return periods
        .filter(p => !un.has(p.id))
        .map(p => (p.subPeriodIds?.some(c => un.has(c)) ? { ...p, subPeriodIds: p.subPeriodIds.filter(c => !un.has(c)) } : p));
}

/** Intervall eines Knotens; unbekannte ids liefern undefined. */
export function spanOf(chrono: PeriodChronology, id: ID | undefined): PeriodSpan | undefined {
    return id === undefined ? undefined : chrono.span.get(id);
}

/** Alle (transitiven) Nachfahren eines Knotens — Phasen, Unter-Phasen, … */
export function descendantIds(chrono: PeriodChronology, id: ID): ID[] {
    const byId = new Map(chrono.flat.map(n => [n.id, n]));
    const out: ID[] = [];
    const stack = [...(byId.get(id)?.childIds ?? [])];
    while (stack.length) {
        const cur = stack.pop()!;
        out.push(cur);
        stack.push(...(byId.get(cur)?.childIds ?? []));
    }
    return out;
}

/** Kette von der Wurzel bis zum Knoten (inklusive) — für Beschriftungen „B · B2". */
export function ancestryOf(chrono: PeriodChronology, id: ID): ID[] {
    const chain: ID[] = [id];
    let cur = chrono.parentOf.get(id);
    const guard = new Set<ID>([id]);
    while (cur !== undefined && !guard.has(cur)) {
        chain.unshift(cur);
        guard.add(cur);
        cur = chrono.parentOf.get(cur);
    }
    return chain;
}

/**
 * Darf `childId` Phase von `parentId` werden? Verhindert Selbstbezug,
 * Zyklen, Doppel-Elternschaft und Dubletten — Gegenstück zu
 * `canAddSubgroup` im Gruppen-Editor.
 */
export function canAddSubPeriod(
    periods: Period[],
    parentId: ID,
    childId: ID,
): { ok: true } | { ok: false; reason: 'self' | 'already-child' | 'has-parent' | 'cycle' | 'unknown' } {
    const native = nativeCanAddSubPeriod(periods, parentId, childId);
    return native !== RULES_NONE ? native : canAddSubPeriodTs(periods, parentId, childId);
}

/** TypeScript-Fassung von `canAddSubPeriod`. */
export function canAddSubPeriodTs(
    periods: Period[],
    parentId: ID,
    childId: ID,
): { ok: true } | { ok: false; reason: 'self' | 'already-child' | 'has-parent' | 'cycle' | 'unknown' } {
    if (parentId === childId) return { ok: false, reason: 'self' };
    const byId = new Map(periods.map(p => [p.id, p]));
    const parent = byId.get(parentId);
    const child = byId.get(childId);
    if (!parent || !child) return { ok: false, reason: 'unknown' };
    if ((parent.subPeriodIds ?? []).includes(childId)) return { ok: false, reason: 'already-child' };
    for (const p of periods) {
        if (p.id !== parentId && (p.subPeriodIds ?? []).includes(childId)) {
            return { ok: false, reason: 'has-parent' };
        }
    }
    // Zyklus: ist parent ein Nachfahr von child?
    const stack = [...(child.subPeriodIds ?? [])];
    const seen = new Set<ID>();
    while (stack.length) {
        const cur = stack.pop()!;
        if (cur === parentId) return { ok: false, reason: 'cycle' };
        if (seen.has(cur)) continue;
        seen.add(cur);
        stack.push(...(byId.get(cur)?.subPeriodIds ?? []));
    }
    return { ok: true };
}
