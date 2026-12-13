import { i18n } from '../../../i18n';
import { ATTRIBUTE_LIMITS, type AttributeValueType } from '../../../state/types/domain';
import { isAttributeValueType } from '../../../state/utils/attributes';
import type { ImportTable } from './csv';

/** Eine SU-Spalte, die ein freies Attribut wird (2026-10-31); `type` fehlt = aus den Daten erkannt. */
export interface AttributeColumnMapping {
    column: string;
    type?: AttributeValueType;
}

/**
 * Mapping-Profil (Konzept 3.2): deklarative, schema-validierte Beschreibung,
 * wie Quellspalten auf unser Datenmodell abgebildet werden. Wird von
 * deterministischem Code ausgeführt (executeMapping) — NIE von generiertem
 * Code. Gleiches Format, egal ob von Hand, per Heuristik oder per lokalem
 * LLM erstellt.
 *
 * ENTITÄTEN-TABELLEN (2026-09-14; alles über Gruppen,
 * Subgruppen, Phasen, Perioden und möglichst auch Typen einlesen):
 * Gruppen, Perioden und SU-Typen kommen in Fremddaten in DREI Strukturen
 * vor, die das Profil alle abdeckt —
 *   (a) als Spalte(n) auf der SU-Zeile: `periodColumn` (+ `phaseColumn`, `subphaseColumns`),
 *       `groupColumns` (alle Gruppen-Spalten), `typeColumn` (+ `subtypeColumn`);
 *       ein Zellwert darf mit `hierarchySeparator` ein Pfad sein
 *       („Periode C / Phase C2" — so schreibt es unser CSV-Export);
 *   (b) als eigene Tabelle mit einer Zeile je Entität (`groups`/`periods`/
 *       `suTypes`): Name, optional Schlüssel (Lookup-Tabelle, z. B.
 *       periods.csv mit id→label), Mutter (Untergruppe/Phase/Subtyp),
 *       Mitglieder-Liste, Beschreibung, Farbe, Reihenfolge;
 *   (c) als Zuordnungs-Tabelle (eine Zeile je SU↔Entität) — technisch (b)
 *       mit `membersColumn` = eine SU je Zeile; gleiche Schlüssel werden
 *       zu EINER Entität vereinigt.
 * Verweise aus (a) werden über die Tabelle (b) aufgelöst (Schlüssel oder
 * Name); unbekannte Werte legen die Entität an wie bisher.
 */

/**
 * Chronologische Bedeutung eines Quell-Relationstyps.
 * 'edge' folgt der globalen `relations.direction`; 'edge-inverted' dreht sie um.
 * 'contemporary' (2026-09-14) = Zeitgleichheit → ContemporaryPair, keine Kante.
 */
export type RelationKind = 'edge' | 'edge-inverted' | 'same-as' | 'contemporary' | 'ignore';

/**
 * Worüber eine Relations-Zelle auf SUs verweist: 'id' = Kennung
 * (`su.idColumn`), 'name' = Anzeigename (`su.nameColumn`, z. B. SE-Nr.),
 * 'auto' = erst Kennung, dann Name. Gilt für die GELISTETEN SUs der Spalte;
 * die Zeilen-SU (from) wird immer wie 'auto' aufgelöst.
 */
export type RelationRef = 'auto' | 'id' | 'name';

/**
 * Weitere Relations-Spalte derselben Tabelle (2026-10-05, „breite" Tabellen
 * mit je einer Spalte pro Relationsart: liegt über / liegt unter / ident mit
 * / zeitgleich mit). Die Zeilen-SU steht in `relations.fromColumn`; `kind`
 * hat dieselbe Bedeutung wie in der `typeMap` ('edge' folgt
 * `relations.direction`). Eine Relationstyp-Spalte gilt hier NICHT.
 */
export interface RelationColumnMapping {
    column: string;
    kind: Exclude<RelationKind, 'ignore'>;
    ref?: RelationRef;
}

/** Spalten-Zuordnung einer Entitäten-Tabelle (Gruppen bzw. Perioden). */
export type GroupDisplayRule = 'start' | 'end' | 'strip-common' | 'after-first' | 'after-last';
export const GROUP_DISPLAY_RULES: readonly GroupDisplayRule[] = ['start', 'end', 'strip-common', 'after-first', 'after-last'];
/** Trennzeichen der Regeln 'after-first'/'after-last', wenn das Profil keins nennt. */
export const DEFAULT_GROUP_DISPLAY_SEPARATOR = '_';
export const GROUP_DISPLAY_SEPARATOR_MAX = 10;

