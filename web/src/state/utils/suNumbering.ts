/**
 * SU-NUMMERN (2026-12-01: ein Kontingent von 1000 SUs, durchnummeriert — auch,
 * wenn die SUs einer Matrix erst bei 2000 beginnen).
 *
 * Grundsatz: das KONTINGENT ist eine Anzahl (`SU_LIMIT`), der NUMMERNBEREICH
 * ergibt sich aus den vorhandenen SUs — es gibt keine Einstellung, die den
 * Daten widersprechen könnte. Ein Projekt beginnt mit einer frei gewählten
 * ersten Nummer (`initialSuNames`), bestehende Nummern werden blockweise
 * verschoben (`planRenumber`), und die Wähler bieten die freien Nummern des
 * Bereichs an (`freeSuNumbers`). Rein, ohne Store.
 */
import type { ID } from '../types/domain';

/** Größte SU-Nummer, mit der gerechnet wird (9 Stellen). */
export const SU_NUMBER_MAX = 999_999_999;

/** Zahl eines rein numerischen SU-Namens („007" zählt als 7), sonst null. */
export function suNumber(name: string): number | null {
    return /^\d{1,9}$/.test(name) ? parseInt(name, 10) : null;
}

/** Namen der SUs eines neuen Projekts: `count` Nummern ab `start`. */
export function initialSuNames(start: number, count: number): string[] {
    const out: string[] = [];
    for (let i = 0; i < count; i++) out.push(String(start + i));
    return out;
}

/**
 * Freie Nummern des Projekts: `gaps` = Lücken zwischen kleinster und größter
 * vorhandener Nummer (höchstens `limit`), `following` = die Nummern nach der
 * größten, bis das Kontingent `limit` voll ist. Ohne numerische SU beginnt
 * `following` bei 1.
 */
export function freeSuNumbers(names: readonly string[], limit: number): { gaps: number[]; following: number[] } {
    const taken = new Set<number>();
    let lo = Infinity;
    let hi = -Infinity;
    for (const name of names) {
        const n = suNumber(name);
        if (n === null) continue;
        taken.add(n);
        if (n < lo) lo = n;
        if (n > hi) hi = n;
    }
    const gaps: number[] = [];
    if (taken.size > 0) {
        for (let n = lo; n <= hi && gaps.length < limit; n++) if (!taken.has(n)) gaps.push(n);
    }
    const room = Math.max(0, limit - names.length - gaps.length);
    const first = taken.size > 0 ? hi + 1 : 1;
    const following: number[] = [];
    for (let n = first; following.length < room && n <= SU_NUMBER_MAX; n++) following.push(n);
    return { gaps, following };
}

export interface RenumberPlan {
    /** Umbenennungen (nur SUs, deren Nummer sich ändert). */
    changes: { id: ID; name: string }[];
    /** Kleinste/größte betroffene Nummer vorher und nachher; null = keine SU im Bereich. */
    span: { from: number; to: number; newFrom: number; newTo: number } | null;
    /** Neue Nummern, die eine SU AUSSERHALB des Bereichs schon trägt. */
    clashes: string[];
    /** Neue Nummern unter 0 bzw. über `SU_NUMBER_MAX`. */
    outOfRange: boolean;
}

/**
 * Nummern-Block verschieben: jede SU mit Nummer in [`from`, `to`] bekommt
 * Nummer + (`newStart` − `from`) — Abstände und Lücken bleiben. Betroffen sind
 * nur Namen in Normalform („12", nicht „012" oder „12a").
 */
export function planRenumber(sus: readonly { id: ID; name: string }[], from: number, to: number, newStart: number): RenumberPlan {
    const offset = newStart - from;
    const changes: { id: ID; name: string }[] = [];
    const inBlock = new Set<ID>();
    let lo = Infinity;
    let hi = -Infinity;
    for (const su of sus) {
        const n = suNumber(su.name);
        if (n === null || String(n) !== su.name || n < from || n > to) continue;
        inBlock.add(su.id);
        if (n < lo) lo = n;
        if (n > hi) hi = n;
        if (offset !== 0) changes.push({ id: su.id, name: String(n + offset) });
    }
    if (inBlock.size === 0) return { changes: [], span: null, clashes: [], outOfRange: false };
    const span = { from: lo, to: hi, newFrom: lo + offset, newTo: hi + offset };
    const outOfRange = span.newFrom < 0 || span.newTo > SU_NUMBER_MAX;
    const fresh = new Set(changes.map(c => c.name));
    const clashes: string[] = [];
    for (const su of sus) {
        if (inBlock.has(su.id)) continue;
        const key = su.name.trim().toLowerCase();
        if (fresh.has(key)) clashes.push(su.name);
    }
    return { changes: outOfRange ? [] : changes, span, clashes, outOfRange };
}
