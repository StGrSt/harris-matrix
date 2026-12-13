export type ID = string;
export type Timestamp = string; // ISO 8601
export type SUType = string;

export type Organization = {
    id: ID;
    name: string;
    description?: string;
    members?: Array<ID>; //<User Ids>
};

export type Project = {
    id: ID;
    name: string;
    description?: string;
    graph?: ID; //Graph-id
};

export type User = {
    id: ID;
    name: string; // z.B. "SU-102"
    organization?: Array<ID>; //Organization-ids
    password: string
    role?: "reader" | "editor" | "projectAdmin" | "appAdmin";
};

export type SU = {
    id: ID;
    name: string; // z.B. "SU-102"
    description?: string;
    /**
     * Name eines SU-Typs aus dem Typen-Menü ('Deposit' | 'Interface' |
     * benutzerdefiniert; Altdaten: 'other' = untypisiert → wie 'Deposit'
     * behandelt). Bestimmt die Zeichenform im Graphen (SuTypeDef.shape).
     */
    type?: SUType;
    /**
     * SUBTYP (2026-09-05): die frühere freie Ansprache als speicherbarer
     * Subtyp — auch für Interface und eigene Typen, mit optionaler eigener
     * Gestaltung. NAME eines Subtyps aus `SuTypeDef.subtypes` des
     * eigenen Typs (z. B. Deposit → „Schicht", „Mauer", „Grube"); ein
     * Subtyp ohne eigene Form/Farbe erbt beide vom Typ. Ersetzt die freie
     * Ansprache `depositKind` (Persist-Migration v10, store.ts; der Import
     * liest `depositKind` weiterhin als Alt-Feld).
     */
    subtype?: string;
    nodeId?: ID;
    /** SU-ids of younger SUs (this SU is earlier/older than them) */
    isEarlierThan?: Array<ID>;
    /**
     * Chronologische SCHRANKEN ohne feste Perioden-Zuweisung (2026-07-26):
     * auch eine SU ohne eindeutige Periode lässt sich so auf einen Bereich
     * eingrenzen. Die SU ist JÜNGER ODER
     * GLEICH der referenzierten Periode (obere Alters-Schranke) bzw. ÄLTER
     * ODER GLEICH (untere Schranke). Wirken als intrinsische Schranken in
     * computePeriodBounds — also auf die Zuweisungs-Validierung UND auf die
     * Platzierung im Balken-Einschub des Graphen. Eingabe im
     * Relationen-Screen.
     */
    youngerOrEqualPeriodId?: ID;
    olderOrEqualPeriodId?: ID;
    /**
     * STRENGE Schranken (2026-10-08; neben jünger-gleich und älter-gleich
     * auch jünger-als und älter-als): true macht aus
     * `youngerOrEqualPeriodId` „JÜNGER ALS" (die SU ist jünger als ALLES in
     * der Periode/Phase) bzw. aus `olderOrEqualPeriodId` „ÄLTER ALS". Ohne
     * Periode wirkungslos. Rechnung zentral in `periodValidation.ts ›
     * boundSlot`.
     */
    youngerBoundStrict?: boolean;
    olderBoundStrict?: boolean;
    /**
     * GRAPH-BESCHRIFTUNG EINER GLEICHSETZUNGS-KLASSE (2026-10-08): im
     * Graphen alle SEs, getrennt mit =-Zeichen, oder nur eine, wählbare SE.
     * true an GENAU einem Mitglied: der
     * zusammengefasste Knoten heißt nur wie diese SU; ohne Flag „103=104".
     * Tragen nach einer Vereinigung mehrere Mitglieder das Flag, gilt das
     * erste in SU-Reihenfolge. Außerhalb einer Klasse wirkungslos.
     */
    sameAsLabel?: boolean;
    /**
     * EXTERNE KENNUNG (2026-10-29: Join-Schlüssel für GIS-Flächen —
     * die Systeme der Anwender unterscheiden sich, darum ein ausdrückliches
     * Feld statt Rate-Regeln): Fremdschlüssel des Nutzers (z. B. die
     * Feature-Id seiner Flächen-Ebene). Freier Text ≤ SU_EXTERNAL_ID_MAX_LEN,
     * im Projekt nicht auf Eindeutigkeit geprüft (der Export nennt Doppelte).
     * Ohne Wirkung auf Chronologie und Layout. Eingabe im Relationen-Screen,
     * per CSV (SU-Name ; Kennung) auf der Export-Seite oder beim Import über
     * `profile.su.externalIdColumn`; Export in CSV und GeoPackage.
     */
    externalId?: string;
    /**
     * METADATEN (2026-10-05, vorerst als einfache Key-Value-Struktur):
     * freie Schlüssel → Text, z. B. aus
     * Import-Spalten ohne eigenes Feld („Dat_Text", „Dat_grundlage"). Ohne
     * Bedeutung für Chronologie und Layout. Grenzen: SU_META_LIMITS.
     */
    meta?: Record<string, string>;
};

