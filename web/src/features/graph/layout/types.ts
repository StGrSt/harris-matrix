/**
 * Layout-Datenmodell — der VERTRAG zwischen Layout-Engine und Renderer.
 *
 * Eine bewusste Trennung von unseren Domain-Typen (`SU`, `Edge`):
 * Layout-Typen tragen reine 2D-Geometrie — keine Domänenbedeutung. Die
 * Engine (layoutEngine.ts) füllt ein `HarrisLayout`, GraphView, Minigraph
 * und Import-Vorschau zeichnen es.
 */

/** Knoten-Box (px). Seit 2026-07-26 88×40 (+10 %). */
export const NODE_W = 88;
export const NODE_H = 40;

/** Ein platzierter Knoten. */
export interface PlacedNode {
    id: string;        // = SU.id (Redux-id; bei Gleichsetzungen der Repräsentant)
    name: string;      // = SU.name (zum Anzeigen; „103=104" bei Gleichsetzungen)
    x: number;
    y: number;
    width: number;
    height: number;
}

/** Eine geroutete Kante. */
export interface RoutedEdge {
    id: string;        // = Edge.id
    fromId: string;
    toId: string;
    points: { x: number; y: number }[];  // Polyline-Vertices
    /**
     * Kreuzungspunkte mit fremden (nicht logisch verbundenen) Kanten, an
     * denen DIESE Kante einen Hop-Bogen bzw. eine Lücke zeichnet — damit
     * sichtbar ist, dass keine Verbindung besteht. Genau eine der beiden
     * sich kreuzenden Kanten trägt den Punkt. `r` = halbe Bogen-Breite in
     * Layout-Koordinaten, wie von der Engine vorgegeben (verschmolzene
     * Bögen über mehrere Kreuzungen sind entsprechend breiter); fehlt r,
     * nimmt der Renderer seinen Standard-Radius.
     */
    crossings?: { x: number; y: number; r?: number }[];
    /**
     * true → über die Engine-Segmente fand sich kein durchgehender Weg von
     * Quelle zu Ziel; `points` ist dann die Roh-Polylinie der Engine
     * (`RT.raw`). Die Renderer zeichnen sie NICHT (2026-09-16) — nur
     * die Engine-Striche, die die Kante besitzen, plus Pfeilstummel am Ziel;
     * Prüfbericht/Highlight-Auswahl nutzen `points` weiter.
     */
    fallback?: boolean;
}

/**
 * Ein ZEICHENSTRICH der Engine (layer-engine `RT.segs`, nur gemergtes
 * Routing 'm1'/'line'): ein gerades Segment, das mehrere Kanten TEILEN
 * können. Ein Trunk = EIN Strich, egal wie viele Kanten darauf laufen —
 * genau so zeichnet die Library-Demo. Die Polygonzüge je Kante
 * (`RoutedEdge.points`) bleiben für Prüfbericht, Highlight, Treffer-Tests
 * und Anschluss-Punkte; sie überlappen sich auf geteilten Trunks und
 * dürfen deshalb NICHT als Zeichenquelle dienen (Deckung summiert sich,
 * Trunks wirken dunkler — 2026-09-10: alles wird gleich stark gezeichnet).
 */
export interface EdgeStroke {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    /** Kanten (RoutedEdge.id), die auf diesem Strich laufen. */
    edgeIds: string[];
    /** Kreuzungen, an denen DIESER Strich den Hop-Bogen/die Lücke zeichnet (wie RoutedEdge.crossings). */
    crossings?: { x: number; y: number; r?: number }[];
}

/**
 * Gruppen-Rechteck. depth = 0 für Top-Level-Gruppen, +1 pro Nesting-Stufe.
 */
