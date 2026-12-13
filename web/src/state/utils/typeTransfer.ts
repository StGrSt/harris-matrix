/**
 * TYPEN AUS ANDEREM PROJEKT ÜBERNEHMEN (2026-11-19, Anlass: nach „Speichern
 * unter" in der Kopie Typen angelegt und SUs zugeordnet, die jetzt im
 * Original gebraucht werden). Rein, ohne Store: Quelle = Schnappschuss des
 * anderen Projekts, Ziel = SUs des offenen Projekts. Zuordnung über den
 * SU-Namen (getrimmt, ohne Groß/Klein) — „Speichern unter" vergibt neue Ids.
 *
 * Modi:
 *   - 'defs'    nur das Typen-Menü übernehmen, keine Zuordnung zu SUs
 *   - 'fill'    nur SUs zuordnen, die noch weder Typ noch Subtyp haben
 *   - 'replace' alle passenden SUs auf Typ/Subtyp der Quelle setzen
 * „Ohne Typ" = kein `type` oder der Altwert 'other' (liest sich gleich).
 */
import type { ProjectSnapshot, SU } from '../types/domain';
import type { CandidateTypes } from './entityMerge';

export type TypeTransferMode = 'defs' | 'fill' | 'replace';

export interface TypeTransferChange {
    id: string;
    type: string;
    subtype?: string;
}

export interface TypeTransferPlan {
    /** Typ-Definitionen der Quelle (fehlende werden angelegt). */
    defs: CandidateTypes[];
    /** SUs der Quelle mit Typ. */
    sourceTyped: number;
    /** Davon im Ziel gefunden. */
    matched: number;
    /** Änderungen je Modus. */
    fill: TypeTransferChange[];
    replace: TypeTransferChange[];
    /** Typisierte SU-Namen der Quelle, die es im Ziel nicht gibt. */
    missing: string[];
}

const key = (name: string) => name.trim().toLowerCase();
const hasType = (su: Pick<SU, 'type' | 'subtype'>) => (!!su.type && su.type !== 'other') || !!su.subtype;

export function planTypeTransfer(source: ProjectSnapshot, targetSus: readonly SU[]): TypeTransferPlan {
    // Typ-Menü der Quelle; fehlt es (Bestand), die von ihren SUs benutzten Typen.
    let defs: CandidateTypes[];
    if (source.suTypes && source.suTypes.length > 0) {
        defs = source.suTypes.map(d => ({
            name: d.name,
            shape: d.shape,
            color: d.color,
            subtypes: (d.subtypes ?? []).map(s => ({ name: s.name, shape: s.shape, color: s.color })),
        }));
    } else {
        const byType = new Map<string, Set<string>>();
        for (const su of source.sus) {
            if (!su.type || su.type === 'other') continue;
            const set = byType.get(su.type) ?? new Set<string>();
            if (su.subtype) set.add(su.subtype);
            byType.set(su.type, set);
        }
        defs = [...byType.entries()].map(([name, subs]) => ({ name, subtypes: [...subs].map(n => ({ name: n })) }));
    }

    const targetByName = new Map<string, SU>();
    for (const su of targetSus) if (!targetByName.has(key(su.name))) targetByName.set(key(su.name), su);

    const fill: TypeTransferChange[] = [];
    const replace: TypeTransferChange[] = [];
    const missing: string[] = [];
    let sourceTyped = 0;
    let matched = 0;
    for (const src of source.sus) {
        if (!src.type || src.type === 'other') continue;
        sourceTyped++;
        const tgt = targetByName.get(key(src.name));
        if (!tgt) { missing.push(src.name); continue; }
        matched++;
        const change: TypeTransferChange = { id: tgt.id, type: src.type, ...(src.subtype ? { subtype: src.subtype } : {}) };
        const same = tgt.type === src.type && (tgt.subtype ?? '') === (src.subtype ?? '');
        if (!same) replace.push(change);
        if (!hasType(tgt)) fill.push(change);
    }
    missing.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    return { defs, sourceTyped, matched, fill, replace, missing };
}
