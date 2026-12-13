import { i18n } from '../../../i18n';
import { ATTRIBUTE_LIMITS } from '../../../state/types/domain';
import type { ImportTable } from './csv';
import { distinctValues } from './csv';
import { collectPeriodRegistry, orderGroupColumns, orderedPreorder } from './entities';
import type {
    EntityTableMapping,
    MappingProfile,
    PeriodTableMapping,
    RelationColumnMapping,
    RelationKind,
    RelationRef,
    SuTypeTableMapping,
} from './mappingProfile';

/**
 * Deterministischer Heuristik-Suggester (Konzept 5): Spaltennamen-Matching
 * über deutsche/englische Grabungs-Vokabulare. Liefert sofort einen
 * Profil-Vorschlag ohne LLM; das LLM ist nur Eskalationsstufe für
 * kryptische Schemata. Der Vorschlag ist IMMER nur Vorbelegung — Richtung
 * und Perioden-Reihenfolge bestätigt der Nutzer explizit im Wizard.
 */

const norm = (s: string) => s.toLowerCase().replace(/[\s_.-]+/g, '');

function findColumn(headers: string[], tokens: string[], exclude: (string | undefined)[] = []): string | undefined {
    const pool = headers.filter(h => !exclude.includes(h));
    // exakter Treffer vor Teil-Treffer; Kurz-Tokens (≤2 Zeichen wie „se",
    // „us", „nr", „to") NUR exakt oder als abgetrenntes Präfix („to_su",
    // „id-nr") — als Substring träfen sie z. B. „phase" (2026-11-04: „to_su"
    // unseres GeoPackage-Exports blieb sonst unerkannt).
    for (const h of pool) if (tokens.includes(norm(h))) return h;
    for (const h of pool) {
        const raw = h.toLowerCase();
        if (tokens.some(t => t.length < 3 && raw.startsWith(t) && /[\s_.-]/.test(raw.charAt(t.length)))) return h;
    }
    for (const h of pool) {
        const n = norm(h);
        if (tokens.some(t => t.length >= 3 && n.includes(t))) return h;
    }
    return undefined;
}

