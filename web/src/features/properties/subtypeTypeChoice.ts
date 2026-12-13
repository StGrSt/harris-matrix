/**
 * Gemerkte Typ-Wahl für mehrdeutige Subtypen (2026-11-12, „Merken"-Option):
 * Subtyp (klein geschrieben) → Typ-Name. Je Browser (localStorage), kein
 * Projekt-Datum. Eine Wahl, deren Typ den Subtyp nicht mehr führt, wird
 * ignoriert (der Aufrufer prüft gegen die aktuellen Kandidaten).
 */
const KEY = 'hma-subtype-type-choice';

function read(): Record<string, string> {
    try {
        const raw = localStorage.getItem(KEY);
        const parsed: unknown = raw ? JSON.parse(raw) : {};
        if (!parsed || typeof parsed !== 'object') return {};
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
            if (typeof v === 'string') out[k] = v;
        }
        return out;
    } catch {
        return {};
    }
}

export function rememberedTypeOf(subtype: string): string | undefined {
    return read()[subtype.trim().toLowerCase()];
}

export function rememberTypeOf(subtype: string, typeName: string): void {
    try {
        const all = read();
        all[subtype.trim().toLowerCase()] = typeName;
        localStorage.setItem(KEY, JSON.stringify(all));
    } catch {
        /* Speicher verweigert — dann wird eben wieder gefragt. */
    }
}
