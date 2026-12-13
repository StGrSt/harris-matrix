import { nanoid } from '@reduxjs/toolkit';

import { i18n } from '../../../i18n';
import {
    ATTRIBUTE_LIMITS, clampGroupName,
    type AttributeDef, type AttributeValue, type ContemporaryPair, type Edge, type Group, type GroupPhase, type ID,
    type Period, type ProjectSnapshot, type SameAsPair, type SU, type SuAttributeValues,
} from '../../../state/types/domain';
import type { ImportFinding } from '../../../state/utils/importValidation';
import { GROUP_NAME_MAX_LEN as GROUP_DISPLAY_MAX } from '../../../state/types/domain';
import { detectAttributeType, parseAttributeCell } from './attributeColumns';
import type { ImportTable } from './csv';
import {
    EntityRegistry,
    SuTypeRegistry,
    loadEntityTable,
    loadSuTypeTable,
    checkSiblingVotes,
    groupDisplayNames,
    groupPhaseTarget,
    orderedPreorder,
    parseColorCell,
    periodPathColumns,
    periodPathOfRow,
    periodVotesFromEdges,
    prelinkNestedReferences,
    resolveNestedPath,
    referenceParts,
    sortByRank,
    type ImportedSuType,
    type PathPart,
    type SiblingVotes,
} from './entities';
import { DEFAULT_GROUP_DISPLAY_SEPARATOR, groupColumnsOf, type MappingProfile, type RelationKind, type RelationRef } from './mappingProfile';

/**
 * Profil-Executor (Konzept 3.2): Zwischenmodell + Mapping-Profil →
 * ProjectSnapshot-Kandidat. Deterministisch; vergibt FRISCHE nanoids
 * (Quell-IDs werden nie übernommen) und führt den same-as-Merge aus.
 * Der Kandidat läuft danach IMMER durch validateProjectSnapshot.
 *
 * Seit 2026-09-14 auch Gruppen-/Untergruppen-, Perioden-/Phasen- und
 * Typen-Tabellen (Register in entities.ts); SU-Typen sind app-weit und
 * kommen deshalb NEBEN dem Snapshot zurück (`suTypes`).
 */

export interface MappingInput {
    /** Tabelle mit SU-Zeilen — Pflicht bei profile.su.source='table'. */
    suTable?: ImportTable;
    /** Tabelle mit Relations-Zeilen (darf dieselbe wie suTable sein). */
    relationTable: ImportTable;
    /** Eigene Gruppen-/Perioden-/Typen-Tabellen (nur mit passendem Profil-Abschnitt). */
    groupTable?: ImportTable;
    periodTable?: ImportTable;
    typeTable?: ImportTable;
    profile: MappingProfile;
    projectName: string;
    /**
     * Zeilen der SU-Tabelle, die der Filter-Schritt entfernt hat (2026-11-11).
     * Relationen mit einer dieser SUs als Endpunkt werden verworfen statt die
     * SU automatisch wieder anzulegen.
     */
    filteredOutSuRows?: string[][];
}

export interface MappingResult {
    snapshot: ProjectSnapshot;
    /** Typ-Definitionen, die der Import anlegen will (app-weit, nicht im Snapshot). */
    suTypes: ImportedSuType[];
    /** Pfad-Labels der Perioden/Phasen in der angelegten Folge (Preorder, jüngste zuerst). */
    periodOrder: string[];
    findings: ImportFinding[];
}

const PALETTE = [
    '#e8590c', '#2f9e44', '#1971c2', '#9c36b5', '#f08c00',
    '#0c8599', '#c2255c', '#5f3dc4', '#66a80f', '#d9480f',
    '#3b5bdb', '#087f5b',
];

function nameList(names: string[], max = 5): string {
    const shown = names.slice(0, max).map(n => i18n.t('importPipeline:quoted', { name: n })).join(', ');
    return names.length > max ? i18n.t('importPipeline:moreItems', { shown, count: names.length - max }) : shown;
}

/** Union-Find mit Pfadkompression für den same-as-Merge. */
class UnionFind {
    private parent = new Map<string, string>();
    find(x: string): string {
        let root = x;
        while (this.parent.get(root) !== undefined) root = this.parent.get(root)!;
        // Pfadkompression
        let cur = x;
        while (cur !== root) {
            const next = this.parent.get(cur)!;
            this.parent.set(cur, root);
            cur = next;
        }
        return root;
    }
    union(a: string, b: string): void {
        const ra = this.find(a);
        const rb = this.find(b);
        if (ra !== rb) this.parent.set(rb, ra);
    }
    hasMerges(): boolean { return this.parent.size > 0; }
}

interface SuRecord {
    su: SU;
    /** Reihenfolge der Erst-Erzeugung — Kanoniker eines Merge-Sets ist der früheste. */
    order: number;
    /** Entitäts-Schlüssel im Perioden- bzw. Gruppen-Register (aus der SU-Zeile). */
    periodKey?: string;
    groupKey?: string;
    /** Gruppenphase aus der SU-Zeile: Register-Schlüssel der Ziel-Gruppe + Name. */
    groupPhase?: { groupKey: string; name: string };
    /** Rohe Zellwerte der Attribut-Spalten (Spaltenname → getrimmte Zelle, nur gefüllte). */
    attrRaw?: Map<string, string>;
    autoCreated: boolean;
}

