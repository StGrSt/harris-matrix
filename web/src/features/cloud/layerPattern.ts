import { normalizeName, suByNormalizedKey, type SuLike } from './suMatch';

/**
 * MUSTER-ZUORDNUNG DXF-Layer → SU (2026-11-09): ist die erste Mapping-
 * Zeile z. B. cadLayer_12345_vf_SE_0012 → 12, werden alle ähnlichen Layer
 * auf gleiche Weise gemappt; aus einem markierten Bereich im Layer-
 * namen wird das nötige Mapping erkannt. Reine Funktionen, in Node
 * testbar.
 *
 * Ein Muster = der Text LINKS und RECHTS vom SU-Schlüssel im Beispielnamen.
 * Ziffernfolgen darin sind Platzhalter (`\d+`), damit laufende Nummern an
 * anderer Stelle (cadLayer_12346_…) nicht stören. Angewandt auf einen anderen
 * Layernamen liefert der eingeschlossene Teil den Schlüssel; die SU wird wie
 * in `suMatch` über den normalisierten Namen bzw. die externe Kennung
 * gefunden („SE 12", „0012", „se_12" → „12"). Mehrdeutig → keine.
 */

export interface LayerPattern {
    left: string;
    right: string;
    /** Anzeige: `cadLayer_#_vf_SE_⟨SU⟩`. */
    label: string;
}

const SEP = /[\s_\-./\\]+/;

