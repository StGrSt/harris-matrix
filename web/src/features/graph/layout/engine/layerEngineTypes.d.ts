/*
 * Typen der Layout-Engine `layer-engine` — ÜBERNOMMEN aus `index.d.ts` des
 * früheren npm-Pakets (Stand v3.1.1, MIT), seit 2026-10-16 hier gepflegt,
 * weil die Library nur noch als Rust-Crate/DLL ausgeliefert wird (kein
 * npm-Paket, keine TS-Typen mehr). Vertrag für die JSON-Strukturen ist
 * `rust/layer-engine/TYPES.md` im Library-Repo; Änderungen dort hier
 * nachziehen. Die Engine läuft als WebAssembly-Modul (`engine/`), dieser Code
 * sieht nur Eingabe-/Ergebnis-JSON. Laufzeit-Funktionen des alten Pakets
 * (runPipeline, Einzel-Etappen, `constants`) gibt es hier nicht mehr.
 */

/* Typdefinitionen für layer-engine (handgepflegt, Stand v3.1.1).
   Benötigt lib ≥ ES2015 (Set, Float64Array).
   Maßgeblich ist der Quellcode in src/; Details und exakte Semantik jedes
   Felds: README.md. Tief verschachtelte Etappen-Zwischenstände (Ras, Ent,
   Ord, …) sind bewusst nur als opake Typen deklariert — sie sind interne
   Durchreich-Daten für inkrementelle Läufe (prev/from), kein API-Vertrag. */

/** Eingabeformat (.hma.json bzw. gleichstrukturiertes Objekt). */
export interface HmaProject {
  /** Stratigrafische Einheiten. `name` wird zu String konvertiert. Die vier
      optionalen Datierungsschranken (seit v2.11.0) nennen je die id einer
      Periode, Phase oder Subphase; Wirkung siehe README „Datierungsschranken". */
  sus: { id: string; name: string | number;
         youngerThanPeriodId?: string | null; youngerOrEqualPeriodId?: string | null;
         olderThanPeriodId?: string | null; olderOrEqualPeriodId?: string | null }[];
  /** Kanten from (jünger) → to (älter). Unbekannte ids, Selbstkanten und
      Duplikate werden kommentarlos verworfen. */
  edges?: { from: string; to: string }[];
  /** Perioden; eine Periode, die in `subPeriodIds` einer anderen steht,
      wird deren Phase. Phasen dürfen selbst `subPeriodIds` tragen
      (Subphasen, seit v2.6.0, beliebig tief); Reihenfolge jung → alt. */
  periods?: {
    id: string; name: string; color?: string | null;
    members?: string[];        /* SU-ids */
    subPeriodIds?: string[];   /* Phasen bzw. Subphasen (ids anderer periods-Einträge) */
  }[];
  /** Gruppen, beliebig tief geschachtelt über `subgroupIds`. */
  groups?: {
    id: string; name: string; color?: string | null;
    members?: string[]; subgroupIds?: string[];
    minW?: number;             /* Rahmen-Mindestbreite (px), z. B. Beschriftung */
  }[];
  /** Zeitgleich-Paare (werden zu Klassen vereinigt). */
  contemporary?: { a: string; b: string }[];
  /** Gruppenphasen (seit v2.5.0): Phasen innerhalb einer Gruppe, als Band über
      die Innenbreite des Gruppenrahmens gezeichnet. Listenreihenfolge je
      Gruppe = jung → alt. `members` müssen in der Gruppe liegen (auch in
      einer ihrer Untergruppen); je SU höchstens eine Gruppenphase. */
  groupPhases?: {
    id: string; name: string; color?: string | null;
    groupId: string;           /* id der Gruppe (auch Untergruppe) */
    members?: string[];        /* SU-ids */
  }[];
  /** Zeitgleich gesetzte Gruppenphasen (Paare von Gruppenphasen-ids). Wird
      geprüft und durchgereicht (PipelineResult.GP.contemporary), aber NICHT
      gezeichnet und wirkt NICHT auf das Layout. */
  groupPhaseContemporary?: { a: string; b: string }[];
  /** Verknüpfte Subphasen (seit v2.11.0): Paare von Phasen-/Subphasen-ids
      derselben Periode und Tiefe, in der Vorordnung benachbart (auch über
      die Grenze zweier Mutter-Phasen). Phasenerhaltend: jedes Mitglied behält
      seine Phase, die Blöcke liegen lückenlos untereinander; je Phase ein Band,
      die Bänder grenzen aneinander (seit v3.0.0). */
  linkedPhases?: { a: string; b: string }[];
  /** Zeitlosgruppen (seit v4.6.0): undatierte SUs, die aus dem Lückenband in
      ein datiertes Band rücken (Rahmen mit weißer Füllung, `G.rects[].zeitlos`).
      Die Mitglieder bleiben Mitglieder ihrer Gruppe in `groups`; die Engine
      hängt die Zeitlosgruppe als Kind des innersten gemeinsamen Containers
      ein. `periodId` = id einer Periode, sonst wählt die Engine. Zurück-
      gewiesen werden datierte Mitglieder (einzeln) und Gruppen, deren
      Mitglieder in verschiedenen Gruppen liegen (README „Eingabeformat"). */
  zeitlos?: {
    id: string; name: string; color?: string | null;
    minW?: number;
    members: string[];         /* SU-ids */
    periodId?: string;
  }[];
}