/** Grenzen der SU-Metadaten (Import-Validierung und Reducer). */
export const SU_META_LIMITS = { keys: 40, keyLen: 60, valueLen: 2000 } as const;

/** Längen-Grenze der externen Kennung (`SU.externalId`). */
export const SU_EXTERNAL_ID_MAX_LEN = 120;

/**
 * FREIE ATTRIBUTE (2026-10-31): frei definierbare Attribute für SEs, z. B.
 * hasFinds (boolean), Beschreibung (string) — wahlweise auch im Graphen
 * dargestellt, z. B. mit Umrandung.
 *
 * Die DEFINITION ist projektweit (Teil des Snapshots, Editor unter
 * „Strukturieren › Attribute"); die WERTE hängen je SU an der Definitions-Id
 * (`ProjectSnapshot.suAttributes`, im Store `attributeSlice.values`) — NICHT
 * am SU-Objekt, damit das Löschen einer Definition die Werte in einem
 * Reducer mitnimmt und Layout/Vergleich der SUs unberührt bleiben. Werte
 * gelten für die GANZE Gleichsetzungs-Klasse (Thunk `setSuAttributeForClass`;
 * gleichgesetzte SEs tragen überall dieselben Werte). Ohne Wirkung auf
 * Chronologie und Layout; die Umrandung ist reine Darstellung (Graph-Bild).
 * Abgrenzung zu `SU.meta`: Metadaten sind untypisierte Import-Spalten ohne
 * Oberfläche — Attribute sind typisiert, definiert und bearbeitbar.
 */
export type AttributeValueType = 'boolean' | 'string' | 'number' | 'enum';

/** Wert eines Attributs an einer SU; fehlt = nicht gesetzt. */
export type AttributeValue = boolean | string | number;

export type AttributeDef = {
    id: ID;
    /** Anzeigename, im Projekt eindeutig (ohne Groß/Klein), ≤ ATTRIBUTE_LIMITS.nameLen. */
    name: string;
    description?: string;
    /**
     * ATTRIBUTGRUPPE (2026-11-24; fasst Attribute zu Gruppen
     * zusammen): freier Gruppenname, ≤ ATTRIBUTE_LIMITS.groupLen;
     * gleiche Namen (ohne Groß/Klein) = eine Gruppe, fehlt = ohne Gruppe. Reine
     * Gliederung der Listen (Editor, Merkmale) — ohne Wirkung auf Werte und Graph.
     */
    group?: string;
    type: AttributeValueType;
    /** Nur `type: 'enum'`: zulässige Werte in Anzeige-Reihenfolge, ≤ ATTRIBUTE_LIMITS.options. */
    options?: string[];
    /**
     * Darstellung im Graph (2026-11-06: nur noch Ja/Nein und Auswahl):
     * Ja/Nein → SUs mit „Ja" bekommen eine zusätzliche UMRANDUNG in `color`
     * um die Knoten-Box; Auswahl → je Wert die Farbe aus `optionColors`
     * (Wert ohne Eintrag: keine Umrandung). Text/Zahl haben keine Umrandung
     * (`show` bleibt dort ohne Wirkung). Mehrere Attribute = mehrere Ringe
     * nach außen, Reihenfolge der Definitionen. Fehlt = aus.
     */
    graph?: { show: boolean; color: string; optionColors?: Record<string, string> };
};

/** Grenzen für Attribute (Reducer und Import-Validierung). */
export const ATTRIBUTE_LIMITS = {
    defs: 60,
    nameLen: 60,
    groupLen: 40,
    descriptionLen: 500,
    options: 50,
    optionLen: 60,
    stringLen: 2000,
} as const;

