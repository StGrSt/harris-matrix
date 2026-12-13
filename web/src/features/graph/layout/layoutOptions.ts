/**
 * Layout-Optionen + Eingabe-Vertrag (2026-11-01 aus layoutEngine.ts
 * herausgezogen): die Android-App (`android/`) braucht `LayoutOptions`,
 * `DEFAULT_LAYOUT_OPTIONS` und `LayoutInput`, darf aber layoutEngine.ts nicht
 * laden — dort steht der Worker-Start mit `import.meta`, das Metro nicht
 * kennt. layoutEngine.ts exportiert alles von hier weiter; für die Web-App
 * ändert sich nichts.
 */
import type { ContemporaryPair, Edge, Group, GroupPhase, GroupPhaseContemporaryPair, Period, SameAsPair, SU } from '../../../state/types/domain';

/**
 * Layout-relevante Eingaben, die der User im Graph-Screen steuert.
 * Die Engine-Parameter entsprechen den Etappen der Library (README
 * „Parameter"); Defaults folgen der Referenz-Demo bzw. der dort genannten
 * Ziel-Konfiguration `{route:'m1', xmeth:'bk', fanMerge, earlyTurn, repair}`.
 */
export interface LayoutOptions {
    /** Perioden mitrechnen (Bänder, chronologische Zonen). Aus = ignorieren. */
    periodBands: boolean;
    /**
     * SUs ohne jede Relation mitzeichnen. Aus = nur verbundene SUs; dadurch
     * kann ein Perioden-Band fehlen, wenn sein einziges Mitglied
     * relationslos ist.
     */
    showUnconnectedSus: boolean;
    /**
     * Etappe 0 — Zeitgleich-Klassen (seit 2026-09-14 angebunden, damit
     * Zeitgleiches in exklusiver Zeile möglich ist). 'contract'
     * (Klasse = Super-Knoten, Boxen nebeneinander mit Steg) ist seit
     * 2026-10-26 NICHT mehr wählbar — der Adapter übergibt es der
     * Engine nur noch intern für 'off'. 'cell': EXKLUSIVE ZEILE — Mitglieder bleiben eigene Knoten auf
     * gleicher Höhe, kein fremder Knoten in ihrer Zeile, ein Klassen-
     * Verbinder (Halo) je Klasse; unverbundene Klassen derselben Ebene
     * teilen sich die Zeile. 'cellEach' (Library ≥ 2.1.0, DEFAULT seit
     * 2026-09-15): wie 'cell', aber JEDE Klasse in ihrer eigenen
     * Zeile — kostet bis zu eine Ebene je Klasse. 'auto' (Library ≥ 4.2.0,
     * 2026-11-09): wie 'cellEach', aber Klassen, deren Mitglieder alle im
     * selben Container liegen (dieselbe Gruppe oder alle gruppenlos),
     * bekommen KEINE eigene Zeile — sie bleiben in der gewöhnlichen Ebene
     * ihres Rangs als unsichtbarer Block (kein fremder Knoten dazwischen);
     * nur gemischte Klassen bekommen eine exklusive Zeile. Spart Ebenen
     * (in einem Testprojekt 158 → 124), Verbinder je Klasse bleibt. 'off' (2026-09-18;
     * die Library kennt es nicht): der Adapter übergibt der Engine KEINE
     * Zeitgleich-Paare — reiner Daten-Schalter wie `periodBands`, kein
     * Verbinder, Prüfbericht-Regel TABU 10 setzt aus.
     */
    zg: 'cell' | 'cellEach' | 'auto' | 'off';
    /* Etappe 1 — Layerung (GANZER Graph; die Layerung kennt keine Bänder) */
    lay: 'lp' | 'cg' | 'ns' | 'ilp' | 'giv';
    layW: number;
    layH: number;
    layCap: number;
    layK: number;
    layRepair: boolean;
    /**
     * Zell-Layerung (Library ≥ 2.12.0, Etappe 1): jede Perioden-/Phasen-
     * Zelle wird nur nach ihren internen Kanten neu geschichtet — niedrigere
     * Bänder. Gilt für lp/cg, den ILP-Rückfall (3.11.0) und seit 3.14.1 auch
     * Network Simplex; nicht für 'giv'. 2026-10-26 fest an, seit
     * 2026-10-29 WIEDER Parameter,
     * Default an wie die Library seit 3.11.0, in allen Presets an.
     */
    cellPack: boolean;
    /**
     * Komponenten (Library ≥ 4.5.0, 2026-11-12): unverbundene Teilgraphen je
     * für sich layern und platzieren, nebeneinander. Library-Default an.
     */
    comps: boolean;
    /**
     * Reihenfolge der Komponenten von links: SU-Namen, komma-getrennt (je
     * Name dessen Komponente; unbekannte Namen entfallen). Der Adapter
     * übersetzt auf die Knotennamen der Engine (Gleichsetzungs-Klassen).
     * Leer = Library-Reihenfolge.
     */
    compOrder: string;
    /* Etappe 2 — Kreuzungsminimierung: lokal je Gruppen-Lane (Warmstart) … */
    method: 'none' | 'bary' | 'med' | 'gs' | 'gi' | 'ex' | 'sa' | 'cons';
    /* … und Montage (global über alle Listen); 'auto' = Library-Ableitung */
    methodG: 'auto' | 'matrix' | 'none' | 'bary' | 'med' | 'gs' | 'gi' | 'ex' | 'sa' | 'cons';
    /**
     * Ketten-Züge der Montage (Library ≥ 2.4.0): 'each' = in jeder Runde
     * (Library-Default), 'last' = einmal danach (schneller, Ergebnis weicht ab).
     */
    chainMoves: 'each' | 'last';
    /**
     * Dummy-Bündel der Montage (Library ≥ 3.6.0): 'off' (Library-Default),
     * 'sib' = Dummies mit gleicher Quelle/gleichem Ziel als ein Item,
     * 'par' = zusätzlich mit gleichen/benachbarten Vorgängern und Nachfolgern.
     */
    ordBundle: 'off' | 'sib' | 'par';
    sweeps: number;
    saSteps: number;
    saT0: number;
    post: boolean;
    /**
     * ε-Gewichtung der Geschwister-Kanten in Etappe 2 (Library-Default aus).
     * 2026-09-15 aus dem Panel genommen (gleiche Beschriftung wie `wSib`),
     * seit 2026-09-18 wieder angebunden (Preset „testAufwärts").
     */
    wSibOrd: boolean;
    /* Etappe 3 — Feinordnung */
    fine: 'off' | 'greedy' | 'wide';
    fineBB: boolean;
    fineCC: boolean;
    fineMir: boolean;
    fineSat: boolean;
    fineIter: number;
    wSib: boolean;
    /* Etappe 4 — x-Koordinaten. NUR Brandes–Köpf (2026-10-29,
       einzige Option); 'prio'/'med'/'omega'/'naiv' samt
       ihren Parametern xsweeps/xSnap/xSnapT/xSwap sind raus (die Library
       nimmt dort ihre Defaults, bei 'bk' ohne Wirkung). */
    xmeth: 'bk';
    /**
     * Ketten-Nachlauf (Library ≥ 2.2.0, Etappe 4): Dummy-Ketten, die in der
     * Rinne laufen (kein Lane-Eigentümer), werden gerade unter ihre Quelle
     * bzw. über ihr Ziel gelegt, wenn das die GEZEICHNETEN Kreuzungen senkt
     * (Fächer-Trunk = eine Kreuzung); danach x-Koordinaten neu. Ändert die
     * Reihenfolge der Rinnen-Ketten; Kosten 7–27 % Laufzeit. Library-
     * Default aus, bei uns AN (2026-09-15).
     */
    chainPass: boolean;
    /**
     * Beschriftungs-Reserven (Ebenenabstände, Band-/Rahmen-Geometrie):
     * Rahmen-Schriftband je Schachtel-Ebene, Reserve am Kopf eines
     * Perioden- bzw. Phasen-Bands (über der ersten Reihe und über Rahmen,
     * die dort beginnen). Der Renderer zeichnet die Namen unabhängig davon
     * (GROUP_LABEL_* in nodeLabel.ts, Band-Label in GraphView).
     */
    grpLbl: number;
    periodLbl: number;
    phaseLbl: number;
    /** Schriftzone am Kopf eines Gruppenphasen-Bands (Library ≥ 2.5.0). */
    grpPhaseLbl: number;
    /* Etappe 5 — Geometrie + Routing */
    /* NUR Orthogonal + Merging (2026-10-29, M1 als einzige
       Option); 'poly'/'ortho'/'spline'/'line' und `simplify` (nur
       poly/spline) sind raus. Der Adapter behält die Lesepfade für alte
       Snapshots. */
    route: 'm1';
    // `ports` und `noGhost` seit 2026-10-20 fest AUS, kein Parameter mehr — s. layoutCore › toPipelineParams.
    bandLbl: number;
    bandGap: number;
    m1Up: boolean;
    /**
     * Quell-Stamm (Library ≥ 2.8.0, nur 'm1'): Kanten derselben Quelle, die
     * nebeneinander abwärts laufen, teilen eine Säule. Library-Default aus;
     * bei uns AN (2026-10-06).
     */
    srcStem: boolean;
    /**
     * Ziel-Stamm (Library ≥ 2.10.0, nur 'm1'): Spiegelbild des Quell-Stamms —
     * Kanten zum selben Ziel, die nebeneinander abwärts laufen, teilen eine
     * Säule. Quell-Stamm hat Vorrang. Library-Default aus, bei uns seit
     * 2026-10-08 AN, auch in allen Presets.
     */
    tgtStem: boolean;
    /**
     * Stamm-Ende (Library ≥ 4.12.0, nur mit `srcStem` und 'm1'): Kanten bleiben
     * bis zur letzten Zeile auf dem Quell-Stamm und spreizen erst am Ziel auf.
     * Default an wie Library, auch in allen eingebauten Presets.
     */
    stemEnd: boolean;
    /**
     * y-Kompaktierung (Library ≥ 2.13.0, nur 'm1'): Ebenenabstände auf den
     * tatsächlichen Spurbedarf je Kanal. Library-Default aus, bei uns ebenso.
     */
    yCompact: boolean;
    fanMerge: boolean;
    earlyTurn: boolean;
    /**
     * Gegenüber-Angleich (Library ≥ 4.4.0, nur 'm1'): Quer-Läufe, die von
     * links und rechts an derselben Säule andocken und nur einen Spurabstand
     * auseinanderliegen, werden auf eine Höhe gelegt. Library-Default an.
     */
    joinAlign: boolean;
    /**
     * Quellen-Angleich (Library ≥ 4.15.0): eine Quelle mit genau einem
     * Nachfolger (echter Knoten mit nur diesem Vorgänger) rückt auf dessen
     * Spalte, wenn ihre Zeile das zulässt. Library-Default an.
     */
    srcAlign: boolean;
    /**
     * Ketten-Tausch (Library ≥ 4.16.0): Geschwister-Ketten (gleiche Quelle
     * bzw. gleiches Ziel, nebeneinander) tauschen im gemeinsamen Lauf, wenn
     * das die Kreuzungen der Ordnung senkt. Library-Default an.
     */
    chainSwap: boolean;
    /**
     * Dummy-Neusetzung (Library ≥ 4.11.0): nach der Feinordnung werden die
     * Dummy-Ketten der Mehrebenen-Kanten neu gesetzt (Maß Kreuzungen + Knicke).
     * Library-Default an; aus = Ergebnis wie 4.10.0.
     */
    dummyRoute: boolean;
    xDefRounds: number;
    /**
     * Kompaktierung des fertigen M1-Routings (Library ≥ 1.5): alle senkrechten
     * Elemente bekommen ihre x-Lage aus Abstandsbedingungen — ERSETZT die
     * Breiten-Rückkopplung (`xDefRounds` dann wirkungslos).
     */
    compact: boolean;
    /**
     * Lücken-Schluss (Library ≥ 4.13.0, nur 'm1' mit `compact`): zweiter,
     * schrumpfender Kompaktierungs-Durchlauf nach Routing und Reparatur —
     * über die ganze Höhe leere Abschnitte schließen. Default an wie Library,
     * auch in allen eingebauten Presets.
     */
    gapClose: boolean;
    /**
     * Bänder schließen (Library ≥ 4.17.0): in y-Folge benachbarte Perioden-,
     * Phasen- und Subphasen-Bänder grenzen mit der Fuge `bandGap` aneinander,
     * wenn zwischen ihnen kein Knoten steht. Default an wie Library, auch in
     * allen eingebauten Presets.
     */
    bandClose: boolean;
    /**
     * Spur-Sperrzonen in px (Library ≥ 4.17.0, je Lauf seit 4.18.0, nur 'm1'):
     * kein waagerechter Lauf näher als dieser Abstand an Rahmen- und
     * Bandkanten bzw. in deren Kopf/Schriftzone. 0 = aus. Default 6,5 wie
     * Library, auch in allen eingebauten Presets.
     */
    frameClear: number;
    /** Reparatur-Nachpass (R5-Stellen der Bögchen), läuft nach der Kompaktierung. */
    repair: boolean;
}

