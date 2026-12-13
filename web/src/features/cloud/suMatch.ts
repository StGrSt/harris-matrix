/**
 * Vorschlag SU ↔ DXF-Layer-Name (2026-11-08) für den Mapping-Dialog. Reine
 * Funktionen, in Node testbar.
 *
 * Normalisierung: Kleinschreibung, Trenner (Leerzeichen, `_`, `-`, `.`, `/`)
 * raus, führendes „SE"/„SU"/„Befund"/„Schicht"/„Layer" raus, führende Nullen
 * vor Zahlen raus. Treffer: normalisierter Layer-Name = normalisierter SU-Name
 * oder externe Kennung. Mehrdeutig (zwei SUs gleich gut) → kein Vorschlag.
 */

export interface SuLike {
    id: string;
    name: string;
    externalId?: string;
}

export function normalizeName(s: string): string {
    let n = s.toLowerCase().replace(/[\s_\-./\\]+/g, '');
    n = n.replace(/^(se|su|befund|schicht|layer|obj|objekt)(?=\d)/, '');
    n = n.replace(/^0+(?=\d)/, '');
    return n;
}

/**
 * Normalisierter Name/externe Kennung → SU-Ids, einmal je SU-Liste gebaut
 * (2026-11-12: der DXF-Import ruckelte — vorher normalisierte jede Abfrage
 * ALLE SUs neu, die Muster-Suche fragt tausendfach).
 */
const indexCache = new WeakMap<readonly SuLike[], Map<string, Set<string>>>();

function suIndex(sus: readonly SuLike[]): Map<string, Set<string>> {
    let idx = indexCache.get(sus);
    if (idx) return idx;
    idx = new Map();
    const add = (key: string, id: string) => {
        if (!key) return;
        let s = idx!.get(key);
        if (!s) idx!.set(key, (s = new Set()));
        s.add(id);
    };
    for (const su of sus) {
        add(normalizeName(su.name), su.id);
        if (su.externalId) add(normalizeName(su.externalId), su.id);
    }
    indexCache.set(sus, idx);
    return idx;
}

/** SU zum bereits normalisierten Schlüssel; mehrdeutig/keine → null. */
export function suByNormalizedKey(key: string, sus: readonly SuLike[]): string | null {
    if (!key) return null;
    const hits = suIndex(sus).get(key);
    return hits && hits.size === 1 ? hits.values().next().value! : null;
}

export function suggestSu(layerName: string, sus: readonly SuLike[]): string | null {
    return suByNormalizedKey(normalizeName(layerName), sus);
}