/** Alle Pipeline-Parameter (Defaults siehe README, Abschnitt „Parameter"). */
export interface PipelineParams {
  /* Etappe 0 — Validierung / Zeitgleich */
  /** 'contract' (Default): Klasse = Super-Knoten, Boxen direkt nebeneinander.
      'cell': exklusive Zeile, Mitglieder einzeln mit freiem Abstand; unverbundene
      Klassen derselben Ebene teilen sich die Zeile (nebeneinander).
      'cellEach' (seit v2.1.0): wie 'cell', aber eigene Zeile je Klasse.
      'auto' (seit v4.2.0): Zeilen-Modus — Klassen ganz in einem Container
      (dieselbe Gruppe oder alle gruppenlos) bleiben ohne Zeile als
      unsichtbarer Block in der gewöhnlichen Ebene, gemischte Klassen
      bekommen je eine exklusive Zeile wie 'cellEach'. Verbinder je Klasse
      wie bei 'cell'. */
  zg?: 'contract' | 'cell' | 'cellEach' | 'auto';
  /* Etappe 1 — Layerung */
  lay?: 'lp' | 'cg' | 'ns' | 'ilp' | 'giv';
  layW?: number; layH?: number; layCap?: number;
  layK?: number; layRepair?: boolean;
  /** Zell-Layerung (seit v2.12.0, nur lay 'lp'/'cg'): jede Zelle wird nur
      nach ihren internen Kanten neu geschichtet — niedrigere Bänder, keine
      Zelle höher, Zeilenbreite (Knoten + Dummies, exakt) durch die breiteste
      Ebene ohne Option begrenzt; Zeitgleich-Klassen zählen bei zg 'cell'/
      'cellEach' nicht zur Breite.
      Default false. */
  cellPack?: boolean;
  /** Komponenten (seit v4.5.0): unverbundene Teilgraphen je für sich layern
      und platzieren, nebeneinander. Default true; eine Komponente ist
      bitidentisch zu 4.4.0. */
  comps?: boolean;
  /** Knotennamen, deren Komponenten in Nennfolge von links kommen (v4.5.0). Default []. */
  compOrder?: string[];
  /** Zeitlosgruppen automatisch (seit v4.6.0): undatierte SUs mit datierten
      Nachbarn je Komponente und Container in ein datiertes Band. Default false. */
  zeitlosAuto?: boolean;
  /** Ghosts im Rahmen (seit v2.9.0): Dummies einer Kante bleiben im Rahmen
      der tiefsten Gruppe eines Endknotens, solange ihre Ebene im Ebenen-
      bereich des Rahmens liegt (Austritt unten statt seitlich). Default false. */
  ghostInGroup?: boolean;
  /* Etappe 2 — Kreuzungsminimierung */
  /** Phase lokal (Warmstart je Lane). */
  method?: 'none' | 'bary' | 'med' | 'gs' | 'gi' | 'ex' | 'sa' | 'cons';
  /** Phase Montage (globale Sweeps). null = abgeleitet: 'matrix', bei
      method 'none' ebenfalls 'none'. */
  methodG?: 'matrix' | 'none' | 'bary' | 'med' | 'gs' | 'gi' | 'ex' | 'sa' | 'cons' | null;
  /** Ketten-Züge der Montage: 'each' (Default) in jeder Runde, 'last'
      einmal danach (schneller, Ergebnis weicht ab; seit v2.4.0). Empfohlen
      für Apps: erst 'last', bei R.viol.length > 0 mit 'each' neu rechnen
      (README „Schneller Lauf mit Rückfall"). */
  chainMoves?: 'each' | 'last';
  /** Dummy-Bündel der Montage (v3.6.0), Default 'off'. */
  ordBundle?: 'off' | 'sib' | 'par';
  sweeps?: number; saSteps?: number; saT0?: number;
  post?: boolean; wSibOrd?: boolean;
  /* Etappe 3 — Feinordnung */
  fine?: 'off' | 'greedy' | 'wide';
  fineBB?: boolean; fineCC?: boolean; fineMir?: boolean; fineSat?: boolean;
  fineIter?: number; wSib?: boolean;
  /* Etappe 4 — x-Koordinaten */
  xmeth?: 'prio' | 'med' | 'omega' | 'naiv' | 'bk';
  xsweeps?: number; xSnap?: boolean; xSnapT?: number; xSwap?: boolean;
  /** Ketten-Nachlauf (seit v2.2.0): Rinnen-Dummy-Ketten nach dem Bündel-Maß
      der Zeichnung umlegen (gerade unter Quelle / über Ziel), danach x neu.
      Ändert Fin.order/Fin.cross; Statistik in stats.chain. */
  chainPass?: boolean;
  /** Dummy-Neusetzung (seit v4.11.0): nach der Feinordnung die Dummy-Ketten
      der Mehrebenen-Kanten per DP neu setzen, Maß Kreuzungen + Knicke.
      Default true; false = Ergebnis wie v4.10.0. Statistik in stats.dummy. */
  dummyRoute?: boolean;
  /** Beschriftungs-Reserven (wirken auf Ebenenabstände und Band-/Rahmen-
      Geometrie): Rahmen-Schriftband je Schachtel-Ebene, Reserve über der
      ersten Reihe von Periode/Phase, Perioden-Label über Phasen, Abstand
      unter Phasen. Defaults 15 / 14 / 8 / 18 / 6. grpPhaseLbl (15): Schriftzone
      am Kopf eines Gruppenphasen-Bands. */
  grpLbl?: number; periodLbl?: number; phaseLbl?: number;
  bandLbl?: number; bandGap?: number; grpPhaseLbl?: number;
  /* Etappe 5 — Geometrie + Routing */
  ports?: boolean;
  route?: 'poly' | 'ortho' | 'spline' | 'm1' | 'line';
  simplify?: boolean;
  m1Up?: boolean; fanMerge?: boolean; earlyTurn?: boolean;
  /** Gegenüber-Angleich (nur 'm1', seit v4.4.0): verwandte Quer-Läufe von
      links und rechts an derselben Säule im selben Kanal werden auf eine
      Höhe gelegt, wenn das keine Marke ändert. Default true. */
  joinAlign?: boolean;
  /** Quellen-Angleich (seit v4.15.0), Default true */
  srcAlign?: boolean;
  /** Ketten-Tausch (seit v4.16.0), Default true */
  chainSwap?: boolean;
  /** Quell-Stamm (nur 'm1', seit v2.8.0): Kanten derselben Quelle, die
      nebeneinander abwärts laufen, teilen eine Säule. Default false. */
  srcStem?: boolean;
  /** Ziel-Stamm (nur 'm1', seit v2.10.0): Kanten zum selben Ziel, die
      nebeneinander abwärts laufen, teilen eine Säule. Default false. */
  tgtStem?: boolean;
  /** Stamm-Ende (seit v4.12.0, nur mit srcStem + m1), Default an */
  stemEnd?: boolean;
  noGhost?: boolean; xDefRounds?: number;
  /** Kompaktierung des fertigen Routings statt xDef-Runden (nur 'm1'). */
  compact?: boolean;
  /** Lücken-Schluss (seit v4.13.0, nur m1 + compact), Default an */
  gapClose?: boolean;
  /** Bänder schließen (seit v4.17.0), Default true */
  bandClose?: boolean;
  /** Spur-Sperrzonen in px (seit v4.17.0, je Lauf seit v4.18.0, nur m1), Default 6.5, 0 = aus */
  frameClear?: number;
  /** y-Kompaktierung (seit v2.13.0, nur 'm1'): Ebenenabstände auf den
      tatsächlichen Spurbedarf je Kanal (mindestens GAPY und Beschriftungs-
      Reserven), gesetzt im Routing nach der Spurzuweisung — kein zusätzlicher
      Routing-Lauf (seit v2.13.1). Default false. */
  yCompact?: boolean;
  /** Reparatur-Nachpass (nur 'm1'): true = alle R5-Stellen · 'list' = nur
      erkennen (RT.rep.sites) · number[] = nur diese Stellen (Indizes in
      RT.rep.sites). */
  repair?: boolean | 'list' | number[];
  trace?: unknown[];
  /* Etappe 6 — Regelprüfung */
  mark?: 'arc' | 'gap' | 'dot' | 'off';
  /* Diagnose */
  verbose?: boolean;
  log?: (msg: string) => void;
}