export function executeMapping(input: MappingInput): MappingResult {
    const { profile, relationTable, suTable, projectName } = input;
    const findings: ImportFinding[] = [];

    const col = (table: ImportTable, name: string | undefined): number =>
        name ? table.headers.indexOf(name) : -1;

    // ── Entitäten-Tabellen (Gruppen, Perioden, Typen) ────────────────────────
    const groupReg = new EntityRegistry();
    const periodReg = new EntityRegistry();
    const typeReg = new SuTypeRegistry();
    if (profile.groups && input.groupTable) loadEntityTable(groupReg, input.groupTable, profile.groups, 'group', findings);
    if (profile.periods && input.periodTable) loadEntityTable(periodReg, input.periodTable, profile.periods, 'period', findings);
    if (profile.suTypes && input.typeTable) loadSuTypeTable(typeReg, input.typeTable, profile.suTypes, findings);

    // ── SUs einlesen ─────────────────────────────────────────────────────────
    const records = new Map<string, SuRecord>(); // key = getrimmte Quell-Kennung
    let orderCounter = 0;

    function ensureSu(key: string, auto: boolean): SuRecord {
        let rec = records.get(key);
        if (!rec) {
            rec = {
                su: { id: nanoid(), name: key },
                order: orderCounter++,
                autoCreated: auto,
            };
            records.set(key, rec);
        }
        return rec;
    }

    let subtypeWithoutType = 0;
    // Farb-Stimmen je Perioden-/Phasen-Knoten (Farbspalte der SU-Zeile).
    const colorVotes = new Map<string, Map<string, number>>();
    let badColorCells = 0;
    // Freie Attribute aus Spalten (2026-10-31): Definitionen + Werte je SU-Id.
    const attrDefs: AttributeDef[] = [];
    const attrValues: SuAttributeValues = {};
    if (profile.su.source === 'table') {
        if (!suTable) {
            findings.push({ severity: 'error', code: 'mapping-no-su-table', message: i18n.t('importPipeline:exec.noSuTable') });
            return { snapshot: emptySnapshot(projectName), suTypes: [], periodOrder: [], findings };
        }
        const idIdx = col(suTable, profile.su.idColumn);
        const nameIdx = col(suTable, profile.su.nameColumn);
        const descIdx = col(suTable, profile.su.descriptionColumn);
        const typeIdx = col(suTable, profile.su.typeColumn);
        const subtypeIdx = col(suTable, profile.su.subtypeColumn);
        const externalIdx = col(suTable, profile.su.externalIdColumn);
        const periodCols = periodPathColumns(profile, suTable);
        const groupIdxs = groupColumnsOf(profile.su).map(c => col(suTable, c)).filter(i => i >= 0);
        const hsep = profile.su.hierarchySeparator;
        const colorIdx = col(suTable, profile.su.periodColorColumn);
        const groupPhaseIdx = col(suTable, profile.su.groupPhaseColumn);
        const metaIdx = (profile.su.metaColumns ?? [])
            .map(name => ({ name, idx: col(suTable, name) }))
            .filter(m => m.idx >= 0);
        const attrIdx = (profile.su.attributeColumns ?? [])
            .map(a => ({ column: a.column, type: a.type, idx: col(suTable, a.column) }))
            .filter(a => a.idx >= 0);

        // Gruppen-Pfad der Zeile über ALLE Gruppen-Spalten (äußerste … innerste);
        // leere Zellen fallen weg, derselbe Wert in zwei Ebenen ist EINE Gruppe.
        const groupParts = (row: string[]): PathPart[] => {
            const parts: PathPart[] = [];
            for (const idx of groupIdxs) {
                const cell = referenceParts(row[idx] ?? '', undefined, hsep);
                cell.forEach((value, j) => {
                    if (parts.length > 0 && parts[parts.length - 1].value.toLowerCase() === value.toLowerCase()) return;
                    parts.push({ value, role: cell.length === 1 ? `c${idx}` : `c${idx}:${j}` });
                });
            }
            return parts;
        };
        // Vorlauf: Werte, die Mutter UND Untergruppe sind, geschachtelt anlegen
        // — sonst entschiede die Zeilen-Reihenfolge über den Baum.
        const nestedGroups = prelinkNestedReferences(
            groupReg, suTable.rows.map(groupParts).filter(p => p.length > 0), 'group', findings,
        );

        const duplicates: string[] = [];
        const emptyIds: string[] = [];
        for (const [rowIdx, row] of suTable.rows.entries()) {
            const key = (row[idIdx] ?? '').trim();
            if (!key) { emptyIds.push(i18n.t('importPipeline:row', { n: rowIdx + 2 })); continue; }
            if (records.has(key)) { duplicates.push(i18n.t('importPipeline:rowRef', { key, n: rowIdx + 2 })); continue; }
            const rec = ensureSu(key, false);
            const name = nameIdx >= 0 ? row[nameIdx].trim() : '';
            if (name) rec.su.name = name;
            const desc = descIdx >= 0 ? row[descIdx].trim() : '';
            if (desc) rec.su.description = desc;
            // Externe Kennung (2026-10-29): Fremdschlüssel 1:1, die Länge begrenzt die Validierung.
            const externalId = externalIdx >= 0 ? (row[externalIdx] ?? '').trim() : '';
            if (externalId) rec.su.externalId = externalId;

            // Typ + Subtyp: Namen werden über das Typen-Register kanonisiert
            // (Anlege-Schreibweise gewinnt); unbekannte Typen legt der
            // Commit als Typ-Definition an, sonst blieben sie im Typen-Menü
            // unsichtbar.
            const type = typeIdx >= 0 ? row[typeIdx].trim() : '';
            const subtype = subtypeIdx >= 0 ? row[subtypeIdx].trim() : '';
            if (type) {
                const t = typeReg.ensureType(type)!;
                rec.su.type = t.name;
                if (subtype) rec.su.subtype = typeReg.ensureSubtype(t, subtype)!.name;
            } else if (subtype) {
                // Subtyp ohne Typ: seit 2026-10-31 gibt es keinen festen Standard-
                // Typ mehr — der Wert wird als TYP angelegt (bleibt sichtbar und
                // zeichenbar), Meldung `mapping-subtype-default-type`.
                subtypeWithoutType++;
                rec.su.type = typeReg.ensureType(subtype)!.name;
            }

            // Periode › Phase › Subphase(n) und Gruppen-Spalten: Pfad auflösen
            const periodParts = periodPathOfRow(row, periodCols, hsep);
            if (periodParts.length > 0) {
                const node = periodReg.resolvePath(periodParts);
                if (node) rec.periodKey = node.key;
                const colorRaw = colorIdx >= 0 ? (row[colorIdx] ?? '').trim() : '';
                if (node && colorRaw) {
                    const color = parseColorCell(colorRaw);
                    if (!color) badColorCells++;
                    else {
                        let votes = colorVotes.get(node.key);
                        if (!votes) { votes = new Map(); colorVotes.set(node.key, votes); }
                        votes.set(color, (votes.get(color) ?? 0) + 1);
                    }
                }
            }
            const gParts = groupParts(row);
            if (gParts.length > 0) {
                const node = resolveNestedPath(groupReg, gParts.map(p => p.value), nestedGroups);
                if (node) rec.groupKey = node.key;
            }
            const groupPhase = groupPhaseIdx >= 0 ? (row[groupPhaseIdx] ?? '').trim() : '';
            if (groupPhase) {
                const node = rec.groupKey ? groupReg.nodes.get(rec.groupKey) : undefined;
                if (node) {
                    rec.groupPhase = {
                        groupKey: groupPhaseTarget(groupReg, node, profile.su.groupPhaseLevel).key,
                        name: groupPhase,
                    };
                }
                // Ohne Gruppe keine Gruppenphase — bewusst ohne Meldung (2026-10-05).
            }
            for (const m of metaIdx) {
                const v = (row[m.idx] ?? '').trim();
                if (v) (rec.su.meta ??= {})[m.name] = v;
            }
            for (const a of attrIdx) {
                const v = (row[a.idx] ?? '').trim();
                if (v) (rec.attrRaw ??= new Map()).set(a.column, v);
            }
        }
        // ── Attribute aus Spalten: Typ je Spalte (Profil oder erkannt), dann Werte ──
        if (attrIdx.length > 0) {
            const invalid: string[] = [];
            const usedNames = new Set<string>();
            for (const a of attrIdx) {
                const cells = [...records.values()].map(r => r.attrRaw?.get(a.column) ?? '');
                const type = a.type ?? detectAttributeType(cells);
                const base = a.column.trim().slice(0, ATTRIBUTE_LIMITS.nameLen) || a.column;
                let name = base;
                for (let n = 2; usedNames.has(name.toLowerCase()); n++) name = `${base.slice(0, ATTRIBUTE_LIMITS.nameLen - 5)} (${n})`;
                usedNames.add(name.toLowerCase());
                const def: AttributeDef = { id: nanoid(), name, type };
                const options: string[] = [];
                for (const rec of records.values()) {
                    const raw = rec.attrRaw?.get(a.column);
                    if (!raw) continue;
                    let v: AttributeValue | undefined = parseAttributeCell(type, raw);
                    if (v !== undefined && type === 'enum') {
                        const s = String(v);
                        if (!options.includes(s)) {
                            if (options.length < ATTRIBUTE_LIMITS.options) options.push(s);
                            else v = undefined;
                        }
                    }
                    if (v === undefined) {
                        invalid.push(i18n.t('importPipeline:exec.attributeInvalidRow', { su: rec.su.name, column: a.column, value: raw }));
                        continue;
                    }
                    (attrValues[rec.su.id] ??= {})[def.id] = v;
                }
                if (type === 'enum') def.options = options;
                attrDefs.push(def);
            }
            findings.push({
                severity: 'info', code: 'mapping-attributes', resolution: 'kept',
                message: i18n.t('importPipeline:exec.attributesCreated', {
                    count: attrDefs.length,
                    list: nameList(attrDefs.map(d => i18n.t('importPipeline:exec.attributeEntry', {
                        name: d.name, type: i18n.t(`importPipeline:exec.attributeType.${d.type}`),
                    })), 8),
                }),
            });
            if (invalid.length > 0) {
                findings.push({
                    severity: 'warning', code: 'mapping-attribute-invalid', resolution: 'dropped',
                    message: i18n.t('importPipeline:exec.attributeInvalid', { count: invalid.length }),
                    details: invalid,
                });
            }
        }
        if (emptyIds.length > 0) {
            findings.push({
                severity: 'warning', code: 'mapping-empty-su-id', resolution: 'dropped',
                message: i18n.t('importPipeline:exec.emptySuId', { count: emptyIds.length, column: profile.su.idColumn }),
                details: emptyIds,
            });
        }
        if (duplicates.length > 0) {
            findings.push({
                severity: 'warning', code: 'mapping-duplicate-su-id', resolution: 'dropped',
                message: i18n.t('importPipeline:exec.duplicateSuId', { count: duplicates.length }),
                details: duplicates,
            });
        }
        if (subtypeWithoutType > 0) {
            findings.push({
                severity: 'info', code: 'mapping-subtype-default-type', resolution: 'kept',
                message: i18n.t('importPipeline:exec.subtypeDefaultType', { count: subtypeWithoutType }),
            });
        }
    }

    // ── Relationen einlesen ──────────────────────────────────────────────────
    const fromIdx = col(relationTable, profile.relations.fromColumn);
    const toIdx = col(relationTable, profile.relations.toColumn);
    const typeIdx = col(relationTable, profile.relations.typeColumn);
    const labelIdx = col(relationTable, profile.relations.labelColumn);
    const sep = profile.relations.listSeparator;

    const splitCell = (v: string): string[] => {
        const parts = sep ? v.split(sep) : [v];
        return parts.map(p => p.trim()).filter(p => p.length > 0);
    };

    const sameAsMode = profile.sameAs ?? 'link';
    const uf = new UnionFind();
    const pendingEdges: { fromKey: string; toKey: string; label?: string }[] = [];
    const pendingSameAs: { a: string; b: string }[] = [];
    const pendingContemporary: { a: string; b: string }[] = [];
    const unmappedTypes = new Map<string, number>();
    const unmappedRows: string[] = [];
    const autoCreatedKeys: string[] = [];

    const ensureWithTracking = (key: string): SuRecord => {
        const existed = records.has(key);
        const rec = ensureSu(key, !existed && profile.su.source === 'table');
        if (!existed && profile.su.source === 'table') autoCreatedKeys.push(key);
        return rec;
    };

    // Verweise auflösen: Kennung und/oder Anzeigename (z. B. „strat_liegt_ueber"
    // mit voller ID, „…_look-up" mit SE-Nr.). Mehrdeutige Namen lösen nicht auf.
    const keyByName = new Map<string, string | null>();
    if (profile.su.source === 'table') {
        for (const [key, rec] of records) {
            const n = rec.su.name.trim().toLowerCase();
            const prev = keyByName.get(n);
            keyByName.set(n, prev === undefined || prev === key ? key : null);
        }
    }
    // Vom Filter-Schritt entfernte SUs (Kennung + Name, klein): Relationen dorthin fallen weg.
    const filteredOut = new Set<string>();
    if (profile.su.source === 'table' && suTable && input.filteredOutSuRows?.length) {
        const idIdx = col(suTable, profile.su.idColumn);
        const nameIdx = col(suTable, profile.su.nameColumn);
        for (const row of input.filteredOutSuRows) {
            const key = (row[idIdx] ?? '').trim();
            if (key && !records.has(key)) filteredOut.add(key.toLowerCase());
            const name = nameIdx >= 0 ? (row[nameIdx] ?? '').trim() : '';
            if (name) filteredOut.add(name.toLowerCase());
        }
    }
    const isFilteredOut = (k: string): boolean => filteredOut.size > 0 && !records.has(k) && filteredOut.has(k.toLowerCase());
    const filteredPairs: string[] = [];
    let filteredCount = 0;
    let resolvedByName = 0;
    const resolveRef = (raw: string, ref: RelationRef | undefined): string => {
        if (ref === 'id') return raw;
        if (ref !== 'name' && records.has(raw)) return raw;
        const k = keyByName.get(raw.toLowerCase());
        if (!k) return raw;
        if (k !== raw) resolvedByName++;
        return k;
    };

    const addPair = (f: string, t: string, kind: Exclude<RelationKind, 'ignore'>, label?: string): void => {
        if (isFilteredOut(f) || isFilteredOut(t)) {
            filteredCount++;
            if (filteredPairs.length < 2000) filteredPairs.push(`${f} – ${t}`);
            return;
        }
        ensureWithTracking(f);
        ensureWithTracking(t);
        if (kind === 'same-as') {
            if (sameAsMode === 'merge') uf.union(f, t);
            else if (sameAsMode === 'link') pendingSameAs.push({ a: f, b: t });
            return;
        }
        if (kind === 'contemporary') {
            // Zeitgleich: keine Kante, symmetrisches Paar; Invarianten
            // (kein Pfad in der Zeit-Klasse, gleiche Periode) prüft
            // validateProjectSnapshot (Stufe 3c).
            pendingContemporary.push({ a: f, b: t });
            return;
        }
        // Basisrichtung: from-younger = Spaltenwerte passen zu unserer
        // Edge-Konvention (from = jünger); from-older = tauschen.
        let fromKey = f;
        let toKey = t;
        if (profile.relations.direction === 'from-older') [fromKey, toKey] = [toKey, fromKey];
        if (kind === 'edge-inverted') [fromKey, toKey] = [toKey, fromKey];
        pendingEdges.push({ fromKey, toKey, label });
    };

    const extraCols = (profile.relations.extraColumns ?? [])
        .map(x => ({ ...x, idx: col(relationTable, x.column) }))
        .filter(x => x.idx >= 0 && x.idx !== toIdx);

    for (const row of relationTable.rows) {
        const fromKeys = fromIdx >= 0 ? splitCell(row[fromIdx] ?? '').map(k => resolveRef(k, 'auto')) : [];
        if (fromKeys.length === 0) continue;

        // Haupt-Spalte (mit optionaler Relationstyp-Spalte)
        const toKeys = toIdx >= 0 ? splitCell(row[toIdx] ?? '').map(k => resolveRef(k, profile.relations.toRef)) : [];
        if (toKeys.length > 0) {
            let kind: RelationKind | undefined = 'edge';
            if (typeIdx >= 0) {
                const typeVal = (row[typeIdx] ?? '').trim();
                kind = profile.relations.typeMap?.[typeVal];
                if (kind === undefined) {
                    // Unbekannte Typwerte werden NICHT geraten — ignorieren + zählen.
                    const shown = typeVal || i18n.t('importPipeline:empty');
                    unmappedTypes.set(shown, (unmappedTypes.get(shown) ?? 0) + 1);
                    if (unmappedRows.length < 2000) {
                        for (const f of fromKeys) for (const t of toKeys) unmappedRows.push(i18n.t('importPipeline:exec.unmappedRow', { from: f, to: t, type: shown }));
                    }
                }
            }
            if (kind !== undefined && kind !== 'ignore') {
                const label = labelIdx >= 0 ? (row[labelIdx] ?? '').trim() || undefined : undefined;
                for (const f of fromKeys) for (const t of toKeys) addPair(f, t, kind, label);
            }
        }

        // Weitere Relations-Spalten (breites Format): feste Bedeutung je Spalte
        for (const x of extraCols) {
            const keys = splitCell(row[x.idx] ?? '').map(k => resolveRef(k, x.ref));
            for (const f of fromKeys) for (const t of keys) addPair(f, t, x.kind);
        }
    }

    if (resolvedByName > 0) {
        findings.push({
            severity: 'info', code: 'mapping-ref-by-name', resolution: 'kept',
            message: i18n.t('importPipeline:exec.refByName', { count: resolvedByName }),
        });
    }
    if (unmappedTypes.size > 0) {
        const detail = [...unmappedTypes.entries()].slice(0, 8)
            .map(([v, n]) => `${i18n.t('importPipeline:quoted', { name: v })} (${n}×)`).join(', ');
        findings.push({
            severity: 'warning', code: 'mapping-unmapped-type', resolution: 'dropped',
            message: i18n.t('importPipeline:exec.unmappedType', { detail }),
            details: unmappedRows,
        });
    }
    if (filteredCount > 0) {
        findings.push({
            severity: 'info', code: 'mapping-filtered-relation', resolution: 'dropped',
            message: i18n.t('importPipeline:exec.filteredRelation', { count: filteredCount }),
            details: filteredPairs,
        });
    }
    if (autoCreatedKeys.length > 0) {
        findings.push({
            severity: 'warning', code: 'mapping-auto-su', resolution: 'kept',
            message: i18n.t('importPipeline:exec.autoSu', { count: autoCreatedKeys.length, list: nameList(autoCreatedKeys) }),
            details: autoCreatedKeys,
        });
    }

    // ── Mitglieder aus Entitäten-Tabellen ────────────────────────────────────
    // SU-Tabelle vorhanden → sie ist maßgeblich, unbekannte Mitglieder werden
    // gemeldet und übersprungen. Ohne SU-Tabelle (derive) kennt der Import
    // nur SUs mit Relationen — ein Mitglied ohne Relation ist dann plausibel
    // und wird angelegt.
    const unknownMembers: string[] = [];
    const memberCreated: string[] = [];
    const resolveMember = (key: string): SuRecord | undefined => {
        const rec = records.get(key);
        if (rec) return rec;
        if (profile.su.source === 'table') { unknownMembers.push(key); return undefined; }
        memberCreated.push(key);
        return ensureSu(key, false);
    };
    for (const reg of [groupReg, periodReg]) {
        for (const node of reg.nodes.values()) for (const m of node.members) resolveMember(m);
    }
    if (unknownMembers.length > 0) {
        const unique = [...new Set(unknownMembers)];
        findings.push({
            severity: 'warning', code: 'mapping-member-unknown-su', resolution: 'dropped',
            message: i18n.t('importPipeline:exec.memberUnknown', { count: unique.length, list: nameList(unique) }),
            details: unique,
        });
    }
    if (memberCreated.length > 0) {
        const unique = [...new Set(memberCreated)];
        findings.push({
            severity: 'info', code: 'mapping-member-auto-su', resolution: 'kept',
            message: i18n.t('importPipeline:exec.memberAuto', { count: unique.length, list: nameList(unique) }),
        });
    }

    // ── same-as-Merge ────────────────────────────────────────────────────────
    // Kanoniker = früheste erzeugte SU des Sets. Namen werden per „="
    // konkateniert (archäologische Konvention für Gleichsetzung).
    const canonicalKey = new Map<string, string>();
    if (uf.hasMerges()) {
        const groupsByRoot = new Map<string, string[]>();
        for (const key of records.keys()) {
            const root = uf.find(key);
            const list = groupsByRoot.get(root);
            if (list) list.push(key); else groupsByRoot.set(root, [key]);
        }
        const mergeDescriptions: string[] = [];
        for (const members of groupsByRoot.values()) {
            if (members.length < 2) continue;
            members.sort((a, b) => records.get(a)!.order - records.get(b)!.order);
            const canon = records.get(members[0])!;
            const names = [canon.su.name];
            for (const key of members.slice(1)) {
                const rec = records.get(key)!;
                canonicalKey.set(key, members[0]);
                names.push(rec.su.name);
                // Feld-Merge: Kanoniker gewinnt, Lücken werden gefüllt
                if (!canon.su.description && rec.su.description) canon.su.description = rec.su.description;
                if (!canon.su.type && rec.su.type) { canon.su.type = rec.su.type; canon.su.subtype = rec.su.subtype; }
                if (!canon.periodKey && rec.periodKey) canon.periodKey = rec.periodKey;
                if (!canon.groupKey && rec.groupKey) canon.groupKey = rec.groupKey;
                const recAttrs = attrValues[rec.su.id];
                if (recAttrs) {
                    const canonAttrs = (attrValues[canon.su.id] ??= {});
                    for (const [defId, v] of Object.entries(recAttrs)) if (!(defId in canonAttrs)) canonAttrs[defId] = v;
                    delete attrValues[rec.su.id];
                }
                records.delete(key);
            }
            const merged = names.join('=');
            if (merged.length <= 60) canon.su.name = merged;
            mergeDescriptions.push(names.join('='));
        }
        if (mergeDescriptions.length > 0) {
            findings.push({
                severity: 'info', code: 'mapping-same-as-merged', resolution: 'kept',
                message: i18n.t('importPipeline:exec.sameAsMerged', { count: mergeDescriptions.length, list: nameList(mergeDescriptions) }),
            });
        }
    }
    const resolveKey = (key: string): string => canonicalKey.get(key) ?? key;

    // ── Edges materialisieren ────────────────────────────────────────────────
    const edges: Edge[] = [];
    const mergeSelfLoops: string[] = [];
    // Dieselbe Relation aus mehreren Spalten/Zeilen (A über B UND B unter A) nur einmal.
    const seenEdges = new Set<string>();
    const duplicateEdges: string[] = [];
    for (const pe of pendingEdges) {
        const fromRec = records.get(resolveKey(pe.fromKey));
        const toRec = records.get(resolveKey(pe.toKey));
        if (!fromRec || !toRec) continue; // kann nur bei ignore-Merge-Resten passieren
        if (fromRec.su.id === toRec.su.id) { mergeSelfLoops.push(`${pe.fromKey} → ${pe.toKey}`); continue; }
        const edgeKey = `${fromRec.su.id}|${toRec.su.id}`;
        if (seenEdges.has(edgeKey)) { duplicateEdges.push(`${fromRec.su.name} → ${toRec.su.name}`); continue; }
        seenEdges.add(edgeKey);
        const edge: Edge = { id: nanoid(), from: fromRec.su.id, to: toRec.su.id };
        if (pe.label) edge.label = pe.label;
        edges.push(edge);
    }
    if (mergeSelfLoops.length > 0) {
        findings.push({
            severity: 'info', code: 'mapping-merge-self-loop', resolution: 'dropped',
            message: i18n.t('importPipeline:exec.mergeSelfLoop', { count: mergeSelfLoops.length }),
            details: mergeSelfLoops,
        });
    }

    if (duplicateEdges.length > 0) {
        findings.push({
            severity: 'info', code: 'mapping-duplicate-edge', resolution: 'dropped',
            message: i18n.t('importPipeline:exec.duplicateEdge', { count: duplicateEdges.length }),
            details: duplicateEdges,
        });
    }

    // ── Farben der Datierung aus der SU-Zeile ────────────────────────────────
    // Je Knoten gewinnt die häufigste Farbe; eine Farbe aus der Perioden-
    // Tabelle hat Vorrang. Perioden ohne eigene Stimmen erben die Farbe ihrer
    // Phasen, wenn die sich einig sind.
    if (profile.su.periodColorColumn) {
        const inconsistent: string[] = [];
        let unique = 0;
        for (const [key, votes] of colorVotes) {
            const node = periodReg.nodes.get(key);
            if (!node) continue;
            const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1]);
            if (ranked.length > 1) {
                inconsistent.push(`${periodReg.labelOf(node)} (${ranked.map(([c, n]) => `${c} ${n}×`).join(', ')})`);
            } else unique++;
            if (!node.color) node.color = ranked[0][0];
        }
        for (const node of periodReg.nodes.values()) {
            if (node.color || node.children.length === 0) continue;
            const colors = new Set(node.children.map(k => periodReg.nodes.get(k)?.color));
            const only = colors.size === 1 ? [...colors][0] : undefined;
            if (only) node.color = only;
        }
        findings.push({
            severity: inconsistent.length > 0 ? 'warning' : 'info', code: 'mapping-period-color', resolution: 'kept',
            message: i18n.t('importPipeline:exec.periodColor', { column: profile.su.periodColorColumn, count: unique })
                + (inconsistent.length > 0
                    ? i18n.t('importPipeline:exec.periodColorInconsistent', { count: inconsistent.length, list: nameList(inconsistent, 8) })
                    : i18n.t('importPipeline:exec.periodColorConsistent'))
                + (badColorCells > 0 ? i18n.t('importPipeline:exec.periodColorBadCells', { count: badColorCells }) : ''),
        });
    }

    // ── Perioden (Preorder; Geschwister-Ordnung = Chronologie, Index 0 = jüngste!) ─
    // Ohne Reihenfolge im Profil kommt die Ausgangs-Chronologie aus den
    // Relationen (datierte SU über anders datierter SU → ihr Knoten ist jünger).
    let periodVotes: SiblingVotes | undefined;
    if (!(profile.periodOrder && profile.periodOrder.length > 0) && periodReg.size > 1) {
        const periodKeyOfSu = new Map<ID, string>();
        const undatedSet = new Set(profile.periodUndated ?? []);
        const isUndatedKey = (key: string): boolean => {
            let cur: string | undefined = key;
            while (cur !== undefined) {
                const node = periodReg.nodes.get(cur);
                if (!node) return false;
                if (undatedSet.has(periodReg.labelOf(node))) return true;
                cur = node.parentKey;
            }
            return false;
        };
        for (const rec of records.values()) if (rec.periodKey && !isUndatedKey(rec.periodKey)) periodKeyOfSu.set(rec.su.id, rec.periodKey);
        for (const node of periodReg.nodes.values()) {
            if (isUndatedKey(node.key)) continue;
            for (const m of node.members) {
                const rec = records.get(resolveKey(m));
                if (rec && !periodKeyOfSu.has(rec.su.id)) periodKeyOfSu.set(rec.su.id, node.key);
            }
        }
        periodVotes = periodVotesFromEdges(periodReg, edges, periodKeyOfSu);
    }
    const periodEntries = orderedPreorder(periodReg, profile.periodOrder, profile.periods?.orderDirection, periodVotes);
    if (periodVotes) {
        // Gegenprobe: jede Lagebeziehung gegen die fertige Folge.
        const position = new Map(periodEntries.map((e, i) => [e.node.key, i]));
        const { total, conflicts } = checkSiblingVotes(periodVotes, position);
        if (total > 0) {
            const label = (key: string): string => {
                const node = periodReg.nodes.get(key);
                return node ? periodReg.labelOf(node) : key;
            };
            const detail = conflicts
                .sort((a, b) => b.contra - a.contra)
                .map(c => i18n.t('importPipeline:exec.voteConflict', { younger: label(c.younger), older: label(c.older), pro: c.pro, contra: c.contra }));
            findings.push({
                severity: conflicts.length > 0 ? 'warning' : 'info', code: 'mapping-period-order-derived', resolution: 'kept',
                message: i18n.t('importPipeline:exec.periodOrderDerived', { count: total })
                    + (conflicts.length > 0
                        ? i18n.t('importPipeline:exec.periodOrderConflicts', { count: conflicts.length, list: nameList(detail, 8) })
                        : i18n.t('importPipeline:exec.periodOrderNoConflict')),
            });
        }
    }
    const periodIdOf = new Map<string, ID>(); // Registry-Key → Period-id
    for (const e of periodEntries) periodIdOf.set(e.node.key, nanoid());
    const undatedLabels = new Set(profile.periodUndated ?? []);
    const undatedNames: string[] = [];
    const linkedLabels = new Set(profile.periodLinked ?? []);
    const linkedNames: string[] = [];
    const periods: Period[] = periodEntries.map((e, i) => {
        const p: Period = {
            id: periodIdOf.get(e.node.key)!,
            name: e.node.name,
            color: e.node.color ?? PALETTE[i % PALETTE.length],
            members: [],
        };
        if (e.node.description) p.description = e.node.description;
        // Nicht datierend (2026-10-06): Zuweisung bleibt, kein Band, keine Chronologie.
        if (undatedLabels.has(e.label)) { p.undated = true; undatedNames.push(e.label); }
        // Verknüpfte Subphase (2026-10-08): Umschalter im Wizard oder Tabellen-Spalte.
        if (e.depth > 0 && (linkedLabels.has(e.label) || e.node.linked)) { p.linkedToNext = true; linkedNames.push(e.label); }
        // Kinder in der SORTIERTEN Reihenfolge (nicht Anlege-Reihenfolge)
        const childIds = periodEntries
            .filter(c => c.node.parentKey === e.node.key)
            .map(c => periodIdOf.get(c.node.key)!);
        if (childIds.length > 0) p.subPeriodIds = childIds;
        return p;
    });
    const periodByKey = new Map(periodEntries.map((e, i) => [e.node.key, periods[i]]));
    if (linkedNames.length > 0) {
        findings.push({
            severity: 'info', code: 'mapping-period-linked', resolution: 'kept',
            message: i18n.t('importPipeline:exec.periodLinked', { count: linkedNames.length, list: nameList(linkedNames) }),
            details: linkedNames,
        });
    }
    if (undatedNames.length > 0) {
        findings.push({
            severity: 'info', code: 'mapping-period-undated', resolution: 'kept',
            message: i18n.t('importPipeline:exec.periodUndated', { count: undatedNames.length, list: nameList(undatedNames) }),
            details: undatedNames,
        });
    }
    if (profile.periodOrder && profile.periodOrder.length > 0) {
        const known = new Set(periodEntries.map(e => e.label));
        const missing = periodEntries.filter(e => !profile.periodOrder!.includes(e.label)).map(e => e.label);
        const stale = profile.periodOrder.filter(l => !known.has(l));
        if (missing.length > 0) {
            findings.push({
                severity: 'warning', code: 'mapping-period-not-in-order', resolution: 'kept',
                message: i18n.t('importPipeline:exec.periodNotInOrder', { count: missing.length, list: nameList(missing) }),
            });
        }
        if (stale.length > 0) {
            findings.push({
                severity: 'info', code: 'mapping-period-order-stale', resolution: 'kept',
                message: i18n.t('importPipeline:exec.periodOrderStale', { count: stale.length, list: nameList(stale) }),
            });
        }
    }

    // ── Gruppen (Preorder, Anlege-Reihenfolge) ───────────────────────────────
    const groupEntries = orderedPreorder(groupReg);
    const groupIdOf = new Map<string, ID>();
    for (const e of groupEntries) groupIdOf.set(e.node.key, nanoid());
    // Anzeigename (≤ 12 Zeichen) aus Spalte oder Regel; der volle Name bleibt
    // in `fullName` (2026-10-06; vorher wurde der relevante Teil abgeschnitten).
    const displayOf = groupDisplayNames(groupReg, profile.groupDisplayName ?? 'start',
        profile.groupDisplaySeparator ?? DEFAULT_GROUP_DISPLAY_SEPARATOR);
    const shortened: string[] = [];
    const groups: Group[] = groupEntries.map((e, i) => {
        const full = e.node.name.trim();
        const g: Group = {
            id: groupIdOf.get(e.node.key)!,
            name: displayOf.get(e.node.key) ?? clampGroupName(full),
            color: e.node.color ?? PALETTE[(i + 5) % PALETTE.length],
            category: 'group',
            members: [],
        };
        if (g.name !== full) { g.fullName = full; shortened.push(`${full} → ${g.name}`); }
        if (e.node.description) g.description = e.node.description;
        const childIds = e.node.children.map(k => groupIdOf.get(k)!);
        if (childIds.length > 0) g.subgroupIds = childIds;
        return g;
    });
    const groupByKey = new Map(groupEntries.map((e, i) => [e.node.key, groups[i]]));
    if (shortened.length > 0) {
        findings.push({
            severity: 'info', code: 'mapping-group-display-name', resolution: 'kept',
            message: i18n.t('importPipeline:exec.groupDisplayName', { count: shortened.length, max: GROUP_DISPLAY_MAX }),
            details: shortened,
        });
    }

    // ── same-as-Paare (Modus 'link') und Zeitgleich-Paare materialisieren ────
    const materializePairs = (pending: { a: string; b: string }[]): { id: ID; a: ID; b: ID }[] => {
        const out: { id: ID; a: ID; b: ID }[] = [];
        const seenPairs = new Set<string>();
        for (const { a, b } of pending) {
            const recA = records.get(resolveKey(a));
            const recB = records.get(resolveKey(b));
            if (!recA || !recB || recA.su.id === recB.su.id) continue;
            const key = recA.su.id < recB.su.id
                ? `${recA.su.id}|${recB.su.id}`
                : `${recB.su.id}|${recA.su.id}`;
            if (seenPairs.has(key)) continue;
            seenPairs.add(key);
            out.push({ id: nanoid(), a: recA.su.id, b: recB.su.id });
        }
        return out;
    };
    const sameAsPairs: SameAsPair[] = materializePairs(pendingSameAs);
    if (sameAsPairs.length > 0) {
        findings.push({
            severity: 'info', code: 'mapping-same-as-linked', resolution: 'kept',
            message: i18n.t('importPipeline:exec.sameAsLinked', { count: sameAsPairs.length }),
        });
    }
    const contemporaryPairs: ContemporaryPair[] = materializePairs(pendingContemporary);
    if (contemporaryPairs.length > 0) {
        findings.push({
            severity: 'info', code: 'mapping-contemporary-linked', resolution: 'kept',
            message: i18n.t('importPipeline:exec.contemporaryLinked', { count: contemporaryPairs.length }),
        });
    }

    // ── Zusammensetzen ───────────────────────────────────────────────────────
    const sortedRecs = [...records.values()].sort((a, b) => a.order - b.order);
    const sus: SU[] = [];
    // Mitgliedschaft: erst die SU-Zeile (Spalte), dann die Entitäten-Tabelle;
    // je SU nur EINE Periode / EINE Gruppe (erste gewinnt) — Widersprüche
    // zwischen Spalte und Tabelle werden gezählt und gemeldet.
    const periodOfSu = new Map<ID, Period>();
    const groupOfSu = new Map<ID, Group>();
    const periodConflicts: string[] = [];
    const groupConflicts: string[] = [];
    const assign = <T extends { members: ID[] }>(map: Map<ID, T>, suId: ID, target: T | undefined): boolean => {
        if (!target) return false;
        const prev = map.get(suId);
        if (prev) return prev === target;
        map.set(suId, target);
        target.members.push(suId);
        return true;
    };
    for (const rec of sortedRecs) {
        sus.push(rec.su);
        if (rec.periodKey) assign(periodOfSu, rec.su.id, periodByKey.get(rec.periodKey));
        if (rec.groupKey) assign(groupOfSu, rec.su.id, groupByKey.get(rec.groupKey));
    }
    for (const e of periodEntries) {
        for (const m of e.node.members) {
            const rec = records.get(resolveKey(m));
            if (!rec) continue;
            if (!assign(periodOfSu, rec.su.id, periodByKey.get(e.node.key))) {
                periodConflicts.push(i18n.t('importPipeline:exec.memberConflict', { su: rec.su.name, row: periodOfSu.get(rec.su.id)?.name, table: e.node.name }));
            }
        }
    }
    for (const e of groupEntries) {
        for (const m of e.node.members) {
            const rec = records.get(resolveKey(m));
            if (!rec) continue;
            if (!assign(groupOfSu, rec.su.id, groupByKey.get(e.node.key))) {
                groupConflicts.push(i18n.t('importPipeline:exec.memberConflict', { su: rec.su.name, row: groupOfSu.get(rec.su.id)?.name, table: e.node.name }));
            }
        }
    }
    if (periodConflicts.length > 0) {
        findings.push({
            severity: 'warning', code: 'mapping-period-conflict', resolution: 'kept',
            message: i18n.t('importPipeline:exec.periodConflict', { count: periodConflicts.length }),
            details: periodConflicts,
        });
    }
    if (groupConflicts.length > 0) {
        findings.push({
            severity: 'warning', code: 'mapping-group-conflict', resolution: 'kept',
            message: i18n.t('importPipeline:exec.groupConflict', { count: groupConflicts.length }),
            details: groupConflicts,
        });
    }

    // ── Gruppenphasen aus der SU-Zeile ───────────────────────────────────────
    // Je Gruppe eine Phase je Name; Folge = `groupPhaseOrder` (jüngste zuerst),
    // sonst erstes Auftreten. Struktur und Chronologie prüft Stufe 3d der
    // Validierung (widersprechende Zuordnungen werden dort gelöst).
    const phasesOfGroup = new Map<string, Map<string, GroupPhase>>(); // groupKey → lower(name) → Phase
    for (const rec of sortedRecs) {
        const gp = rec.groupPhase;
        if (!gp) continue;
        const group = groupByKey.get(gp.groupKey);
        if (!group) continue;
        let byName = phasesOfGroup.get(gp.groupKey);
        if (!byName) { byName = new Map(); phasesOfGroup.set(gp.groupKey, byName); }
        const k = gp.name.toLowerCase();
        let phase = byName.get(k);
        if (!phase) {
            phase = { id: nanoid(), name: gp.name, groupId: group.id, members: [] };
            byName.set(k, phase);
        }
        phase.members.push(rec.su.id);
    }
    const groupPhases: GroupPhase[] = [];
    for (const e of groupEntries) {
        const byName = phasesOfGroup.get(e.node.key);
        if (!byName) continue;
        const ordered = sortByRank([...byName.values()].map(p => p.name), profile.groupPhaseOrder);
        for (const name of ordered) groupPhases.push(byName.get(name.toLowerCase())!);
    }
    if (groupPhases.length > 0) {
        findings.push({
            severity: 'info', code: 'mapping-group-phases', resolution: 'kept',
            message: i18n.t('importPipeline:exec.groupPhases', { count: groupPhases.length, groups: phasesOfGroup.size }),
        });
    }

    return {
        snapshot: {
            id: nanoid(),
            name: projectName,
            sus,
            edges,
            groups,
            periods,
            sameAs: sameAsPairs,
            contemporary: contemporaryPairs,
            ...(groupPhases.length > 0 ? { groupPhases } : {}),
            ...(attrDefs.length > 0 ? { attributes: attrDefs, suAttributes: attrValues } : {}),
        },
        suTypes: typeReg.list(),
        periodOrder: periodEntries.map(e => e.label),
        findings,
    };
}

function emptySnapshot(name: string): ProjectSnapshot {
    return { id: nanoid(), name, sus: [], edges: [], groups: [], periods: [] };
}

/** Quell-Kennungen, die im Snapshot zu SU-ids wurden — nur für Diagnose. */
export type SourceKeyMap = Map<string, ID>;
