/**
 * Externe Kennungen aus einer zweispaltigen Tabelle (2026-10-29:
 * „Mapping" für den Join mit GIS-Flächen — SU-Name ; Fremdschlüssel).
 * Rein, ohne Store: plant, welche SUs welche Kennung bekommen.
 *
 * Erste Spalte = SU-Name, zweite = externe Kennung. Eine Kopfzeile wird
 * erkannt, wenn ihre erste Zelle keinen SU-Namen trifft. Namen werden erst
 * exakt, dann ohne Groß/Klein verglichen (nur, wenn eindeutig). Leere
 * Kennungen werden übersprungen (keine Löschung per CSV).
 */

import { SU_EXTERNAL_ID_MAX_LEN, type ID, type SU } from '../types/domain';

export interface ExternalIdPlan {
    updates: { id: ID; name: string; externalId: string }[];
    /** SU-Namen der Tabelle, die es im Projekt nicht gibt. */
    unknown: string[];
    /** Zeilen, deren Kennung schon genau so gesetzt ist. */
    unchanged: number;
    /** Zeilen ohne Kennung (übersprungen). */
    empty: number;
    /** Kennungen, die nach der Übernahme an mehr als einer SU hängen. */
    duplicateKeys: string[];
    headerSkipped: boolean;
}

export function planExternalIdImport(
    table: { headers: string[]; rows: string[][] },
    sus: SU[],
): ExternalIdPlan {
    const exact = new Map<string, SU>();
    const lower = new Map<string, SU | null>();
    for (const s of sus) {
        if (!exact.has(s.name)) exact.set(s.name, s);
        const l = s.name.toLowerCase();
        lower.set(l, lower.has(l) ? null : s);
    }
    const find = (raw: string): SU | undefined => {
        const name = raw.trim();
        if (!name) return undefined;
        return exact.get(name) ?? lower.get(name.toLowerCase()) ?? undefined;
    };

    const firstCell = (table.headers[0] ?? '').trim();
    const headerIsData = firstCell.length > 0 && find(firstCell) !== undefined;
    const rows = headerIsData ? [table.headers, ...table.rows] : table.rows;

    const plan: ExternalIdPlan = { updates: [], unknown: [], unchanged: 0, empty: 0, duplicateKeys: [], headerSkipped: !headerIsData && table.headers.length > 0 };
    const seenUpdate = new Set<ID>();
    const unknownSet = new Set<string>();
    for (const r of rows) {
        const name = (r[0] ?? '').trim();
        if (!name) continue;
        const su = find(name);
        if (!su) { unknownSet.add(name); continue; }
        const key = (r[1] ?? '').trim().slice(0, SU_EXTERNAL_ID_MAX_LEN);
        if (!key) { plan.empty++; continue; }
        if (su.externalId === key) { plan.unchanged++; continue; }
        if (seenUpdate.has(su.id)) continue; // erste Zeile je SU gilt
        seenUpdate.add(su.id);
        plan.updates.push({ id: su.id, name: su.name, externalId: key });
    }
    plan.unknown = [...unknownSet];

    // Doppelte Schlüssel nach der Übernahme — für den Join ein Problem, aber
    // keine Sperre: die Meldung nennt sie.
    const after = new Map<string, number>();
    const planned = new Map(plan.updates.map(u => [u.id, u.externalId]));
    for (const s of sus) {
        const k = planned.get(s.id) ?? s.externalId;
        if (k) after.set(k, (after.get(k) ?? 0) + 1);
    }
    plan.duplicateKeys = [...after].filter(([, n]) => n > 1).map(([k]) => k).sort((a, b) => a.localeCompare(b));
    return plan;
}