const ID_TOKENS = ['id', 'su', 'kontext', 'context', 'befund', 'befundnr', 'kontextnr', 'contextno', 'label', 'nr', 'nummer', 'number', 'se', 'us'];
const NAME_TOKENS = ['name', 'bezeichnung', 'label', 'titel', 'title'];
// Anzeigename einer Gruppe (≤ 12 Zeichen) in einer Gruppen-Tabelle (2026-10-06).
const DISPLAY_NAME_TOKENS = ['anzeigename', 'kurzname', 'displayname', 'shortname', 'kurzbezeichnung', 'abkürzung', 'abkuerzung', 'abk', 'abbreviation', 'abbr'];
const DESC_TOKENS = ['beschreibung', 'description', 'bemerkung', 'bemerkungen', 'notes', 'kommentar', 'comment', 'remark'];
const TYPE_TOKENS = ['typ', 'type', 'art', 'kategorie', 'category', 'interpretation', 'unittype'];
const SUBTYPE_TOKENS = ['subtyp', 'subtype', 'untertyp', 'unterart', 'ansprache', 'depositart', 'depositkind', 'schichtart'];
// Externe Kennung (2026-10-29): Fremdschlüssel für GIS-Joins; so schreibt sie der CSV-Export.
const EXTERNAL_ID_TOKENS = ['externekennung', 'externalid', 'externeid', 'externid', 'extid', 'externalkey', 'fremdschlüssel', 'fremdschluessel', 'fremdid', 'gisid', 'gisschlüssel', 'gisschluessel'];
// „Grobdatierung" VOR „datierung": gibt es Grob- und Feindatierung, ist die
// grobe die Periode und die feine die Phase (2026-10-05, BDA-artige Tabellen).
const PERIOD_TOKENS = ['grobdatierung', 'periode', 'period', 'datierung', 'dating', 'epoche', 'zeitstellung'];
const PHASE_TOKENS = ['feindatierung', 'phase', 'unterphase', 'subphase'];
const GROUP_TOKENS = ['gruppe', 'group', 'komplex', 'struktur', 'structure', 'feature'];
const SUBGROUP_TOKENS = ['untergruppe', 'subgruppe', 'subgroup', 'teilgruppe'];
// Nur als Untergruppe, wenn es daneben eine Gruppen-Spalte gibt („Objekt" in „Objektgruppe").
const SUBGROUP_EXACT_TOKENS = ['objekt', 'object', 'befundobjekt'];
// Dritte Datierungs-Ebene unter Periode und Phase (2026-10-05:
// „Phasen_Grabungsintern" ist eine geschachtelte Phasenebene, KEINE Gruppenphase).
const SUBPHASE_TOKENS = ['subphase', 'unterphase', 'grabungsintern', 'phase'];
const GROUP_PHASE_TOKENS = ['gruppenphase', 'groupphase', 'bauphase', 'objektphase', 'phase'];
// Zweite Kennung neben der Schlüssel-Spalte → Anzeigename (ID + „SE-Nr.").
const NUMBER_TOKENS = ['senr', 'befundnr', 'kontextnr', 'contextno', 'sunr', 'nr', 'nummer', 'number', 'se', 'su', 'us'];
const PERIOD_COLOR_TOKENS = ['farbcode', 'farbcodes', 'rgb', 'farbe', 'color', 'colour'];
const PARENT_TOKENS = ['parent', 'eltern', 'mutter', 'übergeordnet', 'uebergeordnet', 'oberperiode', 'obergruppe', 'übergruppe', 'uebergruppe', 'gehörtzu', 'gehoertzu', 'partof', 'parentid', 'parentname'];
const MEMBER_TOKENS = ['members', 'mitglieder', 'member', 'mitglied', 'sus', 'kontexte', 'contexts', 'befunde', 'su', 'kontext', 'context', 'befund'];
const COLOR_TOKENS = ['farbe', 'color', 'colour'];
/** Verknüpfte Subphasen (2026-10-08): Spalte „Verknüpft" (Perioden-Tabelle). */
const LINKED_TOKENS = ['verknüpft', 'verknuepft', 'verknüpfung', 'linked', 'linkedtonext'];
// Bewusst OHNE „attribute"/„position"/„nr"/„index": in periods.csv des
// Harris-Matrix-Data-Package ist `attribute` eine Graphviz-Nummer ohne
// Chronologie-Bedeutung; solche Spalten als Sortierung zu raten wäre eine
// inhaltliche Entscheidung — die Reihenfolge bestätigt der Nutzer ohnehin.
// Nicht datierende Perioden/Phasen („undatierbar", „unbekannt", „n. d.", „?") — 2026-10-06.
const UNDATED_RE = /^(undat|nicht\s*dat|unbekannt|unbestimmt|undated|unknown|unsicher|ohne\s*dat|keine\s*dat|not\s*dat|uncertain|indeterminate|n\.?\s*d\.?$|\?+$)/i;

const ORDER_TOKENS = ['order', 'reihenfolge', 'sequence', 'sequenz', 'sort', 'sortierung', 'rang', 'rank', 'chronologie', 'chronology'];
const SHAPE_TOKENS = ['form', 'shape', 'symbol'];