export interface EntityTableMapping {
    /** Anzeigename der Entität (Pflicht). */
    nameColumn: string;
    /**
     * Schlüssel, über den SU-Spalten, `parentColumn` und `membersColumn`
     * auf die Zeile verweisen (Lookup-Tabelle). Fehlt → der Name ist der
     * Schlüssel.
     */
    idColumn?: string;
    /** Schlüssel der Mutter-Entität → die Zeile ist Untergruppe bzw. Phase. */
    parentColumn?: string;
    /**
     * SU-Kennung(en) der Mitglieder — Liste mit `listSeparator` oder EINE SU
     * je Zeile (Zuordnungs-Tabelle; gleiche Schlüssel werden vereinigt).
     */
    membersColumn?: string;
    descriptionColumn?: string;
    colorColumn?: string;
    /**
     * Anzeigename (≤ 12 Zeichen, steht im Band des Rahmens) — nur Gruppen
     * (2026-10-06). Fehlt → aus dem Namen nach `groupDisplayName`.
     */
    displayNameColumn?: string;
    /** Trennzeichen für Mehrfachwerte in `membersColumn`. */
    listSeparator?: string;
}

export interface PeriodTableMapping extends EntityTableMapping {
    /**
     * Sortier-Spalte der Chronologie (Zahl oder Text). Ordnet nur
     * GESCHWISTER (oberste Perioden untereinander, Phasen innerhalb ihrer
     * Periode); `periodOrder` im Profil schlägt sie.
     */
    orderColumn?: string;
    /** Bedeutung der Sortier-Spalte: kleinster Wert = jüngste oder = älteste. */
    orderDirection?: 'youngest-first' | 'oldest-first';
    /**
     * Verknüpft mit der Folge-Phase gleicher Tiefe (2026-10-08, `Period.
     * linkedToNext`): Zelle „ja"/„x"/„1"/„true"/„verknüpft" = verknüpft.
     */
    linkedColumn?: string;
}

export interface SuTypeTableMapping {
    /** Typ- bzw. Subtyp-Name (Pflicht). */
    nameColumn: string;
    /** Name des Typs, zu dem die Zeile als SUBTYP gehört; leer = eigener Typ. */
    parentColumn?: string;
    /** Zeichenform (Wert aus SuTypeShape, z. B. RECT, ELLIPSE — case-insensitiv). */
    shapeColumn?: string;
    colorColumn?: string;
}