export interface Box { x: number; y: number; w: number; h: number }
export interface Pt { x: number; y: number }

export interface Band {
  name: string; color: string | null;
  depth: number;                   /* 0 = Periode, 1 = Phase, ≥ 2 = Subphase (seit v2.6.0) */
  pi: number; fi: number;          /* fi = -1 bei Perioden, sonst Index in m.periods[pi].phases */
  link?: number[];                 /* verknüpfte Phase (seit v2.11.0; seit v3.0.0 an jedem Band der Klasse): Phasen-Indizes der Klasse */
  y1: number; y2: number;          /* Band über volle Zeichenbreite legen */
  k1: number; k2: number;          /* Ebenen-Spanne */
}

/** Gruppen-Rahmen; seit v3.1.1 nach dem Routing auf den Inhalt verkleinert
    (Mitglieder, Untergruppen-Rahmen, gezeichnete Linien; Polster PADG+2, ≥ minW). */
export interface GroupRect {
  gi: number; name: string; color: string | null; depth: number;
  k1: number; k2: number;
  x1: number; y1: number; x2: number; y2: number;
  /** Zeitlosgruppe (v4.6.0): weiß gefüllt über dem Band, unter den gewöhnlichen Rahmen zeichnen. Fehlt sonst. */
  zeitlos?: boolean;
}