// „Above"-artige Spalten: die gelisteten SUs liegen UNTER der Zeilen-SU → Zeilen-SU ist jünger.
const ABOVE_TOKENS = ['über', 'ueber', 'above', 'over', 'liegtüber', 'liegtueber', 'earlier', 'älterals', 'aelterals', 'cuts', 'schneidet', 'später', 'spaeter', 'later', 'jünger', 'juenger', 'stratüber'];
// „Below"-artige Spalten: die gelisteten SUs liegen ÜBER der Zeilen-SU → Zeilen-SU ist älter.
const BELOW_TOKENS = ['unter', 'below', 'under', 'liegtunter', 'geschnittenvon', 'cutby', 'älter', 'aelter'];
// „younger/older"-Spaltenpaare (z. B. hm/Harris-Matrix-Data-Package) passen
// direkt auf unsere Konvention from=jünger → to=älter.
const FROM_TOKENS = ['from', 'von', 'quelle', 'source', 'su1', 'kontext1', 'context1', 'younger', 'juengere', 'jüngere'];
const TO_TOKENS = ['to', 'nach', 'ziel', 'target', 'su2', 'kontext2', 'context2', 'older', 'aeltere', 'ältere'];
// Spalten je Relationsart (breites Format). „zeitgleich" enthält „gleich" —
// darum zuerst prüfen und die Spalte danach ausschließen.
const CONTEMPORARY_COL_TOKENS = ['zeitgleich', 'contemporary', 'gleichzeitig', 'coeval', 'simultaneous'];
const SAMEAS_COL_TOKENS = ['identmit', 'identisch', 'ident', 'gleichmit', 'sameas', 'gleich', 'equal', 'equivalent', 'entspricht'];
const RELTYPE_TOKENS = ['relation', 'beziehung', 'relationstyp', 'relationtype', 'reltype', 'verhältnis', 'verhaeltnis', 'kind'];

// Reihenfolge zählt: „zeitgleich" enthält „gleich" und muss VOR same-as
// geprüft werden (2026-09-14, Zeitgleichheit wird importiert). Die Werte des
// englischen CSV-Exports („above", „same as", „contemporary") treffen je nur
// ihre eigene Zeile (2026-10-14 geprüft: „contemporary" enthält weder
// „over" noch „later").
const KIND_BY_TOKEN: [string[], RelationKind][] = [
    [['über', 'ueber', 'above', 'over', 'later', 'später', 'spaeter', 'jünger', 'juenger', 'cuts', 'schneidet', 'füllt', 'fuellt', 'fills'], 'edge'],
    [['unter', 'below', 'under', 'earlier', 'früher', 'frueher', 'älter', 'aelter', 'cutby', 'geschnitten', 'gefüllt', 'gefuellt', 'filledby'], 'edge-inverted'],
    [['zeitgleich', 'contemporary', 'gleichzeitig', 'coeval', 'simultaneous'], 'contemporary'],
    [['gleich', 'same', 'sameas', 'identisch', 'identical', 'equal', 'equivalent', 'entspricht', '='], 'same-as'],
    [['verzahnt', 'bonded', 'abuts', 'grenzt'], 'ignore'],
];

/**
 * KÜRZEL für Relationsarten (2026-11-24, Fremd-Datenbanken führen oft nur
 * Codes wie „UE"/„UN"): gilt NUR bei exaktem Treffer und nur, wenn kein Wort
 * aus KIND_BY_TOKEN passt. Ein Vorschlag — der Wizard zeigt jede Zuordnung zur
 * Bestätigung.
 */
const KIND_BY_CODE: Record<string, RelationKind> = {
    ue: 'edge', ub: 'edge', üb: 'edge', ab: 'edge', sc: 'edge', vf: 'edge',
    un: 'edge-inverted', ut: 'edge-inverted', be: 'edge-inverted', gs: 'edge-inverted',
    zg: 'contemporary', gz: 'contemporary',
    gl: 'same-as', id: 'same-as', eq: 'same-as',
};

export function suggestTypeMap(values: string[]): Record<string, RelationKind> {
    const map: Record<string, RelationKind> = {};
    for (const v of values) {
        const n = norm(v);
        let kind: RelationKind = 'ignore';
        for (const [tokens, k] of KIND_BY_TOKEN) {
            if (tokens.some(t => n === t || n.includes(t))) { kind = k; break; }
        }
        if (kind === 'ignore' && KIND_BY_CODE[n]) kind = KIND_BY_CODE[n];
        map[v] = kind;
    }
    return map;
}