export interface MappingProfile {
    profileVersion: 1;
    /** Anzeigename des Profils, z. B. „Grabungsdatenbank Firma X". */
    name: string;
    su: {
        /** 'table' = eigene SU-Tabelle; 'derive' = SUs aus Relations-Endpunkten ableiten. */
        source: 'table' | 'derive';
        /** Schlüsselspalte (Kontextnummer) — Pflicht bei source='table'. */
        idColumn?: string;
        /** Anzeigename; fehlt → idColumn-Wert. */
        nameColumn?: string;
        descriptionColumn?: string;
        typeColumn?: string;
        /** Subtyp innerhalb des Typs (2026-09-14). */
        subtypeColumn?: string;
        /** Externe Kennung je SU (2026-10-29): Fremdschlüssel für GIS-Joins → `SU.externalId`. */
        externalIdColumn?: string;
        /**
         * Periode pro SU-Zeile — Name, Schlüssel der Perioden-Tabelle oder
         * (mit `hierarchySeparator`) Pfad „Periode / Phase".
         */
        periodColumn?: string;
        /** Phase INNERHALB der Periode aus `periodColumn` (2026-09-14). */
        phaseColumn?: string;
        /**
         * Subphasen INNERHALB der Phase (2026-10-05, layer-engine ≥ 2.6.0), von
         * der äußersten zur innersten — jede Spalte eine weitere Ebene unter
         * der Phase. Leere Zellen fallen weg.
         */
        subphaseColumns?: string[];
        /**
         * ALLE Spalten der SU-Zeile, die Gruppen bezeichnen (2026-10-05), von
         * der ÄUSSERSTEN zur innersten: jede Spalte ist eine Ebene, die SU
         * wird Mitglied der innersten gefüllten. Zellwert = Name, Schlüssel
         * der Gruppen-Tabelle oder Pfad. Nennt eine äußere Spalte Werte einer
         * inneren, wird geschachtelt (`prelinkNestedReferences`).
         */
        groupColumns?: string[];
        /** ALT (bis 2026-10-05), nur noch beim Lesen: Gruppe + Untergruppe → `groupColumns`. */
        groupColumn?: string;
        subgroupColumn?: string;
        /**
         * Trennzeichen, das einen Zellwert in `periodColumn`/`groupColumn`
         * zu einem Pfad macht (z. B. „/" → „Periode C / Phase C2").
         */
        hierarchySeparator?: string;
        /**
         * Farbe der Datierung je SU-Zeile (2026-10-05): gilt dem TIEFSTEN
         * Knoten der Zeile — der Phase, sonst der Periode. Hex, rgb() oder
         * drei Zahlen 0–255 („255,128,0"). Widersprüche (gleiche Phase,
         * verschiedene Farben) werden gemeldet, die häufigste gewinnt.
         */
        periodColorColumn?: string;
        /**
         * Gruppenphase je SU-Zeile (2026-10-05) — Phase INNERHALB der Gruppe
         * der Zeile; ohne Gruppe keine Gruppenphase.
         */
        groupPhaseColumn?: string;
        /**
         * Zu welcher Gruppe die Gruppenphase gehört: 'top' (Default) = oberste
         * Gruppe der Zeile, 'direct' = die Gruppe, der die SU direkt angehört
         * (Untergruppe, falls vorhanden).
         */
        groupPhaseLevel?: 'top' | 'direct';
        /** Spalten, die als SU-Metadaten übernommen werden (Schlüssel = Spaltenname). */
        metaColumns?: string[];
        /**
         * Spalten, die FREIE ATTRIBUTE werden (2026-10-31): je Spalte eine
         * Attribut-Definition mit Name = Spaltenname; `type` fehlt = aus den
         * Zellwerten erkannt (`attributeColumns.ts › detectAttributeType`).
         * Eine Spalte ist entweder Attribut oder Metadatum, nicht beides.
         */
        attributeColumns?: AttributeColumnMapping[];
    };
    relations: {
        fromColumn: string;
        toColumn: string;
        /**
         * DIE kritische Angabe: 'from-younger' → from-Spalte enthält die
         * JÜNGERE SU (liegt über to); 'from-older' → umgekehrt.
         */
        direction: 'from-younger' | 'from-older';
        /** Spalte mit dem Relationstyp; Werte werden über typeMap gedeutet. */
        typeColumn?: string;
        /** Quellwert → Bedeutung. Unbekannte Werte werden IGNORIERT (+ Warnung). */
        typeMap?: Record<string, RelationKind>;
        labelColumn?: string;
        /** Trennzeichen für Mehrfachwerte in from/to-Zellen (z. B. "101; 102"). */
        listSeparator?: string;
        /** Verweis-Art der to-Spalte (fehlt = 'auto'). */
        toRef?: RelationRef;
        /** Weitere Relations-Spalten derselben Tabelle (breites Format). */
        extraColumns?: RelationColumnMapping[];
    };
    /** Eigene Gruppen-Tabelle (Struktur b/c, s. o.). */
    groups?: EntityTableMapping;
    /** Eigene Perioden-/Phasen-Tabelle. */
    periods?: PeriodTableMapping;
    /** Eigene Typen-Tabelle. */
    suTypes?: SuTypeTableMapping;
    /**
     * Chronologie-Reihenfolge als PFAD-Labels („Periode C / Phase C2"),
     * JÜNGSTE zuerst; ordnet Geschwister. Fehlt → Sortier-Spalte bzw.
     * Reihenfolge des ersten Auftretens.
     */
    periodOrder?: string[];
    /**
     * Pfad-Labels der Perioden/Phasen, die NICHT DATIEREND sind (2026-10-06,
     * z. B. „undatierbar"): Zuweisung bleibt, aber kein Band, keine
     * Chronologie-Prüfung (`Period.undated`). Phasen erben es von der Mutter.
     * Die Heuristik füllt die Liste aus den Namen vor.
     */
    periodUndated?: string[];
    /**
     * Pfad-Labels der Phasen, die mit der FOLGENDEN Phase gleicher Tiefe
     * verknüpft sind (2026-10-08, `Period.linkedToNext`) — Umschalter in der
     * Chronologie-Karte; zusätzlich zur Spalte `periods.linkedColumn`.
     */
    periodLinked?: string[];
    /**
     * Folge der Gruppenphasen als NAMEN, JÜNGSTE zuerst — gilt in JEDER
     * Gruppe (grabungsinterne Phasen wiederholen sich über die Gruppen).
     * Fehlt → Reihenfolge des ersten Auftretens.
     */
    groupPhaseOrder?: string[];
    /**
     * Wie der ANZEIGENAME einer Gruppe (≤ 12 Zeichen) aus einem längeren
     * Namen entsteht (2026-10-06): 'start' = Anfang (Default), 'end' = Ende,
     * 'strip-common' = gemeinsamen Anfang der Geschwister weglassen;
     * seit 2026-10-21 („Schnitt3_Obj. 29 → Obj. 29" soll möglich sein)
     * 'after-first' / 'after-last' = alles bis einschließlich des ersten bzw.
     * letzten `groupDisplaySeparator` weglassen (Name ohne Trennzeichen
     * bleibt). Der volle Name bleibt in `Group.fullName`; eine Spalte
     * `displayNameColumn` der Gruppen-Tabelle schlägt die Regel.
     */
    groupDisplayName?: GroupDisplayRule;
    /** Trennzeichen für 'after-first'/'after-last' (Default „_", max. 10 Zeichen). */
    groupDisplaySeparator?: string;
    /**
     * Umgang mit same-as-Relationen. Default 'link': als Gleichsetzungs-
     * Paare (SameAsPair) importieren — nicht-destruktiv, beide SUs bleiben
     * erhalten. 'merge': SUs zu einer verschmelzen (Alt-Verhalten).
     */
    sameAs?: 'link' | 'merge' | 'ignore';
}