export interface GroupGeometry {
    id: string;
    name: string;
    color: string;
    x: number;
    y: number;
    width: number;
    height: number;
    depth: number;
    /**
     * true → nachträglich berechnete Hülle um die Mitglieder statt eines
     * exklusiven Rahmens. Gestrichelt rendern.
     */
    hull?: boolean;
    /**
     * true → Teil einer in mehrere Stücke aufgeteilten Gruppe (z. B. je
     * Perioden-Zone ein Rechteck). Gestrichelt rendern.
     */
    part?: boolean;
    /**
     * Orthogonale Kontur-Loops statt der Bounding-Box: umschließt NUR die
     * Mitglieds-Boxen. Render als Pfad mit fillRule evenodd; x/y/width/
     * height bleiben die Bounding-Box (Label-Anker, Zoom-Ziele).
     */
    outline?: { x: number; y: number }[][];
    /** Konstituenten-Rechtecke der Kontur — für Treffer-Tests ohne Polygon-Geometrie. */
    outlineRects?: { x: number; y: number; width: number; height: number }[];
}

/**
 * Band einer GRUPPENPHASE (layer-engine ≥ 2.5.0, `G.gpBands`): liegt IM Rahmen
 * seiner Gruppe über dessen Innenbreite, kein Rahmen um die Mitglieder. Die
 * Bänder einer Gruppe stehen in der Phasenfolge untereinander (jung oben);
 * Untergruppen-Rahmen überlagern das Band. Oben ist eine Schriftzone für den
 * Namen frei (`grpPhaseLbl`).
 */
export interface GroupPhaseBand {
    id: string;        // = GroupPhase.id
    groupId: string;   // = Group.id (wie GroupGeometry.id)
    name: string;
    /** Farbe der Gruppenphase, sonst die der Gruppe. */
    color: string;
    x: number;
    y: number;
    width: number;
    height: number;
    /** Platz in der Phasenfolge der Gruppe, 0 = jüngste. */
    ord: number;
}

/**
 * Horizontales Chronologie-Band (Harris-Konvention: Zonen über die volle
 * Breite). kind='period': Zone einer Periode/Phase. kind='ghost': Lücke
 * zwischen/außerhalb der Perioden für unzugewiesene SUs.
 */
export interface PeriodBand {
    id: string;        // Period.id bzw. 'ghost-<gapIdx>'
    kind: 'period' | 'ghost';
    name: string;      // bei ghost leer
    color: string;     // bei ghost leer (Renderer nimmt Neutral-Muster)
    y: number;
    height: number;
    /**
     * Schachtelungstiefe im Perioden-Baum: 0 = Periode auf oberster Ebene,
     * 1 = Phase, 2 = Unter-Phase … Das Band der Mutter UMSCHLIESST die
     * Bänder ihrer Phasen. Eltern stehen in der Liste VOR ihren Kindern —
     * der Renderer zeichnet in dieser Reihenfolge. Ghost-Bänder: Tiefe 0.
     */
    depth: number;
    /** Mutter-Periode, falls dies ein Phasen-Band ist. */
    parentId?: string;
    /**
     * Verknüpfte Subphasen (layer-engine ≥ 2.11.0): alle Phasen der Klasse,
     * `id` = Vertreter (erste). Das Band übersteigt die Grenze der Mutter-
     * Phasen; `parentId` ist die Mutter des Vertreters.
     */
    linkIds?: string[];
}

/**
 * Zeitgleich-Verbinder („ist zeitgleich zu" — Literatur-Konvention). Rein
 * visuell, KEINE Kante: ohne Pfeil, ohne Hops, auf halber Box-Höhe.
 *
 * Ohne `kind`: kurzer Steg zwischen zwei direkt benachbarten Boxen einer
 * Klasse (Engine `zg:'contract'`) — als Linie zwischen den Knoten zeichnen.
 * `kind:'cell'` (Engine `zg:'cell'` oder `'cellEach'`, exklusive Zeile): EIN
 * Verbinder je Klasse über die ganze Zeile — als HALO (gefüllte Kapsel
 * mit Strichlinie, Höhe `height` um `y`) HINTER Kanten und Knoten zeichnen,
 * deutlich unterscheidbar von einer Kante.
 */