/** Werte je SU: suId → (attributeId → Wert). */
export type SuAttributeValues = Record<ID, Record<ID, AttributeValue>>;

/** Zeichenform eines SU-Typs im Graphen. */
export type SuTypeShape =
    | 'RECT'
    | 'ELLIPSE'
    | 'DIAMOND'
    | 'HEXAGON'
    | 'PARALLELOGRAM'
    | 'OCTAGON'
    // Moderne Formen (2026-07-31) — gezeichnet als <path> (Kurven) bzw. Polygon:
    | 'PILL'       // Stadium/Kapsel: volle Halbkreis-Kappen
    | 'SQUIRCLE'   // Superellipse (iOS-artige, durchgehend weiche Ecken)
    | 'LEAF'       // Blatt: zwei diagonale Ecken stark gerundet, zwei spitz
    | 'NOTCH'      // Ticket: konkave Kerben an den Seitenmitten
    | 'CHAMFER'    // Fase: zwei diagonal abgeschrägte Ecken (Polygon)
    | 'TRAPEZOID'  // Trapez: oben schmaler (Polygon)
    | 'ROUNDHEX'   // Sechseck mit gerundeten Ecken (Chip-Logo-Optik)
    | 'SHIELD'     // Schild/Wappen: gerade Oberkante, gerundete Spitze unten
    | 'DOGEAR'     // Datei/Eselsohr: eine geknickte Ecke oben rechts
    | 'LENS';      // Linse/Vesica: spitz zulaufende Ovale links und rechts

/**
 * SU-Typ-Definition (Typen-Menü): zwei feste Typen 'Deposit' (Rechteck) und
 * 'Interface' (Ellipse) plus benutzerdefinierte. `SU.type` referenziert den
 * NAMEN. App-weite Einstellung (suTypeSlice) — nicht Teil der
 * Projekt-Snapshots/des Austauschformats; die Zeichenform ist reine
 * Darstellung.
 */
export type SuTypeDef = {
    id: ID;
    name: string;
    shape: SuTypeShape;
    /**
     * Füllfarbe der Knoten dieses Typs im Graphen (Hex, z. B. '#3498db') —
     * wird als Tönung über dem Seiten-Hintergrund gezeichnet, damit die
     * Beschriftung in hellem UND dunklem Theme lesbar bleibt.
     * undefined = Standard-Füllung.
     */
    color?: string;
    /**
     * Subtypen dieses Typs (2026-09-05) — wie Untergruppen bei Gruppen und
     * Phasen bei Perioden, aber genau EINE Ebene und immer an ihrem Typ.
     * Namen sind je Typ case-insensitiv eindeutig; `SU.subtype` referenziert
     * den Namen. Fehlt das Feld (Altdaten), gilt [].
     */
    subtypes?: SuSubtypeDef[];
};

/**
 * Subtyp eines SU-Typs. `shape`/`color` sind OPTIONAL — fehlen sie, erbt der
 * Subtyp Form bzw. Farbe seines Typs („optionale, eigene Design-
 * Möglichkeit").
 */
export type SuSubtypeDef = {
    id: ID;
    name: string;
    shape?: SuTypeShape;
    color?: string;
};

export type Graph = {
    id: ID;
    name: string;
    nodes: Array<Node>;
    edges: Array<Edge>;

};

export type Node = {
    id: ID;
    label: string;
    x?: number;
    y?: number;
};

/**
 * Edge convention (top-down):
 *   from = younger SU (top of graph)
 *   to   = older SU (bottom of graph)
 *
 * Matches ELK direction=DOWN: source=top, target=bottom.
 * Visual: edge goes downward from younger (from) to older (to).
 */
export type Edge = {
    id: ID;
    from: ID; // younger SU (top)
    to: ID;   // older SU (bottom)
    label?: string;
};

/**
 * Maximale Länge eines Gruppennamens (Zeichen). Seit 2026-09-05: der Name
 * bestimmt die Mindestbreite des Gruppen-Rahmens im Layout (`groups[].minW`
 * der Engine) — lange Namen zogen den Graphen in die Breite. Erzwungen in
 * `groupSlice` (Kürzung), im Import (Kürzung + Finding) und als `maxLength`
 * der Eingabefelder.
 */
