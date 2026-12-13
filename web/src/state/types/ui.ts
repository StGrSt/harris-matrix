import type { ID, SU, Node, Edge, Group, GroupPhase, GroupPhaseContemporaryPair, Period, SameAsPair, ContemporaryPair, AttributeDef, SuAttributeValues } from "./domain";

export type SuState = {
    byId: Record<ID, SU>;
    allIds: ID[];
    selectedId: ID | null;
};

export type AppState = {
    su: SuState;
    // weitere Slices: project, graph, auth, ui, ...
};

export type GraphState = {
    id: ID | null;
    name: string | null;

    nodesById: Record<ID, Node>;
    nodeIds: ID[];

    edgesById: Record<ID, Edge>;
    edgeIds: ID[];

    selectedNodeId: ID | null;
    selectedEdgeId: ID | null;
};

export type GroupState = {
    byId: Record<ID, Group>;
    allIds: ID[];
    selectedId: ID | null;
    /** Gruppenphasen (2026-10-02). Liegen im Gruppen-Slice, weil jede Änderung an Gruppen-Mitgliedschaft/-Baum sie mitbereinigen muss. */
    phasesById: Record<ID, GroupPhase>;
    /** Alle Gruppenphasen; je Gruppe gelesen jung → alt. */
    phaseIds: ID[];
    /** Zeitgleich gesetzte Gruppenphasen, transitiv abgeschlossen. */
    phaseContemporary: GroupPhaseContemporaryPair[];
};

export type PeriodState = {
    byId: Record<ID, Period>;
    allIds: ID[]; // ordered: index 0 = youngest, last = oldest
    selectedId: ID | null;
    /**
     * Perioden/Phasen/Subphasen im Graph (2026-10-29: Schalter im
     * Perioden-Editor statt im Graph-Screen). false = nicht an die Engine,
     * keine Bänder. Fehlt (ältere Stores) = true. Im Snapshot
     * `periodsInGraph` (nur geschrieben, wenn false).
     */
    inGraph?: boolean;
};

export type SameAsState = {
    pairs: SameAsPair[];
};

export type ContemporaryState = {
    pairs: ContemporaryPair[];
    /**
     * Zeitgleich-Klassen im Graph (2026-10-29: Schalter im Zeitgleich-
     * Editor statt „Aus" im Graph-Screen). false = keine Paare an die Engine,
     * keine Verbinder, Prüfbericht-Regel 10 setzt aus. Fehlt = true. Im
     * Snapshot `contemporaryInGraph` (nur geschrieben, wenn false).
     */
    inGraph?: boolean;
};

/**
 * Freie Attribute (2026-10-31): Definitionen + Werte je SU. Werte liegen
 * HIER und nicht am SU-Objekt (s. domain.ts › AttributeDef).
 */
export type AttributeState = {
    defsById: Record<ID, AttributeDef>;
    /** Anzeige-Reihenfolge der Definitionen. */
    defIds: ID[];
    /** suId → attributeId → Wert; fehlende Einträge = nicht gesetzt. */
    values: SuAttributeValues;
};
