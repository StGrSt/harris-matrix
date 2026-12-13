import type { ID, ZeitlosBounds } from '../types/domain';
import type { PeriodChronology } from './periodTree';
import { boundSlot, type PeriodBounds } from './periodValidation';
import { RULES_NONE } from './rulesEngine';
import { nativeBoundPeriodForSlot, nativeBoundsFromSlots, nativeBoundsInterval, nativeCheckGroupBounds, nativeImplicitGroupBounds } from './rulesPeriods';

/**
 * IMPLIZITE SCHRANKEN (2026-11-19: „Schranken implizit setzen" für SUs;
 * Zeitlosgruppen bekommen sie beim Anlegen): aus den Relationen zu datierten
 * Nachbarn und aus vorhandenen Schranken folgt für jede SU ein Bereich auf
 * der Slot-Skala (`computePeriodBounds`: `younger` = jüngster, `older` =
 * ältester erlaubter Slot). Dieses Modul übersetzt Slots zurück in
 * Schranken-Angaben („älter/gleich P", „jünger/gleich Q") und rechnet den
 * Bereich einer Zeitlosgruppe aus ihren Mitgliedern.
 *
 * Seiten: die JÜNGERE Schranke ist „älter/gleich" (`olderOrEqualPeriodId`,
 * obere Grenze im Graphen), die ÄLTERE ist „jünger/gleich"
 * (`youngerOrEqualPeriodId`, untere Grenze).
 */

/** Bereich auf der Slot-Skala: `lo` = jüngster, `hi` = ältester erlaubter Slot. */
export interface SlotInterval {
    lo: number;
    hi: number;
}

/**
 * Periode/Phase, deren NICHT strenge Schranke genau `slot` ergibt — die
 * höchste Ebene, die dasselbe aussagt („älter/gleich B" statt „älter/gleich
 * B1", wenn B1 die jüngste Phase von B ist). Kein Treffer (Slot außerhalb der
 * Skala, verknüpfte Phase mitten in ihrer Klasse) → undefined.
 */
export function boundPeriodForSlot(chrono: PeriodChronology, side: 'younger' | 'older', slot: number): ID | undefined {
    const native = nativeBoundPeriodForSlot(chrono, side, slot);
    return native !== RULES_NONE ? native : boundPeriodForSlotTs(chrono, side, slot);
}

/** TypeScript-Fassung von `boundPeriodForSlot`. */
export function boundPeriodForSlotTs(chrono: PeriodChronology, side: 'younger' | 'older', slot: number): ID | undefined {
    const leaf = chrono.slots[slot];
    if (leaf === undefined) return undefined;
    const chain: ID[] = [leaf];
    const seen = new Set<ID>(chain);
    for (let cur = chrono.parentOf.get(leaf); cur !== undefined && !seen.has(cur); cur = chrono.parentOf.get(cur)) {
        chain.push(cur);
        seen.add(cur);
    }
    for (let i = chain.length - 1; i >= 0; i--) {
        if (boundSlot(chrono, side, chain[i], false) === slot) return chain[i];
    }
    return undefined;
}

/** Bereich einer Schranken-Angabe; offene Seiten reichen bis zum Skalen-Rand. */
export function boundsInterval(bounds: ZeitlosBounds | undefined, chrono: PeriodChronology): SlotInterval {
    const native = nativeBoundsInterval(bounds, chrono);
    return native !== RULES_NONE ? native : boundsIntervalTs(bounds, chrono);
}

/** TypeScript-Fassung von `boundsInterval`. */
export function boundsIntervalTs(bounds: ZeitlosBounds | undefined, chrono: PeriodChronology): SlotInterval {
    const lo = boundSlot(chrono, 'older', bounds?.olderOrEqualPeriodId, bounds?.olderBoundStrict);
    const hi = boundSlot(chrono, 'younger', bounds?.youngerOrEqualPeriodId, bounds?.youngerBoundStrict);
    return { lo: lo ?? 0, hi: hi ?? chrono.slots.length - 1 };
}

/** Slot-Bereich → Schranken-Angabe (nicht streng); nicht darstellbare Seiten bleiben offen. */
export function boundsFromSlots(chrono: PeriodChronology, lo: number | null, hi: number | null): ZeitlosBounds | undefined {
    const native = nativeBoundsFromSlots(chrono, lo, hi);
    return native !== RULES_NONE ? native : boundsFromSlotsTs(chrono, lo, hi);
}