export const GROUP_NAME_MAX_LEN = 12;

/** Gruppenname normalisieren: trimmen und auf GROUP_NAME_MAX_LEN kürzen. */
export function clampGroupName(name: string): string {
    return name.trim().slice(0, GROUP_NAME_MAX_LEN).trim();
}

/**
 * Früheres Merkmal „Zeitlosgruppe", wird beim Laden entfernt
 * (`groupSlice › withoutZeitlos`). Der Typ bleibt als Form eines
 * Perioden-Bereichs für die Prüfregeln (`utils/implicitBounds.ts`): die
 * JÜNGERE Schranke „älter/gleich P" (`olderOrEqualPeriodId`; mit
 * `olderBoundStrict` „älter ALS P") und die ÄLTERE Schranke „jünger/gleich Q"
 * (`youngerOrEqualPeriodId`; mit `youngerBoundStrict` „jünger ALS Q"). Ziel
 * darf eine Periode oder Phase sein; Slot-Rechnung in
 * `periodValidation.ts › boundSlot`.
 */
export type ZeitlosBounds = {
    olderOrEqualPeriodId?: ID;
    olderBoundStrict?: boolean;
    youngerOrEqualPeriodId?: ID;
    youngerBoundStrict?: boolean;
};

export type Group = {
    id: ID;
    /** ≤ GROUP_NAME_MAX_LEN Zeichen (s. o.). */
    name: string;
    /**
     * Voller Gruppenname (2026-10-05/06). `name` ist der ANZEIGENAME im
     * Graphen (≤ GROUP_NAME_MAX_LEN, steht im Band des Rahmens), `fullName`
     * der ganze Name — nur gesetzt, wenn er vom Anzeigenamen abweicht. Beide
     * im Gruppen-Editor einstellbar; der Import leitet den Anzeigenamen nach
     * Regel (`groupDisplayName`) oder aus einer Spalte „Anzeigename" ab.
     */
    fullName?: string;
    description?: string;
    color: string;
    /**
     * 'group'  → stratigraphische Gruppe (z.B. Befundkomplex)
     * 'period' → Periode/Phase (zukünftig, visuell anders dargestellt)
     */
    category: 'group' | 'period';
    members: Array<ID>; // SU-ids (direct members only)
    /**
     * Child-Gruppen (Verschachtelung). DAG: eine Gruppe darf in mehreren
     * Eltern-Gruppen Element sein. Fehlt das Feld (alte Daten), gilt [].
     */
    subgroupIds?: Array<ID>;
    /**
     * Ob die Gruppe im Graph visuell dargestellt wird.
     * false → kein Gruppen-Rahmen, keine Nähe-Constraint im Layout.
     * Fehlt dieses Feld (alte Daten), gilt true.
     */
    visible?: boolean;
    /**
     * Darstellung im Graph (fehlt = 'FRAME'):
     * 'FRAME'       → Gruppen-Rahmen (ELK-Container bzw. Hülle) wie bisher.
     *                 Rahmen-Gruppen unterliegen der LÜCKEN-KASKADE: SUs auf
     *                 einem gerichteten Pfad ZWISCHEN zwei Mitgliedern werden
     *                 der Gruppe mit zugeordnet (nur gruppenfreie SUs) —
     *                 sonst zeigt der Rahmen zwangsläufig Fremd-Knoten.
     * 'NODE_BORDER' → kein Rahmen, keine Container-Teilnahme im Layout;
     *                 Mitglieds-Knoten tragen ihren Rand in der Gruppenfarbe.
     */
    display?: 'FRAME' | 'NODE_BORDER';
    /**
     * VIRTUELLE GRUPPE (2026-11-06): reines Anordnungs-Hilfsmittel —
     * hält ihre Mitglieder (SUs und Untergruppen) im Layout beieinander, ist
     * aber keine stratigraphische Gruppe: kein Export in die Daten-Formate
     * (CSV, GraphML, DOT, GeoPackage, Präsentation), keine Gruppenphasen,
     * keine Lücken-Kaskade, keine Zwischen-Knoten-Rückfrage. Im Graph nur
     * auf Wunsch (RenderConfig.showVirtualFrames) als sehr blasser Rahmen.
     * Darf ECHTE Gruppen als Untergruppen enthalten (Obergruppe): wer eine
     * gruppierte SU hinzufügt, hängt deren oberste echte Gruppe ein
     * (`groupThunks › addToVirtualGroup`).
     */
    virtual?: boolean;
    /**
     * Früheres Merkmal „Zeitlosgruppe", wird beim Laden entfernt
     * (`groupSlice › withoutZeitlos`). Die beiden Felder stehen nur noch
     * hier, weil die Import-Prüfung (`utils/importValidation.ts`) sie in
     * alten Projektdateien liest.
     */
    zeitlos?: boolean;
    zeitlosBounds?: ZeitlosBounds;
};

