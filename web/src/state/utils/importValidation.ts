import { i18n } from '../../i18n';
import { sanitizeImportLog } from './importLog';
import { ATTRIBUTE_LIMITS, GROUP_NAME_MAX_LEN, SU_EXTERNAL_ID_MAX_LEN, SU_META_LIMITS, clampGroupName, type AttributeDef, type AttributeValue, type SuAttributeValues, type ContemporaryPair, type Edge, type Group, type GroupPhase, type GroupPhaseContemporaryPair, type ID, type Period, type ProjectSnapshot, type SameAsPair, type SU, type SuTypeDef } from '../types/domain';
import { cleanSuType, MAX_TYPES } from '../fs/settingsFile';
import { findGroupPhaseConflictTs, type GroupPhaseWorld } from './groupPhases';
import { canAddContemporaryPairTs, periodOfMembers } from './contemporary';
import { computeRedundantEdgeIdsAcrossSameAsTs, computeRedundantEdgeIdsTs } from './graphValidation';
import { boundSlot, canAssignSuToPeriodTs, computePeriodBoundsTs, intrinsicPeriodBoundsTs } from './periodValidation';
import { analyzeCycle, analyzePeriodConflicts, type AnalysisContext, type ContemporaryConflictItem, type FindingAnalysis } from './importAnalysis';
import { buildPeriodChronologyTs, periodLinkCandidateTs } from './periodTree';
import { buildSameAsRepTs, canAddSameAsPairTs } from './sameAs';
import { cleanZeitlosBounds } from './implicitBounds';
import { findSameAsPeriodConflictsTs, type SameAsPeriodConflict, type SameAsPeriodInput } from './sameAsPeriods';
import { coerceAttributeValue, isAttributeValueType } from './attributes';
import { RULES_NONE } from './rulesEngine';
import { nativeValidateProjectSnapshot, type ImportTail } from './rulesImport';

/**
 * Import-Validierung.
 *
 * Pures Modul ohne DOM-/Store-Abhängigkeit — läuft über JEDEN Snapshot,
 * der von außen kommt (.hma.json-Datei ebenso wie der Kandidat aus dem
 * CSV-Mapping). Vier Stufen: Schema → Referenzen/Constraints → Topologie →
 * weiche Warnungen. Jede Auffälligkeit wird als Finding gemeldet; invalide
 * Entitäten werden deterministisch verworfen bzw. bereinigt, sodass der
 * Rückgabe-Snapshot IMMER alle Store-Invarianten erfüllt.
 *
 * REGELMODUL (Stufe 4, 2026-12-10): `validateProjectSnapshot` fragt zuerst das
 * Regelmodul (`rulesImport.ts` → `rules/src/import_validation.rs`); antwortet
 * es nicht, rechnet `validateProjectSnapshotTs` — die Fassung in dieser Datei.
 * Sie ist zugleich die VORLAGE des Moduls (jede Änderung hier muss dort
 * nachgezogen werden, Abnahme: Vergleich mit null Abweichungen) und ruft
 * darum selbst nur TypeScript-Fassungen (`…Ts`).
 */

export type FindingSeverity = 'error' | 'warning' | 'info';

export interface ImportFinding {
    severity: FindingSeverity;
    /** Stabiler Maschinen-Code, z. B. 'edge-cycle'. */
    code: string;
    /** Menschenlesbare Beschreibung inkl. betroffener Namen/Zeilen. */
    message: string;
    /** Wie die Pipeline das Problem aufgelöst hat. */
    resolution?: 'dropped' | 'cleared' | 'kept';
    /**
     * Betroffene Einträge im Klartext (2026-10-06; genauere Angaben zu
     * verworfenen Relationen bzw. anderen Zuordnungen) — die
     * Oberfläche zeigt sie aufklappbar unter der Meldung.
     */
    details?: string[];
    /** Ursachen-Analyse mit Lösungsvorschlägen (Zyklen, Perioden-Konflikte) — `importAnalysis.ts`. */
    analysis?: FindingAnalysis;
}

export interface SnapshotValidationResult {
    findings: ImportFinding[];
    /**
     * Bereinigter, invarianten-treuer Snapshot. `null` nur, wenn die Datei
     * strukturell unbrauchbar ist (kein Objekt, Arrays fehlen, Limits
     * gesprengt) — dann ist kein Teil-Import möglich.
     */
    cleaned: ProjectSnapshot | null;
}

// Harte Limits gegen DoS (Riesendateien, Milliarden Edges).
export const IMPORT_LIMITS = {
    sus: 20_000,
    edges: 60_000,
    groups: 2_000,
    periods: 500,
    nameLen: 200,
    descLen: 5_000,
    labelLen: 200,
    typeLen: 100,
    /** oberhalb wird die (teure) Redundanz-Analyse übersprungen */
    redundancyEdgeCap: 20_000,
} as const;

const FALLBACK_COLOR = '#868e96';

// ─── Kleine Helfer ────────────────────────────────────────────────────────────