/** Sniffing für Mehrfachwert-Zellen ("101; 102"). */
function sniffListSeparator(table: ImportTable, column: string): string | undefined {
    const values = distinctValues(table, column, 30);
    for (const sepChar of [';', ',', '/', '+', '|']) {
        let hits = 0;
        for (const v of values) {
            const parts = v.split(sepChar);
            if (parts.length > 1 && parts.every(p => p.trim().length > 0)) hits++;
        }
        if (hits >= 2 || (values.length > 0 && hits / values.length > 0.2)) return sepChar;
    }
    return undefined;
}

/**
 * Hierarchie-Trennzeichen in Perioden-/Gruppen-Zellen erkennen — unser
 * CSV-Export schreibt „Periode C / Phase C2"; nur bei mehreren Treffern.
 */
function sniffHierarchySeparator(table: ImportTable, columns: (string | undefined)[]): string | undefined {
    for (const sep of [' / ', '/', ' > ', '>', ' | ']) {
        let hits = 0;
        for (const c of columns) {
            if (!c) continue;
            for (const v of distinctValues(table, c, 50)) if (v.includes(sep)) hits++;
        }
        // „ / " mit Leerzeichen ist unser eigenes Export-Format — ein
        // Treffer genügt (eine einzige Phase im Projekt); nackte Zeichen
        // wie „/" erst ab zwei Treffern (Datierungen wie „1/2").
        if (hits >= (sep === ' / ' ? 1 : 2)) return sep;
    }
    return undefined;
}

/** Alle Spalten, deren Name eines der Tokens trägt (Reihenfolge der Tabelle). */
function findColumns(headers: string[], tokens: string[], exclude: (string | undefined)[] = []): string[] {
    return headers.filter(h => {
        if (exclude.includes(h)) return false;
        const n = norm(h);
        return tokens.some(t => n === t || (t.length >= 3 && n.includes(t)));
    });
}

/** Anteil der Kennungen einer Relations-Spalte, die in `values` vorkommen (Stichprobe). */
function refScore(table: ImportTable, column: string, values: Set<string>): number {
    const idx = table.headers.indexOf(column);
    if (idx < 0 || values.size === 0) return 0;
    const sep = sniffListSeparator(table, column);
    let total = 0;
    let hits = 0;
    for (const row of table.rows) {
        const cell = (row[idx] ?? '').trim();
        if (!cell) continue;
        for (const part of (sep ? cell.split(sep) : [cell])) {
            const v = part.trim().toLowerCase();
            if (!v) continue;
            total++;
            if (values.has(v)) hits++;
        }
        if (total >= 400) break;
    }
    return total > 0 ? hits / total : 0;
}

function columnValues(table: ImportTable, column: string | undefined): Set<string> {
    const out = new Set<string>();
    const idx = column ? table.headers.indexOf(column) : -1;
    if (idx < 0) return out;
    for (const row of table.rows) {
        const v = (row[idx] ?? '').trim().toLowerCase();
        if (v) out.add(v);
    }
    return out;
}

/** Zusätzliche Tabellen, die der Wizard zugewiesen hat. */
export interface SuggestTables {
    groupTable?: ImportTable;
    periodTable?: ImportTable;
    typeTable?: ImportTable;
}

function suggestEntityMapping(table: ImportTable, kindTokens: string[]): EntityTableMapping {
    const h = table.headers;
    // Name: „label/name", sonst die Spalte, die die Art selbst nennt („Gruppe", „Periode")
    // Anzeigename zuerst — „Anzeigename" enthält „name" und wäre sonst der Name.
    const displayColumn = findColumn(h, DISPLAY_NAME_TOKENS.map(norm));
    const nameColumn = findColumn(h, NAME_TOKENS.map(norm), [displayColumn])
        ?? findColumn(h, kindTokens.map(norm), [displayColumn])
        ?? h[0];
    const idColumn = findColumn(h, ['id', 'key', 'schlüssel', 'schluessel', 'code', 'kürzel', 'kuerzel'].map(norm), [nameColumn, displayColumn]);
    const m: EntityTableMapping = { nameColumn };
    if (idColumn) m.idColumn = idColumn;
    if (displayColumn && displayColumn !== nameColumn) m.displayNameColumn = displayColumn;
    const parent = findColumn(h, PARENT_TOKENS.map(norm), [nameColumn, idColumn]);
    if (parent) m.parentColumn = parent;
    const members = findColumn(h, MEMBER_TOKENS.map(norm), [nameColumn, idColumn, parent]);
    if (members) {
        m.membersColumn = members;
        const sep = sniffListSeparator(table, members);
        if (sep) m.listSeparator = sep;
    }
    const desc = findColumn(h, DESC_TOKENS.map(norm), [nameColumn, idColumn, parent, members]);
    if (desc) m.descriptionColumn = desc;
    const color = findColumn(h, COLOR_TOKENS.map(norm), [nameColumn, idColumn, parent, members, desc]);
    if (color) m.colorColumn = color;
    return m;
}