/**
 * GRUPPENPHASE (2026-10-02, layer-engine ≥ 2.5.0): eine Phase, die nur
 * INNERHALB einer Gruppe existiert — die innere Abfolge eines Befund-
 * komplexes, unabhängig von der Perioden-Chronologie des Projekts (eine
 * Gruppenphase darf mehrere Perioden/Phasen überspannen).
 *
 * - Sie gehört zu genau EINER Gruppe (`groupId`, auch eine Untergruppe) und
 *   wechselt sie nie.
 * - Reihenfolge: `GroupState.phaseIds` — je Gruppe gelesen jung → alt
 *   (Index 0 = jüngste). Jedes Mitglied einer jüngeren Gruppenphase liegt
 *   im Graphen über jedem Mitglied einer älteren derselben Gruppe.
 * - `members` müssen in der Gruppe liegen (direkt oder in einer ihrer
 *   Untergruppen); je SU höchstens EINE Gruppenphase (projektweit). Beides
 *   erzwingt der `groupSlice`.
 * - Chronologie-Invariante (bei der Eingabe erzwungen, `utils/groupPhases.ts`):
 *   Stratigrafie, Zeitgleichheiten und Perioden-Zuordnung dürfen der
 *   Phasenfolge nicht widersprechen.
 * - Darstellung: Band über die Innenbreite des Gruppenrahmens. `visible:
 *   false` → die Gruppenphase wird der Layout-Engine NICHT übergeben (kein
 *   Band, keine Wirkung auf die Anordnung) — wie `Group.visible`.
 */
export type GroupPhase = {
    id: ID;
    /** ≤ GROUP_NAME_MAX_LEN Zeichen (steht im Band, das so breit ist wie der Gruppenrahmen). */
    name: string;
    /** Ungekürzter Name — nur gesetzt, wenn `name` gekürzt wurde (wie `Group.fullName`). */
    fullName?: string;
    description?: string;
    /** Farbe des Bands; fehlt = Farbe der Gruppe. */
    color?: string;
    groupId: ID;
    members: Array<ID>; // SU-ids
    /** Band im Graphen darstellen. Fehlt = true. */
    visible?: boolean;
};

/**
 * Zeitgleich gesetzte Gruppenphasen (zweier VERSCHIEDENER Gruppen).
 * Symmetrisch, im Store transitiv abgeschlossen wie `ContemporaryPair`.
 * Wird gegen die Chronologie geprüft und an die Engine durchgereicht, aber
 * im Graphen NICHT dargestellt und wirkt NICHT auf das Layout (layer-engine
 * 2.5.0: `GP.contemporary.drawn === false`).
 */
export type GroupPhaseContemporaryPair = {
    id: ID;
    a: ID; // GroupPhase-id
    b: ID; // GroupPhase-id
};

/**
 * Periode ODER Phase — strukturell dasselbe, unterschieden nur durch die
 * Position im Baum (2026-07-27: Perioden können Phasen
 * enthalten, ähnlich wie Gruppen Untergruppen). Ein Knoten ohne
 * Elternteil ist eine PERIODE, ein Kind-Knoten eine PHASE dieser Periode;
 * tiefere Schachtelung (Unter-Phasen) ist erlaubt.
 *
 * Chronologie: `PeriodState.allIds` gibt die Reihenfolge vor (Index 0 =
 * jüngste) und enthält Perioden UND Phasen. Die Rechen-Skala für Schranken,
 * Zonen und Bänder sind die BLÄTTER des Baums („Slots"); jeder Knoten
 * belegt darauf ein Intervall — siehe `state/utils/periodTree.ts`.
 *
 * Zuweisung: eine SU hängt an höchstens EINEM Knoten (Single-Period-
 * Constraint, im Slice erzwungen) — wahlweise an einer Phase (exakt) oder
 * direkt an einer Periode mit Phasen („Periode sicher, Phase unbekannt").
 */