/**
 * EIN Verbinder je Zeitgleich-Klasse — gezeichnet in einem der Stile
 * Halo/Doppelstrich/Perlenschnur (contemporaryDraw.ts), HINTER Kanten und
 * Knoten. `kind` sagt nur, woher er kommt: 'cell' = Klassen-Verbinder der
 * Engine (zg 'cell'/'cellEach'), 'contract' = aus den Engine-Stegen
 * zwischen benachbarten Boxen verkettet (zg 'contract', seit 2026-09-16).
 * Ohne `height`/`memberIds` (alte Snapshots: nackter Steg) wird ein
 * schlichter Strich gezeichnet.
 */
export interface ContemporaryLink {
    id: string;        // `zg~<i>` bzw. `zgc~<k>`
    x1: number;
    x2: number;
    y: number;
    kind?: 'cell' | 'contract';
    /** Höhe der Kapsel (Box-Höhe + Überstand). */
    height?: number;
    /** Layout-Ids der Klassenmitglieder. */
    memberIds?: string[];
}

/** Ein Regelverstoß, den die Layout-Engine selbst gemeldet hat. */
export interface EngineViolation {
    /** Position in `R.viol[]` des Engine-Ergebnisses. */
    index: number;
    /** Regel-Nummer der Library (1–15). */
    rule: number;
    msg: string;
    /** Betroffene Knoten (Layout-Ids), falls die Engine welche nennt. */
    suIds?: string[];
    /** Erster Zeig-Punkt in Layout-Koordinaten, falls vorhanden. */
    at?: { x: number; y: number };
}

/**
 * Prüf- und Diagnose-Ausgabe der Layout-Engine (layer-engine) — läuft
 * NEBEN dem eigenen Prüfbericht (layoutAudit), 2026-09-03: beide
 * werden verwendet.
 */
export interface EngineReport {
    violations: EngineViolation[];
    /**
     * WARNUNGEN der Engine (layer-engine ≥ 3.15.0: Regel 12 ist Warnung, kein
     * Verstoß; Form wie `violations`, `index` = Position in `R.warnings[]`).
     * Nicht reparierbar, zählen nicht als Fehler. Fehlt bei älteren Layouts.
     */
    warnings?: EngineViolation[];
    /** Eingabe-Hinweise und Etappen-Meldungen der Engine (Klartext). */
    notes: string[];
    /** Kennzahlen der Engine (Kreuzungen, Ebenen, Laufzeit …). */
    stats?: Record<string, number | string | null>;
    /**
     * Mit diesen Optionen wurde DIESES Layout gerechnet (alle LayoutOptions,
     * inkl. Daten-Schalter) — gehört zum Layout, nicht zum Panel-Stand
     * (2026-09-18: Snapshots enthalten ALLE Parameter). Fehlt bei alten
     * Snapshots.
     */
    options?: Record<string, unknown>;
    /**
     * Version der Library `layer-engine`, mit der DIESES Layout gerechnet
     * wurde (2026-10-11, Kopfzeile des Graph-Screens). Fehlt bei älteren
     * Layouts und in Node-Skripten.
     */
    libraryVersion?: string;
}

/**
 * Lauf-Datensatz (2026-09-18, für den Debug-Snapshot gebaut): alles, was
 * nur am `runPipeline`-Aufruf bekannt ist. Der Snapshot ist seit 2026-12-13
 * entfernt — der Datensatz wird weiter geschrieben, aber nirgends gelesen.
 */