/** Steuerzeichen raus (außer \n und \t), trimmen, Länge deckeln. */
function sanitizeString(value: unknown, maxLen: number): string | undefined {
    if (typeof value !== 'string') return undefined;
    // eslint-disable-next-line no-control-regex
    const cleaned = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
    if (!cleaned) return undefined;
    return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

/**
 * CSS-Farbe gegen eine strikte Whitelist: Hex, rgb()/rgba()/hsl()/hsla() mit
 * harmlosem Zeichenvorrat oder ein einzelnes Farbwort. Alles andere (url(),
 * var(), Semikolons, …) fällt auf die Fallback-Farbe zurück — Strings aus
 * Importen landen als style-Werte im SVG und dürfen kein CSS injizieren.
 */
export function sanitizeColor(value: unknown): { color: string; replaced: boolean } {
    if (typeof value === 'string') {
        const v = value.trim();
        if (
            /^#[0-9a-f]{3}([0-9a-f]{3})?([0-9a-f]{2})?$/i.test(v) ||
            /^(rgb|rgba|hsl|hsla)\(\s*[0-9.,%\s/]+\)$/i.test(v) ||
            /^[a-z]{3,25}$/i.test(v)
        ) {
            return { color: v, replaced: false };
        }
    }
    return { color: FALLBACK_COLOR, replaced: true };
}

function isRecord(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * SU-Metadaten (Schlüssel → Text): frisches Objekt, nur String-Werte,
 * Längen und Menge gedeckelt; Prototyp-Schlüssel werden übergangen.
 */
export function sanitizeSuMeta(value: unknown): Record<string, string> | undefined {
    if (!isRecord(value)) return undefined;
    const out: Record<string, string> = {};
    let n = 0;
    for (const [rawKey, rawValue] of Object.entries(value)) {
        if (n >= SU_META_LIMITS.keys) break;
        const key = sanitizeString(rawKey, SU_META_LIMITS.keyLen);
        if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
        const v = sanitizeString(rawValue, SU_META_LIMITS.valueLen);
        if (!v) continue;
        out[key] = v;
        n++;
    }
    return n > 0 ? out : undefined;
}

/**
 * FREIE ATTRIBUTE (2026-10-31): Definitionen und Werte bereinigen. Eine
 * Definition braucht Id, Namen (im Projekt eindeutig ohne Groß/Klein) und
 * bekannten Typ; Enum-Optionen werden getrimmt/entdoppelt, Farbe über die
 * Whitelist; Werte nur zu bekannten SUs und Definitionen und passend zum Typ
 * (`coerceAttributeValue`). Verworfenes als Warnung (`dropped`).
 */
function attributeStage(
    rawDefs: unknown,
    rawValues: unknown,
    sus: SU[],
    findings: ImportFinding[],
): { defs: AttributeDef[]; values: SuAttributeValues } {
    const defs: AttributeDef[] = [];
    const droppedDefs: string[] = [];
    const seenNames = new Set<string>();
    const seenIds = new Set<string>();
    if (Array.isArray(rawDefs)) {
        for (const raw of rawDefs) {
            const label = isRecord(raw) ? (sanitizeString(raw.name, ATTRIBUTE_LIMITS.nameLen) ?? '?') : '?';
            if (!isRecord(raw)) { droppedDefs.push(label); continue; }
            const id = sanitizeString(raw.id, 100);
            const name = sanitizeString(raw.name, ATTRIBUTE_LIMITS.nameLen);
            if (!id || !name || !isAttributeValueType(raw.type) || seenIds.has(id) || seenNames.has(name.toLowerCase())
                || defs.length >= ATTRIBUTE_LIMITS.defs) {
                droppedDefs.push(label);
                continue;
            }
            const def: AttributeDef = { id, name, type: raw.type };
            const description = sanitizeString(raw.description, ATTRIBUTE_LIMITS.descriptionLen);
            if (description) def.description = description;
            const group = sanitizeString(raw.group, ATTRIBUTE_LIMITS.groupLen);
            if (group) def.group = group;
            if (def.type === 'enum') {
                const opts: string[] = [];
                if (Array.isArray(raw.options)) {
                    for (const o of raw.options) {
                        const v = sanitizeString(o, ATTRIBUTE_LIMITS.optionLen);
                        if (v && !opts.includes(v) && opts.length < ATTRIBUTE_LIMITS.options) opts.push(v);
                    }
                }
                def.options = opts;
            }
            if (isRecord(raw.graph) && raw.graph.show === true) {
                def.graph = { show: true, color: sanitizeColor(raw.graph.color).color };
            } else if (isRecord(raw.graph) && typeof raw.graph.color === 'string') {
                def.graph = { show: false, color: sanitizeColor(raw.graph.color).color };
            }
            // Auswahl: Farbe je Wert (2026-11-06) — nur bekannte Optionen, Farben bereinigt.
            if (def.graph && def.type === 'enum' && isRecord(raw.graph) && isRecord(raw.graph.optionColors)) {
                const src = raw.graph.optionColors;
                const optionColors: Record<string, string> = {};
                for (const o of def.options ?? []) {
                    const c = src[o];
                    if (typeof c === 'string') optionColors[o] = sanitizeColor(c).color;
                }
                if (Object.keys(optionColors).length > 0) def.graph.optionColors = optionColors;
            }
            seenIds.add(id);
            seenNames.add(name.toLowerCase());
            defs.push(def);
        }
    }
    if (droppedDefs.length > 0) {
        findings.push({
            severity: 'warning', code: 'attribute-def-invalid', resolution: 'dropped',
            message: i18n.t('validation:import.attributeDefDropped', { count: droppedDefs.length, names: nameList(droppedDefs) }),
            details: droppedDefs,
        });
    }

    const values: SuAttributeValues = {};
    let droppedValues = 0;
    if (isRecord(rawValues) && defs.length > 0) {
        const suIds = new Set(sus.map(s => s.id));
        const defById = new Map(defs.map(d => [d.id, d]));
        for (const [suId, vals] of Object.entries(rawValues)) {
            if (!suIds.has(suId) || !isRecord(vals)) { droppedValues += isRecord(vals) ? Object.keys(vals).length : 1; continue; }
            const out: Record<ID, AttributeValue> = {};
            for (const [defId, raw] of Object.entries(vals)) {
                const def = defById.get(defId);
                const v = def ? coerceAttributeValue(def, raw) : undefined;
                if (v === undefined) { droppedValues++; continue; }
                out[defId] = v;
            }
            if (Object.keys(out).length > 0) values[suId] = out;
        }
    } else if (isRecord(rawValues)) {
        droppedValues = Object.values(rawValues).reduce<number>((n, v) => n + (isRecord(v) ? Object.keys(v).length : 1), 0);
    }
    if (droppedValues > 0) {
        findings.push({
            severity: 'warning', code: 'attribute-value-invalid', resolution: 'dropped',
            message: i18n.t('validation:import.attributeValueDropped', { count: droppedValues }),
        });
    }
    return { defs, values };
}

function stringIdArray(v: unknown): ID[] {
    if (!Array.isArray(v)) return [];
    return v.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 100);
}

/** Kompakte Namensliste für Meldungen: „a, b, c … (+4 weitere)". */
function nameList(names: string[], max = 5): string {
    const shown = names.slice(0, max).map(n => i18n.t('validation:q', { v: n })).join(', ');
    return names.length > max ? i18n.t('validation:nameListMore', { shown, count: names.length - max }) : shown;
}

// ─── Stufe 1: Schema ─────────────────────────────────────────────────────────

interface SchemaResult {
    sus: SU[];
    edges: Edge[];
    groups: Group[];
    periods: Period[];
}

/**
 * Baut aus rohen Objekten frische Objekte mit ausschließlich bekannten Keys
 * (schützt nebenbei vor Prototype Pollution — es wird nie Fremd-JSON gemerged).
 */
function schemaStage(raw: ProjectSnapshotLike, findings: ImportFinding[]): SchemaResult | null {
    if (raw.sus.length > IMPORT_LIMITS.sus || raw.edges.length > IMPORT_LIMITS.edges
        || raw.groups.length > IMPORT_LIMITS.groups || raw.periods.length > IMPORT_LIMITS.periods) {
        findings.push({
            severity: 'error',
            code: 'limit-exceeded',
            message: i18n.t('validation:import.limitExceeded', {
                sus: IMPORT_LIMITS.sus, edges: IMPORT_LIMITS.edges,
                groups: IMPORT_LIMITS.groups, periods: IMPORT_LIMITS.periods,
                susN: raw.sus.length, edgesN: raw.edges.length, groupsN: raw.groups.length, periodsN: raw.periods.length,
            }),
        });
        return null;
    }

    const sus: SU[] = [];
    let droppedSus = 0;
    const strictBoundClash: { su: SU; side: 'younger' | 'older'; strictId: string }[] = [];
    for (const s of raw.sus) {
        if (!isRecord(s)) { droppedSus++; continue; }
        const id = sanitizeString(s.id, 100);
        const name = sanitizeString(s.name, IMPORT_LIMITS.nameLen);
        if (!id || !name) { droppedSus++; continue; }
        const su: SU = { id, name };
        const description = sanitizeString(s.description, IMPORT_LIMITS.descLen);
        if (description) su.description = description;
        const type = sanitizeString(s.type, IMPORT_LIMITS.typeLen);
        if (type) su.type = type;
        // Subtyp (2026-09-05); `depositKind` ist das Alt-Feld älterer Dateien.
        const subtype = sanitizeString(s.subtype ?? s.depositKind, IMPORT_LIMITS.typeLen);
        if (subtype) su.subtype = subtype;
        // Externe Kennung (2026-10-29): Fremdschlüssel, nur Text und Länge.
        const externalId = sanitizeString(s.externalId, SU_EXTERNAL_ID_MAX_LEN);
        if (externalId) su.externalId = externalId;
        // Perioden-Schranken-Attribute (2026-07-26) — Referenz-/
        // Konsistenz-Prüfung folgt in der Topologie-Stufe.
        const youngerOrEqual = sanitizeString(s.youngerOrEqualPeriodId, 100);
        if (youngerOrEqual) su.youngerOrEqualPeriodId = youngerOrEqual;
        const olderOrEqual = sanitizeString(s.olderOrEqualPeriodId, 100);
        if (olderOrEqual) su.olderOrEqualPeriodId = olderOrEqual;
        // Strenge Schranken (2026-10-08) nur als echtes true und nur mit Periode.
        if (youngerOrEqual && s.youngerBoundStrict === true) su.youngerBoundStrict = true;
        if (olderOrEqual && s.olderBoundStrict === true) su.olderBoundStrict = true;
        // Library-Format (layer-engine ≥ 2.11.0): „jünger/älter ALS" als eigene
        // Felder. Bei uns EIN Feld je Seite + Flag; steht schon eine
        // „oder gleich"-Schranke, bleibt sie (gemeldet).
        // Stehen beide, entscheidet am Ende der Stufe die Chronologie (engere gewinnt).
        const youngerThan = sanitizeString(s.youngerThanPeriodId, 100);
        if (youngerThan) {
            if (!youngerOrEqual) { su.youngerOrEqualPeriodId = youngerThan; su.youngerBoundStrict = true; }
            else strictBoundClash.push({ su, side: 'younger', strictId: youngerThan });
        }
        const olderThan = sanitizeString(s.olderThanPeriodId, 100);
        if (olderThan) {
            if (!olderOrEqual) { su.olderOrEqualPeriodId = olderThan; su.olderBoundStrict = true; }
            else strictBoundClash.push({ su, side: 'older', strictId: olderThan });
        }
        if (s.sameAsLabel === true) su.sameAsLabel = true;
        const meta = sanitizeSuMeta(s.meta);
        if (meta) su.meta = meta;
        sus.push(su);
    }
    if (droppedSus > 0) {
        findings.push({
            severity: 'error', code: 'su-invalid', resolution: 'dropped',
            message: i18n.t('validation:import.suInvalid', { count: droppedSus }),
        });
    }

    const edges: Edge[] = [];
    let droppedEdges = 0;
    for (const e of raw.edges) {
        if (!isRecord(e)) { droppedEdges++; continue; }
        const id = sanitizeString(e.id, 100);
        const from = sanitizeString(e.from, 100);
        const to = sanitizeString(e.to, 100);
        if (!id || !from || !to) { droppedEdges++; continue; }
        const edge: Edge = { id, from, to };
        const label = sanitizeString(e.label, IMPORT_LIMITS.labelLen);
        if (label) edge.label = label;
        edges.push(edge);
    }
    if (droppedEdges > 0) {
        findings.push({
            severity: 'error', code: 'edge-invalid', resolution: 'dropped',
            message: i18n.t('validation:import.edgeInvalid', { count: droppedEdges }),
        });
    }

    const groups: Group[] = [];
    let droppedGroups = 0;
    let replacedColors = 0;
    const truncatedGroupNames: string[] = [];
    for (const g of raw.groups) {
        if (!isRecord(g)) { droppedGroups++; continue; }
        const id = sanitizeString(g.id, 100);
        const givenName = sanitizeString(g.name, IMPORT_LIMITS.nameLen);
        if (!id || !givenName) { droppedGroups++; continue; }
        // Gruppennamen sind auf GROUP_NAME_MAX_LEN begrenzt (Rahmenbreite im
        // Layout) — Überlänge wird gekürzt und gemeldet, nicht verworfen;
        // der volle Name bleibt in `fullName` (2026-10-05).
        const name = clampGroupName(givenName);
        if (name !== givenName) truncatedGroupNames.push(givenName);
        if (!name) { droppedGroups++; continue; }
        const fullName = name !== givenName ? givenName : sanitizeString(g.fullName, IMPORT_LIMITS.nameLen);
        const { color, replaced } = sanitizeColor(g.color);
        if (replaced) replacedColors++;
        const group: Group = {
            id, name, color,
            category: g.category === 'period' ? 'period' : 'group',
            members: stringIdArray(g.members),
        };
        if (fullName && fullName !== name) group.fullName = fullName;
        const description = sanitizeString(g.description, IMPORT_LIMITS.descLen);
        if (description) group.description = description;
        const subgroupIds = stringIdArray(g.subgroupIds);
        if (subgroupIds.length > 0) group.subgroupIds = subgroupIds;
        if (g.visible === false) group.visible = false;
        // Darstellungs-Attribut: nur der bekannte Nicht-Default-Wert wird
        // übernommen, alles andere fällt auf 'FRAME' (= Feld weglassen).
        if (g.display === 'NODE_BORDER') group.display = 'NODE_BORDER';
        if (g.virtual === true) group.virtual = true;
        // Zeitlosgruppe (2026-11-19); nie zugleich virtuell. Die Perioden-ids
        // der Schranken werden nicht gegen den Bestand geprüft — eine
        // unbekannte id wirkt wie „keine Schranke" (`boundSlot`).
        if (g.zeitlos === true && !group.virtual) {
            group.zeitlos = true;
            if (isRecord(g.zeitlosBounds)) {
                const zb = cleanZeitlosBounds({
                    olderOrEqualPeriodId: sanitizeString(g.zeitlosBounds.olderOrEqualPeriodId, 100) || undefined,
                    olderBoundStrict: g.zeitlosBounds.olderBoundStrict === true,
                    youngerOrEqualPeriodId: sanitizeString(g.zeitlosBounds.youngerOrEqualPeriodId, 100) || undefined,
                    youngerBoundStrict: g.zeitlosBounds.youngerBoundStrict === true,
                });
                if (zb) group.zeitlosBounds = zb;
            }
        }
        groups.push(group);
    }
    if (droppedGroups > 0) {
        findings.push({
            severity: 'error', code: 'group-invalid', resolution: 'dropped',
            message: i18n.t('validation:import.groupInvalid', { count: droppedGroups }),
        });
    }
    if (truncatedGroupNames.length > 0) {
        findings.push({
            severity: 'warning', code: 'group-name-truncated', resolution: 'kept',
            message: i18n.t('validation:import.groupNameTruncated', {
                count: truncatedGroupNames.length, max: GROUP_NAME_MAX_LEN, names: nameList(truncatedGroupNames),
            }),
        });
    }

    const periods: Period[] = [];
    let droppedPeriods = 0;
    for (const p of raw.periods) {
        if (!isRecord(p)) { droppedPeriods++; continue; }
        const id = sanitizeString(p.id, 100);
        const name = sanitizeString(p.name, IMPORT_LIMITS.nameLen);
        if (!id || !name) { droppedPeriods++; continue; }
        const { color, replaced } = sanitizeColor(p.color);
        if (replaced) replacedColors++;
        const period: Period = { id, name, color, members: stringIdArray(p.members) };
        const description = sanitizeString(p.description, IMPORT_LIMITS.descLen);
        if (description) period.description = description;
        // PHASEN (2026-07-27): Unter-Perioden wie Untergruppen einlesen.
        // Referenz-Prüfung, Single-Parent und Zyklen-Kappen passieren in
        // Stufe 2 bzw. spätestens im Reducer `replaceAllPeriods`.
        const subs = stringIdArray(p.subPeriodIds);
        if (subs.length > 0) period.subPeriodIds = subs;
        if (p.undated === true) period.undated = true;
        if (p.linkedToNext === true) period.linkedToNext = true;
        periods.push(period);
    }
    if (droppedPeriods > 0) {
        findings.push({
            severity: 'error', code: 'period-invalid', resolution: 'dropped',
            message: i18n.t('validation:import.periodInvalid', { count: droppedPeriods }),
        });
    }
    if (replacedColors > 0) {
        findings.push({
            severity: 'warning', code: 'color-replaced', resolution: 'cleared',
            message: i18n.t('validation:import.colorReplaced', { count: replacedColors }),
        });
    }

    // Zwei Schranken auf einer Seite (Library-Format „als" + „oder gleich"):
    // bei uns gilt EINE je Seite — die engere auf der Slot-Skala.
    if (strictBoundClash.length > 0) {
        const chrono = buildPeriodChronologyTs(periods, periods.map(p => p.id));
        const details: string[] = [];
        for (const { su, side, strictId } of strictBoundClash) {
            const eqId = side === 'younger' ? su.youngerOrEqualPeriodId! : su.olderOrEqualPeriodId!;
            const sStrict = boundSlot(chrono, side, strictId, true);
            const sEq = boundSlot(chrono, side, eqId, false);
            const strictWins = sStrict !== undefined && (sEq === undefined || (side === 'younger' ? sStrict < sEq : sStrict > sEq));
            const words = {
                su: su.name, strictId, eqId,
                strict: i18n.t(side === 'younger' ? 'validation:bound.youngerStrict' : 'validation:bound.olderStrict'),
                eq: i18n.t(side === 'younger' ? 'validation:bound.youngerEq' : 'validation:bound.olderEq'),
            };
            if (strictWins) {
                if (side === 'younger') { su.youngerOrEqualPeriodId = strictId; su.youngerBoundStrict = true; }
                else { su.olderOrEqualPeriodId = strictId; su.olderBoundStrict = true; }
                details.push(i18n.t('validation:import.boundStrictKept', words));
            } else {
                details.push(i18n.t('validation:import.boundEqKept', words));
            }
        }
        findings.push({
            severity: 'warning', code: 'period-bound-double', resolution: 'dropped',
            message: i18n.t('validation:import.periodBoundDouble', { count: strictBoundClash.length }),
            details,
        });
    }
    return { sus, edges, groups, periods };
}

// ─── Stufe 2: Referenzen & Constraints ───────────────────────────────────────

function dedupeById<T extends { id: ID; name?: string }>(
    items: T[], label: string, findings: ImportFinding[],
): T[] {
    const seen = new Set<ID>();
    const out: T[] = [];
    const dropped: string[] = [];
    for (const item of items) {
        if (seen.has(item.id)) { dropped.push((item as { name?: string }).name ?? item.id); continue; }
        seen.add(item.id);
        out.push(item);
    }
    if (dropped.length > 0) {
        findings.push({
            severity: 'error', code: 'duplicate-id', resolution: 'dropped',
            message: i18n.t('validation:import.duplicateId', { count: dropped.length, label }),
            details: dropped,
        });
    }
    return out;
}

function referenceStage(data: SchemaResult, findings: ImportFinding[]): SchemaResult {
    const sus = dedupeById(data.sus, i18n.t('validation:import.labelSus'), findings);
    const suIds = new Set(sus.map(s => s.id));
    const suNameRef = new Map(sus.map(s => [s.id, s.name]));
    const suLabel = (id: ID): string => suNameRef.get(id) ?? i18n.t('validation:unknownSu', { id });

    // Edges: Endpunkte müssen existieren
    let edges = dedupeById(data.edges, i18n.t('validation:import.labelEdges'), findings);
    const droppedEdges: string[] = [];
    edges = edges.filter(e => {
        const ok = suIds.has(e.from) && suIds.has(e.to);
        if (!ok) droppedEdges.push(`${suLabel(e.from)} → ${suLabel(e.to)}`);
        return ok;
    });
    if (droppedEdges.length > 0) {
        findings.push({
            severity: 'error', code: 'edge-missing-endpoint', resolution: 'dropped',
            message: i18n.t('validation:import.edgeMissingEndpoint', { count: droppedEdges.length }),
            details: droppedEdges,
        });
    }

    // Gruppen: Member-Referenzen, Single-Group, Single-Parent, Wald
    let groups = dedupeById(data.groups, i18n.t('validation:import.labelGroups'), findings);
    const groupIds = new Set(groups.map(g => g.id));
    const groupNameOf = new Map(groups.map(g => [g.id, g.name]));

    const removedMembers: string[] = [];
    const memberOwner = new Map<ID, string>(); // suId → group name (erste gewinnt)
    const multiGroup: string[] = [];
    groups = groups.map(g => {
        const members: ID[] = [];
        for (const m of g.members) {
            if (!suIds.has(m)) { removedMembers.push(i18n.t('validation:import.memberIn', { member: m, owner: g.name })); continue; }
            const owner = memberOwner.get(m);
            if (owner !== undefined) { multiGroup.push(i18n.t('validation:import.keptIn', { su: suLabel(m), dropped: g.name, kept: owner })); continue; }
            memberOwner.set(m, g.name);
            members.push(m);
        }
        return { ...g, members };
    });
    if (removedMembers.length > 0) {
        findings.push({
            severity: 'warning', code: 'group-member-missing', resolution: 'cleared',
            message: i18n.t('validation:import.groupMemberMissing', { count: removedMembers.length }),
            details: removedMembers,
        });
    }
    if (multiGroup.length > 0) {
        findings.push({
            severity: 'error', code: 'multi-group', resolution: 'cleared',
            message: i18n.t('validation:import.multiGroup', { count: multiGroup.length }),
            details: multiGroup,
        });
    }

    // Single-Parent + unbekannte Untergruppen
    const removedSubrefs: string[] = [];
    const multiParent: string[] = [];
    const hasParent = new Map<ID, string>(); // Untergruppe → Name der ersten Mutter
    groups = groups.map(g => {
        if (!g.subgroupIds) return g;
        const subgroupIds: ID[] = [];
        for (const sub of g.subgroupIds) {
            if (!groupIds.has(sub) || sub === g.id) { removedSubrefs.push(i18n.t('validation:import.subRef', { parent: g.name, child: sub })); continue; }
            const first = hasParent.get(sub);
            if (first !== undefined) { multiParent.push(i18n.t('validation:import.keptUnder', { child: groupNameOf.get(sub) ?? sub, dropped: g.name, kept: first })); continue; }
            hasParent.set(sub, g.name);
            subgroupIds.push(sub);
        }
        return subgroupIds.length > 0 ? { ...g, subgroupIds } : { ...g, subgroupIds: undefined };
    });
    if (removedSubrefs.length > 0) {
        findings.push({
            severity: 'warning', code: 'subgroup-missing', resolution: 'cleared',
            message: i18n.t('validation:import.subgroupMissing', { count: removedSubrefs.length }),
            details: removedSubrefs,
        });
    }
    if (multiParent.length > 0) {
        findings.push({
            severity: 'error', code: 'multi-parent', resolution: 'cleared',
            message: i18n.t('validation:import.multiParent', { count: multiParent.length }),
            details: multiParent,
        });
    }

    // Wald-Check: nach Single-Parent kann ein Zyklus nur ein Ring sein —
    // aufwärtslaufen und den schließenden Link kappen.
    const parentOf = new Map<ID, ID>();
    for (const g of groups) for (const sub of g.subgroupIds ?? []) parentOf.set(sub, g.id);
    const cutLinks = new Set<string>(); // `${parent}→${child}`
    for (const g of groups) {
        const path = new Set<ID>([g.id]);
        let cur = parentOf.get(g.id);
        let prev = g.id;
        while (cur !== undefined) {
            if (path.has(cur)) { cutLinks.add(`${cur}→${prev}`); break; }
            path.add(cur);
            prev = cur;
            cur = parentOf.get(cur);
        }
    }
    if (cutLinks.size > 0) {
        groups = groups.map(g => {
            const subgroupIds = (g.subgroupIds ?? []).filter(sub => !cutLinks.has(`${g.id}→${sub}`));
            return subgroupIds.length > 0 ? { ...g, subgroupIds } : { ...g, subgroupIds: undefined };
        });
        findings.push({
            severity: 'error', code: 'group-cycle', resolution: 'cleared',
            message: i18n.t('validation:import.groupCycle', { count: cutLinks.size }),
            details: [...cutLinks].map(l => {
                const [p, c] = l.split('→');
                return i18n.t('validation:import.link', { from: groupNameOf.get(p) ?? p, to: groupNameOf.get(c) ?? c });
            }),
        });
    }

    // Perioden: Member-Referenzen + Single-Period
    const periods = dedupeById(data.periods, i18n.t('validation:import.labelPeriods'), findings);
    const removedPeriodMembers: string[] = [];
    const multiPeriod: string[] = [];
    const periodOwner = new Map<ID, string>(); // SU → Name der ersten Periode
    const cleanedPeriods = periods.map(p => {
        const members: ID[] = [];
        for (const m of p.members) {
            if (!suIds.has(m)) { removedPeriodMembers.push(i18n.t('validation:import.memberIn', { member: m, owner: p.name })); continue; }
            const first = periodOwner.get(m);
            if (first !== undefined) { multiPeriod.push(i18n.t('validation:import.keptIn', { su: suLabel(m), dropped: p.name, kept: first })); continue; }
            periodOwner.set(m, p.name);
            members.push(m);
        }
        return { ...p, members };
    });
    if (removedPeriodMembers.length > 0) {
        findings.push({
            severity: 'warning', code: 'period-member-missing', resolution: 'cleared',
            message: i18n.t('validation:import.periodMemberMissing', { count: removedPeriodMembers.length }),
            details: removedPeriodMembers,
        });
    }
    if (multiPeriod.length > 0) {
        findings.push({
            severity: 'error', code: 'multi-period', resolution: 'cleared',
            message: i18n.t('validation:import.multiPeriod', { count: multiPeriod.length }),
            details: multiPeriod,
        });
    }

    // PHASEN (2026-07-27): Unter-Perioden-Referenzen prüfen. Anders als bei
    // Gruppen gilt SINGLE-PARENT — die Chronologie ist eine Ordnung, kein DAG.
    // Zyklen kappt zusätzlich `buildPeriodChronology` bzw. der Reducer; hier
    // werden sie gemeldet, damit der Import nicht stillschweigend umbaut.
    const periodIdSet = new Set(cleanedPeriods.map(p => p.id));
    const periodNameOf = new Map(cleanedPeriods.map(p => [p.id, p.name]));
    const badSubRefs: string[] = [];
    const phaseMultiParent: string[] = [];
    const phaseSelfParent: string[] = [];
    const parentClaimed = new Map<ID, string>();
    const withSubs = cleanedPeriods.map(p => {
        if (!p.subPeriodIds?.length) return p;
        const subs: ID[] = [];
        for (const c of p.subPeriodIds) {
            if (c === p.id) { phaseSelfParent.push(i18n.t('validation:q', { v: p.name })); continue; }
            if (!periodIdSet.has(c)) { badSubRefs.push(i18n.t('validation:import.subRef', { parent: p.name, child: c })); continue; }
            const first = parentClaimed.get(c);
            if (first !== undefined) { phaseMultiParent.push(i18n.t('validation:import.keptUnder', { child: periodNameOf.get(c) ?? c, dropped: p.name, kept: first })); continue; }
            parentClaimed.set(c, p.name);
            subs.push(c);
        }
        return { ...p, subPeriodIds: subs };
    });
    if (badSubRefs.length > 0) {
        findings.push({
            severity: 'warning', code: 'period-subref-missing', resolution: 'cleared',
            message: i18n.t('validation:import.periodSubrefMissing', { count: badSubRefs.length }),
            details: badSubRefs,
        });
    }
    if (phaseMultiParent.length > 0) {
        findings.push({
            severity: 'error', code: 'period-multi-parent', resolution: 'cleared',
            message: i18n.t('validation:import.periodMultiParent', { count: phaseMultiParent.length }),
            details: phaseMultiParent,
        });
    }
    if (phaseSelfParent.length > 0) {
        findings.push({
            severity: 'error', code: 'period-self-parent', resolution: 'cleared',
            message: i18n.t('validation:import.periodSelfParent', { count: phaseSelfParent.length }),
            details: phaseSelfParent,
        });
    }

    return { sus, edges, groups, periods: withSubs };
}

// ─── Stufe 2b: Verknüpfte Subphasen ──────────────────────────────────────────

/**
 * Verknüpfte Subphasen (2026-10-08). Bei uns ein Flag an der Phase
 * (`linkedToNext`, Partner abgeleitet); Dateien im Format der Library-Eingabe
 * (layer-engine ≥ 2.11.0, z. B. Generator-Datensätze) tragen stattdessen
 * `linkedPhases: [{a, b}]` auf Projektebene. Solche Paare werden in das Flag
 * übersetzt, wenn b der abgeleitete Partner von a ist (oder umgekehrt);
 * alles andere wird verworfen und gemeldet. Flags ohne gültigen Partner
 * bleiben stehen (wirkungslos, im Editor markiert) — gemeldet als Info.
 */
function periodLinkStage(data: SchemaResult, rawPairs: unknown[], findings: ImportFinding[]): void {
    const byId = new Map(data.periods.map(p => [p.id, p]));
    const chrono = buildPeriodChronologyTs(data.periods, data.periods.map(p => p.id));
    const name = (id: string) => byId.get(id)?.name ?? id;
    const taken: string[] = [];
    const dropped: string[] = [];
    for (const raw of rawPairs.slice(0, IMPORT_LIMITS.periods)) {
        if (!isRecord(raw)) { dropped.push(i18n.t('validation:import.linkEntryInvalid')); continue; }
        const a = sanitizeString(raw.a, 100), b = sanitizeString(raw.b, 100);
        if (!a || !b || !byId.has(a) || !byId.has(b)) { dropped.push(i18n.t('validation:import.linkUnknown', { a: a ? name(a) : '?', b: b ? name(b) : '?' })); continue; }
        const from = periodLinkCandidateTs(chrono, a) === b ? a : periodLinkCandidateTs(chrono, b) === a ? b : undefined;
        if (!from) { dropped.push(i18n.t('validation:import.linkNotAdjacent', { a: name(a), b: name(b) })); continue; }
        byId.get(from)!.linkedToNext = true;
        taken.push(`${name(a)} = ${name(b)}`);
    }
    if (taken.length > 0) {
        findings.push({
            severity: 'info', code: 'period-link-pairs', resolution: 'kept',
            message: i18n.t('validation:import.linkPairs', { count: taken.length, list: `${taken.slice(0, 5).join(', ')}${taken.length > 5 ? ' …' : ''}` }),
            details: taken,
        });
    }
    if (dropped.length > 0) {
        findings.push({
            severity: 'warning', code: 'period-link-invalid', resolution: 'dropped',
            message: i18n.t('validation:import.linkInvalid', { count: dropped.length }),
            details: dropped,
        });
    }
    const after = buildPeriodChronologyTs(data.periods, data.periods.map(p => p.id));
    const orphan = data.periods.filter(p => p.linkedToNext && !after.linkNext.has(p.id)).map(p => p.name);
    if (orphan.length > 0) {
        findings.push({
            severity: 'info', code: 'period-link-orphan', resolution: 'kept',
            message: i18n.t('validation:import.linkOrphan', { count: orphan.length }),
            details: orphan,
        });
    }
}

// ─── Stufe 3: Topologie ──────────────────────────────────────────────────────

/**
 * Iterativer Tarjan → SCCs. Kanten INNERHALB einer SCC > 1 sind genau die
 * zyklus-beteiligten — sie werden verworfen (Rest ist per Konstruktion ein
 * DAG). Welche Kante fachlich falsch ist, weiß nur der Ausgräber, deshalb
 * kein selektiver Auto-Fix.
 */
function findCycleSccs(edges: Edge[]): Set<ID>[] {
    const adj = new Map<ID, ID[]>();
    const nodes = new Set<ID>();
    for (const e of edges) {
        nodes.add(e.from); nodes.add(e.to);
        const l = adj.get(e.from);
        if (l) l.push(e.to); else adj.set(e.from, [e.to]);
    }
    const index = new Map<ID, number>();
    const low = new Map<ID, number>();
    const onStack = new Set<ID>();
    const stack: ID[] = [];
    let counter = 0;
    const sccs: Set<ID>[] = [];

    for (const root of nodes) {
        if (index.has(root)) continue;
        // expliziter Stack: [node, nächster Nachbar-Index]
        const work: [ID, number][] = [[root, 0]];
        while (work.length > 0) {
            const frame = work[work.length - 1];
            const [v, i] = frame;
            if (i === 0) {
                index.set(v, counter); low.set(v, counter); counter++;
                stack.push(v); onStack.add(v);
            }
            const neighbors = adj.get(v) ?? [];
            if (i < neighbors.length) {
                frame[1] = i + 1;
                const w = neighbors[i];
                if (!index.has(w)) {
                    work.push([w, 0]);
                } else if (onStack.has(w)) {
                    low.set(v, Math.min(low.get(v)!, index.get(w)!));
                }
            } else {
                if (low.get(v) === index.get(v)) {
                    const scc = new Set<ID>();
                    let w: ID;
                    do {
                        w = stack.pop()!;
                        onStack.delete(w);
                        scc.add(w);
                    } while (w !== v);
                    if (scc.size > 1) sccs.push(scc);
                }
                work.pop();
                if (work.length > 0) {
                    const [parent] = work[work.length - 1];
                    low.set(parent, Math.min(low.get(parent)!, low.get(v)!));
                }
            }
        }
    }
    return sccs;
}

function topologyStage(data: SchemaResult, findings: ImportFinding[]): SchemaResult {
    const suName = new Map(data.sus.map(s => [s.id, s.name]));

    // Self-Loops
    let edges = data.edges;
    const selfLoops = edges.filter(e => e.from === e.to);
    if (selfLoops.length > 0) {
        edges = edges.filter(e => e.from !== e.to);
        findings.push({
            severity: 'error', code: 'edge-self-loop', resolution: 'dropped',
            message: i18n.t('validation:import.selfLoop', { count: selfLoops.length, names: nameList(selfLoops.map(e => suName.get(e.from) ?? e.from)) }),
        });
    }

    // Exakte Duplikate (gleiches from/to)
    const seenPair = new Set<string>();
    const deduped: Edge[] = [];
    const dupes: string[] = [];
    for (const e of edges) {
        const key = `${e.from}→${e.to}`;
        if (seenPair.has(key)) { dupes.push(`${suName.get(e.from) ?? e.from} → ${suName.get(e.to) ?? e.to}`); continue; }
        seenPair.add(key);
        deduped.push(e);
    }
    if (dupes.length > 0) {
        findings.push({
            severity: 'warning', code: 'edge-duplicate', resolution: 'dropped',
            message: i18n.t('validation:import.edgeDuplicate', { count: dupes.length }),
            details: dupes,
        });
    }
    edges = deduped;

    // Ursachen-Analyse (2026-10-06): Datierung der Rohdaten als Indiz, welche
    // Relation eines Zyklus bzw. welche Zuweisung eines Konflikts falsch ist.
    const analysisCtx = (periodsForCtx: Period[]): AnalysisContext => {
        const suToPeriod = new Map<ID, ID>();
        for (const p of periodsForCtx) for (const m of p.members) if (!suToPeriod.has(m)) suToPeriod.set(m, p.id);
        return {
            suName,
            suToPeriod,
            periodName: new Map(periodsForCtx.map(p => [p.id, p.name])),
            chrono: buildPeriodChronologyTs(periodsForCtx, periodsForCtx.map(p => p.id)),
        };
    };

    // Zyklen
    const sccs = findCycleSccs(edges);
    if (sccs.length > 0) {
        const inScc = (e: Edge) => sccs.some(scc => scc.has(e.from) && scc.has(e.to));
        const cyclic = edges.filter(inScc);
        const droppedCount = cyclic.length;
        const ctx = analysisCtx(data.periods);
        edges = edges.filter(e => !inScc(e));
        for (const scc of sccs.slice(0, 10)) {
            const analysis = analyzeCycle(scc, cyclic, ctx);
            const best = analysis.suggestions[0];
            findings.push({
                severity: 'error', code: 'edge-cycle', resolution: 'dropped',
                message: i18n.t('validation:import.edgeCycle', { names: nameList([...scc].map(id => suName.get(id) ?? id)) })
                    + (best
                        ? i18n.t(best.reversible ? 'validation:import.cycleCauseReversible' : 'validation:import.cycleCauseRemove', { from: best.fromName, to: best.toName })
                        : i18n.t('validation:import.cycleNoCause')),
                details: cyclic
                    .filter(e => scc.has(e.from) && scc.has(e.to))
                    .map(e => `${suName.get(e.from) ?? e.from} → ${suName.get(e.to) ?? e.to}`),
                analysis,
            });
        }
        if (sccs.length > 10) {
            findings.push({
                severity: 'error', code: 'edge-cycle',
                message: i18n.t('validation:import.moreCycles', { count: sccs.length - 10, dropped: droppedCount }),
                resolution: 'dropped',
            });
        }
    }

    // Redundanz (erlaubt — nur Info; bei sehr großen Graphen übersprungen)
    if (edges.length <= IMPORT_LIMITS.redundancyEdgeCap) {
        const redundant = computeRedundantEdgeIdsTs(edges);
        if (redundant.size > 0) {
            const share = redundant.size / edges.length;
            findings.push({
                severity: share > 0.3 ? 'warning' : 'info',
                code: 'edge-redundant', resolution: 'kept',
                message: i18n.t('validation:import.edgeRedundant', { count: redundant.size })
                    + (share > 0.3 ? i18n.t('validation:import.edgeRedundantHigh') : ''),
            });
        }
    }

    // Perioden-Topologie: jüngere SU darf keine ältere Periode tragen.
    // Läuft NACH der Zyklus-Bereinigung (computePeriodBounds überspringt
    // Zyklus-Knoten). Alle Verletzer werden in EINEM Pass entfernt —
    // deterministisch; dadurch kann mehr gestrichen werden als minimal nötig.
    let periods = data.periods;
    const periodAllIds = periods.map(p => p.id);
    // PHASEN (2026-07-27): Skala sind die SLOTS des Perioden-Baums; eine
    // Zuweisung ist ein INTERVALL. Verletzt ist sie erst, wenn das Intervall
    // den erlaubten Bereich GAR NICHT mehr schneidet.
    const periodChrono = buildPeriodChronologyTs(periods, periodAllIds);
    if (periodAllIds.length > 0 && edges.length > 0) {
        const suToPeriod = new Map<ID, ID>();
        for (const p of periods) for (const m of p.members) suToPeriod.set(m, p.id);
        const bounds = computePeriodBoundsTs(periodChrono, suToPeriod, edges);
        const violators = new Set<ID>();
        for (const [suId, pid] of suToPeriod) {
            const b = bounds.get(suId);
            if (!b) continue;
            const span = periodChrono.span.get(pid);
            if (!span) continue;
            if ((b.younger !== null && span.hi < b.younger) || (b.older !== null && span.lo > b.older)) {
                violators.add(suId);
            }
        }
        if (violators.size > 0) {
            const analysis = analyzePeriodConflicts(violators, edges, analysisCtx(periods));
            periods = periods.map(p => ({ ...p, members: p.members.filter(m => !violators.has(m)) }));
            findings.push({
                severity: 'error', code: 'period-topology', resolution: 'cleared',
                message: i18n.t('validation:import.periodTopology', {
                    count: violators.size, names: nameList([...violators].map(id => suName.get(id) ?? id)),
                }),
                details: analysis.items.map(it => i18n.t('validation:import.conflictDetail', {
                    name: it.name,
                    period: it.period,
                    list: it.conflicts.map(c => i18n.t('validation:import.conflictPartner', {
                        name: c.name,
                        period: c.period,
                        relation: i18n.t(c.relation === 'über' ? 'validation:relAbove' : 'validation:relBelow'),
                    })).join(', '),
                })),
                analysis,
            });
        }
    }

    // Perioden-SCHRANKEN-Attribute (jünger/gleich, älter/gleich; 2026-07-26):
    // unbekannte Perioden-Referenzen und Schranken, die Relationen, der
    // Gegen-Schranke oder der festen Zuweisung widersprechen, werden
    // entfernt (ein Pass, deterministisch — bei wechselseitigen Konflikten
    // kann mehr gestrichen werden als minimal nötig).
    let sus = data.sus;
    {
        const known = new Set(periodAllIds);
        const strippedRefs: string[] = [];
        sus = sus.map(su => {
            if (su.youngerOrEqualPeriodId === undefined && su.olderOrEqualPeriodId === undefined) return su;
            const next = { ...su };
            if (next.youngerOrEqualPeriodId !== undefined && !known.has(next.youngerOrEqualPeriodId)) {
                strippedRefs.push(i18n.t('validation:import.boundRefDetail', {
                    su: su.name,
                    bound: i18n.t(su.youngerBoundStrict ? 'validation:bound.youngerStrict' : 'validation:bound.youngerEq'),
                    period: next.youngerOrEqualPeriodId,
                }));
                delete next.youngerOrEqualPeriodId;
                delete next.youngerBoundStrict;
            }
            if (next.olderOrEqualPeriodId !== undefined && !known.has(next.olderOrEqualPeriodId)) {
                strippedRefs.push(i18n.t('validation:import.boundRefDetail', {
                    su: su.name,
                    bound: i18n.t(su.olderBoundStrict ? 'validation:bound.olderStrict' : 'validation:bound.olderEq'),
                    period: next.olderOrEqualPeriodId,
                }));
                delete next.olderOrEqualPeriodId;
                delete next.olderBoundStrict;
            }
            return next;
        });
        if (strippedRefs.length > 0) {
            findings.push({
                severity: 'warning', code: 'period-bound-ref', resolution: 'cleared',
                message: i18n.t('validation:import.periodBoundRef', { count: strippedRefs.length }),
                details: strippedRefs,
            });
        }
        if (periodAllIds.length > 0) {
            const suToPeriod = new Map<ID, ID>();
            for (const p of periods) for (const m of p.members) suToPeriod.set(m, p.id);
            // SKALA (2026-08-03): auf dem Perioden-BAUM rechnen, nicht auf der
            // flachen Liste. Flach bekam jede Mutter-Periode einen eigenen
            // Slot NEBEN ihren Phasen — „älter/gleich Periode C" landete
            // hinter „Phase C2", und die Prüfung strich reihenweise KORREKTE
            // Schranken (PeriodenTest300: 16 von 26 beim Import gelöscht).
            const chrono = buildPeriodChronologyTs(periods, periodAllIds);
            const intrinsic = intrinsicPeriodBoundsTs(sus, chrono);
            const boundsWithIntrinsic = computePeriodBoundsTs(chrono, suToPeriod, edges, intrinsic);
            const conflicted: string[] = [];
            sus = sus.map(su => {
                if (su.youngerOrEqualPeriodId === undefined && su.olderOrEqualPeriodId === undefined) return su;
                const b = boundsWithIntrinsic.get(su.id);
                const minI = b?.younger ?? 0;
                const maxI = b?.older ?? chrono.slots.length - 1;
                const pid = suToPeriod.get(su.id);
                // Eine feste Zuweisung ist ein INTERVALL (Periode mit Phasen) —
                // sie muss den erlaubten Bereich SCHNEIDEN, wie in setPeriodBound.
                const span = pid !== undefined ? chrono.span.get(pid) : undefined;
                const bad = minI > maxI || (span !== undefined && (span.hi < minI || span.lo > maxI));
                if (!bad) return su;
                conflicted.push(suName.get(su.id) ?? su.id);
                const next = { ...su };
                delete next.youngerOrEqualPeriodId;
                delete next.olderOrEqualPeriodId;
                delete next.youngerBoundStrict;
                delete next.olderBoundStrict;
                return next;
            });
            if (conflicted.length > 0) {
                findings.push({
                    severity: 'warning', code: 'period-bound-conflict', resolution: 'cleared',
                    message: i18n.t('validation:import.periodBoundConflict', { names: nameList(conflicted) }),
                });
            }
        }
    }

    return { ...data, sus, edges, periods };
}

// ─── Stufe 3b: Gleichsetzungen (same as) ─────────────────────────────────────

/**
 * Läuft NACH der Topologie-Stufe (Edges sind zyklenfrei). Paare werden
 * sequenziell akzeptiert; jedes Paar muss die Eingabe-Invariante erfüllen:
 * kein chronologischer Pfad zwischen den Klassen.
 */
function sameAsStage(
    rawPairs: unknown[],
    sus: SU[],
    edges: Edge[],
    findings: ImportFinding[],
): SameAsPair[] {
    if (rawPairs.length === 0) return [];
    if (rawPairs.length > IMPORT_LIMITS.sus) {
        findings.push({
            severity: 'error', code: 'same-as-limit', resolution: 'dropped',
            message: i18n.t('validation:import.sameAsLimit'),
        });
        return [];
    }
    const suIds = new Set(sus.map(s => s.id));
    const suName = new Map(sus.map(s => [s.id, s.name]));

    let invalid = 0;
    let missingRef = 0;
    const missingRefList: string[] = [];
    let duplicates = 0;
    const duplicateList: string[] = [];
    const conflictMessages: string[] = [];
    const accepted: SameAsPair[] = [];
    const seenIds = new Set<ID>();

    for (const raw of rawPairs) {
        if (!isRecord(raw)) { invalid++; continue; }
        const id = sanitizeString(raw.id, 100);
        const a = sanitizeString(raw.a, 100);
        const b = sanitizeString(raw.b, 100);
        if (!id || !a || !b || a === b || seenIds.has(id)) { invalid++; continue; }
        if (!suIds.has(a) || !suIds.has(b)) { missingRef++; missingRefList.push(`${suName.get(a) ?? a} / ${suName.get(b) ?? b}`); continue; }
        const check = canAddSameAsPairTs(accepted, edges, a, b);
        if (!check.valid) {
            if (check.reason === 'duplicate') { duplicates++; duplicateList.push(`${suName.get(a) ?? a} = ${suName.get(b) ?? b}`); continue; }
            conflictMessages.push(
                `${suName.get(a) ?? a} = ${suName.get(b) ?? b}`
                + (check.path ? i18n.t('validation:path', { path: check.path.map(x => suName.get(x) ?? x).join(' → ') }) : ''),
            );
            continue;
        }
        seenIds.add(id);
        accepted.push({ id, a, b });
    }

    if (invalid > 0) {
        findings.push({
            severity: 'error', code: 'same-as-invalid', resolution: 'dropped',
            message: i18n.t('validation:import.sameAsInvalid', { count: invalid }),
        });
    }
    if (missingRef > 0) {
        findings.push({
            severity: 'warning', code: 'same-as-missing-su', resolution: 'dropped',
            message: i18n.t('validation:import.sameAsMissingSu', { count: missingRef }),
            details: missingRefList,
        });
    }
    if (duplicates > 0) {
        findings.push({
            severity: 'info', code: 'same-as-duplicate', resolution: 'dropped',
            message: i18n.t('validation:import.sameAsDuplicate', { count: duplicates }),
            details: duplicateList,
        });
    }
    if (conflictMessages.length > 0) {
        findings.push({
            severity: 'error', code: 'same-as-chronological', resolution: 'dropped',
            message: i18n.t('validation:import.sameAsChronological', { count: conflictMessages.length, names: nameList(conflictMessages) }),
        });
    }
    return accepted;
}

// ─── Stufe 3b'': ungleich gepflegte Gleichsetzungs-Klassen ───────────────────

/**
 * WARNUNG „ungleich gepflegt" ENTFERNT (2026-11-12, nicht mehr
 * nötig) — die App behandelt die Klasse überall
 * als Einheit; gemeldet wird nur noch, was erst durch die Gleichsetzung
 * redundant wird (unten). Ursprung:
 * (2026-10-18: Minigraph zeigte für gleichgesetzte SUs verschiedene
 * Nachbarschaften; im Datensatz steht z. B. bei D nichts über B, obwohl
 * A unter B liegt und A = C = D = E.) Gleichsetzung ist nicht-destruktiv:
 * jede SU behält ihre eigenen Relationen. Die App behandelt die Klasse
 * überall als EINE Einheit (Relationen-Liste, Kontextmenü, Minigraph,
 * Zeichnung mit kollabiertem Knoten) — Relationen, die nur an einem
 * Mitglied hängen, gelten damit stillschweigend für alle. Das wird hier
 * NICHT verändert, nur gemeldet, mit Namen je Mitglied: welche Relationen
 * nur dieses Mitglied trägt.
 */
function sameAsRelationsStage(sus: SU[], edges: Edge[], sameAs: SameAsPair[], findings: ImportFinding[]): void {
    if (sameAs.length === 0) return;
    const suName = new Map(sus.map(s => [s.id, s.name]));
    const rep = buildSameAsRepTs(sameAs, sus.map(s => s.id));
    const members = new Map<ID, ID[]>();
    for (const s of sus) {
        const r = rep.get(s.id) ?? s.id;
        const list = members.get(r);
        if (list) list.push(s.id);
        else members.set(r, [s.id]);
    }
    const nameOf = (id: ID) => suName.get(id) ?? id;
    const sortedNames = (ids: Iterable<ID>) => [...ids].map(nameOf).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    // Relationen, die ERST durch die Gleichsetzung redundant werden (auf der
    // Klassen-Ebene indirekt erreichbar): bleiben erhalten, entfallen aber in
    // der Zeichnung als impliziert; der Relationen-Screen markiert sie.
    const rawRedundant = computeRedundantEdgeIdsTs(edges);
    const classRedundant = computeRedundantEdgeIdsAcrossSameAsTs(edges, rep);
    const onlyByClass = edges.filter(e => classRedundant.has(e.id) && !rawRedundant.has(e.id));
    if (onlyByClass.length > 0) {
        const classLabel = (id: ID) => {
            const r = rep.get(id);
            if (r === undefined) return nameOf(id);
            return sortedNames(members.get(r) ?? [id]).join('=');
        };
        const pairs = onlyByClass.map(e => `${nameOf(e.from)} → ${nameOf(e.to)}`);
        const lines = onlyByClass.map((e, i) => `${pairs[i]}  (${classLabel(e.from)} → ${classLabel(e.to)})`);
        findings.push({
            severity: 'info', code: 'same-as-redundant-relations', resolution: 'kept',
            message: i18n.t('validation:import.sameAsRedundantRelations', { count: onlyByClass.length, names: nameList(pairs) }),
            details: lines,
        });
    }
}

// ─── Stufe 3b': Perioden über Gleichsetzungen hinweg ─────────────────────────

/**
 * (2026-10-08: Validierungs-, kein Render-Problem — beim Import und in
 * der App abfangen, melden, Lösung vorschlagen.) Gleich-
 * gesetzte SUs sind dieselbe Einheit: ihre Datierungen müssen
 * zusammenpassen und den Relationen ALLER Mitglieder genügen. Die
 * Topologie-Stufe prüft je SU und sieht das nicht.
 *
 * Bereinigung wie `period-topology`: die wahrscheinlich falschen Zuweisungen
 * (`culprits`, s. sameAsPeriods.ts) werden gelöst; Analyse mit Klick-
 * Korrektur je Zuweisung.
 */
function sameAsPeriodStage(
    sus: SU[],
    edges: Edge[],
    periods: Period[],
    sameAs: SameAsPair[],
    findings: ImportFinding[],
): Period[] {
    if (sameAs.length === 0 || periods.length === 0) return periods;
    const chrono = buildPeriodChronologyTs(periods, periods.map(p => p.id));
    const conflicts = findSameAsPeriodConflictsTs({ sus, edges, periods, sameAs, chrono });
    if (conflicts.length === 0) return periods;
    const suName = new Map(sus.map(s => [s.id, s.name]));
    const periodName = new Map(periods.map(p => [p.id, p.name]));
    const suToPeriod = new Map<ID, ID>();
    for (const p of periods) for (const m of p.members) if (!suToPeriod.has(m)) suToPeriod.set(m, p.id);
    const drop = new Set<ID>();
    for (const c of conflicts) for (const id of c.culprits) drop.add(id);

    const analysis: FindingAnalysis = {
        kind: 'period-conflict',
        items: conflicts.flatMap(c => c.culprits.map(id => {
            const others = c.assignments.filter(a => a.suId !== id);
            return {
                suId: id,
                name: suName.get(id) ?? id,
                period: periodName.get(suToPeriod.get(id) ?? '') ?? '—',
                conflicts: c.witnesses.map(w => ({
                    id: w.suId,
                    name: suName.get(w.suId) ?? w.suId,
                    period: periodName.get(w.periodId) ?? w.periodId,
                    relation: w.relation,
                    direct: false,
                })),
                suggestion: c.kind === 'disjoint'
                    ? i18n.t('validation:import.sameAsPeriodSuggestDisjoint', { message: c.message, name: suName.get(id) ?? id })
                        + (others.length > 0
                            ? i18n.t('validation:import.sameAsPeriodMatching', {
                                list: others.map(a => i18n.t('validation:import.sameAsPeriodItem', {
                                    name: suName.get(a.suId) ?? a.suId, period: periodName.get(a.periodId) ?? a.periodId,
                                })).join(', '),
                            })
                            : '.')
                    : i18n.t('validation:import.sameAsPeriodSuggestRelation', { message: c.message, name: suName.get(id) ?? id }),
            };
        })),
    };
    findings.push({
        severity: 'error', code: 'same-as-period-conflict', resolution: 'cleared',
        message: i18n.t('validation:import.sameAsPeriodConflict', {
            count: drop.size, names: nameList([...drop].map(id => suName.get(id) ?? id)),
        }),
        details: conflicts.map(c => c.message),
        analysis,
    });
    return periods.map(p => ({ ...p, members: p.members.filter(m => !drop.has(m)) }));
}

// ─── Stufe 3c: Zeitgleichheiten (contemporary) ──────────────────────────────

/** `contemporaryClassOf` (`contemporary.ts`) ohne Regelmodul: Klasse der SU samt ihrer selbst, ohne Partner `[suId]`. */
function contemporaryClassOfTs(pairs: ContemporaryPair[], suId: ID): ID[] {
    const rep = buildSameAsRepTs(pairs);
    const r = rep.get(suId);
    if (r === undefined) return [suId];
    const members: ID[] = [];
    for (const [su, rr] of rep) if (rr === r) members.push(su);
    return members;
}

/** Schlüssel eines Perioden-Konflikts — wie `conflictKey` in `sameAsPeriods.ts`. */
const sapConflictKey = (c: SameAsPeriodConflict) => `${c.kind}|${[...c.members].sort().join(',')}|${c.assignments.map(a => `${a.suId}:${a.periodId}`).sort().join(',')}`;

/** `newSameAsPeriodConflicts` (`sameAsPeriods.ts`) ohne Regelmodul: Konflikte von `after`, die `before` noch nicht hatte. */
function newSameAsPeriodConflictsTs(before: SameAsPeriodInput, after: SameAsPeriodInput): SameAsPeriodConflict[] {
    const old = new Set(findSameAsPeriodConflictsTs(before).map(sapConflictKey));
    return findSameAsPeriodConflictsTs(after).filter(c => !old.has(sapConflictKey(c)));
}

/**
 * Läuft NACH sameAsStage (Paare sequenziell akzeptieren; Invarianten: kein
 * chronologischer Pfad in der Zeit-Klasse, konsistente Perioden). Bei
 * EINSEITIGER Perioden-Zuweisung wird die Periode deterministisch auf die
 * Partner vervollständigt („übernehmen") — sofern die topologische
 * Perioden-Validierung das erlaubt; sonst wird das Paar verworfen.
 */
function contemporaryStage(
    rawPairs: unknown[],
    sus: SU[],
    edges: Edge[],
    sameAs: SameAsPair[],
    periods: Period[],
    findings: ImportFinding[],
): { pairs: ContemporaryPair[]; periods: Period[] } {
    if (rawPairs.length === 0) return { pairs: [], periods };
    if (rawPairs.length > IMPORT_LIMITS.sus) {
        findings.push({
            severity: 'error', code: 'contemporary-limit', resolution: 'dropped',
            message: i18n.t('validation:import.contemporaryLimit'),
        });
        return { pairs: [], periods };
    }
    const suIds = new Set(sus.map(s => s.id));
    const suName = new Map(sus.map(s => [s.id, s.name]));
    const periodIds = periods.map(p => p.id);
    const membersByPeriod = new Map(periods.map(p => [p.id, [...p.members]]));
    const currentPeriods = (): Period[] =>
        periods.map(p => ({ ...p, members: membersByPeriod.get(p.id)! }));
    const buildSuToPeriod = (): Map<ID, ID> => {
        const map = new Map<ID, ID>();
        for (const pid of periodIds) {
            for (const sid of membersByPeriod.get(pid)!) {
                if (!map.has(sid)) map.set(sid, pid);
            }
        }
        return map;
    };

    let invalid = 0;
    let missingRef = 0;
    const missingRefList: string[] = [];
    let duplicates = 0;
    const duplicateList: string[] = [];
    const chronoMessages: string[] = [];
    const periodConflicts: string[] = [];
    const conflictItems: ContemporaryConflictItem[] = [];
    const periodName = new Map(periods.map(p => [p.id, p.name]));
    // Seite eines Konflikts: Zeitgleich-Klasse (Namen) + Periode der Klasse.
    const conflictSide = (suId: ID): { names: string[]; period?: string } => {
        const cls = contemporaryClassOfTs(accepted, suId);
        const pid = periodOfMembers(cls, currentPeriods());
        return { names: cls.map(id => suName.get(id) ?? id), period: pid ? periodName.get(pid) : undefined };
    };
    const propagatedNames: string[] = [];
    const accepted: ContemporaryPair[] = [];
    const seenIds = new Set<ID>();
    // Zeit-Klasse gegen Schranken (2026-11-08): je akzeptiertem Paar
    // der Vorher/Nachher-Vergleich über `sameAsPeriods` — die Relationen aller
    // Klassen-Mitglieder gelten gemeinsam. Verworfen wird nur das Paar.
    const chrono = periods.length > 0 ? buildPeriodChronologyTs(periods, periodIds) : null;
    const boundsConflicts: string[] = [];

    for (const raw of rawPairs) {
        if (!isRecord(raw)) { invalid++; continue; }
        const id = sanitizeString(raw.id, 100);
        const a = sanitizeString(raw.a, 100);
        const b = sanitizeString(raw.b, 100);
        if (!id || !a || !b || a === b || seenIds.has(id)) { invalid++; continue; }
        if (!suIds.has(a) || !suIds.has(b)) { missingRef++; missingRefList.push(`${suName.get(a) ?? a} / ${suName.get(b) ?? b}`); continue; }
        const check = canAddContemporaryPairTs(accepted, sameAs, edges, currentPeriods(), a, b);
        const pairLabel = `${suName.get(a) ?? a} ≈ ${suName.get(b) ?? b}`;
        if (!check.valid) {
            if (check.reason === 'duplicate' || check.reason === 'same-class') { duplicates++; duplicateList.push(pairLabel); continue; }
            if (check.reason === 'period-conflict') {
                periodConflicts.push(pairLabel);
                conflictItems.push({ a: conflictSide(a), b: conflictSide(b), pair: { a: suName.get(a) ?? a, b: suName.get(b) ?? b } });
                continue;
            }
            chronoMessages.push(
                pairLabel
                + (check.path ? i18n.t('validation:path', { path: check.path.map(x => suName.get(x) ?? x).join(' → ') }) : ''),
            );
            continue;
        }
        const periodsBefore = currentPeriods();
        const propagatedNow: { list: ID[]; suId: ID }[] = [];
        if (check.propagate) {
            // Einseitige Zuweisung deterministisch vervollständigen — nur
            // wenn die Perioden-Topologie das für JEDEN Partner erlaubt.
            const suToPeriod = buildSuToPeriod();
            const ok = check.propagate.suIds.every(suId =>
                canAssignSuToPeriodTs(suId, check.propagate!.periodId, periodIds, suToPeriod, edges).valid,
            );
            if (!ok) {
                periodConflicts.push(pairLabel);
                conflictItems.push({
                    a: conflictSide(a), b: conflictSide(b), pair: { a: suName.get(a) ?? a, b: suName.get(b) ?? b },
                    blocked: check.propagate.suIds.map(id => suName.get(id) ?? id),
                });
                continue;
            }
            const list = membersByPeriod.get(check.propagate.periodId)!;
            for (const suId of check.propagate.suIds) {
                if (!list.includes(suId)) {
                    list.push(suId);
                    propagatedNow.push({ list, suId });
                }
            }
        }
        if (chrono) {
            const before = { sus, edges, periods: periodsBefore, sameAs, contemporary: accepted, chrono };
            const fresh = newSameAsPeriodConflictsTs(before, { ...before, periods: currentPeriods(), contemporary: [...accepted, { a, b }] });
            if (fresh.length > 0) {
                // Übernahme zurücknehmen, Paar verwerfen
                for (const { list, suId } of propagatedNow) { const i = list.indexOf(suId); if (i >= 0) list.splice(i, 1); }
                boundsConflicts.push(`${pairLabel}: ${fresh[0].message}`);
                continue;
            }
        }
        for (const { suId } of propagatedNow) propagatedNames.push(suName.get(suId) ?? suId);
        seenIds.add(id);
        accepted.push({ id, a, b });
    }

    if (invalid > 0) {
        findings.push({
            severity: 'error', code: 'contemporary-invalid', resolution: 'dropped',
            message: i18n.t('validation:import.contemporaryInvalid', { count: invalid }),
        });
    }
    if (missingRef > 0) {
        findings.push({
            severity: 'warning', code: 'contemporary-missing-su', resolution: 'dropped',
            message: i18n.t('validation:import.contemporaryMissingSu', { count: missingRef }),
            details: missingRefList,
        });
    }
    if (duplicates > 0) {
        findings.push({
            severity: 'info', code: 'contemporary-duplicate', resolution: 'dropped',
            message: i18n.t('validation:import.contemporaryDuplicate', { count: duplicates }),
            details: duplicateList,
        });
    }
    if (chronoMessages.length > 0) {
        findings.push({
            severity: 'error', code: 'contemporary-chronological', resolution: 'dropped',
            message: i18n.t('validation:import.contemporaryChronological', { count: chronoMessages.length, names: nameList(chronoMessages) }),
        });
    }
    if (periodConflicts.length > 0) {
        // Paar wird verworfen (Standard, 2026-10-22: Zuweisungen
        // bleiben); die Analyse bietet im Wizard die Maßnahmen an — Zuweisung
        // einer Seite lösen (dann greift die Übernahme) oder Paar entfernen.
        const sideText = (s: { names: string[]; period?: string }) =>
            s.period
                ? i18n.t('validation:import.contemporaryConflictSideDated', { names: s.names.join(' = '), period: s.period })
                : i18n.t('validation:import.contemporaryConflictSideUndated', { names: s.names.join(' = ') });
        findings.push({
            severity: 'error', code: 'contemporary-period-conflict', resolution: 'dropped',
            message: i18n.t('validation:import.contemporaryPeriodConflict', { count: periodConflicts.length, names: nameList(periodConflicts) }),
            details: conflictItems.map(it => it.blocked
                ? i18n.t('validation:import.contemporaryConflictBlocked', { a: sideText(it.a), b: sideText(it.b), names: it.blocked.join(', ') })
                : i18n.t('validation:import.contemporaryConflictDetail', { a: sideText(it.a), b: sideText(it.b) })),
            analysis: { kind: 'contemporary-conflict', items: conflictItems },
        });
    }
    if (boundsConflicts.length > 0) {
        findings.push({
            severity: 'error', code: 'contemporary-bounds-conflict', resolution: 'dropped',
            message: i18n.t('validation:import.contemporaryBoundsConflict', { count: boundsConflicts.length }),
            details: boundsConflicts,
        });
    }
    if (propagatedNames.length > 0) {
        findings.push({
            severity: 'info', code: 'contemporary-period-propagated', resolution: 'kept',
            message: i18n.t('validation:import.contemporaryPropagated', { names: nameList(propagatedNames) }),
        });
    }
    return { pairs: accepted, periods: currentPeriods() };
}

// ─── Stufe 4: weiche Warnungen ───────────────────────────────────────────────

function softStage(data: SchemaResult, findings: ImportFinding[]): void {
    const connected = new Set<ID>();
    for (const e of data.edges) { connected.add(e.from); connected.add(e.to); }
    const orphans = data.sus.filter(s => !connected.has(s.id)).length;
    if (orphans > 0 && data.edges.length > 0) {
        findings.push({
            severity: 'info', code: 'su-orphan', resolution: 'kept',
            message: i18n.t('validation:import.suOrphan', { count: orphans }),
        });
    }

    const nameCount = new Map<string, number>();
    for (const s of data.sus) nameCount.set(s.name, (nameCount.get(s.name) ?? 0) + 1);
    const dupNames = [...nameCount.entries()].filter(([, n]) => n > 1);
    if (dupNames.length > 0) {
        findings.push({
            severity: 'warning', code: 'su-duplicate-name', resolution: 'kept',
            message: i18n.t('validation:import.suDuplicateName', { count: dupNames.length, names: nameList(dupNames.map(([n]) => n)) }),
        });
    }

    const emptyGroups = data.groups.filter(g => g.members.length === 0 && !(g.subgroupIds?.length)).length;
    if (emptyGroups > 0) {
        findings.push({
            severity: 'info', code: 'group-empty', resolution: 'kept',
            message: i18n.t('validation:import.groupEmpty', { count: emptyGroups }),
        });
    }
    const emptyPeriods = data.periods.filter(p => p.members.length === 0).length;
    if (emptyPeriods > 0) {
        findings.push({
            severity: 'info', code: 'period-empty', resolution: 'kept',
            message: i18n.t('validation:import.periodEmpty', { count: emptyPeriods }),
        });
    }

    /*
     * EINGESCHLOSSENE SUs OHNE ZUWEISUNG (2026-07-29): beim Importieren
     * fremder Daten wird immer geprüft, ob es eingeschlossene Knoten mit
     * nicht übernommenen Perioden/Phasen oder Schranken gibt.
     *
     * Liegt eine unzugewiesene SU auf einem gerichteten Pfad zwischen zwei
     * Mitgliedern DERSELBEN Periode, dann gehört sie chronologisch dorthin —
     * sie ist zwischen ihnen eingeschlossen, etwas anderes lässt die
     * Stratigrafie nicht zu. Fremde Datensätze führen diese Zuweisung oft
     * nicht mit, weil sie im Ursprungssystem implizit war.
     *
     * Warum das mehr als Kosmetik ist: Das Layout muss solche SUs in den
     * Perioden-Container aufnehmen, sonst wird dessen Kontraktion zyklisch
     * und ELK dreht eine Kante um (aufwärts laufende Kanten sind TABU). Es
     * tut das automatisch — aber stillschweigend. Wer die Meldung hier sieht,
     * kann die Zuweisung stattdessen in den DATEN nachtragen, wo sie
     * hingehört; dann stimmen auch Filter, Export und Auswertungen.
     *
     * Bewusst nur eine WARNUNG mit `kept`: Die Daten sind nicht falsch, nur
     * unvollständig. Automatisch zuweisen wäre eine inhaltliche Entscheidung
     * über fremdes Material — das darf der Import nicht.
     */
    {
        const assignedPeriodOf = new Map<ID, ID>();
        for (const p of data.periods) for (const m of p.members) assignedPeriodOf.set(m, p.id);
        if (assignedPeriodOf.size > 0) {
            const succ = new Map<ID, ID[]>();
            const pred = new Map<ID, ID[]>();
            for (const e of data.edges) {
                (succ.get(e.from) ?? succ.set(e.from, []).get(e.from)!).push(e.to);
                (pred.get(e.to) ?? pred.set(e.to, []).get(e.to)!).push(e.from);
            }
            const reach = (seed: ID[], adj: Map<ID, ID[]>): Set<ID> => {
                const seen = new Set<ID>(seed);
                const stack = [...seed];
                while (stack.length) {
                    for (const nx of adj.get(stack.pop()!) ?? []) {
                        if (seen.has(nx)) continue;
                        seen.add(nx);
                        stack.push(nx);
                    }
                }
                return seen;
            };
            const nameOf = new Map(data.sus.map(s => [s.id, s.name]));
            const trapped = new Map<ID, string>(); // SU → Perioden-Name
            for (const p of data.periods) {
                if (p.members.length < 2) continue;
                const down = reach(p.members, succ);
                const up = reach(p.members, pred);
                for (const id of down) {
                    if (!up.has(id) || assignedPeriodOf.has(id) || trapped.has(id)) continue;
                    trapped.set(id, p.name);
                }
            }
            // Schranken zählen als „teilweise übernommen" — sie halten die SU
            // im richtigen Bereich, auch ohne volle Zuweisung.
            const withoutBound: ID[] = [];
            const withBound: ID[] = [];
            for (const id of trapped.keys()) {
                const su = data.sus.find(s => s.id === id);
                const hasBound = !!(su?.youngerOrEqualPeriodId || su?.olderOrEqualPeriodId);
                (hasBound ? withBound : withoutBound).push(id);
            }
            if (withoutBound.length > 0) {
                findings.push({
                    severity: 'warning', code: 'period-trapped-unassigned', resolution: 'kept',
                    message: i18n.t('validation:import.trappedUnassigned', {
                        count: withoutBound.length,
                        names: nameList(withoutBound.map(id => i18n.t('validation:import.trappedItem', { name: nameOf.get(id) ?? id, period: trapped.get(id) }))),
                    }),
                });
            }
            if (withBound.length > 0) {
                findings.push({
                    severity: 'info', code: 'period-trapped-bounded', resolution: 'kept',
                    message: i18n.t('validation:import.trappedBounded', {
                        count: withBound.length, names: nameList(withBound.map(id => nameOf.get(id) ?? id)),
                    }),
                });
            }
        }
    }
}

// ─── Stufe 3d: Gruppenphasen ─────────────────────────────────────────────────

/**
 * Läuft NACH Gruppen, Perioden, Gleichsetzungen und Zeitgleichheiten — die
 * Gruppenphasen-Folge wird gegen all das geprüft (`utils/groupPhases.ts`).
 * Struktur: Gruppe muss existieren, Mitglieder müssen in der Gruppe liegen
 * (direkt oder über Untergruppen), je SU eine Gruppenphase (erste gewinnt —
 * so liest es auch die Layout-Engine). Chronologie: widerspricht der Satz als
 * Ganzes, werden die Zuordnungen in Listenreihenfolge einzeln angenommen und
 * die widersprechenden gelöst; die SU bleibt Gruppenmitglied ohne Gruppenphase.
 */
function groupPhaseStage(
    rawPhases: unknown[],
    rawPairs: unknown[],
    data: { sus: SU[]; edges: Edge[]; groups: Group[]; periods: Period[]; sameAs: SameAsPair[]; contemporary: ContemporaryPair[] },
    findings: ImportFinding[],
): { phases: GroupPhase[]; pairs: GroupPhaseContemporaryPair[] } {
    if (rawPhases.length === 0) {
        if (rawPairs.length > 0) {
            findings.push({
                severity: 'warning', code: 'group-phase-contemporary-ref', resolution: 'dropped',
                message: i18n.t('validation:import.gpContemporaryNoPhases', { count: rawPairs.length }),
            });
        }
        return { phases: [], pairs: [] };
    }
    if (rawPhases.length > IMPORT_LIMITS.groups || rawPairs.length > IMPORT_LIMITS.groups) {
        findings.push({
            severity: 'error', code: 'group-phase-limit', resolution: 'dropped',
            message: i18n.t('validation:import.gpLimit'),
        });
        return { phases: [], pairs: [] };
    }

    const groupById = new Map(data.groups.map(g => [g.id, g]));
    const suName = new Map(data.sus.map(s => [s.id, s.name]));
    const transitive = new Map<ID, Set<ID>>();
    const susOfGroup = (gid: ID): Set<ID> => {
        let set = transitive.get(gid);
        if (set) return set;
        set = new Set<ID>();
        const seen = new Set<ID>();
        const stack = [gid];
        while (stack.length > 0) {
            const cur = stack.pop()!;
            if (seen.has(cur)) continue;
            seen.add(cur);
            const g = groupById.get(cur);
            if (!g) continue;
            for (const m of g.members) set.add(m);
            stack.push(...(g.subgroupIds ?? []));
        }
        transitive.set(gid, set);
        return set;
    };

    // ── Schema + Struktur ────────────────────────────────────────────────
    let invalid = 0, noGroup = 0, foreign = 0, multi = 0, replacedColors = 0;
    const noGroupList: string[] = [], foreignList: string[] = [], multiList: string[] = [];
    const seenIds = new Set<ID>();
    const taken = new Set<ID>();
    let phases: GroupPhase[] = [];
    for (const raw of rawPhases) {
        if (!isRecord(raw)) { invalid++; continue; }
        const id = sanitizeString(raw.id, 100);
        const givenName = sanitizeString(raw.name, IMPORT_LIMITS.nameLen) ?? '';
        const name = clampGroupName(givenName);
        const fullName = name !== givenName ? givenName : sanitizeString(raw.fullName, IMPORT_LIMITS.nameLen);
        const groupId = sanitizeString(raw.groupId, 100);
        if (!id || !name || !groupId || seenIds.has(id)) { invalid++; continue; }
        if (!groupById.has(groupId)) { noGroup++; noGroupList.push(i18n.t('validation:import.gpNoGroupDetail', { name: givenName, group: groupId })); continue; }
        seenIds.add(id);
        const allowed = susOfGroup(groupId);
        const members: ID[] = [];
        for (const m of new Set(stringIdArray(raw.members))) {
            if (!allowed.has(m)) { foreign++; foreignList.push(i18n.t('validation:import.gpAssignDetail', { su: suName.get(m) ?? m, phase: name })); continue; }
            if (taken.has(m)) { multi++; multiList.push(i18n.t('validation:import.gpAssignDetail', { su: suName.get(m) ?? m, phase: name })); continue; }
            taken.add(m);
            members.push(m);
        }
        const phase: GroupPhase = { id, name, groupId, members };
        if (fullName && fullName !== name) phase.fullName = fullName;
        const description = sanitizeString(raw.description, IMPORT_LIMITS.descLen);
        if (description) phase.description = description;
        if (raw.color !== undefined && raw.color !== null) {
            const { color, replaced } = sanitizeColor(raw.color);
            if (replaced) replacedColors++; else phase.color = color;
        }
        if (raw.visible === false) phase.visible = false;
        phases.push(phase);
    }
    if (invalid > 0) {
        findings.push({
            severity: 'error', code: 'group-phase-invalid', resolution: 'dropped',
            message: i18n.t('validation:import.gpInvalid', { count: invalid }),
        });
    }
    if (noGroup > 0) {
        findings.push({
            severity: 'error', code: 'group-phase-group-missing', resolution: 'dropped',
            message: i18n.t('validation:import.gpGroupMissing', { count: noGroup }),
            details: noGroupList,
        });
    }
    if (foreign > 0) {
        findings.push({
            severity: 'warning', code: 'group-phase-member-foreign', resolution: 'cleared',
            message: i18n.t('validation:import.gpMemberForeign', { count: foreign }),
            details: foreignList,
        });
    }
    if (multi > 0) {
        findings.push({
            severity: 'error', code: 'group-phase-multi', resolution: 'cleared',
            message: i18n.t('validation:import.gpMulti', { count: multi }),
            details: multiList,
        });
    }
    if (replacedColors > 0) {
        findings.push({
            severity: 'warning', code: 'color-replaced', resolution: 'cleared',
            message: i18n.t('validation:import.gpColorReplaced', { count: replacedColors }),
        });
    }

    // ── Chronologie der Zuordnungen ──────────────────────────────────────
    const world = (p: GroupPhase[], pairs: { a: ID; b: ID }[]): GroupPhaseWorld => ({
        sus: data.sus, edges: data.edges, periods: data.periods,
        sameAs: data.sameAs, contemporary: data.contemporary,
        groupPhases: p, groupPhaseContemporary: pairs,
    });
    if (findGroupPhaseConflictTs(world(phases, []))) {
        const working = phases.map(p => ({ ...p, members: [] as ID[] }));
        const rejected: string[] = [];
        phases.forEach((p, i) => {
            for (const m of p.members) {
                working[i].members.push(m);
                if (findGroupPhaseConflictTs(world(working, []))) {
                    working[i].members.pop();
                    rejected.push(i18n.t('validation:import.gpAssignDetail', { su: suName.get(m) ?? m, phase: p.name }));
                }
            }
        });
        phases = working;
        if (rejected.length > 0) {
            findings.push({
                severity: 'error', code: 'group-phase-conflict', resolution: 'cleared',
                message: i18n.t('validation:import.gpConflict', {
                    count: rejected.length,
                    list: rejected.slice(0, 8).join(', ') + (rejected.length > 8 ? i18n.t('validation:moreCount', { count: rejected.length - 8 }) : ''),
                }),
            });
        } else {
            // Die Folge selbst (ohne Mitglieder) kann nicht widersprechen —
            // bleibt ein Widerspruch, kam er aus der Reihenfolge der Prüfung.
            findings.push({
                severity: 'warning', code: 'group-phase-conflict', resolution: 'kept',
                message: i18n.t('validation:import.gpConflictWhole'),
            });
        }
    }

    // ── Zeitgleich gesetzte Gruppenphasen ────────────────────────────────
    const phaseById = new Map(phases.map(p => [p.id, p]));
    const pairs: GroupPhaseContemporaryPair[] = [];
    let badPairs = 0;
    const pairConflicts: string[] = [];
    const seenPairs = new Set<string>();
    const seenPairIds = new Set<ID>();
    for (const raw of rawPairs) {
        if (!isRecord(raw)) { badPairs++; continue; }
        const id = sanitizeString(raw.id, 100);
        const a = sanitizeString(raw.a, 100);
        const b = sanitizeString(raw.b, 100);
        const pa = a ? phaseById.get(a) : undefined;
        const pb = b ? phaseById.get(b) : undefined;
        if (!id || !a || !b || a === b || !pa || !pb || seenPairIds.has(id)) { badPairs++; continue; }
        const key = a < b ? `${a}|${b}` : `${b}|${a}`;
        if (seenPairs.has(key)) continue;
        const label = i18n.t('validation:import.gpPairLabel', { a: pa.name, b: pb.name });
        if (pa.groupId === pb.groupId || findGroupPhaseConflictTs(world(phases, [...pairs, { a, b }]))) {
            pairConflicts.push(label);
            continue;
        }
        seenPairs.add(key);
        seenPairIds.add(id);
        pairs.push({ id, a, b });
    }
    if (badPairs > 0) {
        findings.push({
            severity: 'warning', code: 'group-phase-contemporary-ref', resolution: 'dropped',
            message: i18n.t('validation:import.gpContemporaryRef', { count: badPairs }),
        });
    }
    if (pairConflicts.length > 0) {
        findings.push({
            severity: 'error', code: 'group-phase-contemporary-conflict', resolution: 'dropped',
            message: i18n.t('validation:import.gpContemporaryConflict', {
                count: pairConflicts.length,
                list: pairConflicts.slice(0, 8).join(', ') + (pairConflicts.length > 8 ? ' …' : ''),
            }),
        });
    }
    if (pairs.length > 0) {
        findings.push({
            severity: 'info', code: 'group-phase-contemporary-not-drawn', resolution: 'kept',
            message: i18n.t('validation:import.gpContemporaryNotDrawn', { count: pairs.length }),
        });
    }
    return { phases, pairs };
}

// ─── Einstiegspunkt ──────────────────────────────────────────────────────────

interface ProjectSnapshotLike {
    id: string;
    name: string;
    sus: unknown[];
    edges: unknown[];
    groups: unknown[];
    periods: unknown[];
    sameAs: unknown[];
    contemporary: unknown[];
    groupPhases: unknown[];
    groupPhaseContemporary: unknown[];
    /** Library-Format (layer-engine ≥ 2.11.0): verknüpfte Phasen als Paare. */
    linkedPhases: unknown[];
    /** Import-Protokoll (2026-10-21), roh — wird über `sanitizeImportLog` bereinigt. */
    importLog: unknown;
    /** Graph-Schalter (2026-10-29): nur `false` zählt, alles andere = an. */
    periodsInGraph: unknown;
    contemporaryInGraph: unknown;
    /** Freie Attribute (2026-10-31), roh — `attributeStage` bereinigt. */
    attributes: unknown;
    suAttributes: unknown;
    /** Typen-Menü des Projekts (2026-11-14), roh — `cleanSnapshotSuTypes` bereinigt. */
    suTypes: unknown;
}

function coerceSnapshotShape(raw: unknown): ProjectSnapshotLike | null {
    if (!isRecord(raw)) return null;
    const id = sanitizeString(raw.id, 100);
    const name = sanitizeString(raw.name, IMPORT_LIMITS.nameLen);
    if (!id || !name) return null;
    if (!Array.isArray(raw.sus) || !Array.isArray(raw.edges)
        || !Array.isArray(raw.groups) || !Array.isArray(raw.periods)) return null;
    return {
        id, name,
        sus: raw.sus, edges: raw.edges, groups: raw.groups, periods: raw.periods,
        // optional (alte Dateien) — fehlt = keine Gleichsetzungen/Zeitgleichheiten
        sameAs: Array.isArray(raw.sameAs) ? raw.sameAs : [],
        contemporary: Array.isArray(raw.contemporary) ? raw.contemporary : [],
        // optional (Dateien vor 2026-10-02) — fehlt = keine Gruppenphasen
        groupPhases: Array.isArray(raw.groupPhases) ? raw.groupPhases : [],
        groupPhaseContemporary: Array.isArray(raw.groupPhaseContemporary) ? raw.groupPhaseContemporary : [],
        // optional (2026-10-08): Paare im Format der Library-Eingabe
        linkedPhases: Array.isArray(raw.linkedPhases) ? raw.linkedPhases : [],
        importLog: raw.importLog,
        periodsInGraph: raw.periodsInGraph,
        contemporaryInGraph: raw.contemporaryInGraph,
        attributes: raw.attributes,
        suAttributes: raw.suAttributes,
        suTypes: raw.suTypes,
    };
}

/** Typen-Menü eines Snapshots bereinigen (2026-11-14): Form/Farbe/Grenzen wie die Einstellungs-Datei, Namen eindeutig. */
function cleanSnapshotSuTypes(raw: unknown): SuTypeDef[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: SuTypeDef[] = [];
    for (const t of raw.slice(0, MAX_TYPES)) {
        const def = cleanSuType(t);
        if (!def || seen.has(def.name.toLowerCase())) continue;
        seen.add(def.name.toLowerCase());
        out.push(def);
    }
    return out;
}

/** Der Teil der Vorlage, der TypeScript bleibt — das Regelmodul bekommt ihn mit (`rulesImport.ts`). */
const IMPORT_TAIL: ImportTail = { attributeStage, cleanSnapshotSuTypes };

/**
 * Validiert und bereinigt einen Projekt-Snapshot beliebiger Herkunft.
 * Muss für JEDEN von außen kommenden Snapshot laufen, bevor er in den
 * Store gelangt.
 */
export function validateProjectSnapshot(raw: unknown): SnapshotValidationResult {
    const native = nativeValidateProjectSnapshot(raw, IMPORT_TAIL);
    return native !== RULES_NONE ? native : validateProjectSnapshotTs(raw);
}

/** TypeScript-Fassung von `validateProjectSnapshot` — Rückfall ohne Regelmodul und Vorlage des Vergleichstests. */
export function validateProjectSnapshotTs(raw: unknown): SnapshotValidationResult {
    const findings: ImportFinding[] = [];

    const shaped = coerceSnapshotShape(raw);
    if (!shaped) {
        findings.push({
            severity: 'error', code: 'not-a-project',
            message: i18n.t('validation:import.notAProject'),
        });
        return { findings, cleaned: null };
    }

    const afterSchema = schemaStage(shaped, findings);
    if (!afterSchema) return { findings, cleaned: null };

    const afterRefs = referenceStage(afterSchema, findings);
    // Verknüpfungen VOR der Topologie — sie ändern die Chronologie.
    periodLinkStage(afterRefs, shaped.linkedPhases, findings);
    const afterTopo = topologyStage(afterRefs, findings);
    const sameAs = sameAsStage(shaped.sameAs, afterTopo.sus, afterTopo.edges, findings);
    sameAsRelationsStage(afterTopo.sus, afterTopo.edges, sameAs, findings);
    const periodsSameAs = sameAsPeriodStage(afterTopo.sus, afterTopo.edges, afterTopo.periods, sameAs, findings);
    const contemp = contemporaryStage(
        shaped.contemporary, afterTopo.sus, afterTopo.edges, sameAs, periodsSameAs, findings,
    );
    const gp = groupPhaseStage(
        shaped.groupPhases, shaped.groupPhaseContemporary,
        {
            sus: afterTopo.sus, edges: afterTopo.edges, groups: afterTopo.groups,
            periods: contemp.periods, sameAs, contemporary: contemp.pairs,
        },
        findings,
    );
    softStage(afterTopo, findings);
    const importLog = sanitizeImportLog(shaped.importLog);
    const attrs = attributeStage(shaped.attributes, shaped.suAttributes, afterTopo.sus, findings);
    const suTypes = cleanSnapshotSuTypes(shaped.suTypes);

    return {
        findings,
        cleaned: {
            id: shaped.id,
            name: shaped.name,
            sus: afterTopo.sus,
            edges: afterTopo.edges,
            groups: afterTopo.groups,
            periods: contemp.periods,
            sameAs,
            contemporary: contemp.pairs,
            // Nur schreiben, wenn vorhanden — Dateien ohne Gruppenphasen
            // bleiben Byte für Byte, wie sie waren.
            ...(gp.phases.length > 0 ? { groupPhases: gp.phases } : {}),
            ...(gp.pairs.length > 0 ? { groupPhaseContemporary: gp.pairs } : {}),
            ...(importLog.length > 0 ? { importLog } : {}),
            ...(shaped.periodsInGraph === false ? { periodsInGraph: false } : {}),
            ...(shaped.contemporaryInGraph === false ? { contemporaryInGraph: false } : {}),
            ...(attrs.defs.length > 0 ? { attributes: attrs.defs } : {}),
            ...(Object.keys(attrs.values).length > 0 ? { suAttributes: attrs.values } : {}),
            ...(suTypes.length > 0 ? { suTypes } : {}),
        },
    };
}

/** Zählt Findings pro Schwere — für Badges/Buttons im Report. */
export function countFindings(findings: ImportFinding[]): Record<FindingSeverity, number> {
    const out: Record<FindingSeverity, number> = { error: 0, warning: 0, info: 0 };
    for (const f of findings) out[f.severity]++;
    return out;
}
