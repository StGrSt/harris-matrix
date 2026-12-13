import { ATTRIBUTE_LIMITS, type AttributeValue, type AttributeValueType } from '../../../state/types/domain';

/**
 * ATTRIBUT-SPALTEN IM IMPORT (2026-10-31: beim Import von Daten per
 * Tabelle lassen sich mehrere Spalten auch als Attribute definieren):
 * je Spalte eine Attribut-Definition (Name = Spaltenname), der Typ
 * kommt aus dem Profil (`attributeColumns[].type`) oder — wenn dort nicht
 * gesetzt — aus den Zellwerten. Reine Funktionen, DOM-frei.
 *
 * Erkennung (nur gefüllte Zellen zählen):
 *   boolean — jede Zelle ist ein Ja-/Nein-Wort (ja, nein, x, 1, 0, true …);
 *   number  — jede Zelle ist eine Zahl (Dezimal-Komma oder -Punkt);
 *   enum    — höchstens ENUM_MAX_DISTINCT verschiedene Werte UND die Werte
 *             wiederholen sich (verschiedene ≤ Hälfte der gefüllten Zellen);
 *   string  — sonst.
 */

const TRUE_RE = /^(ja|j|x|1|true|wahr|yes|y|✓|✔)$/i;
const FALSE_RE = /^(nein|n|0|false|falsch|no|-|–|—)$/i;

/** Mehr verschiedene Werte = kein Auswahl-Attribut mehr, sondern Text. */
export const ENUM_MAX_DISTINCT = 12;

/** Zahl mit Dezimal-Komma oder -Punkt, optionales Vorzeichen; alles andere undefined. */
export function parseNumberCell(raw: string): number | undefined {
    const s = raw.trim().replace(/\s+/g, '');
    if (!/^[+-]?(\d+([.,]\d+)?|[.,]\d+)$/.test(s)) return undefined;
    const n = Number(s.replace(',', '.'));
    return Number.isFinite(n) ? n : undefined;
}

export function detectAttributeType(cells: string[]): AttributeValueType {
    const filled = cells.map(c => c.trim()).filter(c => c.length > 0);
    if (filled.length === 0) return 'string';
    if (filled.every(c => TRUE_RE.test(c) || FALSE_RE.test(c))) return 'boolean';
    if (filled.every(c => parseNumberCell(c) !== undefined)) return 'number';
    const distinct = new Set(filled);
    if (distinct.size <= ENUM_MAX_DISTINCT
        && distinct.size * 2 <= filled.length
        && [...distinct].every(v => v.length <= ATTRIBUTE_LIMITS.optionLen)) {
        return 'enum';
    }
    return 'string';
}

/**
 * Zelle → Wert für den Typ. `undefined` = leer ODER nicht lesbar; ob die
 * Zelle gefüllt war, prüft der Aufrufer (für die Meldung). Enum-Werte
 * werden hier nur getrimmt — ob sie in die Optionsliste passen, entscheidet
 * der Executor beim Aufbau der Definition.
 */
export function parseAttributeCell(type: AttributeValueType, raw: string): AttributeValue | undefined {
    const v = raw.trim();
    if (!v) return undefined;
    switch (type) {
        case 'boolean':
            if (TRUE_RE.test(v)) return true;
            if (FALSE_RE.test(v)) return false;
            return undefined;
        case 'number':
            return parseNumberCell(v);
        case 'string':
            return v.length > ATTRIBUTE_LIMITS.stringLen ? v.slice(0, ATTRIBUTE_LIMITS.stringLen) : v;
        case 'enum':
            return v.length > ATTRIBUTE_LIMITS.optionLen ? undefined : v;
    }
}