export interface EngineRunRecord {
    /** Exakt das 1. Argument von `runPipeline`. */
    input: unknown;
    /** Exakt das 2. Argument, ALLE Schlüssel; nicht serialisierbare Werte (`trace`, `log`) = null. */
    params: Record<string, unknown>;
    preprocessing: {
        removedUnconnected: string[];
        sameAs: { rep: string; members: string[]; name: string }[];
        transitiveReduction: { removedEdges: [string, string][] };
        groupMinW: Record<string, number>;
        other: { op: string; note: string }[];
    };
    /** Die App rechnet nur Volläufe (kein prev/from). */
    incremental: false;
    /** Wanduhr des `runPipeline`-Aufrufs (ms). */
    ms: number;
    env: 'browser' | 'node';
    result: {
        /** `R.stats` vollständig. */
        stats: unknown;
        /** `R.m.notes`. */
        notes: string[];
        /** Zählung von `R.viol`: gesamt und je Regel. */
        viol: { total: number; byRule: Record<string, number> };
        /**
         * Die Verstöße selbst (2026-10-23, damit sich jeder Fehler
         * eindeutig zuordnen lässt): Text, Regel, Knoten-NAMEN, Ort in App-Koordinaten,
         * dazu `ref` der Engine (Segmente/Punkte des Lesewegs) 1:1 für die
         * Nachrechnung in der Library-Sitzung. Fehlt bei älteren Snapshots.
         */
        violations?: { index: number; rule: number; msg: string; nodes: string[]; at?: { x: number; y: number }; ref?: unknown }[];
        /** Warnungen der Engine (layer-engine ≥ 3.15.0, R12), gleiche Form; fehlt bei älteren Snapshots. */
        warnings?: { index: number; rule: number; msg: string; nodes: string[]; at?: { x: number; y: number }; ref?: unknown }[];
        /** Bilanz des Reparatur-Nachpasses (`RT.rep`), wenn vorhanden. */
        repair?: unknown;
        geometry: {
            /** Engine-Koordinaten (vor Verschiebung/Verbreiterung der App); Knoten x/y = Mittelpunkt wie `G.box`. */
            coords: 'engine';
            /** Verschiebung Engine → App-Koordinaten (SVG, Markierungen, Prüfbericht). */
            appOffset: { dx: number; dy: number };
            nodes: { id: string; x: number; y: number; w: number; h: number }[];
            rects: unknown[];
            bands: unknown[];
            /** `G.gpBands` (Gruppenphasen-Bänder, Library ≥ 2.5.0); fehlt bei älteren Snapshots. */
            gpBands?: unknown[];
            edges: { fromId: string; toId: string; points: [number, number][]; fallback?: true }[];
        };
    };
}

/** Komplettes Layout, bereit zum Rendern. */
export interface HarrisLayout {
    nodes: PlacedNode[];
    edges: RoutedEdge[];
    /**
     * Zeichenquelle für die Kanten, wenn vorhanden (gemergtes Routing):
     * jeder Strich EINMAL zeichnen; `edges` dann nur für Pfeilspitzen und
     * den Highlight-Beschnitt. Fehlt → `edges` zeichnen (Routing
     * 'poly'/'ortho'/'spline', alte Snapshots).
     */
    strokes?: EdgeStroke[];
    groups: GroupGeometry[];
    /** Perioden-Bänder (leer wenn keine Perioden zugewiesen / deaktiviert). */
    periodBands: PeriodBand[];
    /** Gruppenphasen-Bänder; fehlt (alte Snapshots, keine Gruppenphasen) = []. */
    groupPhaseBands?: GroupPhaseBand[];
    /** Zeitgleich-Verbindungslinien; fehlt (alte Snapshots) = []. */
    contemporaryLinks?: ContemporaryLink[];
    /** Mit Zeitgleich-Klassen „Aus" gerechnet (Paare nicht an die Engine) — TABU 10 setzt aus. */
    contemporaryOff?: boolean;
    /** Prüfung/Diagnose der Engine; fehlt bei alten Snapshots. */
    engine?: EngineReport;
    /** Lauf-Datensatz für Snapshots; fehlt bei alten Snapshots und leeren Layouts. */
    run?: EngineRunRecord;
    width: number;     // Canvas-Breite
    height: number;    // Canvas-Höhe
}