/** TypeScript-Fassung von `boundsFromSlots`. */
export function boundsFromSlotsTs(chrono: PeriodChronology, lo: number | null, hi: number | null): ZeitlosBounds | undefined {
    const out: ZeitlosBounds = {};
    if (lo !== null) {
        const id = boundPeriodForSlotTs(chrono, 'older', lo);
        if (id !== undefined) out.olderOrEqualPeriodId = id;
    }
    if (hi !== null) {
        const id = boundPeriodForSlotTs(chrono, 'younger', hi);
        if (id !== undefined) out.youngerOrEqualPeriodId = id;
    }
    return out.olderOrEqualPeriodId === undefined && out.youngerOrEqualPeriodId === undefined ? undefined : out;
}

/**
 * Implizite Schranken einer ZEITLOSGRUPPE: der Bereich, der die Bereiche
 * ALLER Mitglieder umfasst (jüngste jüngere Schranke, älteste ältere). Hat
 * ein Mitglied auf einer Seite keine Schranke, bleibt die Seite offen.
 */
export function implicitGroupBounds(
    memberIds: readonly ID[],
    suBounds: ReadonlyMap<ID, PeriodBounds>,
    chrono: PeriodChronology,
): ZeitlosBounds | undefined {
    const native = nativeImplicitGroupBounds(memberIds, suBounds, chrono);
    return native !== RULES_NONE ? native : implicitGroupBoundsTs(memberIds, suBounds, chrono);
}

/** TypeScript-Fassung von `implicitGroupBounds`. */
export function implicitGroupBoundsTs(
    memberIds: readonly ID[],
    suBounds: ReadonlyMap<ID, PeriodBounds>,
    chrono: PeriodChronology,
): ZeitlosBounds | undefined {
    if (memberIds.length === 0 || chrono.slots.length === 0) return undefined;
    let lo: number | null = Infinity;
    let hi: number | null = -Infinity;
    for (const id of memberIds) {
        const b = suBounds.get(id);
        if (lo !== null) lo = b?.younger == null ? null : Math.min(lo, b.younger);
        if (hi !== null) hi = b?.older == null ? null : Math.max(hi, b.older);
    }
    return boundsFromSlotsTs(chrono, lo, hi);
}

export type GroupBoundsCheck =
    | { valid: true }
    /** Jüngere Schranke liegt unter der älteren — der Bereich ist leer. */
    | { valid: false; reason: 'empty' }
    /** Das Mitglied kann nach seinen Relationen/Schranken nicht in diesem Bereich liegen. */
    | { valid: false; reason: 'member'; suId: ID };

/**
 * Schranken einer Zeitlosgruppe prüfen (der User darf den impliziten Bereich
 * VERKLEINERN): der Bereich darf nicht leer sein und muss den Bereich jedes
 * Mitglieds noch schneiden.
 */
export function checkGroupBounds(
    bounds: ZeitlosBounds | undefined,
    memberIds: readonly ID[],
    suBounds: ReadonlyMap<ID, PeriodBounds>,
    chrono: PeriodChronology,
): GroupBoundsCheck {
    const native = nativeCheckGroupBounds(bounds, memberIds, suBounds, chrono);
    return native !== RULES_NONE ? native : checkGroupBoundsTs(bounds, memberIds, suBounds, chrono);
}

/** TypeScript-Fassung von `checkGroupBounds`. */
export function checkGroupBoundsTs(
    bounds: ZeitlosBounds | undefined,
    memberIds: readonly ID[],
    suBounds: ReadonlyMap<ID, PeriodBounds>,
    chrono: PeriodChronology,
): GroupBoundsCheck {
    if (!bounds || chrono.slots.length === 0) return { valid: true };
    const g = boundsIntervalTs(bounds, chrono);
    if (g.lo > g.hi) return { valid: false, reason: 'empty' };
    for (const id of memberIds) {
        const b = suBounds.get(id);
        const lo = Math.max(g.lo, b?.younger ?? 0);
        const hi = Math.min(g.hi, b?.older ?? chrono.slots.length - 1);
        if (lo > hi) return { valid: false, reason: 'member', suId: id };
    }
    return { valid: true };
}

/** Schranken-Angabe bereinigen: Strenge nur mit Periode; ohne jede Periode → undefined. */
export function cleanZeitlosBounds(b: ZeitlosBounds | undefined): ZeitlosBounds | undefined {
    if (!b) return undefined;
    const out: ZeitlosBounds = {};
    if (b.olderOrEqualPeriodId) {
        out.olderOrEqualPeriodId = b.olderOrEqualPeriodId;
        if (b.olderBoundStrict) out.olderBoundStrict = true;
    }
    if (b.youngerOrEqualPeriodId) {
        out.youngerOrEqualPeriodId = b.youngerOrEqualPeriodId;
        if (b.youngerBoundStrict) out.youngerBoundStrict = true;
    }
    return out.olderOrEqualPeriodId === undefined && out.youngerOrEqualPeriodId === undefined ? undefined : out;
}
