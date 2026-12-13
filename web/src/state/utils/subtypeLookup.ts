/**
 * SUBTYP → TYP (2026-11-12: gleich den Subtyp eingeben, der Typ
 * wird automatisch erkannt; kommt ein Subtyp in mehreren Typen vor, wird nach
 * dem Typ gefragt, mit Merken-Option). Rein, ohne Store.
 */
import type { SU, SuTypeDef } from '../types/domain';

/**
 * Typen (Namen aus dem Typen-Menü, in dessen Reihenfolge), zu denen ein
 * Subtyp gehört: gespeicherter Subtyp des Typs ODER an einer SU dieses Typs
 * vergeben (Altdaten vor dem Speichern der Subtypen). Vergleich ohne Groß-/
 * Kleinschreibung.
 */
export function typesOfSubtype(defs: readonly SuTypeDef[], sus: readonly SU[], subtype: string): string[] {
    const key = subtype.trim().toLowerCase();
    if (!key) return [];
    const used = new Set<string>();
    for (const s of sus) {
        if (s.type && s.subtype?.toLowerCase() === key) used.add(s.type.toLowerCase());
    }
    return defs
        .filter(d => used.has(d.name.toLowerCase()) || (d.subtypes ?? []).some(st => st.name.toLowerCase() === key))
        .map(d => d.name);
}

/** Alle bekannten Subtyp-Namen (Vorschläge, wenn kein Typ gewählt ist), sortiert, ohne Doppelte. */
export function allSubtypeNames(defs: readonly SuTypeDef[], sus: readonly SU[]): string[] {
    const typeNames = new Set(defs.map(d => d.name.toLowerCase()));
    const byKey = new Map<string, string>();
    for (const d of defs) for (const st of d.subtypes ?? []) if (!byKey.has(st.name.toLowerCase())) byKey.set(st.name.toLowerCase(), st.name);
    for (const s of sus) {
        if (s.subtype && s.type && typeNames.has(s.type.toLowerCase()) && !byKey.has(s.subtype.toLowerCase())) {
            byKey.set(s.subtype.toLowerCase(), s.subtype);
        }
    }
    return [...byKey.values()].sort((a, b) => a.localeCompare(b));
}