/** Gruppenphasen-Band (seit v2.5.0): liegt im Rahmen der Gruppe `gi`. */
export interface GroupPhaseBand {
  gp: number;                      /* Index in GP.phases / m.gphases */
  id: string;                      /* Gruppenphasen-id */
  gi: number;                      /* Gruppe (wie GroupRect.gi) */
  ord: number;                     /* Platz in der Phasenfolge der Gruppe, 0 = jüngste */
  name: string; color: string | null;
  k1: number; k2: number;          /* Ebenen-Spanne */
  x1: number; y1: number; x2: number; y2: number;
}

/** Ergebnis der Gruppenphasen-Stufe (seit v2.5.0). */
export interface GroupPhases {
  phases: {
    id: string; name: string; color: string | null;
    g: number; ord: number;
    mem: number[];                 /* wirksame Mitglieder (Knoten-Indizes), inkl. impliziter */
    impl: number[];                /* implizite Mitglieder (auch Zeitgleich-Partner eines Mitglieds) */
  }[];
  /** Zeitgleich gesetzte Gruppenphasen — NICHT gezeichnet, ohne Wirkung auf
      das Layout (drawn ist immer false); ids. */
  contemporary: {
    drawn: false;
    pairs: { a: string; b: string }[];
    classes: string[][];
    rejected: { a: string; b: string; reason: string }[];
  };
  problems: string[];
  nImplicit: number;
  nv: number; xE: [number, number][]; rE: [number, number][]; virt: string[];   /* intern */
}

export interface EdgePath {
  na: number; nb: number;          /* Knoten-Indizes (m.nodes) */
  pts: Pt[];                       /* Polygonzug bzw. abgetastete Kurve */
  d?: string;                      /* nur route 'spline': SVG-Pfad */
}

export interface CrossPt {
  x: number; y: number;
  e1: number; e2: number;          /* Pfad-Indizes in G.paths; e2 springt */
  seg1: unknown; seg2: unknown;
}

/** Bogen über 1–3 verschmolzenen Kreuzungen (nur opts.simplify). */
export interface GArc {
  e2: number;                      /* überbrückter Pfad */
  poly: true;
  cps: CrossPt[];
  sa: number; sb: number; len: number;  /* Lauflängen-Intervall / Pfadlänge */
  ax: number; ay: number; bx: number; by: number;  /* Sehnen-Endpunkte */
  xa: number; xb: number; y: number;
}