function escape(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Literal → Regex-Quelltext, Ziffernfolgen als Platzhalter. */
function wild(s: string): string {
    return s.split(/(\d+)/).map((part, i) => (i % 2 === 1 ? '\\d+' : escape(part))).join('');
}

function toRegex(p: Pick<LayerPattern, 'left' | 'right'>): RegExp {
    return new RegExp(`^${wild(p.left)}(.+?)${wild(p.right)}$`);
}

function makePattern(left: string, right: string): LayerPattern {
    const show = (s: string) => s.replace(/\d+/g, '#');
    return { left, right, label: `${show(left)}⟨SU⟩${show(right)}` };
}

/** SU, deren normalisierter Name oder externe Kennung dem Schlüssel entspricht; mehrdeutig/keine → null. */
export function findSuByKey(key: string, sus: readonly SuLike[]): string | null {
    return suByNormalizedKey(normalizeName(key), sus);
}

/**
 * Muster aus einem Beispiel (Layername + gewählte SU): der kürzeste Abschnitt
 * aus ganzen Namensteilen (Trenner: Leerzeichen, `_`, `-`, `.`, `/`), der
 * normalisiert dem SU-Namen oder der externen Kennung gleicht. Null, wenn der
 * Name die SU nicht enthält.
 */
/** Namensteile (zwischen Trennern) mit Zeichenpositionen. */
function nameParts(layerName: string): { start: number; end: number }[] {
    const parts: { start: number; end: number }[] = [];
    const re = new RegExp(SEP.source, 'g');
    let last = 0;
    for (let m = re.exec(layerName); m; m = re.exec(layerName)) {
        if (m.index > last) parts.push({ start: last, end: m.index });
        last = m.index + m[0].length;
        if (m[0].length === 0) re.lastIndex++;
    }
    if (last < layerName.length) parts.push({ start: last, end: layerName.length });
    return parts;
}

/**
 * Muster RATEN ohne Beispiel-SU (Zauberstab ohne Markierung, 2026-11-09;
 * zieht die SU-Nummern aus den Layernamen, für alle ähnlichen,
 * einfach zu bedienen): Kandidaten sind die Namensteile mit
 * Ziffern; von rechts der erste, dessen Schlüssel eine SU trifft — sonst der
 * letzte Ziffern-Teil (die SUs der ANDEREN Layer werden dann trotzdem
 * gefunden). Null, wenn der Name keine Ziffer enthält.
 */
export function patternFromGuess(layerName: string, sus: readonly SuLike[]): LayerPattern | null {
    const parts = nameParts(layerName).filter(p => /\d/.test(layerName.slice(p.start, p.end)));
    if (parts.length === 0) return null;
    for (let i = parts.length - 1; i >= 0; i--) {
        const p = parts[i];
        if (findSuByKey(layerName.slice(p.start, p.end), sus)) return patternFromSpan(layerName, p.start, p.end);
    }
    const p = parts[parts.length - 1];
    return patternFromSpan(layerName, p.start, p.end);
}

export function patternFromExample(layerName: string, su: SuLike): LayerPattern | null {
    const keys = new Set([normalizeName(su.name), su.externalId ? normalizeName(su.externalId) : ''].filter(Boolean));
    if (keys.size === 0) return null;
    const parts = nameParts(layerName);
    // kürzeste Spanne zuerst: 1 Teil, dann 2, dann 3
    for (let len = 1; len <= Math.min(3, parts.length); len++) {
        for (let i = 0; i + len <= parts.length; i++) {
            const start = parts[i].start, end = parts[i + len - 1].end;
            if (keys.has(normalizeName(layerName.slice(start, end)))) return patternFromSpan(layerName, start, end);
        }
    }
    return null;
}

/** Muster aus einer markierten Spanne im Layernamen (Zeichen start…end). */
export function patternFromSpan(layerName: string, start: number, end: number): LayerPattern | null {
    const s = Math.max(0, Math.min(start, end)), e = Math.min(layerName.length, Math.max(start, end));
    if (e - s <= 0 || e - s >= layerName.length) return s === 0 && e === layerName.length ? makePattern('', '') : null;
    return makePattern(layerName.slice(0, s), layerName.slice(e));
}

/** Schlüssel, den das Muster aus einem Layernamen herausliest; null = passt nicht. */
const regexCache = new WeakMap<LayerPattern, RegExp>();

export function extractKey(p: LayerPattern, layerName: string): string | null {
    let re = regexCache.get(p);
    if (!re) regexCache.set(p, (re = toRegex(p)));
    const m = re.exec(layerName);
    return m ? m[1] : null;
}

/** Muster anwenden: SU-Id für einen Layernamen oder null. */
export function applyPattern(p: LayerPattern, layerName: string, sus: readonly SuLike[]): string | null {
    const key = extractKey(p, layerName);
    return key ? findSuByKey(key, sus) : null;
}

export interface AutoMapResult {
    /** Layer-Id → gefundene SU + Muster-Anzeige. */
    assigned: Map<string, { suId: string; label: string }>;
    /** Layer, auf die ein gewähltes Muster passt, deren Schlüssel aber keine SU trifft. */
    unmatched: { layerId: string; key: string; label: string }[];
    /** Gewählte Muster in Reihenfolge. */
    labels: string[];
}

/**
 * ALLE Layer auf einmal (2026-11-09, für einfache
 * Bedienung): Für jeden Ziffern-Teil jedes Namens das Muster bilden, über alle
 * noch offenen Layer auswerten, das Muster mit den meisten SU-Treffern nehmen
 * (gleiche Stelle für alle ähnlichen Namen), Rest erneut — bis kein Muster
 * mehr trifft. Deterministisch, ohne Beispiel-SU, ohne Markierung.
 */
export function autoMap(layers: readonly { id: string; name: string }[], sus: readonly SuLike[]): AutoMapResult {
    const assigned: AutoMapResult['assigned'] = new Map();
    const unmatched: AutoMapResult['unmatched'] = [];
    const labels: string[] = [];
    let remaining = [...layers];
    for (let round = 0; round < 20 && remaining.length > 0; round++) {
        const candidates = new Map<string, { pattern: LayerPattern; hits: Map<string, string>; misses: { layerId: string; key: string }[] }>();
        for (const l of remaining) {
            for (const part of nameParts(l.name)) {
                if (!/\d/.test(l.name.slice(part.start, part.end))) continue;
                const pattern = patternFromSpan(l.name, part.start, part.end);
                if (!pattern || candidates.has(pattern.label)) continue;
                const hits = new Map<string, string>();
                const misses: { layerId: string; key: string }[] = [];
                for (const other of remaining) {
                    const key = extractKey(pattern, other.name);
                    if (!key) continue;
                    const suId = findSuByKey(key, sus);
                    if (suId) hits.set(other.id, suId); else misses.push({ layerId: other.id, key });
                }
                candidates.set(pattern.label, { pattern, hits, misses });
            }
        }
        let best: { pattern: LayerPattern; hits: Map<string, string>; misses: { layerId: string; key: string }[] } | null = null;
        for (const c of candidates.values()) {
            if (!best || c.hits.size > best.hits.size || (c.hits.size === best.hits.size && c.pattern.left.length + c.pattern.right.length > best.pattern.left.length + best.pattern.right.length)) best = c;
        }
        if (!best || best.hits.size === 0) break;
        labels.push(best.pattern.label);
        for (const [layerId, suId] of best.hits) assigned.set(layerId, { suId, label: best.pattern.label });
        for (const m of best.misses) unmatched.push({ ...m, label: best.pattern.label });
        const done = new Set([...best.hits.keys(), ...best.misses.map(m => m.layerId)]);
        remaining = remaining.filter(l => !done.has(l.id));
    }
    return { assigned, unmatched, labels };
}
