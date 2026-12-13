/**
 * FREIE ATTRIBUTE — reine Helfer (Typen in `types/domain.ts › AttributeDef`). DOM-frei, kein Redux.
 */
import {
    ATTRIBUTE_LIMITS,
    type AttributeDef,
    type AttributeValue,
    type AttributeValueType,
    type ID,
    type SameAsPair,
    type SU,
    type SuAttributeValues,
} from '../types/domain';
import { buildSameAsRep } from './sameAs';

export const ATTRIBUTE_VALUE_TYPES: readonly AttributeValueType[] = ['boolean', 'string', 'number', 'enum'];

export function isAttributeValueType(v: unknown): v is AttributeValueType {
    return typeof v === 'string' && (ATTRIBUTE_VALUE_TYPES as readonly string[]).includes(v);
}

/**
 * Wert gegen die Definition prüfen und normalisieren; `undefined` = passt
 * nicht (bzw. leer) und ist zu verwerfen. boolean nur true/false; string
 * getrimmt, ≤ stringLen, nicht leer; number endlich; enum muss in `options`
 * stehen (exakt).
 */
export function coerceAttributeValue(def: Pick<AttributeDef, 'type' | 'options'>, raw: unknown): AttributeValue | undefined {
    switch (def.type) {
        case 'boolean':
            return typeof raw === 'boolean' ? raw : undefined;
        case 'number':
            return typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined;
        case 'string': {
            if (typeof raw !== 'string') return undefined;
            const v = raw.trim();
            if (!v) return undefined;
            return v.length > ATTRIBUTE_LIMITS.stringLen ? v.slice(0, ATTRIBUTE_LIMITS.stringLen) : v;
        }
        case 'enum':
            return typeof raw === 'string' && (def.options ?? []).includes(raw) ? raw : undefined;
    }
}

/**
 * „Gesetzt" im Sinne der Graph-Darstellung: boolean → true, sonst vorhanden
 * (ein gespeicherter String/Enum-Wert ist nie leer, s. coerceAttributeValue).
 */
export function attributeValueIsSet(def: Pick<AttributeDef, 'type'>, value: AttributeValue | undefined): boolean {
    if (value === undefined) return false;
    return def.type === 'boolean' ? value === true : true;
}

/** Umrandung im Graph gibt es nur für Ja/Nein (Ja → Ring) und Auswahl (Farbe je Wert). */
export function attributeRingable(type: AttributeValueType): boolean {
    return type === 'boolean' || type === 'enum';
}

/** Ringfarbe für einen Wert — undefined = kein Ring (Typ ohne Umrandung, Wert fehlt/„Nein"/ohne Farbe). */
export function attributeRingColor(def: Pick<AttributeDef, 'type' | 'graph'>, value: AttributeValue | undefined): string | undefined {
    const g = def.graph;
    if (!g?.show || value === undefined) return undefined;
    if (def.type === 'boolean') return value === true ? g.color : undefined;
    if (def.type === 'enum') return typeof value === 'string' ? g.optionColors?.[value] : undefined;
    return undefined;
}

/** Anzeigetext eines Werts (Ja/Nein über die übergebenen Wörter). */
export function formatAttributeValue(value: AttributeValue, words: { yes: string; no: string }): string {
    if (typeof value === 'boolean') return value ? words.yes : words.no;
    return String(value);
}

/**
 * UMRANDUNGS-FARBEN je Layout-Knoten (Knoten-Id = Gleichsetzungs-
 * Repräsentant wie in `collapseSameAs`): für jede Definition mit
 * `graph.show` (nur Ja/Nein und Auswahl), die an irgendeinem Klassen-
 * Mitglied eine Ringfarbe ergibt (`attributeRingColor`), ein Ring in
 * Definitions-Reihenfolge. Leer = kein Eintrag. Genutzt von GraphView,
 * Export-Seite und Snapshot.
 */
export function attributeRings(
    defs: AttributeDef[],
    values: SuAttributeValues,
    sus: Pick<SU, 'id'>[],
    sameAs: SameAsPair[],
): Map<ID, string[]> {
    const shown = defs.filter(d => d.graph?.show && attributeRingable(d.type));
    const out = new Map<ID, string[]>();
    if (shown.length === 0) return out;
    const rep = buildSameAsRep(sameAs, sus.map(s => s.id));
    // Je Knoten: Ringfarbe je Definition über alle Klassen-Mitglieder (erster Treffer zählt).
    const colorsByKey = new Map<ID, Map<ID, string>>();
    for (const su of sus) {
        const vals = values[su.id];
        if (!vals) continue;
        const key = rep.get(su.id) ?? su.id;
        for (const d of shown) {
            const color = attributeRingColor(d, vals[d.id]);
            if (!color) continue;
            let m = colorsByKey.get(key);
            if (!m) { m = new Map(); colorsByKey.set(key, m); }
            if (!m.has(d.id)) m.set(d.id, color);
        }
    }
    for (const [key, m] of colorsByKey) {
        out.set(key, shown.filter(d => m.has(d.id)).map(d => m.get(d.id)!));
    }
    return out;
}

/** Anzahl SUs mit gesetztem Wert je Definition (für den Editor). */
export function countAttributeValues(defs: AttributeDef[], values: SuAttributeValues): Map<ID, number> {
    const out = new Map<ID, number>(defs.map(d => [d.id, 0]));
    for (const vals of Object.values(values)) {
        for (const d of defs) {
            if (attributeValueIsSet(d, vals[d.id])) out.set(d.id, (out.get(d.id) ?? 0) + 1);
        }
    }
    return out;
}

/** Name im Projekt schon vergeben (ohne Groß/Klein)? `exceptId` = die bearbeitete Definition. */
export function attributeNameTaken(defs: AttributeDef[], name: string, exceptId?: ID): boolean {
    const n = name.trim().toLowerCase();
    return defs.some(d => d.id !== exceptId && d.name.toLowerCase() === n);
}

/** Schlüssel einer Attributgruppe: Name ohne Groß/Klein; '' = ohne Gruppe. */
export function attributeGroupKey(def: Pick<AttributeDef, 'group'>): string {
    return (def.group ?? '').trim().toLowerCase();
}

/**
 * Definitionen nach ATTRIBUTGRUPPE gegliedert (2026-11-24): zuerst die ohne
 * Gruppe, dann die Gruppen in der Reihenfolge ihres ersten Attributs; innerhalb
 * bleibt die Reihenfolge der Definitionen. Der Gruppenname ist die Schreibweise
 * des ersten Attributs der Gruppe.
 */
export function groupAttributeDefs<T extends Pick<AttributeDef, 'group'>>(defs: T[]): { group: string | undefined; defs: T[] }[] {
    const out: { group: string | undefined; defs: T[] }[] = [];
    const byKey = new Map<string, { group: string | undefined; defs: T[] }>();
    for (const d of defs) {
        const key = attributeGroupKey(d);
        let entry = byKey.get(key);
        if (!entry) {
            entry = { group: key ? d.group!.trim() : undefined, defs: [] };
            byKey.set(key, entry);
            if (key) out.push(entry);
            else out.unshift(entry);
        }
        entry.defs.push(d);
    }
    return out;
}