export interface Geometry {
  box: (Box | null)[];             /* je Original-Knoten, x/y = Mittelpunkt */
  connectors: { x1: number; x2: number; y: number;
                zg?: true; cls?: number; xs?: number[]; members?: number[] }[];
                                   /* Zeitgleich: Stege ('contract') bzw. ein
                                      Klassen-Verbinder je Klasse ('cell', zg:true) */
  bands: Band[];
  rects: GroupRect[];
  gpBands: GroupPhaseBand[];       /* Gruppenphasen-Bänder (leer ohne Gruppenphasen) */
  paths: EdgePath[];
  crossPts: CrossPt[];
  arcs: GArc[] | null;
  minX: number; maxX: number; W: number;
  layerY: number[];
}

/** JavaScript-`Set` im JSON der Rust-Engine: `{ "$set": [...] }` (so dumpt die
    Library Sets, damit Ergebnisse als `prev` wieder einlesbar sind). In der
    JS-Version war es ein echtes `Set`. Lesen über `setValues()` (layoutCore). */
export type EngineSet<T> = Set<T> | { $set: T[] };

/** Gemergtes Routing (nur route 'm1' und 'line'); Details README. */
export interface Routing {
  segs: { x1: number; y1: number; x2: number; y2: number;
          own: EngineSet<number>; [k: string]: unknown }[];
  dots: Pt[];
  crossPts: ({ x: number; y: number } & Record<string, unknown>)[];
  arcs: Record<string, unknown>[] | null;
  m2: unknown[];
  raw: EdgePath[];
  paths?: EdgePath[];              /* nur 'line' */
  nEdges: number;
  edgeEnds: [number, number][];
  chTracks: Int32Array;            /* Spurzahl je Kanal (seit v2.13.0) */
  relaid: { Xc: unknown; G: Geometry } | null;   /* nur yCompact (seit v2.13.1) */
  chExtra: number[];
  xDef: Record<string, unknown>[];
  Xadj: Float64Array;
  rep?: { found: number; moved: number; left: number;
          sites: { kind: 'foot' | 'overlap'; x: number; y: number;
                   fixed: boolean }[];
          /* seit 3.8.0: Zähler je Teil (Bilanz repaired/remaining in 4.0.0 entfernt) */
          m2Found?: number; m2Moved?: number; m2Left?: number;
          r15Found?: number; r15Moved?: number; r15Left?: number; };
                                                         /* nur opts.repair */
  repair?: (sel?: boolean | 'list' | number[]) => Routing;
                                   /* intern: Nachpass-Closure (nur opts.repair, 'm1') */
  comp?: { els: number; cons: number; extra: number; moved: number;
           maxShift: number; dropped: number };        /* nur opts.compact */
  poly?: true;                     /* nur 'line' */
}

export interface Violation {
  rule: number;                    /* 1–15 */
  msg: string;
  ref?: { ns?: number[]; ps?: Pt[];
          ss?: { x1: number; y1: number; x2: number; y2: number }[];
          rs?: { x1: number; y1: number; x2: number; y2: number }[] };
}

export interface Stats {
  V: number; E: number; L: number;
  cross: number; crossFine: number; crossLocal: number; fineMoves: number;
  layMeta: string | null;
  zeitK: number; hullConf: number; nImplicit: number;
  /** Zerlegung: nSat, nBrg, nFree; nHull seit v2.4.1 immer 0 (keine Gruppen-Kaskade) */
  dec: Record<string, number>;
  dummies: number; borders: number;
  bands: number; rects: number; zg: number;
  /** Gruppenphasen: Bänder, implizite Mitglieder, angenommene Zeitgleich-Paare (nicht gezeichnet) */
  gpBands: number; gpImplicit: number; gpZg: number;
  crossPts: number; merges?: number; m2?: number;
  viol: number; warnings?: number; ms: number;
  /** nur mit chainPass */
  chain?: { chains: number; moved: number; rounds: number; bundleBefore: number; bundleAfter: number };
  /** nur mit dummyRoute (seit v4.11.0) */
  dummy?: { edges: number; moved: number; rounds: number; costBefore: number; costAfter: number };
  /** Knicke der fertigen Zeichnung (seit v4.12.0) */
  bends?: number;
  /** nur wenn stemEnd Kanten gebündelt hat (seit v4.12.0) */
  stemEnd?: { kept: boolean; violOn: number; violOff: number; crossPtsOn: number; crossPtsOff: number; bendsOn: number; bendsOff: number };
  /** Lücken-Schluss (seit v4.13.0) */
  gapClose?: { kept: boolean; wBefore: number; wAfter: number };
}