export type Period = {
    id: ID;
    name: string;
    description?: string;
    color: string;
    members: Array<ID>; // SU-ids
    /**
     * Unter-Perioden = PHASEN, in chronologischer Reihenfolge (jüngste
     * zuerst, wie `allIds`). Fehlt das Feld (Altdaten), gilt [].
     *
     * Anders als `Group.subgroupIds` gilt hier ein SINGLE-PARENT-Constraint:
     * eine Phase hängt an höchstens einer Mutter-Periode — Chronologie ist
     * eine Ordnung, kein DAG. Der `periodSlice` erzwingt das.
     */
    subPeriodIds?: Array<ID>;
    /**
     * NICHT DATIEREND (2026-10-06: „undatierbar" kommt überall vor):
     * die Zuweisung bleibt am Objekt erhalten, aber der Knoten (samt seiner
     * Phasen) bekommt KEINEN Slot auf der Chronologie-Skala, KEIN Band im
     * Graphen und seine Mitglieder werden von keiner Chronologie-Prüfung
     * (Schranken, Import-Topologie, Prüfbericht) erfasst. Typisch für
     * Sammel-Einträge wie „undatierbar", „unbekannt".
     */
    undated?: boolean;
    /**
     * VERKNÜPFTE SUBPHASE (2026-10-08, layer-engine ≥ 2.11.0): diese Phase
     * setzt sich in der NÄCHSTEN Phase gleicher Tiefe derselben Periode fort
     * (Vorordnung; dazwischen nur eigene Subphasen oder Vorfahren des
     * Partners) — z. B. C.2.3 = C.3.1 über die Grenze der Mutter-Phasen.
     * Ketten bilden eine Klasse. Seit layer-engine 3.0.0 phasenerhaltend: jede
     * Phase behält Spanne und Band, die Bänder grenzen lückenlos aneinander;
     * Schranken auf eine Klassen-Phase gelten für den ganzen Block (`linkSpan`). Partner: `periodLinkPartner`
     * (periodTree.ts); ohne gültigen Partner wirkungslos.
     */
    linkedToNext?: boolean;
};

/**
 * Gleichsetzung zweier SUs („same as"/Korrelation): beide Aufnahmen
 * bezeichnen DIESELBE stratigraphische Einheit (z. B. in zwei Schnitten
 * getrennt dokumentiert). Symmetrisch — die Reihenfolge a/b hat keine
 * Bedeutung; Äquivalenzklassen ergeben sich transitiv über mehrere Paare.
 * Nicht-destruktiv: beide SU-Datensätze bleiben erhalten; Graph-Layout und
 * Validierung behandeln die Klasse als EINEN Knoten („103=104").
 * Invariante (bei der Eingabe erzwungen): zwischen zwei gleichgesetzten
 * Klassen darf kein chronologischer Pfad existieren.
 */
export type SameAsPair = {
    id: ID;
    a: ID; // SU-id
    b: ID; // SU-id
};

/**
 * Zeitgleichheit zweier SUs („ist zeitgleich zu"/contemporary): VERSCHIEDENE
 * Einheiten, aber gleichzeitig entstanden. Symmetrisch — die Reihenfolge a/b
 * hat keine Bedeutung; Zeitgleich-Klassen ergeben sich transitiv über
 * mehrere Paare. Anders als same-as werden die SUs NICHT zu einem Knoten
 * kollabiert: beide bleiben sichtbar, nebeneinander auf derselben Ebene,
 * verbunden mit einer horizontalen Linie (Literatur-Konvention).
 * Invarianten (bei der Eingabe erzwungen):
 *   - kein chronologischer Pfad innerhalb einer Zeit-Klasse (auch über
 *     same-as-Klassen hinweg — gleichzeitig kann nicht über/unter sich
 *     selbst liegen),
 *   - alle Mitglieder einer Zeitgleich-Klasse haben DIESELBE Perioden-
 *     Zuweisung (Zuweisung/Entfernung propagiert auf die Partner).
 * Gruppen werden bewusst NICHT gemerged.
 */