export function suggestProfile(
    suTable: ImportTable | undefined,
    relationTable: ImportTable,
    extra: SuggestTables = {},
): MappingProfile {
    const relHeaders = relationTable.headers;

    // ── SU-Spalten zuerst: Kennung und Name bestimmen, worauf Relationen verweisen ──
    let su: MappingProfile['su'];
    if (suTable) {
        const h = suTable.headers;
        const idColumn = findColumn(h, ID_TOKENS.map(norm)) ?? h[0];
        const typeCol = findColumn(h, TYPE_TOKENS.map(norm), [idColumn]);
        // Ansprache: eigenes Vokabular, sonst eine ZWEITE Typ-Spalte
        // („SE-Kategorie" = Typ, „SE-Typ" = Subtyp).
        const subtypeCol = findColumn(h, SUBTYPE_TOKENS.map(norm), [idColumn, typeCol])
            ?? (typeCol ? findColumn(h, TYPE_TOKENS.map(norm), [idColumn, typeCol]) : undefined);
        // Phase ZUERST suchen — „phase" ist auch ein Perioden-Token; gibt es
        // beide Spalten (contexts.csv: period + phase), ist Phase das Kind.
        const phaseCol = findColumn(h, PHASE_TOKENS.map(norm), [idColumn]);
        const periodCol = findColumn(h, PERIOD_TOKENS.map(norm), [idColumn, phaseCol]);
        const subgroupCol = findColumn(h, SUBGROUP_TOKENS.map(norm), [idColumn]);
        const groupCol = findColumn(h, GROUP_TOKENS.map(norm), [idColumn, subgroupCol]);
        const subgroupExact = !subgroupCol && groupCol
            ? h.find(x => x !== groupCol && x !== idColumn && SUBGROUP_EXACT_TOKENS.includes(norm(x)))
            : undefined;
        su = {
            source: 'table',
            idColumn,
            nameColumn: findColumn(h, NAME_TOKENS.map(norm), [idColumn])
                ?? findColumn(h, NUMBER_TOKENS.map(norm), [idColumn]),
            typeColumn: typeCol,
            subtypeColumn: subtypeCol,
            externalIdColumn: findColumn(h, EXTERNAL_ID_TOKENS.map(norm), [idColumn, typeCol, subtypeCol]),
            // Nur „phase" ohne „period": die Phase ist dann die Periode.
            periodColumn: periodCol ?? phaseCol,
            phaseColumn: periodCol ? phaseCol : undefined,
        };
        // BESCHREIBUNG = TEXT-ATTRIBUT (2026-11-04; die Beschreibung lässt sich
        // auch als Attribut definieren): keine eigene Spalte mehr im
        // Profil-Vorschlag, sondern ein Attribut vom Typ Text.
        const descCol = findColumn(h, DESC_TOKENS.map(norm), [idColumn, typeCol, subtypeCol]);
        if (descCol) su.attributeColumns = [{ column: descCol, type: 'string' }];
        // Subphase nur, wenn Periode UND Phase schon eigene Spalten haben.
        if (periodCol && phaseCol) {
            const subphaseCol = findColumn(h, SUBPHASE_TOKENS.map(norm), [idColumn, periodCol, phaseCol]);
            if (subphaseCol) su.subphaseColumns = [subphaseCol];
        }
        const groupCols = orderGroupColumns(
            suTable, [groupCol, subgroupCol ?? subgroupExact].filter((c): c is string => !!c),
        );
        if (groupCols.length > 0) su.groupColumns = groupCols;
        const hsep = sniffHierarchySeparator(suTable, [su.periodColumn, ...groupCols]);
        if (hsep) su.hierarchySeparator = hsep;
        const taken = (): (string | undefined)[] => [
            su.idColumn, su.nameColumn, su.descriptionColumn, su.typeColumn, su.subtypeColumn, su.externalIdColumn,
            su.periodColumn, su.phaseColumn, ...(su.subphaseColumns ?? []), ...groupCols,
            su.periodColorColumn, su.groupPhaseColumn,
        ];
        // Farbe der Datierung und Gruppenphase — nur mit Periode bzw. Gruppe sinnvoll.
        if (su.periodColumn) su.periodColorColumn = findColumn(h, PERIOD_COLOR_TOKENS.map(norm), taken());
        if (groupCols.length > 0) {
            su.groupPhaseColumn = findColumn(h, GROUP_PHASE_TOKENS.map(norm), taken());
            if (su.groupPhaseColumn) su.groupPhaseLevel = 'top';
        }
    } else {
        su = { source: 'derive' };
    }

    // ── Relations-Spalten: erst explizite from/to, sonst id + Spalten je Relationsart ──
    let fromColumn = findColumn(relHeaders, FROM_TOKENS.map(norm));
    let toColumn = findColumn(relHeaders, TO_TOKENS.map(norm));
    let direction: 'from-younger' | 'from-older' = 'from-younger';
    let toRef: RelationRef | undefined;
    const extraColumns: RelationColumnMapping[] = [];

    if (!fromColumn || !toColumn) {
        // Breites Format. Liegt die SU-Liste in derselben Tabelle, ist deren
        // Kennung die Zeilen-SU; gibt es mehrere Spalten derselben Art
        // („…_ueber" mit voller ID, „…_ueber_look-up" mit Nummer), gewinnt
        // die, deren Werte am besten auf Kennung bzw. Name passen.
        const same = suTable === relationTable && su.source === 'table';
        const idCol = same ? su.idColumn : findColumn(relHeaders, ID_TOKENS.map(norm));
        const idValues = same ? columnValues(relationTable, su.idColumn) : new Set<string>();
        const nameValues = same ? columnValues(relationTable, su.nameColumn) : new Set<string>();
        const pick = (cands: string[]): { column: string; ref?: RelationRef } | undefined => {
            if (cands.length === 0) return undefined;
            if (!same) return { column: cands[0] };
            let best: { column: string; ref?: RelationRef; score: number } | undefined;
            for (const c of cands) {
                const byId = refScore(relationTable, c, idValues);
                const byName = refScore(relationTable, c, nameValues);
                const score = Math.max(byId, byName);
                // Verweis-Art nur festlegen, wenn die Daten sie klar zeigen.
                const ref: RelationRef | undefined = byId - byName > 0.3 ? 'id' : byName - byId > 0.3 ? 'name' : undefined;
                if (!best || score > best.score) best = { column: c, ref, score };
            }
            return best && { column: best.column, ref: best.ref };
        };
        const contemporaryCands = findColumns(relHeaders, CONTEMPORARY_COL_TOKENS.map(norm), [idCol]);
        const sameAsCands = findColumns(relHeaders, SAMEAS_COL_TOKENS.map(norm), [idCol, ...contemporaryCands]);
        const taken = [idCol, ...contemporaryCands, ...sameAsCands];
        const above = pick(findColumns(relHeaders, ABOVE_TOKENS.map(norm), taken));
        const below = pick(findColumns(relHeaders, BELOW_TOKENS.map(norm), [...taken, above?.column]));
        if (idCol && above) {
            // Zeilen-SU liegt ÜBER den gelisteten → Zeilen-SU jünger
            fromColumn = idCol;
            toColumn = above.column;
            toRef = above.ref;
            direction = 'from-younger';
        } else if (idCol && below) {
            // Zeilen-SU liegt UNTER den gelisteten → Zeilen-SU älter
            fromColumn = idCol;
            toColumn = below.column;
            toRef = below.ref;
            direction = 'from-older';
        }
        if (idCol && (above || below)) {
            const sameAs = pick(sameAsCands);
            if (sameAs) extraColumns.push({ column: sameAs.column, kind: 'same-as', ...(sameAs.ref ? { ref: sameAs.ref } : {}) });
            const contemporary = pick(contemporaryCands);
            if (contemporary) extraColumns.push({ column: contemporary.column, kind: 'contemporary', ...(contemporary.ref ? { ref: contemporary.ref } : {}) });
        }
    }
    fromColumn ??= relHeaders[0] ?? '';
    toColumn ??= relHeaders.find(h => h !== fromColumn) ?? relHeaders[0] ?? '';

    // KENNUNG ÜBER DIE WERTE (2026-11-24, Fremd-Datenbanken): Relationen
    // verweisen dort oft auf einen technischen Schlüssel („bef_id"), nicht auf
    // die sichtbare Nummer. Treffen die Verweise die vorgeschlagene Kennung
    // kaum, eine andere Spalte der SU-Tabelle aber fast vollständig, wird DIESE
    // die Kennung und die bisherige der Anzeigename.
    if (suTable && suTable !== relationTable && su.source === 'table' && su.idColumn) {
        const cover = (c: string) => {
            const values = columnValues(suTable, c);
            return Math.min(refScore(relationTable, fromColumn!, values), refScore(relationTable, toColumn!, values));
        };
        const current = cover(su.idColumn);
        if (current < 0.5) {
            let best: { column: string; score: number } | undefined;
            for (const c of suTable.headers) {
                if (c === su.idColumn) continue;
                const score = cover(c);
                if (score >= 0.8 && (!best || score > best.score)) best = { column: c, score };
            }
            if (best) {
                const key = best.column;
                su.nameColumn ??= su.idColumn;
                su.idColumn = key;
                if (su.nameColumn === key) su.nameColumn = undefined;
                if (su.typeColumn === key) su.typeColumn = undefined;
                if (su.subtypeColumn === key) su.subtypeColumn = undefined;
                if (su.externalIdColumn === key) su.externalIdColumn = undefined;
                if (su.attributeColumns) su.attributeColumns = su.attributeColumns.filter(a => a.column !== key);
            }
        }
    }

    // Relationsart: eigene Wörter; in einer REINEN Relations-Tabelle auch die
    // nackten Spaltennamen „art"/„typ"/„code" (in der SU-Tabelle wäre das der SU-Typ).
    const typeColumn = extraColumns.length === 0
        ? findColumn(relHeaders, RELTYPE_TOKENS.map(norm), [fromColumn, toColumn])
            ?? (suTable !== relationTable
                ? relHeaders.find(x => x !== fromColumn && x !== toColumn && ['art', 'typ', 'type', 'code', 'relart', 'beziehungsart'].includes(norm(x)))
                : undefined)
        : undefined;
    const relations: MappingProfile['relations'] = { fromColumn, toColumn, direction };
    if (toRef) relations.toRef = toRef;
    if (extraColumns.length > 0) relations.extraColumns = extraColumns;
    if (typeColumn) {
        relations.typeColumn = typeColumn;
        relations.typeMap = suggestTypeMap(distinctValues(relationTable, typeColumn, 100));
    }
    const sepGuess = sniffListSeparator(relationTable, toColumn);
    if (sepGuess) relations.listSeparator = sepGuess;

    // Übrige Spalten der SU-Tabelle → ATTRIBUTE (2026-11-24: eigene Felder
    // werden gemappt, alle anderen automatisch unter Attribute aufgelistet);
    // Typ je Spalte erkennt der Executor. Ganz leere Spalten entfallen; was über
    // der Attribut-Grenze liegt, bleibt Metadatum (ohne Relations-Spalten).
    if (suTable && su.source === 'table') {
        const used = new Set<string | undefined>([
            su.idColumn, su.nameColumn, su.descriptionColumn, su.typeColumn, su.subtypeColumn, su.externalIdColumn,
            su.periodColumn, su.phaseColumn, ...(su.subphaseColumns ?? []), ...(su.groupColumns ?? []),
            su.periodColorColumn, su.groupPhaseColumn, ...(su.attributeColumns ?? []).map(a => a.column),
        ]);
        const relish = new Set<string>(suTable === relationTable
            ? [
                fromColumn, toColumn, ...(typeColumn ? [typeColumn] : []), ...extraColumns.map(x => x.column),
                ...findColumns(relHeaders, [...ABOVE_TOKENS, ...BELOW_TOKENS, ...CONTEMPORARY_COL_TOKENS, ...SAMEAS_COL_TOKENS].map(norm)),
            ]
            : []);
        const rest = suTable.headers.filter(x => !used.has(x) && !relish.has(x));
        const filled = rest.filter(x => {
            const i = suTable.headers.indexOf(x);
            return suTable.rows.some(r => (r[i] ?? '').trim() !== '');
        });
        const room = Math.max(0, ATTRIBUTE_LIMITS.defs - (su.attributeColumns?.length ?? 0));
        const asAttributes = filled.slice(0, room);
        if (asAttributes.length > 0) su.attributeColumns = [...(su.attributeColumns ?? []), ...asAttributes.map(column => ({ column }))];
        const meta = filled.slice(room, room + 12);
        if (meta.length > 0) su.metaColumns = meta;
    }

    const profile: MappingProfile = {
        profileVersion: 1,
        name: i18n.t('importPipeline:suggest.autoName'),
        su,
        relations,
        // 'link' = nicht-destruktiv: same-as wird als Gleichsetzungs-Paar
        // importiert, beide SU-Datensätze bleiben erhalten.
        sameAs: 'link',
    };

    if (extra.groupTable) profile.groups = suggestEntityMapping(extra.groupTable, GROUP_TOKENS);
    if (extra.periodTable) {
        const base = suggestEntityMapping(extra.periodTable, [...PERIOD_TOKENS, ...PHASE_TOKENS]);
        const periods: PeriodTableMapping = { ...base };
        const used = [base.nameColumn, base.idColumn, base.parentColumn, base.membersColumn, base.descriptionColumn, base.colorColumn];
        const order = findColumn(extra.periodTable.headers, ORDER_TOKENS.map(norm), used);
        if (order) {
            periods.orderColumn = order;
            periods.orderDirection = 'youngest-first';
        }
        const linked = findColumn(extra.periodTable.headers, LINKED_TOKENS.map(norm), [...used, order]);
        if (linked) periods.linkedColumn = linked;
        profile.periods = periods;
    }
    if (extra.typeTable) {
        const h = extra.typeTable.headers;
        const nameColumn = findColumn(h, NAME_TOKENS.map(norm)) ?? findColumn(h, TYPE_TOKENS.map(norm)) ?? h[0];
        const types: SuTypeTableMapping = { nameColumn };
        const parent = findColumn(h, [...PARENT_TOKENS, 'typ', 'type'].map(norm), [nameColumn]);
        if (parent) types.parentColumn = parent;
        const shape = findColumn(h, SHAPE_TOKENS.map(norm), [nameColumn, parent]);
        if (shape) types.shapeColumn = shape;
        const color = findColumn(h, COLOR_TOKENS.map(norm), [nameColumn, parent, shape]);
        if (color) types.colorColumn = color;
        profile.suTypes = types;
    }

    // Nicht datierende Perioden/Phasen aus den Namen vorschlagen — der User
    // schaltet sie in der Chronologie-Karte um.
    if (suTable || extra.periodTable) {
        const reg = collectPeriodRegistry(profile, suTable, extra.periodTable);
        const undated = orderedPreorder(reg).filter(e => UNDATED_RE.test(e.node.name.trim())).map(e => e.label);
        if (undated.length > 0) profile.periodUndated = undated;
    }

    return profile;
}