export const PROFILE_FILE_SUFFIX = '.hma-import.json';

/** Tabellen, auf die ein Profil verweisen kann (Spalten-Prüfung). */
export interface ProfileTables {
    suTable?: ImportTable;
    relationTable?: ImportTable;
    groupTable?: ImportTable;
    periodTable?: ImportTable;
    typeTable?: ImportTable;
}

const RELATION_KINDS: RelationKind[] = ['edge', 'edge-inverted', 'same-as', 'contemporary', 'ignore'];

function str(v: unknown, maxLen = 200): string | undefined {
    if (typeof v !== 'string') return undefined;
    const t = v.trim();
    return t && t.length <= maxLen ? t : undefined;
}

/** Trennzeichen: nicht getrimmt (ein Leerzeichen ist erlaubt), max. 5 Zeichen. */
function sepStr(v: unknown): string | undefined {
    if (typeof v !== 'string') return undefined;
    return v.length > 0 && v.length <= 5 ? v : undefined;
}

function readRef(v: unknown): RelationRef | undefined {
    return v === 'id' || v === 'name' || v === 'auto' ? v : undefined;
}

function readEntityMapping(raw: unknown, section: string): EntityTableMapping | { error: string } | undefined {
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw !== 'object' || Array.isArray(raw)) return { error: i18n.t('importPipeline:profile.notObject', { section }) };
    const r = raw as Record<string, unknown>;
    const nameColumn = str(r.nameColumn);
    if (!nameColumn) return { error: i18n.t('importPipeline:profile.nameColumnMissing', { section }) };
    const m: EntityTableMapping = { nameColumn };
    m.idColumn = str(r.idColumn);
    m.parentColumn = str(r.parentColumn);
    m.membersColumn = str(r.membersColumn);
    m.descriptionColumn = str(r.descriptionColumn);
    m.colorColumn = str(r.colorColumn);
    m.displayNameColumn = str(r.displayNameColumn);
    const sep = sepStr(r.listSeparator);
    if (sep) m.listSeparator = sep;
    return m;
}

/**
 * Strikte Prüfung eines rohen Profils (aus Datei oder LLM). Baut ein frisches
 * Objekt ausschließlich aus bekannten Keys; unbekannte Keys werden verworfen.
 * `tables` (optional): referenzierte Spalten müssen existieren.
 */