export type ContemporaryPair = {
    id: ID;
    a: ID; // SU-id
    b: ID; // SU-id
};

export type WFSConnector = {
    id: ID;
    name: string;
    description?: string;
    url: string;
    query: string;
    mapping: Record<string, string>; // Mapping von WFS-Attributen zu SU-Feldern
};

/** A complete, self-contained project that can be saved and reloaded. */
export interface ProjectSnapshot {
    id: ID;
    name: string;
    sus: SU[];
    edges: Edge[];
    groups: Group[];
    periods: Period[];
    /** Gleichsetzungen; fehlt (alte Dateien/Stores) = []. */
    sameAs?: SameAsPair[];
    /** Zeitgleichheiten; fehlt (alte Dateien/Stores) = []. */
    contemporary?: ContemporaryPair[];
    /** Gruppenphasen, je Gruppe jung → alt; fehlt (alte Dateien/Stores) = []. */
    groupPhases?: GroupPhase[];
    /** Zeitgleich gesetzte Gruppenphasen; fehlt = []. */
    groupPhaseContemporary?: GroupPhaseContemporaryPair[];
    /**
     * Import-Protokoll (2026-10-21): was die Import-Prüfung beim Einlesen
     * fremder Daten verworfen oder geändert hat, ältester Eintrag zuerst.
     * Fehlt = nichts protokolliert. Nur Anzeige (Präsentations-HTML), keine
     * Wirkung auf Daten oder Layout.
     */
    importLog?: ImportLogEntry[];
    /**
     * Perioden/Phasen/Subphasen bzw. Zeitgleich-Klassen im Graph (2026-10-29:
     * Schalter im Perioden- bzw. Zeitgleich-Editor, nicht mehr im
     * Graph-Screen). NUR geschrieben, wenn false; fehlt = an. Reine Daten-
     * Schalter des Layouts (nicht an die Engine, keine Bänder/Verbinder).
     */
    periodsInGraph?: boolean;
    contemporaryInGraph?: boolean;
    /**
     * Freie Attribute (2026-10-31): Definitionen in Anzeige-Reihenfolge und
     * Werte je SU (suId → attributeId → Wert). Beide NUR geschrieben, wenn
     * nicht leer; fehlt = keine Attribute. Werte zu unbekannten SUs/
     * Attributen oder mit falschem Typ verwirft die Import-Validierung.
     */
    attributes?: AttributeDef[];
    suAttributes?: SuAttributeValues;
    /**
     * Typen-Menü DES PROJEKTS (2026-11-14: alle Anwender eines Projekts
     * sehen dieselben Typen): Typ-Definitionen samt
     * Subtypen, Form, Farbe. NUR geschrieben, wenn nicht leer; fehlt (Bestand)
     * = beim Öffnen aus dem Menü des Geräts die von den SUs benutzten Typen.
     * Vorher war das Menü app-weit je Gerät und nicht im Projekt.
     */
    suTypes?: SuTypeDef[];
}

/** Eine verworfene oder geänderte Sache aus einem Import (aus einem Import-Befund). */
export interface ImportLogItem {
    severity: 'error' | 'warning' | 'info';
    /** Stabiler Befund-Code, z. B. 'edge-cycle'. */
    code: string;
    /** 'dropped' = entfernt, 'cleared' = Zuordnung/Wert gelöst bzw. ersetzt. */
    resolution: 'dropped' | 'cleared';
    message: string;
    /** Betroffene Einträge im Klartext („A → B"). */
    details?: string[];
}

/** Ein Import-Vorgang: wann, woher, was verworfen/geändert wurde. */
export interface ImportLogEntry {
    /** ISO-Zeitpunkt. */
    at: string;
    /** 'import' = Daten-Import (neues Projekt), 'merge' = Import ins Projekt, 'open' = Datei geöffnet. */
    kind: 'import' | 'merge' | 'open';
    /** Quelle(n) im Klartext (Dateinamen). */
    source: string;
    items: ImportLogItem[];
}

/** Obergrenzen für das Import-Protokoll (Inhalt kommt aus Dateien = untrusted). */
export const IMPORT_LOG_LIMITS = {
    entries: 50,
    items: 300,
    details: 2_000,
    text: 2_000,
} as const;