/**
 * Defaults = Library-Defaults, außer der Ziel-Konfiguration der README, `zg`
 * ('cellEach') und `chainPass` (an) — beides 2026-09-15 — sowie der
 * Layerung Coffman–Graham (2026-09-18) mit Ebenen-Breite 16 (README:
 * für `cg` nie zu knapp; 24 brachte auf Gross1000 einen R13-Verstoß).
 */
export const DEFAULT_LAYOUT_OPTIONS: LayoutOptions = {
    periodBands: true,
    showUnconnectedSus: false,
    zg: 'cellEach',
    lay: 'cg', layW: 16, layH: 2, layCap: 300000, layK: 4, layRepair: false, cellPack: true, comps: true, compOrder: '',
    method: 'bary', methodG: 'auto', chainMoves: 'each', ordBundle: 'off', sweeps: 6, saSteps: 16000, saT0: 1.2, post: false, wSibOrd: false,
    fine: 'greedy', fineBB: true, fineCC: false, fineMir: true, fineSat: true, fineIter: 30, wSib: false,
    xmeth: 'bk', chainPass: true, dummyRoute: true,
    grpLbl: 15, periodLbl: 14, phaseLbl: 8, grpPhaseLbl: 15,
    route: 'm1', bandLbl: 18, bandGap: 6,
    m1Up: true, srcStem: true, tgtStem: true, stemEnd: true, yCompact: false, fanMerge: true, earlyTurn: true, joinAlign: true, srcAlign: true, chainSwap: true, xDefRounds: 3, compact: false, gapClose: true, bandClose: true, frameClear: 6.5, repair: true,
};

export interface LayoutInput {
    sus: SU[];
    edges: Edge[];
    groups: Group[];
    /** Geordnet (0 = jüngste); leer = keine Perioden. */
    periods: Period[];
    /** Gleichsetzungen — Klassen werden als EIN Knoten gezeichnet. */
    sameAs: SameAsPair[];
    /** Zeitgleichheiten — Klassen nebeneinander mit Verbindungslinie. */
    contemporary: ContemporaryPair[];
    /**
     * Gruppenphasen (Library ≥ 2.5.0), je Gruppe jung → alt; fehlt = keine.
     * Nur der Graph-Screen und der Export übergeben sie — Minigraph,
     * Import-Vorschau und Relationen-Vorschau rechnen ohne.
     */
    groupPhases?: GroupPhase[];
    /** Zeitgleich gesetzte Gruppenphasen — die Engine prüft sie nur, gezeichnet wird nichts. */
    groupPhaseContemporary?: GroupPhaseContemporaryPair[];
    options: LayoutOptions;
}