/** Höchstzahl der Subphasen-Spalten einer SU-Zeile (Ebenen unter der Phase). */
export const MAX_SUBPHASE_COLUMNS = 6;

/** Höchstzahl der Gruppen-Spalten einer SU-Zeile (= Schachtelungs-Tiefe). */
export const MAX_GROUP_COLUMNS = 8;

/** Gruppen-Spalten der SU-Zeile, äußerste zuerst — liest auch die alten Felder. */
export function groupColumnsOf(su: MappingProfile['su']): string[] {
    if (su.groupColumns && su.groupColumns.length > 0) return su.groupColumns;
    return [su.groupColumn, su.subgroupColumn].filter((c): c is string => !!c);
}

export function validateMappingProfile(
    raw: unknown,
    tables?: ProfileTables,
): { ok: true; profile: MappingProfile } | { ok: false; error: string } {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        return { ok: false, error: i18n.t('importPipeline:profile.profileNotObject') };
    }
    const r = raw as Record<string, unknown>;
    if (r.profileVersion !== 1) return { ok: false, error: i18n.t('importPipeline:profile.unknownVersion') };

    const suRaw = r.su;
    if (typeof suRaw !== 'object' || suRaw === null) return { ok: false, error: i18n.t('importPipeline:profile.suMissing') };
    const s = suRaw as Record<string, unknown>;
    if (s.source !== 'table' && s.source !== 'derive') {
        return { ok: false, error: i18n.t('importPipeline:profile.suSource') };
    }
    const su: MappingProfile['su'] = { source: s.source };
    su.idColumn = str(s.idColumn);
    su.nameColumn = str(s.nameColumn);
    su.descriptionColumn = str(s.descriptionColumn);
    su.typeColumn = str(s.typeColumn);
    su.subtypeColumn = str(s.subtypeColumn);
    su.externalIdColumn = str(s.externalIdColumn);
    su.periodColumn = str(s.periodColumn);
    su.phaseColumn = str(s.phaseColumn);
    if (Array.isArray(s.subphaseColumns)) {
        const cols = [...new Set(s.subphaseColumns.map(c => str(c)).filter((c): c is string => !!c))]
            .slice(0, MAX_SUBPHASE_COLUMNS);
        if (cols.length > 0) su.subphaseColumns = cols;
    }
    {
        const listed = Array.isArray(s.groupColumns) ? s.groupColumns.map(c => str(c)) : [];
        const cols = [...new Set([...listed, str(s.groupColumn), str(s.subgroupColumn)]
            .filter((c): c is string => !!c))].slice(0, MAX_GROUP_COLUMNS);
        if (cols.length > 0) su.groupColumns = cols;
    }
    const hsep = sepStr(s.hierarchySeparator);
    if (hsep && hsep.trim()) su.hierarchySeparator = hsep;
    su.periodColorColumn = str(s.periodColorColumn);
    su.groupPhaseColumn = str(s.groupPhaseColumn);
    if (s.groupPhaseLevel === 'top' || s.groupPhaseLevel === 'direct') su.groupPhaseLevel = s.groupPhaseLevel;
    if (Array.isArray(s.attributeColumns)) {
        const seen = new Set<string>();
        const cols: AttributeColumnMapping[] = [];
        for (const raw of s.attributeColumns) {
            if (typeof raw !== 'object' || raw === null) continue;
            const a = raw as Record<string, unknown>;
            const column = str(a.column);
            if (!column || seen.has(column) || cols.length >= ATTRIBUTE_LIMITS.defs) continue;
            seen.add(column);
            cols.push(isAttributeValueType(a.type) ? { column, type: a.type } : { column });
        }
        if (cols.length > 0) su.attributeColumns = cols;
    }
    if (Array.isArray(s.metaColumns)) {
        const attr = new Set((su.attributeColumns ?? []).map(a => a.column));
        const cols = [...new Set(s.metaColumns.map(c => str(c)).filter((c): c is string => !!c && !attr.has(c)))].slice(0, 40);
        if (cols.length > 0) su.metaColumns = cols;
    }
    if (su.source === 'table' && !su.idColumn) {
        return { ok: false, error: i18n.t('importPipeline:profile.idColumnRequired') };
    }

    const relRaw = r.relations;
    if (typeof relRaw !== 'object' || relRaw === null) return { ok: false, error: i18n.t('importPipeline:profile.relationsMissing') };
    const rel = relRaw as Record<string, unknown>;
    const fromColumn = str(rel.fromColumn);
    const toColumn = str(rel.toColumn);
    if (!fromColumn || !toColumn) return { ok: false, error: i18n.t('importPipeline:profile.fromToMissing') };
    if (rel.direction !== 'from-younger' && rel.direction !== 'from-older') {
        return { ok: false, error: i18n.t('importPipeline:profile.direction') };
    }
    const relations: MappingProfile['relations'] = {
        fromColumn, toColumn, direction: rel.direction,
    };
    relations.typeColumn = str(rel.typeColumn);
    relations.labelColumn = str(rel.labelColumn);
    const sep = sepStr(rel.listSeparator);
    if (sep) relations.listSeparator = sep;
    if (rel.typeMap !== undefined) {
        if (typeof rel.typeMap !== 'object' || rel.typeMap === null || Array.isArray(rel.typeMap)) {
            return { ok: false, error: i18n.t('importPipeline:profile.typeMapObject') };
        }
        const typeMap: Record<string, RelationKind> = {};
        const entries = Object.entries(rel.typeMap as Record<string, unknown>);
        if (entries.length > 100) return { ok: false, error: i18n.t('importPipeline:profile.typeMapTooLarge') };
        for (const [k, v] of entries) {
            if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
            if (!RELATION_KINDS.includes(v as RelationKind)) {
                return { ok: false, error: i18n.t('importPipeline:profile.typeMapUnknown', { key: k, value: String(v) }) };
            }
            typeMap[k.trim()] = v as RelationKind;
        }
        relations.typeMap = typeMap;
    }
    const toRef = readRef(rel.toRef);
    if (toRef) relations.toRef = toRef;
    if (Array.isArray(rel.extraColumns)) {
        const extra: RelationColumnMapping[] = [];
        for (const x of rel.extraColumns.slice(0, 20)) {
            if (typeof x !== 'object' || x === null) continue;
            const xr = x as Record<string, unknown>;
            const column = str(xr.column);
            const kind = xr.kind as RelationKind;
            if (!column || kind === 'ignore' || !RELATION_KINDS.includes(kind)) continue;
            const m: RelationColumnMapping = { column, kind };
            const ref = readRef(xr.ref);
            if (ref) m.ref = ref;
            extra.push(m);
        }
        if (extra.length > 0) relations.extraColumns = extra;
    }

    const profile: MappingProfile = {
        profileVersion: 1,
        name: str(r.name) ?? i18n.t('importPipeline:profile.unnamed'),
        su,
        relations,
    };

    // Entitäten-Tabellen (optional)
    const groups = readEntityMapping(r.groups, 'groups');
    if (groups && 'error' in groups) return { ok: false, error: groups.error };
    if (groups) profile.groups = groups;

    const periodsBase = readEntityMapping(r.periods, 'periods');
    if (periodsBase && 'error' in periodsBase) return { ok: false, error: periodsBase.error };
    if (periodsBase) {
        const pr = r.periods as Record<string, unknown>;
        const periods: PeriodTableMapping = { ...periodsBase };
        periods.orderColumn = str(pr.orderColumn);
        periods.linkedColumn = str(pr.linkedColumn);
        if (pr.orderDirection === 'youngest-first' || pr.orderDirection === 'oldest-first') {
            periods.orderDirection = pr.orderDirection;
        }
        profile.periods = periods;
    }

    if (r.suTypes !== undefined && r.suTypes !== null) {
        if (typeof r.suTypes !== 'object' || Array.isArray(r.suTypes)) {
            return { ok: false, error: i18n.t('importPipeline:profile.notObject', { section: 'suTypes' }) };
        }
        const t = r.suTypes as Record<string, unknown>;
        const nameColumn = str(t.nameColumn);
        if (!nameColumn) return { ok: false, error: i18n.t('importPipeline:profile.nameColumnMissing', { section: 'suTypes' }) };
        const suTypes: SuTypeTableMapping = { nameColumn };
        suTypes.parentColumn = str(t.parentColumn);
        suTypes.shapeColumn = str(t.shapeColumn);
        suTypes.colorColumn = str(t.colorColumn);
        profile.suTypes = suTypes;
    }

    if (Array.isArray(r.periodLinked)) {
        const list = r.periodLinked.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
            .map(x => x.trim()).slice(0, 500);
        if (list.length > 0) profile.periodLinked = list;
    }
    if (Array.isArray(r.periodUndated)) {
        const list = r.periodUndated.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
            .map(x => x.trim()).slice(0, 500);
        if (list.length > 0) profile.periodUndated = list;
    }
    if (Array.isArray(r.periodOrder)) {
        const order = r.periodOrder.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
            .map(x => x.trim()).slice(0, 500);
        if (order.length > 0) profile.periodOrder = order;
    }
    if (Array.isArray(r.groupPhaseOrder)) {
        const order = r.groupPhaseOrder.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
            .map(x => x.trim()).slice(0, 500);
        if (order.length > 0) profile.groupPhaseOrder = order;
    }
    if (typeof r.groupDisplayName === 'string' && (GROUP_DISPLAY_RULES as readonly string[]).includes(r.groupDisplayName)) {
        profile.groupDisplayName = r.groupDisplayName as GroupDisplayRule;
    }
    if (typeof r.groupDisplaySeparator === 'string' && r.groupDisplaySeparator.length > 0) {
        profile.groupDisplaySeparator = r.groupDisplaySeparator.slice(0, GROUP_DISPLAY_SEPARATOR_MAX);
    }
    if (r.sameAs === 'ignore' || r.sameAs === 'merge' || r.sameAs === 'link') profile.sameAs = r.sameAs;

    // Spalten gegen die tatsächlichen Tabellen prüfen
    if (tables) {
        const missing: string[] = [];
        const check = (cols: (string | undefined)[], headers: string[] | undefined) => {
            for (const col of cols) if (col && !(headers ?? []).includes(col)) missing.push(col);
        };
        if (su.source === 'table') {
            check([
                su.idColumn, su.nameColumn, su.descriptionColumn, su.typeColumn, su.subtypeColumn, su.externalIdColumn,
                su.periodColumn, su.phaseColumn, ...(su.subphaseColumns ?? []), ...(su.groupColumns ?? []),
                su.periodColorColumn, su.groupPhaseColumn, ...(su.metaColumns ?? []),
                ...(su.attributeColumns ?? []).map(a => a.column),
            ], tables.suTable?.headers);
        }
        check([
            relations.fromColumn, relations.toColumn, relations.typeColumn, relations.labelColumn,
            ...(relations.extraColumns ?? []).map(x => x.column),
        ], tables.relationTable?.headers);
        const entityCols = (m: EntityTableMapping | undefined) => m
            ? [m.nameColumn, m.idColumn, m.parentColumn, m.membersColumn, m.descriptionColumn, m.colorColumn, m.displayNameColumn]
            : [];
        if (profile.groups) {
            if (!tables.groupTable) return { ok: false, error: i18n.t('importPipeline:profile.needsGroupTable') };
            check(entityCols(profile.groups), tables.groupTable.headers);
        }
        if (profile.periods) {
            if (!tables.periodTable) return { ok: false, error: i18n.t('importPipeline:profile.needsPeriodTable') };
            check([...entityCols(profile.periods), profile.periods.orderColumn, profile.periods.linkedColumn], tables.periodTable.headers);
        }
        if (profile.suTypes) {
            if (!tables.typeTable) return { ok: false, error: i18n.t('importPipeline:profile.needsTypeTable') };
            check([profile.suTypes.nameColumn, profile.suTypes.parentColumn, profile.suTypes.shapeColumn, profile.suTypes.colorColumn],
                tables.typeTable.headers);
        }
        if (missing.length > 0) {
            return { ok: false, error: i18n.t('importPipeline:profile.unknownColumns', { list: missing.join(', ') }) };
        }
    }
    return { ok: true, profile };
}