/** Phase einer Periode (seit v2.6.0 mit parent/depth: Subphasen). */
export interface ModelPhase {
  id: string; name: string; color: string | null;
  parent: number;                  /* Index der Mutter-Phase in phases, -1 = direkt unter der Periode */
  depth: number;                   /* 1 = Phase, 2 = Subphase, … */
  members: number[];               /* Knoten-Indizes, wie eingegeben */
  link: number;                    /* verknüpfte Klasse: Index in linkClasses, -1 = keine (seit v2.11.0) */
  rep: number;                     /* erste Phase der Klasse (Vertreter), sonst eigener Index */
}
/** Periode; phases = flache Liste ALLER Phasen in Vorordnung (jung → alt, Mutter vor Subphasen). */
export interface ModelPeriod {
  id: string; name: string; color: string | null;
  members: number[];
  phases: ModelPhase[];
  linkClasses: number[][];         /* verknüpfte Phasen-Klassen (Phasen-Indizes in Vorordnung, seit v2.11.0) */
}

export interface Model {
  nodes: { id: string; name: string }[];
  N: number;
  E: [number, number][];
  periods: ModelPeriod[]; groups: unknown[];
  unit: ({ p: number; f: number } | null)[];   /* f = Index in periods[p].phases, -1 = direkt in der Periode */
  grpOf: number[];
  contemporary: [number, number][];
  /** Gruppenphasen: g = Gruppen-Index, members = Knoten-Indizes */
  gphases: { id: string; name: string; color: string | null; g: number; members: number[] }[];
  gpOf: number[];                  /* Gruppenphase je Knoten wie eingegeben (inkl. später verworfener), -1 = keine; wirksam: GP.phases[].mem */
  gpContemporary: [number, number][];
  notes: string[];
}

/** Vollständiges Pipeline-Ergebnis. Bei Zyklus stattdessen `fatal` gesetzt
    und nur m, C, problems vorhanden. */
export interface PipelineResult {
  fatal?: string;
  m: Model;
  C: Record<string, unknown>;      /* kontrahierter Graph (Zeitgleich); zg 'cell': Einzelknoten + C.ctr */
  GP?: GroupPhases;                /* Gruppenphasen (seit v2.5.0) */
  H?: Record<string, unknown>;     /* Hüllen-Regel */
  Ras?: Record<string, unknown>;   /* y-Raster */
  D?: Record<string, unknown>;     /* Zerlegung */
  Lns?: Record<string, unknown>;   /* Lanes */
  Ent?: Record<string, unknown>;   /* Entities (Dummies, Ränder) */
  Ord?: Record<string, unknown>;   /* Ordnung */
  Fin?: Record<string, unknown>;   /* Feinordnung (mit chainPass: nach dem Nachlauf) */
  Fin3?: Record<string, unknown>;  /* Etappe-3-Stand (vor chainPass) */
  Xc?: { X: Float64Array; gX: Float64Array; gW: Float64Array; layerY: number[] };
  Xc4?: PipelineResult['Xc'];      /* Etappe-4-Stand (vor xDef-Runden/compact) */
  G?: Geometry;
  RT?: Routing | null;
  viol?: Violation[];
  warnings?: Violation[];         /* seit 3.15.0: Warn-Regeln (R12), Form wie viol */
  problems: unknown[];
  stats?: Stats;
}

/** Render-Konstanten (px) der Engine — kommen seit Library 3.2.0 mit jedem
    Ergebnis (`constants`).
    Bedeutung: README der Library, Abschnitt „Konstanten". */
export interface EngineConstants {
  NW: number; NH: number; GAPY: number; PAD: number; GX: number; DW: number;
  PADG: number; LPAD: number; BXTRA: number; GPIN: number; ZGAP: number; MR: number;
  RT_STUB: number; RT_TS: number; RT_GAPX: number; RT_HMAX: number;
}

/** Ergebnis, wie es das Engine-Modul liefert: Pipeline-Ergebnis + `constants`. */
export type EngineResult = PipelineResult & { constants?: EngineConstants };

/** Befund der Projektprüfung `validate_project` (Library ≥ 3.4.0). */
export interface EngineProblem {
  code: string;
  /** fatal = Lauf würde mit Fatal/Error enden · dropped = Engine verwirft das Element · note = Hinweis */
  severity: 'fatal' | 'dropped' | 'note';
  message: string;
  ids: string[];
}