/**
 * JSON-Schema des Profils — wird Ollama als `format` übergeben, das die
 * Ausgabe per Grammatik auf schema-konformes JSON zwingt (strukturierter
 * Output). Muss inhaltlich zu validateMappingProfile passen. Abschnitte für
 * Entitäten-Tabellen erscheinen nur, wenn eine solche Tabelle vorliegt.
 */
export function buildProfileJsonSchema(tables: {
    suHeaders: string[];
    relHeaders: string[];
    groupHeaders?: string[];
    periodHeaders?: string[];
    typeHeaders?: string[];
}): object {
    const colOf = (headers: string[] | undefined) =>
        headers && headers.length > 0 ? { type: 'string', enum: headers } : { type: 'string' };
    const suCol = colOf(tables.suHeaders);
    const relCol = colOf(tables.relHeaders);
    const entitySchema = (headers: string[]) => ({
        type: 'object',
        required: ['nameColumn'],
        properties: {
            nameColumn: colOf(headers),
            idColumn: colOf(headers),
            parentColumn: colOf(headers),
            membersColumn: colOf(headers),
            descriptionColumn: colOf(headers),
            colorColumn: colOf(headers),
            displayNameColumn: colOf(headers),
            listSeparator: { type: 'string' },
        },
    });
    const properties: Record<string, unknown> = {
        profileVersion: { const: 1 },
        name: { type: 'string' },
        su: {
            type: 'object',
            required: ['source'],
            properties: {
                source: { type: 'string', enum: ['table', 'derive'] },
                idColumn: suCol,
                nameColumn: suCol,
                descriptionColumn: suCol,
                typeColumn: suCol,
                subtypeColumn: suCol,
                externalIdColumn: suCol,
                periodColumn: suCol,
                phaseColumn: suCol,
                subphaseColumns: { type: 'array', items: { type: 'string' } },
                groupColumns: { type: 'array', items: { type: 'string' } },
                hierarchySeparator: { type: 'string' },
                periodColorColumn: suCol,
                groupPhaseColumn: suCol,
                groupPhaseLevel: { type: 'string', enum: ['top', 'direct'] },
                metaColumns: { type: 'array', items: suCol },
                attributeColumns: {
                    type: 'array',
                    items: {
                        type: 'object',
                        required: ['column'],
                        properties: {
                            column: suCol,
                            type: { type: 'string', enum: ['boolean', 'string', 'number', 'enum'] },
                        },
                    },
                },
            },
        },
        relations: {
            type: 'object',
            required: ['fromColumn', 'toColumn', 'direction'],
            properties: {
                fromColumn: relCol,
                toColumn: relCol,
                direction: { type: 'string', enum: ['from-younger', 'from-older'] },
                typeColumn: relCol,
                labelColumn: relCol,
                listSeparator: { type: 'string' },
                toRef: { type: 'string', enum: ['auto', 'id', 'name'] },
                extraColumns: {
                    type: 'array',
                    items: {
                        type: 'object',
                        required: ['column', 'kind'],
                        properties: {
                            column: relCol,
                            kind: { type: 'string', enum: ['edge', 'edge-inverted', 'same-as', 'contemporary'] },
                            ref: { type: 'string', enum: ['auto', 'id', 'name'] },
                        },
                    },
                },
                typeMap: {
                    type: 'object',
                    additionalProperties: {
                        type: 'string',
                        enum: ['edge', 'edge-inverted', 'same-as', 'contemporary', 'ignore'],
                    },
                },
            },
        },
        periodOrder: { type: 'array', items: { type: 'string' } },
        sameAs: { type: 'string', enum: ['link', 'merge', 'ignore'] },
    };
    if (tables.groupHeaders) properties.groups = entitySchema(tables.groupHeaders);
    if (tables.periodHeaders) {
        const p = entitySchema(tables.periodHeaders);
        properties.periods = {
            ...p,
            properties: {
                ...p.properties,
                orderColumn: colOf(tables.periodHeaders),
                linkedColumn: colOf(tables.periodHeaders),
                orderDirection: { type: 'string', enum: ['youngest-first', 'oldest-first'] },
            },
        };
    }
    if (tables.typeHeaders) {
        properties.suTypes = {
            type: 'object',
            required: ['nameColumn'],
            properties: {
                nameColumn: colOf(tables.typeHeaders),
                parentColumn: colOf(tables.typeHeaders),
                shapeColumn: colOf(tables.typeHeaders),
                colorColumn: colOf(tables.typeHeaders),
            },
        };
    }
    return {
        type: 'object',
        required: ['profileVersion', 'name', 'su', 'relations'],
        properties,
    };
}
