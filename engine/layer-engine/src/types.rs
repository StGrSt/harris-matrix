//! Typ-Inventar aller Stufen-Rückgaben der JS-Pipeline (src/*.js v3.1.1).
//!
//! Regeln dieser Datei:
//! · Feldnamen EXAKT wie im JS (`#[allow(non_snake_case)]`); Rust-Schlüsselwörter per
//!   `r#…` + `#[serde(rename)]` (`type`, `ref`, `box`, `impl`).
//! · Typen: alles, was Koordinate/Breite/Gewicht/Mittelwert ist → `f64`;
//!   nur garantiert ganzzahlige Werte (Indizes, Zähler, Ränge, Ebenen) → `usize`/`i64`/`i32`;
//!   Int32Array → `Vec<i32>`, Uint8Array → `Vec<u8>`, Float64Array → `Vec<f64>`.
//! · JS `undefined` (Feld fehlt im Dump) → `Option<T>` mit
//!   `#[serde(default, skip_serializing_if = "Option::is_none")]` (Kurz: „undef-Option").
//!   JS `null` → `Option<T>` OHNE skip (serialisiert `null`; Kurz: „null-Option").
//!   Kann ein Feld beides sein (z. B. `RT.relaid`): `Option<Option<T>>` mit `jscoll::de_some`.
//! · `Map`/`Set` → `JsMap`/`JsSet` (Einfügefolge, kanonisches Format).
//! · Funktions-Felder (`RT.repair`, `RT.compact`, `laneMLA().posOfTop`, Params `log`/`trace`/
//!   `relayout`) sind im Dump nicht enthalten → hier `#[serde(skip)]`-Platzhalter oder weggelassen,
//!   je Feld dokumentiert.
//! · Objekt-Referenzen zwischen Stufen-Feldern (z. B. `RT.crossPts[].hSeg` → ein Element von
//!   `RT.segs`) stehen im Dump als Kopie (canon.js serialisiert Mehrfachreferenzen mehrfach).
//!   Hier sind sie darum **by value** typisiert (`Seg`); die Port-Logik muss die Identität intern
//!   über Indizes halten. Nur stufenintern lebende Objekte (Netze,
//!   Listen der Ordnung, Elemente der Kompaktierung …) sind NICHT enthalten.
//! · Je Feld ein Kommentar: JS-Typ · Erzeuger (Datei:Zeile) · Verbraucher (Dateien).
//!
//! Erzeuger-Zeilen beziehen sich auf src/*.js, Stand v3.1.1.

#![allow(non_snake_case)]

use crate::jscoll::{self, JsSet};
#[allow(unused_imports)]
use crate::jscoll::JsMap;
use serde::{Deserialize, Serialize};

/* ═══ Primitive Hilfstypen ═══════════════════════════════════════════════ */

/// JS-Primitiv, das unverändert aus der Eingabe durchgereicht wird (ids aus dem .hma.json:
/// in allen Datensätzen Strings, die Eingabe verlangt `string`; Zahlen bleiben trotzdem darstellbar).
/// Hash/Eq nach JS SameValueZero (1 ≠ '1'); f64-Hash über die Bits (NaN kommt nicht vor).
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(untagged)]
pub enum JsPrim {
    Str(String),
    Num(f64),
    Bool(bool),
    Null,
}
impl PartialEq for JsPrim {
    fn eq(&self, o: &Self) -> bool {
        match (self, o) {
            (JsPrim::Str(a), JsPrim::Str(b)) => a == b,
            (JsPrim::Num(a), JsPrim::Num(b)) => a == b || (a.is_nan() && b.is_nan()),
            (JsPrim::Bool(a), JsPrim::Bool(b)) => a == b,
            (JsPrim::Null, JsPrim::Null) => true,
            _ => false,
        }
    }
}
impl Eq for JsPrim {}
impl std::hash::Hash for JsPrim {
    fn hash<H: std::hash::Hasher>(&self, h: &mut H) {
        match self {
            JsPrim::Str(s) => { 0u8.hash(h); s.hash(h); }
            JsPrim::Num(x) => { 1u8.hash(h); (if *x == 0.0 { 0.0f64 } else { *x }).to_bits().hash(h); }
            JsPrim::Bool(b) => { 2u8.hash(h); b.hash(h); }
            JsPrim::Null => 3u8.hash(h),
        }
    }
}

/// Einheit = Periode/Phase: `{p, f}` — `p` Index in `m.periods`, `f` Index in `periods[p].phases`,
/// −1 = die Periode selbst. Erzeuger model.js:40-41 (unitOfId), :125/:129 (unit), hull.js:67/:70/:78/:88
/// (eff), raster.js:208-213/:310/:388 (adopt). Verbraucher: überall (hull, raster, rules, pipeline).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Unit {
    /// number (Index) · Perioden-Index
    pub p: usize,
    /// number · Phasen-Index oder −1
    pub f: i64,
}

/// Punkt `{x, y}` (geometry.js paths/crossPts, routingOrtho dots, rules.js ref.ps).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Pt {
    pub x: f64,
    pub y: f64,
}

/// Rechteck-Referenz `{x1, y1, x2, y2}` (rules.js sref/rs, routing-Segment-Kurzform).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Rect4 {
    pub x1: f64,
    pub y1: f64,
    pub x2: f64,
    pub y2: f64,
}

/* ═══ m — buildModel (model.js:2-182) ═══════════════════════════════════ */

/// `m.nodes[i]` — model.js:3
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ModelNode {
    /// project.sus[].id (unverändert) · model.js:3 · Verbraucher: nur Ausgabe/App
    pub id: JsPrim,
    /// `String(s.name)` · model.js:3 · Verbraucher: validate.js, hull.js, raster.js, rules.js, layering.js:152
    /// (`match(/\d+/)` → erste Ziffernfolge), ordering.js:256, routingOrtho.js:1682 (Meldungen)
    pub name: String,
}

/// `m.periods[pi].phases[fi]` — model.js:30 (+ link/rep :53, :80). Flache Liste ALLER Phasen in
/// Vorordnung (jung → alt, Mutter vor Subphasen).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ModelPhase {
    /// project.periods[].id · model.js:30
    pub id: JsPrim,
    /// string (roh aus project) · model.js:30 · Verbraucher: hull.js:36, raster.js:196/:324,
    /// geometry.js:52, rules.js:247, pipeline.js:72 (Meldungen)
    pub name: String,
    /// `f.color||null` → string|null · model.js:30 · Verbraucher geometry.js:52 (`f.color||p.color`)
    pub color: Option<String>,
    /// number · Index der Mutter-Phase in `phases`, −1 = direkt unter der Periode · model.js:30 ·
    /// Verbraucher model.js:187 (phaseAnc), raster.js:128/:132/:325, hull.js:75/:78, geometry.js:115/:138
    pub parent: i64,
    /// number ≥ 1 (1 Phase, 2 Subphase, …) · model.js:30 · Verbraucher hull.js:35/:63, raster.js:210, geometry.js:52
    pub depth: usize,
    /// number[] Knoten-Indizes · model.js:31 · Verbraucher model.js:127, rules.js:243-247
    pub members: Vec<usize>,
    /// number · Index der Verknüpfungsklasse in `linkClasses`, −1 keine · model.js:53/:80;
    /// **nachträglich mutiert** durch pipeline.js:61/:63 (hull0, temporär) und :73 (rejectLinks → −1)
    pub link: i64,
    /// number · erste Phase der Klasse (Vertreter), sonst eigener Index · model.js:53/:80; mutiert wie `link`
    pub rep: usize,
}

/// `m.periods[pi]` — model.js:35
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ModelPeriod {
    /// project.periods[].id · model.js:35
    pub id: JsPrim,
    /// string (roh) · model.js:35 · Verbraucher hull.js:26, raster.js:196/:326-328, geometry.js:44, rules.js:244, pipeline.js
    pub name: String,
    /// `p.color||null` · model.js:35 · Verbraucher geometry.js:44/:52
    pub color: Option<String>,
    /// number[] direkt zugeordnete Knoten · model.js:36 · Verbraucher model.js:123, rules.js:243
    pub members: Vec<usize>,
    /// ModelPhase[] · model.js:35
    pub phases: Vec<ModelPhase>,
    /// number[][] Phasen-Indizes je Verknüpfungsklasse (aufsteigend) · model.js:36/:79;
    /// **nachträglich mutiert**: pipeline.js:61 (hull0 setzt `[]`, stellt :63 wieder her) und :73
    /// (`per.linkClasses[r.ci]=[]` — leere Klasse bleibt als Eintrag stehen!) · Verbraucher hull.js:32/:85,
    /// raster.js:162/:300, geometry.js:53/:130, pipeline.js:59/:70, model.js:197
    pub linkClasses: Vec<Vec<usize>>,
}

/// `m.groups[gi]` — model.js:108 (+ gphases :158)
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ModelGroup {
    /// project.groups[].id · model.js:108
    pub id: JsPrim,
    /// string (roh) · model.js:108 · Verbraucher decompose.js (eg.name über buildLanes), model.js:140/:165, hull.js:307
    pub name: String,
    /// `raw.color||null` · model.js:108 · Verbraucher decompose.js:112 (eg.color)
    pub color: Option<String>,
    /// number · Index der Muttergruppe, −1 top · model.js:108 · Verbraucher model.js:137/:155, hull.js:158/:276,
    /// decompose.js:24/:89/:117, geometry.js:496, routing*, rules.js
    pub parent: i64,
    /// number[] Knoten-Indizes · model.js:109 · Verbraucher model.js:133, decompose.js:112
    pub members: Vec<usize>,
    /// number[] Kind-Gruppen (Indizes in groups) · model.js:110/:112 · Verbraucher decompose.js:113, geometry.js:505
    pub children: Vec<usize>,
    /// number (px) `(+raw.minW>0) ? +raw.minW : 0` · model.js:111 · Verbraucher decompose.js:113 (eg.minW)
    pub minW: f64,
    /// number[] Gruppenphasen-Indizes (in `m.gphases`) in Listenreihenfolge jung → alt · model.js:158/:169 ·
    /// Verbraucher hull.js:165/:223/:278/:347/:364, validate.js (über gphases[].g)
    pub gphases: Vec<usize>,
    /// Zeitlosgruppe (seit v4.6.0): undatierte Knoten, die aus dem Lückenband in ein datiertes Band rücken (Raster) und
    /// als Rahmen mit weißem Hintergrund gezeichnet werden (`G.rects[].zeitlos`). None = gewöhnliche Gruppe.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zeitlos: Option<Zeitlos>,
}

/// Kennzeichen einer Zeitlosgruppe (`ModelGroup.zeitlos`, seit v4.6.0).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Zeitlos {
    /// Perioden-Index aus `periodId` der Eingabe; None = Wahl der Engine (Mehrheit der Kanten zu datierten Nachbarn,
    /// bei Gleichstand die jüngere Periode; scheitert eine Wahl an der Stratigrafie, die nächste)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub period: Option<usize>,
    /// true: von der Engine gebildet (Option `zeitlosAuto`)
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub auto: bool,
}

/// `m.gphases[q]` — model.js:170
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ModelGPhase {
    /// project.groupPhases[].id · model.js:170 · Verbraucher hull.js:245/:257/:363
    pub id: JsPrim,
    /// string · model.js:170 · Verbraucher hull.js (Meldungen, GP.phases)
    pub name: String,
    /// `raw.color||null` · model.js:170 · Verbraucher hull.js:363
    pub color: Option<String>,
    /// number Gruppen-Index · model.js:170 · Verbraucher validate.js:245, hull.js:223/:285/:360
    pub g: usize,
    /// number[] Knoten (nur gültige, in der Gruppe liegende) · model.js:167/:170 · Verbraucher hull.js:196
    pub members: Vec<usize>,
}

/// `m.bounds[v]` — model.js:96 (`{yt, ye, ot, oe}`, je Einheit oder null)
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Bounds {
    /// Unit|null jünger als · model.js:96 · Verbraucher raster.js:236
    pub yt: Option<Unit>,
    /// Unit|null jünger/gleich
    pub ye: Option<Unit>,
    /// Unit|null älter als
    pub ot: Option<Unit>,
    /// Unit|null älter/gleich
    pub oe: Option<Unit>,
}

/// Rückgabe von `buildModel(project)` — model.js:180-181.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Model {
    /// ModelNode[] · model.js:3
    pub nodes: Vec<ModelNode>,
    /// number = nodes.length · model.js:4 · Verbraucher validate.js:224, geometry.js:5, rules.js, routingCompact.js
    pub N: usize,
    /// [a,b][] Kanten (Knoten-Indizes, dedupliziert, ohne Selbstkanten) · model.js:10 ·
    /// Verbraucher validate.js:224, entities.js:34, geometry.js:149, routingOrtho.js:64/:290/:368, routingPoly.js:45, rules.js:484
    pub E: Vec<[usize; 2]>,
    /// ModelPeriod[] (nur Top-Perioden) · model.js:23
    pub periods: Vec<ModelPeriod>,
    /// ModelGroup[] flache Liste · model.js:104
    pub groups: Vec<ModelGroup>,
    /// (Unit|null)[] Einheit je Knoten · model.js:121-131 · Verbraucher validate.js:234, hull.js:20/:183, raster.js (über H)
    pub unit: Vec<Option<Unit>>,
    /// number[] innerste Gruppe je Knoten, −1 keine · model.js:132-142 · Verbraucher validate.js:241, hull.js:158,
    /// decompose.js:16/:92/:125, geometry.js:496
    pub grpOf: Vec<i64>,
    /// [a,b][] Zeitgleich-Paare (Knoten-Indizes) · model.js:144 · Verbraucher validate.js:235
    pub contemporary: Vec<[usize; 2]>,
    /// string[] Hinweise · model.js:12ff · **nachträglich mutiert** durch pipeline.js:72 (Verknüpfung verworfen) ·
    /// Verbraucher: Ergebnis (nicht in `problems`!)
    pub notes: Vec<String>,
    /// ModelGPhase[] · model.js:157/:170
    pub gphases: Vec<ModelGPhase>,
    /// number[] Gruppenphase je Knoten wie eingegeben, −1 keine · model.js:157/:167 · Verbraucher validate.js:244, hull.js:361
    pub gpOf: Vec<i64>,
    /// [a,b][] Gruppenphasen-Indizes · model.js:173-178 · Verbraucher hull.js:244
    pub gpContemporary: Vec<[usize; 2]>,
    /// (Bounds|null)[] je Knoten · model.js:91-98 · Verbraucher raster.js:227/:230
    pub bounds: Vec<Option<Bounds>>,
    /// number[] Zusammenhangskomponente je Knoten (seit v4.5.0): Kanten und Gruppenzugehörigkeit (Gruppe samt
    /// Untergruppen = eine Komponente) verbinden; Zeitgleich-Paare nicht. Nummerierung nach kleinstem Knotenindex.
    /// **Leer bei genau einer Komponente** (Ausgabe dann wie zuvor) · Verbraucher validate.rs (Block-Klassen),
    /// decompose.rs (Komponenten-Container)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub compOf: Vec<usize>,
}

/* ═══ C — validateAndContract (validate.js:221-285) ══════════════════════ */

/// Graph über eine Vertex-Zerlegung — `build()` validate.js:259-274. Erscheint als `C.ctr`
/// (kontrahierte Sicht, nur zg 'cell'/'cellEach') und als Kern von `C` (flatten).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Ctr {
    /// number[][] Original-Knoten je Vertex · validate.js:275 (Klassen in Map-Reihenfolge = Reihenfolge des
    /// ersten Auftretens der Wurzel über v=0..N−1) bzw. :282 (Einzelknoten `[[0],[1],…]`) · Verbraucher: alle Stufen
    pub verts: Vec<Vec<usize>>,
    /// number[] Vertex je Original-Knoten · validate.js:276/:283 · Verbraucher hull.js:197, entities.js:6/:34, geometry.js:150,
    /// routing*, rules.js:484, raster.js:55-60 (ctr.vOf), decompose.js:92
    pub vOf: Vec<usize>,
    /// number = verts.length · validate.js:260
    pub V: usize,
    /// [x,y][] Vertex-Kanten (dedupliziert, Einfügefolge der ersten Sichtkante) · validate.js:266 ·
    /// Verbraucher hull.js:18, layering.js, raster.js:85, entities.js:28, ordering.js:137, geometry.js:147, routing*
    pub vE: Vec<[usize; 2]>,
    /// number[] topologische Ordnung (Kahn, FIFO) · validate.js:269-272 · Verbraucher hull.js:293, layering.js, raster.js:96
    pub topo: Vec<usize>,
    /// boolean `topo.length===V` · validate.js:273 · Verbraucher pipeline.js:42
    pub acyclic: bool,
}

/// Rückgabe von `validateAndContract(m, o)` — validate.js:280-284.
/// zg 'contract': `Object.assign(ctr, common)`; zg 'cell'/'cellEach': `Object.assign(single, common, {ctr})`.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct C {
    /// Graph-Kern (verts/vOf/V/vE/topo/acyclic) — bei 'contract' die Klassen-Sicht, bei 'cell' Einzelknoten.
    /// `C.ctr||C` (pipeline.js:45/:47/:49) → `C.ctr.as_ref().unwrap_or(&C.graph)`.
    #[serde(flatten)]
    pub graph: Ctr,
    /// string[] Meldungen (Paar verworfen, Kante in Klasse, Zyklus) · validate.js:223/:237-247/:264/:279 ·
    /// Verbraucher pipeline.js:41/:42/:219
    pub problems: Vec<String>,
    /// string[] (bleibt leer) · validate.js:223
    pub notes: Vec<String>,
    /// 'cell' | 'contract' (cellEach, auto → 'cell'; bei 'auto' s. `zgBlock`) · validate.js:280 · Verbraucher raster.js:25, ordering.js:280,
    /// refine.js:66, geometry.js:19, rules.js:372
    pub zgMode: String,
    /// number[][] Zeitgleich-Klassen mit ≥ 2 Mitgliedern (Original-Indizes, Map-Reihenfolge) · validate.js:253 ·
    /// Verbraucher geometry.js:19, rules.js:373/:382, pipeline.js:232
    pub zgClasses: Vec<Vec<usize>>,
    /// number[] Klassenindex je Original-Knoten, −1 keine · validate.js:254-255 · Verbraucher validate.js:263,
    /// raster.js:45/:47, ordering.js:280, refine.js:66
    pub zgOf: Vec<i64>,
    /// Ctr|undefined — kontrahierte Sicht, nur zg 'cell'/'cellEach' · validate.js:284 · Verbraucher pipeline.js:45-50,
    /// raster.js:25-60, hull.js:110, decompose.js:87
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ctr: Option<Ctr>,
    /// bool je Klasse (Index wie `zgClasses`), nur zg 'auto' (seit v4.2.0): true = Block-Klasse — alle Mitglieder im
    /// selben Container; sie bleibt in der gewöhnlichen Ebene und läuft in der Ordnung als unsichtbarer Block
    /// (`EgGroup.zgBlock`); false = gemischte Klasse mit eigener exklusiver Zeile. Bei 'cell'/'cellEach' leer/false.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub zgBlock: Vec<bool>,
}

/* ═══ GP — groupPhaseRule (hull.js:146-367) ═════════════════════════════ */

/// `GP.phases[q]` — hull.js:363
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GpPhase {
    /// id der Gruppenphase · hull.js:363 · Verbraucher raster.js:74 (gpRows.id)
    pub id: JsPrim,
    /// string · hull.js:363
    pub name: String,
    /// string|null (`f.color`, bereits `||null` aus model.js) · hull.js:363 · Verbraucher raster.js:74
    pub color: Option<String>,
    /// number Gruppen-Index · hull.js:363 · Verbraucher decompose.js:111 (gph), raster.js:74
    pub g: usize,
    /// number Platz in `groups[g].gphases` (indexOf, nie −1) · hull.js:364 · Verbraucher raster.js:74
    pub ord: usize,
    /// number[] wirksame Mitglieder (Original-Knoten in der Gruppe, inkl. impliziter) · hull.js:359-363 ·
    /// Verbraucher decompose.js:111, raster.js:73-74
    pub mem: Vec<usize>,
    /// number[] implizite Mitglieder (`m.gpOf[n]!==q`) · hull.js:361 · Verbraucher: Ergebnis
    #[serde(rename = "impl")]
    pub r#impl: Vec<usize>,
}

/// `GP.contemporary.pairs[]`/`rejected[]` Basis `{a, b}` (Gruppenphasen-ids) — hull.js:245
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GpPair {
    pub a: JsPrim,
    pub b: JsPrim,
}

/// `GP.contemporary.rejected[]` — hull.js:246 (`Object.assign({reason}, pair)`)
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GpRejected {
    /// string Grund · hull.js:246
    pub reason: String,
    pub a: JsPrim,
    pub b: JsPrim,
}

/// `GP.contemporary` — hull.js:150 (drawn immer false; NICHT gezeichnet)
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GpContemporary {
    /// boolean, immer false · hull.js:150
    pub drawn: bool,
    /// {a,b}[] angenommene Paare · hull.js:254 · Verbraucher pipeline.js:231 (stats.gpZg)
    pub pairs: Vec<GpPair>,
    /// id[][] Klassen mit ≥ 2 Phasen (Map-Reihenfolge nach q) · hull.js:258
    pub classes: Vec<Vec<JsPrim>>,
    /// GpRejected[] · hull.js:246
    pub rejected: Vec<GpRejected>,
}

/// Rückgabe von `groupPhaseRule(m, C)` — hull.js:149-150 (res), gefüllt bis :366.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GP {
    /// number = 2·nP virtuelle Vertices · hull.js:149/:357 · Verbraucher hull.js:16 (hullRule VA), pipeline.js:46
    pub nv: usize,
    /// [a,b][] Zwangskanten (Vertex-Indizes, virtuelle ≥ V) für Erreichbarkeit · hull.js:155-156 ·
    /// Verbraucher hull.js:19 (hullRule)
    pub xE: Vec<[usize; 2]>,
    /// [a,b][] Raster-Kanten (echte Vertices) · hull.js:273-274/:346-355 · Verbraucher raster.js:86-87
    pub rE: Vec<[usize; 2]>,
    /// string[] Namen der virtuellen Vertices (Kopf/Fuß) · hull.js:161
    pub virt: Vec<String>,
    /// GpPhase[] · hull.js:363
    pub phases: Vec<GpPhase>,
    /// string[] Meldungen · hull.js:201/:210/:247/:260/:307/:334 · Verbraucher pipeline.js:219
    pub problems: Vec<String>,
    /// number implizite Mitglieder gesamt · hull.js:362 · Verbraucher pipeline.js:46/:230
    pub nImplicit: usize,
    /// GpContemporary · hull.js:150
    pub contemporary: GpContemporary,
}

/* ═══ H — hullRule / hullExpand (hull.js:10-116) ═════════════════════════ */

/// `H.units[i]` — hull.js:26 (Periode) / :35 (Phase bzw. Verknüpfungsklasse), hull :41 (hull).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct HullUnit {
    /// number Perioden-Index · hull.js:26/:35
    pub p: usize,
    /// number Phasen-Index, −1 Periode · hull.js:26/:35
    pub f: i64,
    /// number[]|undefined Phasen der Verknüpfungsklasse (nur Phasen-Einheiten) · hull.js:35 ·
    /// Verbraucher hull.js:57/:75/:78 (`u.fs||[u.f]`)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fs: Option<Vec<usize>>,
    /// number 0 Periode, sonst Phasen-Tiefe · hull.js:26/:35 · Verbraucher hull.js:69
    pub depth: usize,
    /// string 'Periode …' / 'Phase A = B' · hull.js:26/:36 · Verbraucher hull.js:99 (Konflikt-Meldung)
    pub name: String,
    /// number[] Mitglieds-Vertices · hull.js:26/:35 · Verbraucher hull.js:40/:47
    pub mem: Vec<usize>,
    /// Uint8Array(V) Pfad-Hülle · hull.js:41-42 · Verbraucher hull.js:64
    pub hull: Vec<u8>,
}

/// Rückgabe von `hullRule(m, C, GP)` (hull.js:104) bzw. `hullExpand(H, ctr)` (hull.js:115).
/// Index-Basis: Vertex (hullRule) bzw. Original-Knoten (hullExpand; `units` bleibt Vertex-basiert).
/// **Nachträglich mutiert**: pipeline.js:80-84 ersetzt `H` durch eine flache Kopie mit kopierten
/// `eff`/`implicit` und setzt dort die Schranken-Adoptionen aus `Ras.adopt` ein (`nImplicit++`).
/// Die Einheits-Objekte in `H.eff[v]` sind nach :84 DIESELBEN Objekte wie `Ras.adopt[i][1]`.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct H {
    /// HullUnit[] · hull.js:22-38 · Verbraucher hull.js (intern), hullExpand :115 (durchgereicht)
    pub units: Vec<HullUnit>,
    /// (Unit|null)[] effektive Einheit · hull.js:60/:91, :114 · Verbraucher raster.js:31/:124/:289/:297/:313,
    /// rules.js:22, pipeline.js:83-84
    pub eff: Vec<Option<Unit>>,
    /// boolean[] implizit zugeordnet · hull.js:60/:92, :114 · Verbraucher raster.js:31/:321, pipeline.js:84
    pub implicit: Vec<bool>,
    /// (number[]|null)[] zulässige Klassen-Phasen (verknüpfte Klasse ohne eigene Phase) · hull.js:61/:89, :114 ·
    /// Verbraucher raster.js:32/:186
    pub flex: Vec<Option<Vec<usize>>>,
    /// string[] Hüllen-Konflikte · hull.js:97 · Verbraucher pipeline.js:52/:219/:225
    pub conflicts: Vec<String>,
    /// Set<number> Vertices/Knoten mit Konflikt · hull.js:62/:96, :112-114
    pub confSet: JsSet<usize>,
    /// number · hull.js:102-103; pipeline.js:84 (`H.nImplicit++`) · Verbraucher pipeline.js:226
    pub nImplicit: usize,
}

/* ═══ D — decompose / decomposeExpand (decompose.js:11-102) ═════════════ */

/// `D.comps[i]` — decompose.js:36 / :98
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DComp {
    /// number[] Vertices (decompose) bzw. Original-Knoten (decomposeExpand, flatMap) · decompose.js:31/:98
    pub mem: Vec<usize>,
    /// number[] berührte Top-Gruppen (Set-Einfügefolge) · decompose.js:36
    pub adjG: Vec<usize>,
}

/// `D.stats` — decompose.js:73 / :101 (auch `stats.dec` im Ergebnis)
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DecStats {
    /// number immer 0 (seit v2.4.1) · decompose.js:73
    pub nHull: usize,
    pub nSat: usize,
    pub nBrg: usize,
    pub nFree: usize,
}

/// Rückgabe von `decompose(m, C)` (decompose.js:73) bzw. `decomposeExpand(m, D, ctr)` (:100-101).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct D {
    /// ('member'|'sat'|'bridge'|'free')[] je Vertex bzw. Knoten · decompose.js:18/:21/:40-48/:68, :93-96 ·
    /// Verbraucher decompose.js:123/:127 (buildLanes), pipeline.js:52
    pub kind: Vec<String>,
    /// number[] Gruppe je Vertex/Knoten (−1) · decompose.js:19, :93/:95-96
    pub gEff: Vec<i64>,
    /// number[] Lane-Top-Gruppe für Satelliten, sonst −1 · decompose.js:38/:41/:47/:68, :93/:95-96 ·
    /// Verbraucher decompose.js:124/:127
    pub satOf: Vec<i64>,
    /// DComp[] · decompose.js:36, :98
    pub comps: Vec<DComp>,
    /// string[] (bleibt leer) · decompose.js:20
    pub notes: Vec<String>,
    /// DecStats · decompose.js:73/:101 · Verbraucher pipeline.js:52/:226
    pub stats: DecStats,
}

/* ═══ Lns — buildLanes (decompose.js:107-129) ═══════════════════════════ */

/// `Lns.eg[gi]` — echte Gruppe (decompose.js:112) oder Lane (:119). Lanes haben KEIN `minW`/`gph`
/// (undefined → `eg[gi].minW>0` false, `eg[gi].gph` falsy).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct EgGroup {
    /// string Gruppenname bzw. 'Lane …' · decompose.js:112/:119 · Verbraucher geometry.js:71, rules.js:199
    pub name: String,
    /// string|null · decompose.js:112/:119 · Verbraucher geometry.js:71
    pub color: Option<String>,
    /// number Mutter (Top-Gruppen bekommen ihre Lane als Mutter, :121), −1 Lane · decompose.js:112/:121 ·
    /// Verbraucher entities.js:6/:50/:78/:99, ordering.js:58/:89/:379/:387, xcoords.js:15/:113/:118, geometry.js:69/:466/:495, rules.js:195/:206
    pub parent: i64,
    /// number[] Kind-Container · decompose.js:113/:119 · Verbraucher xcoords.js:14, geometry.js:403/:413/:505
    pub children: Vec<usize>,
    /// number[] Mitglieder (Original-Knoten); Lanes: Satelliten (angehängt :123-124) · decompose.js:113/:120 ·
    /// Verbraucher entities.js:6
    pub members: Vec<usize>,
    /// boolean · decompose.js:113/:120 · Verbraucher entities.js:79, refine.js:247, xcoords.js:7, geometry.js:67/:404/:426
    pub lane: bool,
    /// number Index in m.groups, −1 Lane · decompose.js:113/:120
    pub src: i64,
    /// number|undefined Rahmen-Mindestbreite (nur echte Gruppen) · decompose.js:113 · Verbraucher geometry.js:467/:474/:515
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub minW: Option<f64>,
    /// boolean|undefined trägt Gruppenphasen-Band (nur echte Gruppen) · decompose.js:114 · Verbraucher geometry.js:405/:415
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gph: Option<bool>,
    /// true = Zeitgleich-Block (zg 'auto', seit v4.2.0): unsichtbarer Container einer Block-Klasse in ihrem
    /// Container (eine Ebene, Mitglieder = Klasse, kein Rahmen, keine Reserven, kein Rand) — hält die Mitglieder
    /// in der Ordnung zusammen. Zeichnung/Reserven behandeln ihn wie eine Lane (`hidden`).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub zgBlock: bool,
    /// true = Komponenten-Container (Option `comps`, seit v4.5.0): unsichtbarer Top-Container einer Zusammenhangs-
    /// komponente (`Model.compOf`) — Kinder: die Lanes ihrer Top-Gruppen, Mitglieder: ihre Knoten ohne Container.
    /// Hält die Komponente in der Ordnung zusammen; Zeichnung/Reserven wie eine Lane (`hidden`). Nur bei ≥ 2 Komponenten.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub comp: bool,
}
impl EgGroup {
    /// unsichtbarer Container (Lane oder Zeitgleich-Block): kein Rahmen, keine Schriftreserve, zählt nicht zur Schachtelung
    pub fn hidden(&self) -> bool { self.lane || self.zgBlock || self.comp }
}

/// Oberster Container unterhalb des Komponenten-Containers (die Lane bzw. der Top-Container, den die Zerlegung
/// kennt): Aufstieg über `parent`, solange die Mutter kein Komponenten-Container ist. −1 bei g < 0.
pub fn top_in_comp(eg: &[EgGroup], g: i64) -> i64 {
    let mut x = g;
    while x >= 0 { let p = eg[x as usize].parent; if p < 0 || eg[p as usize].comp { break; } x = p; }
    x
}

/// Rückgabe von `buildLanes(m, C, D, GP)` — decompose.js:128.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Lns {
    /// EgGroup[] erweiterter Gruppen-Baum (Gruppen, dann Lanes) · decompose.js:112-122 · Verbraucher: alle späteren Stufen
    pub eg: Vec<EgGroup>,
    /// number[] Lane je m.groups-Index (nur Top-Gruppen, sonst −1) · decompose.js:115/:121
    pub laneOf: Vec<i64>,
    /// number[] effektive innerste Gruppe je Original-Knoten (Satelliten → Lane) · decompose.js:125-127 ·
    /// Verbraucher entities.js:3/:13, rules.js:23/:195
    pub grpOfE: Vec<i64>,
}

/* ═══ Ras — globalRaster (raster.js:24-64, rasterCore :83-428) ═══════════ */

/// `Ras.cells[ci]` — raster.js:129/:137/:142/:145/:147/:148
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Cell {
    /// 'gap' | 'pgap' | 'period' | 'phase' · raster.js:129-148 · Verbraucher raster.js:178-180/:324-327
    #[serde(rename = "type")]
    pub r#type: String,
    /// number Perioden-Index, −1 gap · Verbraucher raster.js:198/:205, geometry.js:41/:49/:440/:445
    pub p: i64,
    /// number Phasen-Index, −1 · Verbraucher raster.js:164/:179, geometry.js:49/:445
    pub f: i64,
}

/// `Ras.zgRows[i]` — raster.js:45/:47 (nur zg 'cell'/'cellEach')
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ZgRow {
    /// number Ebene · raster.js:45/:47 · Verbraucher ordering.js:279, refine.js:65, rules.js:383
    pub k: usize,
    /// number[] Klassenindizes (C.zgOf) · Verbraucher ordering.js:279, refine.js:65, rules.js:382
    pub classes: Vec<usize>,
}

/// `Ras.gpRows[i]` — raster.js:74 (gpRowsOf)
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GpRow {
    /// number Gruppenphasen-Index · raster.js:74 · Verbraucher geometry.js:85, rules.js:343
    pub q: usize,
    /// number Gruppe · Verbraucher geometry.js:83/:85/:430-432
    pub g: usize,
    /// number Phasenfolge-Platz · Verbraucher geometry.js:85
    pub ord: usize,
    pub id: JsPrim,
    pub name: String,
    /// string|null · Verbraucher geometry.js:85 (`r.color||rc.color`)
    pub color: Option<String>,
    /// number erste Ebene · Verbraucher geometry.js:85-87/:431
    pub a: usize,
    /// number letzte Ebene
    pub b: usize,
    /// number[] Mitglieder (= GP.phases[q].mem) · Verbraucher rules.js:350
    pub mem: Vec<usize>,
}

/// `Ras.rejectLinks[i]` — raster.js:313
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RejectLink {
    /// number Perioden-Index · Verbraucher pipeline.js:70
    pub pi: usize,
    /// number Klassen-Index in linkClasses · Verbraucher pipeline.js:70/:73
    pub ci: usize,
    /// string Grund · Verbraucher pipeline.js:72
    pub why: String,
}

/// Rückgabe von `globalRaster(m, C, H, oIn, GP, H0)` — raster.js:26-28 (= rasterCore :426-427 +
/// gpRows) bzw. :61-63 (zg 'cell': entfaltet, Index-Basis Original-Knoten, Ebenen geteilt).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Ras {
    /// Cell[] Zellfolge (nach Entfall der Zellen zwischen verknüpften Blöcken) · raster.js:159-176 ·
    /// Verbraucher geometry.js:37/:440/:445, raster.js:51 (cell-Modus)
    pub cells: Vec<Cell>,
    /// number[] Zelle je Vertex/Knoten (`z`) · raster.js:356-381/:426, :61 · Verbraucher: Ergebnis (intern)
    pub cellOf: Vec<usize>,
    /// number[][] zulässige Zellen je Vertex/Knoten · raster.js:190-191/:213/:241/:290/:311, :61
    pub admis: Vec<Vec<usize>>,
    /// number[] Fenster-Untergrenze · raster.js:250-258/:320 · PORT-RISK: bei leerer `admis[v]` wäre der
    /// JS-Wert `undefined` (→ NaN-Kaskade); in src/ praktisch ausgeschlossen (gap-Zellen bleiben)
    pub low: Vec<i64>,
    /// number[] Fenster-Obergrenze · raster.js:260-265/:320 (s. low)
    pub high: Vec<i64>,
    /// string[] Zeitkonflikte/Datierungs-Meldungen · raster.js:192/:232-244/:288/:336-352 ·
    /// Verbraucher pipeline.js:219/:225
    pub problems: Vec<String>,
    /// string|null Layerungs-Meldung (ILP/giv) · raster.js:101/:107/:111 · Verbraucher pipeline.js:220/:224 ·
    /// PORT-RISK layering.js:146-147 `toLocaleString('de')` (Tausender-Punkt)
    pub layMeta: Option<String>,
    /// number[] globale Layerung ohne Bänder · raster.js:102-120, :61 (per) · Verbraucher: Ergebnis
    pub rank0: Vec<i64>,
    /// number[] Ebene je Vertex/Knoten · raster.js:422-423, :56-58 · Verbraucher raster.js:27/:73 (gpRowsOf), entities.js:3/:10/:48/:82-91,
    /// ordering.js:283, geometry.js:3/:10, routingOrtho.js:117/:297-306/:576/:648, routingPoly.js:72-74
    pub rank: Vec<usize>,
    /// number Ebenenzahl (≥ 1) · raster.js:421, :50 · Verbraucher: alle späteren Stufen
    pub L: usize,
    /// number[] Ebenen je Zelle · raster.js:416-417, :51-52 · Verbraucher geometry.js:37-38/:440-446
    pub cellH: Vec<usize>,
    /// number[] erste Ebene je Zelle · raster.js:418-420, :53-54 · Verbraucher geometry.js:38/:441/:446
    pub cellOff: Vec<usize>,
    /// number[] Zelle je Ebene · raster.js:424-425, :40-48 · Verbraucher xcoords.js:327, xcoordsBK.js:342, pipeline.js:138
    pub cellOfLayer: Vec<usize>,
    /// ZgRow[]|undefined — nur zg 'cell'/'cellEach' (rasterCore liefert das Feld nicht) · raster.js:45/:47/:63 ·
    /// Verbraucher ordering.js:279, refine.js:65, rules.js:380 (jeweils `Ras.zgRows||[]`)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zgRows: Option<Vec<ZgRow>>,
    /// GpRow[] · raster.js:27/:63 (gpRowsOf) · Verbraucher geometry.js:82/:430, rules.js:343
    pub gpRows: Vec<GpRow>,
    /// [v, Unit][] Zuweisungen durch Schranken/Verknüpfungen (Vertex bzw. Knoten) · raster.js:213/:312/:389, :59-60 ·
    /// Verbraucher pipeline.js:79-84 (→ H.eff; dieselben Unit-Objekte)
    pub adopt: Vec<(usize, Unit)>,
    /// RejectLink[] zurückgewiesene Verknüpfungen · raster.js:313 · Verbraucher pipeline.js:69-76
    pub rejectLinks: Vec<RejectLink>,
}

/* ═══ Ent — buildEntities (entities.js:2-113) ═══════════════════════════ */

/// `Ent.ents[ei]` — kind 'v' (entities.js:48), 'd' (:88), 'bl'/'br' (:99-100). Felder je Art:
/// v: {kind, lay, owner, v} · d: {kind, lay, owner, e, split} · bl/br: {kind, lay, owner, g}.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Entity {
    /// 'v' | 'd' | 'bl' | 'br' · Verbraucher: alle Stufen ab Ordnung
    pub kind: String,
    /// number Ebene · entities.js:48/:88/:99 · Verbraucher ordering.js:56, xcoordsBK.js:234, routingOrtho.js:84/:105/:237/:547
    pub lay: usize,
    /// number Eigentümer-Container (eg-Index) oder −1 · entities.js:48 (vGrp), :84-88 (own/hull/ghostInGroup), :99 (eg.parent) ·
    /// Verbraucher ordering.js:60/:93/:379/:857, refine.js:87, chainpass.js:94, xcoords.js:112/:117
    pub owner: i64,
    /// number|undefined Vertex (nur 'v') · entities.js:48 · Verbraucher ordering.js:215/:259/:283, refine.js:71, chainpass.js:56, geometry.js, routing*
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub v: Option<usize>,
    /// number|undefined Klassen-Kante (nur 'd') · entities.js:88 · Verbraucher ordering.js:216, routingOrtho.js:106/:238-243
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub e: Option<usize>,
    /// number|undefined Auftrennung n (nur 'd', aus Int32Array) · entities.js:88 · Verbraucher xcoords.js:10, xcoordsBK.js:17,
    /// geometry.js:27, routingOrtho.js:75
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub split: Option<i32>,
    /// number|undefined Gruppe (nur 'bl'/'br') · entities.js:99-100 · Verbraucher ordering.js:60/:88, refine.js:99/:210, xcoords.js:23/:112
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub g: Option<usize>,
}

/// `Ent.segs[i]` — Kanten-Segment (entities.js:89/:91) oder Wand-Segment (:103-104, ohne `e`).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct EntSeg {
    /// number obere Entität · Verbraucher ordering.js:53/:68, refine.js:21, xcoords.js:143, xcoordsBK.js:27
    pub u: usize,
    /// number untere Entität
    pub v: usize,
    /// number Ebene des oberen Endes (Rinne) · `rank[b]-1` kann bei nicht-monotoner Vorgabe-Layerung < 0 sein
    /// (Verbraucher prüfen `s.lay>=0`: ordering.js:67/:80, refine.js:26/:33, chainpass.js:45)
    pub lay: i64,
    /// boolean Kante (true) / Rahmenwand (false)
    pub edge: bool,
    /// number|undefined Klassen-Kante (Wände: undefined → `s.e>=0` false) · Verbraucher ordering.js:53-54/:68, refine.js:21-22
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub e: Option<usize>,
}

/// `Ent.gBorder[gi]` — entities.js:106
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GBorder {
    /// number[] linke Rand-Entities je Ebene a..b · Verbraucher ordering.js:106/:252/:304/:405, refine.js:95/:100,
    /// xcoords.js:19/:171/:313, xcoordsBK.js:305/:327, pipeline.js:192
    pub bl: Vec<usize>,
    /// number[] rechte Rand-Entities
    pub br: Vec<usize>,
    /// number erste Ebene · Verbraucher ordering.js:57, refine.js:90, geometry.js:68/:427
    pub a: usize,
    /// number letzte Ebene
    pub b: usize,
}

/// Rückgabe von `buildEntities(m, C, Ras, Lns, o)` — entities.js:111-112.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Ent {
    /// Entity[] · entities.js:44-100
    pub ents: Vec<Entity>,
    /// number = ents.length · entities.js:108
    pub NE: usize,
    /// number[] Entity je Vertex · entities.js:47 · Verbraucher ordering.js:671, chainpass.js:108, geometry.js:8, routingOrtho.js:145/:576/:1671,
    /// routingCompact.js:195
    pub entOfV: Vec<usize>,
    /// EntSeg[] · entities.js:89/:91/:103-104 · Verbraucher ordering.js:66/:79/:845, refine.js:26/:33/:89, chainpass.js:45/:48,
    /// xcoords.js:142/:191, xcoordsBK.js:27
    pub segs: Vec<EntSeg>,
    /// number[][] Vorgänger je Entity · entities.js:109-110 · Verbraucher xcoords.js:137/:199
    pub pred: Vec<Vec<usize>>,
    /// number[][] Nachfolger je Entity
    pub succ: Vec<Vec<usize>>,
    /// Set<number>[] Vertices je Container (inkl. Untergruppen; Einfügefolge: Mitglieder-Reihenfolge, Aufstieg) ·
    /// entities.js:4-7 · Verbraucher ordering.js:221-222/:283/:671
    pub gAll: Vec<JsSet<usize>>,
    /// ([a,b]|null)[] Ebenenbereich je Container · entities.js:8-12 · Verbraucher entities.js:70-71/:84/:96-97
    pub gSpan: Vec<Option<[usize; 2]>>,
    /// (GBorder|null)[] Rand-Ketten je Container · entities.js:94/:106 · Verbraucher: alle späteren Stufen
    pub gBorder: Vec<Option<GBorder>>,
    /// number[] effektive Gruppe je Vertex (grpOfE des ersten Mitglieds) · entities.js:13 · Verbraucher entities.js:118-126 (laneMLA), ordering.js:212
    pub vGrp: Vec<i64>,
    /// number[][] Dummy-Kette je Klassen-Kante · entities.js:81-92 · Verbraucher ordering.js:902, chainpass.js:29/:98,
    /// geometry.js:155, routingOrtho.js:66/:89/:125/:305/:376/:1665, routingPoly.js:73
    pub chains: Vec<Vec<usize>>,
    /// Int32Array(nE) Quell-Port je Klassen-Kante (0 … 2n−2) · entities.js:29/:38 · Verbraucher ordering.js:52, refine.js:20, chainpass.js:38
    pub portU: Vec<i32>,
    /// Int32Array(nE) Ziel-Port
    pub portV: Vec<i32>,
    /// number Port-Skala 2·maxKlasse−1 · entities.js:30/:41 · Verbraucher ordering.js:52, refine.js:20, chainpass.js:38
    pub portK: i32,
    /// Int32Array(nE) Auftrennung je Klassen-Kante (≥ 1) · entities.js:29/:39 · Verbraucher routingOrtho.js:66
    pub splitN: Vec<i32>,
}

/* ═══ Ord — ordering (ordering.js:22-953) ═══════════════════════════════ */

/// Rückgabe von `ordering(m, C, Ras, Ent, Lns, oIn)` — ordering.js:951-952.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Ord {
    /// number[][] Entity-Reihenfolge je Ebene (assemble) · ordering.js:111/:118 · Verbraucher refine.js:14, xcoords.js:18/:187,
    /// xcoordsBK.js:12
    pub order: Vec<Vec<usize>>,
    /// number[][] Startordnung (MLA) · ordering.js:228 · Verbraucher: Ergebnis (Demo)
    pub order0: Vec<Vec<usize>>,
    /// number[][] Stand nach Phase lokal · ordering.js:823
    pub orderLocal: Vec<Vec<usize>>,
    /// Int32Array(NE) Position je Entity · ordering.js:111/:118/:951 (`pos.slice()`)
    pub pos: Vec<i32>,
    /// number Kreuzungen (reine Zählung, Port-Ränge) · ordering.js:951 (totalCross) · Verbraucher pipeline.js:93/:221
    pub cross: i64,
    /// number Kreuzungen der Startordnung · ordering.js:229
    pub crossInit: i64,
    /// number Kreuzungen nach Phase lokal · ordering.js:824 · Verbraucher pipeline.js:224
    pub crossLocal: i64,
    /// number[] Kreuzungen je Rinne (max(1,L−1)) · ordering.js:949-950 · Verbraucher xcoords.js:325, xcoordsBK.js:340
    pub crossGap: Vec<i64>,
    /// number breiteste Liste ohne DP (method 'ex') · ordering.js:518/:557
    pub exWide: usize,
    /// number[] Top-Container je Entity (−1) · ordering.js:59-62
    pub topOfEnt: Vec<i64>,
    /// string[] Meldungen zu unbekannten Verfahren · ordering.js:28-43 · Verbraucher pipeline.js:220 (`Ord.notes||[]`)
    pub notes: Vec<String>,
}

/* ═══ Fin — refineOrder (refine.js:13-277) / chainPass (chainpass.js:28-139) ═ */

/// `Fin.chain` — chainpass.js:138 (nur mit Option chainPass; auch `stats.chain`)
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ChainStats {
    /// number Kandidaten-Ketten (Rinne)
    pub chains: usize,
    /// number umgelegte Ketten
    pub moved: usize,
    /// number Runden (1–3)
    pub rounds: usize,
    /// number Bündel-Maß vorher
    pub bundleBefore: usize,
    /// number Bündel-Maß nachher
    pub bundleAfter: usize,
}

/// Rückgabe von `refineOrder(C, Ras, Ent, Ord, Lns, o)` — refine.js:56 (`done`); `chainPass` liefert
/// `Object.assign({}, Fin, {order, pos, cross, crossGap, chain})` (chainpass.js:137-138).
/// Im Ergebnis zugleich `Fin3` (Etappe-3-Stand; ohne chainPass DASSELBE Objekt wie `Fin`).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Fin {
    /// number[][] Reihenfolge je Ebene (Kopie von Ord.order, verändert) · refine.js:14/:148, chainpass.js:31/:112-122 ·
    /// Verbraucher xcoords.js:18/:187, xcoordsBK.js:12, geometry (über Ord-Parameter)
    pub order: Vec<Vec<usize>>,
    /// Int32Array(NE) · refine.js:56, chainpass.js:137
    pub pos: Vec<i32>,
    /// number Kreuzungen gesamt (reine Zählung) · refine.js:52/:56, chainpass.js:131-137 · Verbraucher pipeline.js:98/:215 (crossRef R12)/:222
    pub cross: i64,
    /// number[] je Rinne · refine.js:54-55, chainpass.js:131-136 · Verbraucher xcoords.js:325 (über Ord-Parameter = Fin)
    pub crossGap: Vec<i64>,
    /// number Züge der Feinordnung · refine.js:117/:158/:191/:239 · Verbraucher pipeline.js:98/:222
    pub moves: usize,
    /// ChainStats|undefined nur chainPass · chainpass.js:138 · Verbraucher pipeline.js:112/:223
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chain: Option<ChainStats>,
    /// DummyRouteStats|undefined nur `dummyRoute` (seit v4.11.0) · auch `stats.dummy`
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dummy: Option<DummyRouteStats>,
}

/// `Fin.dummy` / `stats.dummy` — Dummy-Neusetzung (dummyroute.rs, seit v4.11.0)
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DummyRouteStats {
    /// number Kandidaten-Kanten (Mehrebenen-Kanten mit lückenloser Kette)
    pub edges: usize,
    /// number neu gelegte Kanten (über alle Runden)
    pub moved: usize,
    /// number Runden (1–3)
    pub rounds: usize,
    /// number Zeichnungsmaß (Kreuzungen im Trunk-Modell + Knicke) aller Kandidaten vorher
    pub costBefore: f64,
    /// number … nachher
    pub costAfter: f64,
}

/* ═══ Xc — xcoords (xcoords.js:4-332) / xcoordsBK (xcoordsBK.js:10-347) ═ */

/// Rückgabe von `xcoords`/`xcoordsBK` — xcoords.js:331, xcoordsBK.js:346. Im Ergebnis zugleich `Xc4`
/// (Etappe-4-Stand). **Nachträglich ersetzt/mutiert** durch flache Kopien in pipeline.js:143 (relayout:
/// nur layerY neu, X/gX/gW geteilt mit Xc4), :160 (chExtra), :195 (xDef-Runden: X/gX/gW neu), :178
/// (compact: `RT.Xc` = Kopie mit kopierten Arrays, routingCompact.js:192-213).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Xc {
    /// Float64Array(NE) x je Entity · xcoords.js:98/:166/:171/:216/:237/:270/:476, xcoordsBK.js:280-287/:308/:313/:476 ·
    /// Verbraucher chainpass.js:30, geometry.js:3, routingOrtho.js:76/:1666-1673, routingPoly.js:54, pipeline.js:184-186
    #[serde(with = "jscoll::nanull_vec")]
    pub X: Vec<f64>,
    /// Float64Array(eg.length) Rahmen-Mitte je Container (Lanes/leere: 0) · xcoords.js:99/:167/:315, xcoordsBK.js:323-329 ·
    /// Verbraucher geometry.js:30/:72, pipeline.js:189-194, routingCompact.js:192/:213
    #[serde(with = "jscoll::nanull_vec")]
    pub gX: Vec<f64>,
    /// Array(eg.length) (xcoords: plain Array; BK: Float64Array) Rahmen-Breite · xcoords.js:16/:95/:315, xcoordsBK.js:323-329
    #[serde(with = "jscoll::nanull_vec")]
    pub gW: Vec<f64>,
    /// number[] y je Ebene · xcoords.js:321-329, xcoordsBK.js:336-344; pipeline.js:135-143/:157-160 (neu) ·
    /// Verbraucher geometry.js:3, routingOrtho.js:38, routingPoly.js:34, routingCompact.js:22, rules.js:383 (G.layerY)
    #[serde(with = "jscoll::nanull_vec")]
    pub layerY: Vec<f64>,
}

/* ═══ G — geometry (geometry.js:2-387) / fitFrames (:490-522) ═══════════ */

/// `G.box[n]` — geometry.js:11 (x/y = Mittelpunkt). Mutiert (Kopien) in routingCompact.js:191-194.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Box {
    pub x: f64,
    pub y: f64,
    /// = NW
    pub w: f64,
    /// = NH
    pub h: f64,
}

/// `G.connectors[i]` — Steg zwischen Klassen-Boxen (geometry.js:13; routingCompact.js:203) oder
/// Zeilen-Verbinder je Klasse (zg 'cell', :23-24 mit zg/cls/xs/members; routingCompact.js:207).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Connector {
    pub x1: f64,
    pub x2: f64,
    pub y: f64,
    /// true|undefined Zeilen-Verbinder · geometry.js:23 · Verbraucher routingCompact.js:204
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zg: Option<bool>,
    /// number|undefined Klassenindex
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cls: Option<usize>,
    /// number[]|undefined Mittelpunkte der Mitglieder (sortiert)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub xs: Option<Vec<f64>>,
    /// number[]|undefined Mitglieder · Verbraucher routingCompact.js:205
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub members: Option<Vec<usize>>,
}

/// `G.bands[i]` — Periode (geometry.js:44) / Phase (:52). **Mutiert** in geometry.js:100-144 (Polster, Verknüpfung).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Band {
    pub name: String,
    /// string|null (Phase: `f.color||p.color`)
    pub color: Option<String>,
    /// number 0 Periode, ≥ 1 Phase/Subphase · Verbraucher geometry.js:101/:112/:118-119, rules.js:217-222/:257-259
    pub depth: usize,
    /// number Perioden-Index · Verbraucher geometry.js:114/:119/:131, rules.js:217/:244/:257
    pub pi: usize,
    /// number Phasen-Index, −1 Periode · Verbraucher geometry.js:114/:131, rules.js:219/:222/:247/:259
    pub fi: i64,
    /// number[]|undefined Phasen-Indizes der Verknüpfungsklasse (explizit `undefined` ohne Verknüpfung → Feld fehlt) · geometry.js:53
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<Vec<usize>>,
    /// px Oberkante · Verbraucher rules.js:231/:252
    pub y1: f64,
    pub y2: f64,
    /// number Ebenen-Spanne · Verbraucher geometry.js:103/:134-136
    pub k1: usize,
    pub k2: usize,
}

/// `G.rects[i]` — geometry.js:71-73. Kopien: fitFrames :493 (x1/x2 neu), routingCompact.js:191/:211-213.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Rect {
    /// number eg-Index · Verbraucher geometry.js:83/:505/:519, routingCompact.js:213, rules.js:195/:206/:346
    pub gi: usize,
    pub name: String,
    pub color: Option<String>,
    /// number Schachteltiefe (ohne Lanes)
    pub depth: usize,
    pub k1: usize,
    pub k2: usize,
    pub x1: f64,
    pub x2: f64,
    pub y1: f64,
    pub y2: f64,
    /// true: Zeitlosgruppe (seit v4.6.0) — Rahmen mit weißem Hintergrund (Mitglieder undatiert, Band-Lage ohne Datierungsaussage)
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub zeitlos: bool,
}

/// `G.gpBands[i]` — geometry.js:85-87. Kopien: fitFrames :519-520, routingCompact.js:215-216.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GpBand {
    /// number Gruppenphasen-Index · Verbraucher rules.js:349
    pub gp: usize,
    pub id: JsPrim,
    /// number Gruppe · Verbraucher geometry.js:519, routingCompact.js:215, rules.js:346/:351/:363
    pub gi: usize,
    /// number Phasenfolge-Platz · Verbraucher rules.js:363
    pub ord: usize,
    pub name: String,
    /// string|null (`r.color||rc.color`)
    pub color: Option<String>,
    pub k1: usize,
    pub k2: usize,
    pub x1: f64,
    pub x2: f64,
    pub y1: f64,
    pub y2: f64,
}

/// `G.paths[i]` — geometry.js:157 (pts mutiert :176/:220/:264/:293). RT.paths (routingPoly.js:87) gleiche Form ohne `d`.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Path {
    /// number Quell-Knoten · Verbraucher geometry.js:163/:217, rules.js:34/:73/:330, fitFrames
    pub na: usize,
    pub nb: usize,
    /// Pt[] Polygonzug (ortho: mit Spur-Zwischenpunkten; spline: feine Abtastung)
    pub pts: Vec<Pt>,
    /// string|undefined SVG-Pfad, nur route 'spline' · geometry.js:293
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub d: Option<String>,
}

/// Segment-Referenz in `G.crossPts[].seg1/seg2` — geometry.js:300/:310 (`{a,b,e,k}` + y1,y2,i). Kopie im Dump.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GSeg {
    pub a: Pt,
    pub b: Pt,
    /// number Pfad-Index · Verbraucher geometry.js:315
    pub e: usize,
    /// number Segment-Index im Pfad · Verbraucher geometry.js:356
    pub k: usize,
    pub y1: f64,
    pub y2: f64,
    /// number Index in allSegs
    pub i: usize,
}

/// `G.crossPts[i]` — geometry.js:319. Verbraucher: geometry.js:355-358 (arcs), rules.js:86-93/:170-175 (ohne RT), pipeline.js:233.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GCrossPt {
    pub x: f64,
    pub y: f64,
    /// number Pfad-Index (kleinerer Segment-Index)
    pub e1: usize,
    /// number Pfad-Index (springt)
    pub e2: usize,
    pub seg1: GSeg,
    pub seg2: GSeg,
}

/// `G.arcs[i]` — geometry.js:380-382 (nur opts.simplify mit poly/spline). Verbraucher rules.js:152-168.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GArc {
    /// number überbrückter Pfad
    pub e2: usize,
    /// true
    pub poly: bool,
    /// GCrossPt[] 1–3 Kreuzungen (Kopien)
    pub cps: Vec<GCrossPt>,
    /// Lauflängen-Intervall
    pub sa: f64,
    pub sb: f64,
    /// Pfadlänge
    pub len: f64,
    pub ax: f64,
    pub ay: f64,
    pub bx: f64,
    pub by: f64,
    pub xa: f64,
    pub xb: f64,
    pub y: f64,
}

/// Rückgabe von `geometry(m, C, Ras, Ent, Ord, Xc, Lns, opts)` — geometry.js:386; `fitFrames` liefert
/// `Object.assign({}, G, {rects, gpBands})` (:521); routingCompact.js:191-224 erzeugt `RT.G` als Kopie
/// (box/rects/connectors/gpBands/minX/maxX/W neu). pipeline.js:148/:161/:178/:196/:212 ersetzt `G`.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct G {
    /// (Box|null)[] je Original-Knoten · geometry.js:5/:11 · Verbraucher routing*, rules.js, fitFrames
    #[serde(rename = "box")]
    pub r#box: Vec<Option<Box>>,
    /// Connector[] · geometry.js:6/:13/:23
    pub connectors: Vec<Connector>,
    /// Band[] · geometry.js:35-56 (+Polster :100-144) · Verbraucher rules.js:229-263, pipeline.js:229
    pub bands: Vec<Band>,
    /// Rect[] nur echte Gruppen · geometry.js:66-74 · Verbraucher geometry.js:83/:102/:493, routingCompact.js:57, rules.js:196-212, pipeline.js:212/:229
    pub rects: Vec<Rect>,
    /// GpBand[] · geometry.js:81-88 · Verbraucher rules.js:342-367, pipeline.js:230
    pub gpBands: Vec<GpBand>,
    /// Path[] · geometry.js:149-157 · Verbraucher geometry.js:159-320, rules.js (ohne RT), fitFrames :499
    pub paths: Vec<Path>,
    /// GCrossPt[] · geometry.js:301-321 · Verbraucher rules.js:86, pipeline.js:233
    pub crossPts: Vec<GCrossPt>,
    /// GArc[]|null (null ohne simplify) · geometry.js:330-385 · Verbraucher rules.js:147
    pub arcs: Option<Vec<GArc>>,
    /// px linke Außenkante · geometry.js:26-30 · Verbraucher routingCompact.js:221
    #[serde(with = "jscoll::nanull")]
    pub minX: f64,
    #[serde(with = "jscoll::nanull")]
    pub maxX: f64,
    /// = maxX − minX
    #[serde(with = "jscoll::nanull")]
    pub W: f64,
    /// number[] = Xc.layerY (dasselbe Array-Objekt) · geometry.js:386 · Verbraucher rules.js:383
    #[serde(with = "jscoll::nanull_vec")]
    pub layerY: Vec<f64>,
}

/* ═══ RT — routeOrtho / routePoly / compactRouting / repairRouting ═══════ */

/// Routing-Segment. Vereinigung der Formen aus
/// · routingOrtho.js:955-957 `{x1,y1,x2,y2,h,own,dead,si,_tc,_nb,_sc,stem,stemJog}` (+ `net` :966/:972,
///   earlyTurn-Kopien :1435-1437, Reparatur-Brücken routingRepair.js:251-253)
/// · routingPoly.js:65 `{x1,y1,x2,y2,h:false,v,own,kind}` (+ `ce` :68, `dup` :67, `k/xa/xb` :81).
/// Koordinaten werden NACH der Erzeugung mutiert (ortho: M1 :1127/:1193, respan :1091, Stutz :1478-1479,
/// Fluss :1294; Kompaktierung routingCompact.js:179-185; Reparatur routingRepair.js:246-248).
/// Identität: `RT.crossPts[].hSeg/vSeg`, `RT.m2[].a/b`, `RT.arcs[].hSeg` referenzieren Elemente von
/// `RT.segs` (im Dump Kopien).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Seg {
    /// px (ortho: x1 ≤ x2, bei Senkrechten x1 = x2; Normierung :952-953; poly: y1 ≤ y2 :63)
    pub x1: f64,
    pub y1: f64,
    pub x2: f64,
    pub y2: f64,
    /// boolean waagerecht (`|y1−y2|<.01`; poly: immer false) · Verbraucher überall im Routing, rules.js:305-312/:448
    pub h: bool,
    /// Set<number> Eigentümer-Kanten (ids in `edges`, = Index in RT.edgeEnds) · Verbraucher rules.js:25/:63, fitFrames, Routing
    pub own: JsSet<usize>,
    /// boolean|undefined (ortho; poly fehlt) entfallen · routingOrtho.js:956/:1096/:1140/:1433 · Verbraucher geometry.js:498, routingCompact.js:35/:131
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dead: Option<bool>,
    /// number|undefined (ortho) Index in S zur Zeit der Emission/Sortierung · routingOrtho.js:1104/:1436, routingRepair.js:252
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub si: Option<usize>,
    /// boolean|undefined (ortho) Senkrechte auf einem Stamm · routingOrtho.js:978/:989-1010
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stem: Option<bool>,
    /// boolean|undefined (ortho) geteilter Abzweig-/Sammel-Lauf · routingOrtho.js:973/:1004
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stemJog: Option<bool>,
    /// Eigentümer-Cache (ortho, lazy; JS-Wert: number | Sentinel `MIX={}` | undefined) — reine Beschleunigung,
    /// im Rust-Port nicht Teil des Typs (`#[serde(skip)]`). ACHTUNG: canon.js serialisiert `_tc` als Zahl bzw.
    /// `{}`, wenn gesetzt → compare.js muss `_tc/_nb/_sc` ignorieren.
    #[serde(skip)]
    pub _tc: Option<CacheVal>,
    #[serde(skip)]
    pub _nb: Option<CacheVal>,
    #[serde(skip)]
    pub _sc: Option<CacheVal>,
    /// Netz-Referenz (ortho, `t.net=n` :966/:972) — stufeninternes Objekt (Trunk-Netz mit pinOf-Map,
    /// prec-Set anderer Netze → canon.js: Kopie bzw. `$cycle`). Hier NICHT typisiert (`#[serde(skip)]`),
    /// Port hält die Zuordnung intern.
    #[serde(skip)]
    pub net: Option<usize>,
    /// boolean|undefined (poly) senkrecht · routingPoly.js:65
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub v: Option<bool>,
    /// 'stub'|'ch'|'col'|undefined (poly) · routingPoly.js:65
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    /// number|undefined (poly) kontrahierte Kante des ersten Eigentümers · routingPoly.js:68
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ce: Option<usize>,
    /// true|undefined (poly) geteilte Säule fremder Klassen-Kanten (M2) · routingPoly.js:67 · Verbraucher :181
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dup: Option<bool>,
    /// number|undefined (poly, nur 'ch') Kanal · routingPoly.js:81 · Verbraucher :96-105
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub k: Option<usize>,
    /// number|undefined (poly, nur 'ch') x am oberen Ende
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub xa: Option<f64>,
    /// number|undefined (poly, nur 'ch') x am unteren Ende
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub xb: Option<f64>,
}

/// Wert der Eigentümer-Caches `_tc/_nb/_sc` (routingOrtho.js:1026-1039): Zahl oder Sentinel MIX.
#[derive(Clone, Debug, PartialEq)]
pub enum CacheVal {
    Val(usize),
    Mix,
}

/// Kreuzung im gemergten Routing — ortho routingOrtho.js:1533 `{x,y,hSeg,vSeg}`; poly routingPoly.js:104
/// `{x,t,hSeg,vSeg,k}` + `y` (:149/:176). hSeg/vSeg: Kopien von Elementen aus RT.segs.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RtCrossPt {
    pub x: f64,
    pub y: f64,
    /// Seg gekreuzter (waagerechter bzw. flacherer) Lauf · Verbraucher rules.js:88/:136/:181, routingOrtho.js:1602, routingRepair.js:39/:273
    pub hSeg: Seg,
    /// Seg kreuzende Senkrechte · Verbraucher rules.js:88/:111, routingOrtho.js:1493/:1523, routingRepair.js:295
    pub vSeg: Seg,
    /// number|undefined (poly) Parameter auf dem Wirts-Segment · routingPoly.js:104 · Verbraucher :122-135/:149
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub t: Option<f64>,
    /// number|undefined (poly) Kanal · routingPoly.js:104 · Verbraucher :176
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub k: Option<usize>,
}

/// Bogen (R5) — ortho routingOrtho.js:1628 `{hSeg,y,xa,xb,cps}`; poly routingPoly.js:138-139/:148
/// `{hSeg,cps,ta,tb,len,poly:true,ax,ay,bx,by,y,xa,xb}`. Verbraucher rules.js:96-146, routingRepair.js:32-44.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RtArc {
    /// Seg Wirts-Lauf (Kopie)
    pub hSeg: Seg,
    pub y: f64,
    pub xa: f64,
    pub xb: f64,
    /// RtCrossPt[] 1–3 Kreuzungen
    pub cps: Vec<RtCrossPt>,
    /// poly: Parameter-Intervall
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ta: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tb: Option<f64>,
    /// poly: Länge des Wirts-Segments bei Kanalhöhe H
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub len: Option<f64>,
    /// poly: true
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub poly: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ax: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ay: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bx: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by: Option<f64>,
}

/// `RT.m2[i]` — unerlaubte Berührung/Überlappung `{a, b}` (routingOrtho.js:1541/:1546/:1550, routingPoly.js:181/:200).
/// Verbraucher rules.js:428.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct M2 {
    pub a: Seg,
    pub b: Seg,
}

/// Punkt einer rohen Rückfall-Polylinie `{x, y, k}` — routingOrtho.js:300/:309 (y nach relayout neu :928).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RawPt {
    pub x: f64,
    pub y: f64,
    /// number Ebene
    pub k: usize,
}

/// `RT.raw[i]` — nicht-monotone Kante als rohe Polylinie (routingOrtho.js:300/:309; Kopie routingCompact.js:208-210).
/// Verbraucher rules.js:37/:278.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RawPath {
    pub na: usize,
    pub nb: usize,
    pub pts: Vec<RawPt>,
}

/// `RT.xDef[i]` — Engstelle Senkrechter (routingOrtho.js:1702-1705; routingCompact.js:239-240 mit ea/eb '?').
/// Verbraucher pipeline.js:182-186 (x, need).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct XDef {
    /// px Stufe-8-Anker-Mitte
    pub x: f64,
    /// px Defizit
    pub need: f64,
    pub xa: f64,
    pub xb: f64,
    pub y1: f64,
    pub y2: f64,
    /// string Kanten-Label (Anzeige)
    pub ea: String,
    pub eb: String,
}

/// `RT.rep.sites[i]` — routingRepair.js:278-279
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RepSite {
    /// 'foot' | 'overlap'
    pub kind: String,
    pub x: f64,
    pub y: f64,
    pub fixed: bool,
}

/// `RT.rep` — routingRepair.js:282/:329 (nur Option repair). `found/moved/left/sites` = R5-Stellen (wie
/// bisher); seit v3.8.0 zusätzlich die Zähler des R13-Teils (`m2*`) und des R15-Teils (`r15*`).
/// (Die Bilanz `repaired`/`remaining`/`selected` des Repair-Einstiegs 3.8.0–3.15.0 ist in 4.0.0 entfallen.)
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Rep {
    pub found: usize,
    pub moved: usize,
    pub left: usize,
    pub sites: Vec<RepSite>,
    #[serde(default)] pub m2Found: usize,
    #[serde(default)] pub m2Moved: usize,
    #[serde(default)] pub m2Left: usize,
    #[serde(default)] pub r15Found: usize,
    #[serde(default)] pub r15Moved: usize,
    #[serde(default)] pub r15Left: usize,
}

/// `RT.comp` — routingCompact.js:246 (nur Option compact)
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Comp {
    pub els: usize,
    pub cons: usize,
    pub extra: usize,
    pub moved: usize,
    pub maxShift: f64,
    pub dropped: usize,
}

/// `RT.relaid` — pipeline.js:144 (relayout-Closure, nur yCompact): `{Xc, G}`; `R.Xc`/`R.G` sind danach
/// DIESELBEN Objekte (pipeline.js:148).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Relaid {
    pub Xc: Xc,
    pub G: G,
}

/// Rückgabe von `routeOrtho` (routingOrtho.js:1711-1717 + repair/compact-Closures :1722-1727),
/// `routePoly` (routingPoly.js:205-207), `compactRouting` (routingCompact.js:244-247) und
/// `repairRouting` (routingRepair.js:283/:327-330).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RT {
    /// Seg[] finale Segmente (ortho: S nach Merges/Stutz; poly: alle inkl. stubs) · Verbraucher rules.js, fitFrames, Kompaktierung, Reparatur
    pub segs: Vec<Seg>,
    /// Pt[] Einmündungs-Punkte (dotMap-Werte in Einfügefolge; poly: leer) · routingOrtho.js:1583/:1711 · Verbraucher rules.js:138/:186, pipeline.js:234
    pub dots: Vec<Pt>,
    /// RawPath[] rohe Rückfall-Kanten (poly: leer) · Verbraucher rules.js:37/:278
    pub raw: Vec<RawPath>,
    /// RtCrossPt[] · Verbraucher rules.js:86/:426, pipeline.js:151/:233
    pub crossPts: Vec<RtCrossPt>,
    /// M2[] · Verbraucher rules.js:428, pipeline.js:235
    pub m2: Vec<M2>,
    /// RtArc[] (nie null) · Verbraucher rules.js:96-146
    pub arcs: Vec<RtArc>,
    /// number Zahl der gerouteten Sichtkanten
    pub nEdges: usize,
    /// [na,nb][] Knoten je Kanten-id · Verbraucher rules.js:25/:63/:280
    pub edgeEnds: Vec<[usize; 2]>,
    /// Float64Array(L−1) (ortho) bzw. Array (poly) Höhen-Defizit je Kanal · routingOrtho.js:818/:943, routingPoly.js:159/:173 ·
    /// Verbraucher pipeline.js:151/:156-159
    #[serde(with = "jscoll::nanull_vec")]
    pub chExtra: Vec<f64>,
    /// Int32Array(L−1)|undefined Spurzahl je Kanal (nur ortho) · routingOrtho.js:819/:917 · Verbraucher pipeline.js:133-139 (relayout)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chTracks: Option<Vec<i32>>,
    /// ortho: null | {Xc,G} (yCompact) · poly: undefined · routingOrtho.js:924-927 · Verbraucher pipeline.js:148
    #[serde(default, deserialize_with = "jscoll::de_some", skip_serializing_if = "Option::is_none")]
    pub relaid: Option<Option<Relaid>>,
    /// XDef[] Engstellen (poly: leer) · Verbraucher pipeline.js:151/:182-186
    pub xDef: Vec<XDef>,
    /// Float64Array(NE) begradigte Dummy-Positionen (XA, Stämme überschrieben; Kompaktierung rückt mit) ·
    /// routingOrtho.js:1717, routingPoly.js:207, routingCompact.js:217-218
    #[serde(with = "jscoll::nanull_vec")]
    pub Xadj: Vec<f64>,
    /// Path[]|undefined nur route 'line' (routingPoly.js:87/:205) · Verbraucher rules.js:32
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paths: Option<Vec<Path>>,
    /// true|undefined nur route 'line' · routingPoly.js:207 · Verbraucher rules.js:30/:96/:183/:305/:442, routingCompact (nie)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub poly: Option<bool>,
    /// Rep|undefined nur Option repair (nach RT.repair) · routingRepair.js:282/:329
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rep: Option<Rep>,
    /// Comp|undefined nur Option compact · routingCompact.js:246 · Verbraucher pipeline.js:179/:181
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comp: Option<Comp>,
    /// G|undefined kompaktierte Geometrie (nur compact) · routingCompact.js:245 · Verbraucher pipeline.js:178
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub G: Option<G>,
    /// Xc|undefined kompaktierte x-Lagen (nur compact) · routingCompact.js:245 · Verbraucher pipeline.js:178
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub Xc: Option<Xc>,
    // Funktions-Felder (im Dump nicht enthalten):
    //   RT.repair  = sel => repairRouting(ctx, sel)   routingOrtho.js:1723, routingCompact.js:251 (nur o.repair)
    //   RT.compact = () => compactRouting(ctx, o)     routingOrtho.js:1727 (nur o.compact)
    // Im Rust-Port sind das freie Funktionen über den stufeninternen Kontext (S, G, marksNow, related, …);
    // Platzhalter bewusst weggelassen.
}

/* ═══ Violation — checkRules (rules.js:12-516) ══════════════════════════ */

/// Punkt einer Zeig-Referenz `ref.ps[]` (rules.js). Meist `{x,y}`; bei R1 auf rohen Rückfall-
/// Polylinien (rules.js:40 `ps:[p.pts[i],p.pts[i+1]]` mit `RT.raw[].pts` = `{x,y,k}`) trägt der
/// Punkt zusätzlich die Ebene `k` (undef-Option).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RefPt {
    pub x: f64,
    pub y: f64,
    /// number|undefined Ebene (nur aus RT.raw)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub k: Option<usize>,
}
impl From<&Pt> for RefPt {
    fn from(p: &Pt) -> Self { RefPt { x: p.x, y: p.y, k: None } }
}
impl From<&RawPt> for RefPt {
    fn from(p: &RawPt) -> Self { RefPt { x: p.x, y: p.y, k: Some(p.k) } }
}

/// `viol[i].ref` — Zeig-Referenzen (rules.js:14-18), alle Teilfelder optional.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct ViolRef {
    /// number[] Knoten-Indizes
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ns: Option<Vec<usize>>,
    /// RefPt[] Punkte (`{x,y}`, aus RT.raw `{x,y,k}`)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ps: Option<Vec<RefPt>>,
    /// {x1,y1,x2,y2}[] Segmente (sref)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ss: Option<Vec<Rect4>>,
    /// {x1,y1,x2,y2}[] Rechtecke
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rs: Option<Vec<Rect4>>,
}

/// Rückgabe-Element von `checkRules` — rules.js:17 (`{rule, msg, ref}`; R12 ohne ref → undefined).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Violation {
    /// number 1–15
    pub rule: u8,
    /// string Wortlaut (Teil der Bitidentität; Zahlformat `toFixed(1)`/`toFixed(0)`)
    pub msg: String,
    /// ViolRef|undefined
    #[serde(rename = "ref", default, skip_serializing_if = "Option::is_none")]
    pub r#ref: Option<ViolRef>,
}

/* ═══ Params — runPipeline-Parameter (pipeline.js:17-23) ═ */

/// `repair`-Parameter: false/true · 'list' · Index-Array (routingRepair.js:21-24, pipeline.js:204-206).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum RepairSel {
    Bool(bool),
    /// 'list'
    Mode(String),
    Indices(Vec<usize>),
}
impl Default for RepairSel {
    fn default() -> Self { RepairSel::Bool(false) }
}
impl RepairSel {
    /// JS-Truthiness von `p.repair` (pipeline.js:204): false → false, alles andere truthy ('' kommt nicht vor).
    pub fn truthy(&self) -> bool {
        match self { RepairSel::Bool(b) => *b, RepairSel::Mode(s) => !s.is_empty(), RepairSel::Indices(_) => true }
    }
}

/// Alle `runPipeline`-Parameter mit den Defaults aus pipeline.js:17-23 (Object.assign) und den
/// Tabellen der Beschreibung für Optionen ohne Pipeline-Default (aus = false). Enums als String-Felder.
/// Stufen-lokale Defaults (ordering.js:23 `wSib:true`, raster.js:84) greifen nur bei direktem
/// Stufenaufruf ohne vollständiges `p`; die Pipeline reicht immer das volle `p` durch.
/// Nicht enthalten (Funktionen/Beobachtung, im Dump gestrippt — dumpStages.js stripP):
/// `log` (Callback, PORTING §2.12), `trace` (Beobachtungs-Array, ergebnisneutral), `relayout`
/// (interne Closure, pipeline.js:146). Serialisierung schreibt ALLE Felder (im `.params.json`-Dump
/// fehlen nicht gesetzte Optionen — nur für Eingaben relevant, nie Teil eines Ausgabe-Vergleichs).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Params {
    /* Etappe 0 */
    /// 'contract' | 'cell' | 'cellEach' | 'auto' (seit v4.2.0: Zeilen-Modus, Klassen in einem Container ohne Zeile als
    /// Block in der gewöhnlichen Ebene, gemischte Klassen je eigene Zeile) · Verbraucher validate.js:222, raster.js:39/:448
    pub zg: String,
    /* Etappe 1 */
    /// 'lp' | 'cg' | 'ns' | 'ilp' | 'giv' | sonst (= lp mit Straffung) · raster.js:102-121/:415
    pub lay: String,
    /// number Breite (cg/ilp) · raster.js:102/:106
    pub layW: f64,
    /// number Höhenzuschlag (ilp) · raster.js:106
    pub layH: f64,
    /// number Suchknoten-Limit (ilp) · raster.js:106
    pub layCap: f64,
    /// number Knoten je Ebene (giv) · raster.js:110 (`Math.floor(i/K)`)
    pub layK: f64,
    /// boolean (giv) · raster.js:110
    pub layRepair: bool,
    /// boolean Zell-Layerung · raster.js:415
    pub cellPack: bool,
    /// boolean Ghosts im Rahmen · entities.js:72
    pub ghostInGroup: bool,
    /* Etappe 2 */
    /// 'none'|'bary'|'med'|'gs'|'gi'|'sa'|'ex'|'cons' (unbekannt → 'bary' + Meldung) · ordering.js:27-32
    pub method: String,
    /// null = abgeleitet ('matrix', bei method 'none' → 'none') · ordering.js:33-37
    pub methodG: Option<String>,
    /// 'each' | 'last' · ordering.js:41-45
    pub chainMoves: String,
    /// number Sweeps (Schleifenzähler `it<o.sweeps`) · ordering.js:344/:541
    pub sweeps: usize,
    /// number SA-Schritte (`s/o.saSteps` → f64-Division!) · ordering.js:592-593
    pub saSteps: usize,
    /// number SA-Starttemperatur · ordering.js:593
    pub saT0: f64,
    /// boolean Greedy Switching nach der Montage · ordering.js:827
    pub post: bool,
    /// boolean ε-Geschwister in der Ordnung (`===true`) · ordering.js:131
    pub wSibOrd: bool,
    /// 'off' | 'sib' | 'par' — Dummy-Bündel in der Montage (seit v3.6.0, ordering.rs `form_bundles`)
    pub ordBundle: String,
    /* Etappe 3 */
    /// 'greedy' | 'wide' | 'off' · refine.js:58/:256
    pub fine: String,
    pub fineBB: bool,
    pub fineCC: bool,
    pub fineMir: bool,
    pub fineSat: bool,
    /// number (`Math.max(1, o.fineIter||30)`) · refine.js:250
    pub fineIter: usize,
    /// boolean ε-Geschwister in der Feinordnung (`===false` → 1) · refine.js:43
    pub wSib: bool,
    /* Etappe 4 */
    /// 'prio' | 'med' | 'omega' | 'naiv' | 'bk' · pipeline.js:102, xcoords.js:6/:129-130
    pub xmeth: String,
    /// number Sweeps · xcoords.js:6/:151
    pub xsweeps: usize,
    /// boolean (`!==false`) · xcoords.js:186
    pub xSnap: bool,
    /// number Schwelle (`Math.max(0, o.xSnapT||0)`) · xcoords.js:281
    pub xSnapT: f64,
    /// boolean (`!==false`) · xcoords.js:229
    pub xSwap: bool,
    /// boolean Ketten-Nachlauf · pipeline.js:109
    pub chainPass: bool,
    /// boolean Dummy-Neusetzung (seit v4.11.0, Default an): nach Ordnung und Feinordnung werden alle Mehrebenen-Kanten
    /// neu durch die Lücken der Zwischenzeilen gelegt — kürzester Weg nach Kreuzungen (Trunk-Modell) + Knicken (dummyroute.rs)
    pub dummyRoute: bool,
    /// px Beschriftungs-Reserven (geometry.js:394-398 labelOpts: `+o[k]`, null/undefined → Default)
    pub grpLbl: f64,
    pub periodLbl: f64,
    pub phaseLbl: f64,
    pub bandLbl: f64,
    pub bandGap: f64,
    pub grpPhaseLbl: f64,
    /* Etappe 5 */
    /// boolean Port-Spreizung · geometry.js:159
    pub ports: bool,
    /// 'poly' | 'ortho' | 'spline' | 'm1' | 'line' · pipeline.js:125, geometry.js:190/:234/:266
    pub route: String,
    /// boolean (nur poly/spline) · geometry.js:190/:331
    pub simplify: bool,
    /// boolean (m1) · routingOrtho.js:1171
    pub m1Up: bool,
    /// boolean (m1) · routingOrtho.js:364/:464/:1049
    pub srcStem: bool,
    /// boolean (m1) · routingOrtho.js:364/:465
    pub tgtStem: bool,
    /// boolean (m1) · routingOrtho.js:504
    pub fanMerge: bool,
    /// boolean (m1) · routingOrtho.js:1340
    pub earlyTurn: bool,
    /// boolean (m1) Gegenüber-Angleich: links- und rechtsseitige Zuläufe derselben Säule auf eine Höhe (seit v4.4.0, Default an)
    pub joinAlign: bool,
    /// boolean (m1, nur mit `srcStem`) Stamm-Ende (seit v4.12.0, Default an): Kanten zu Zielen mit fremden Quellen bleiben bis
    /// in den letzten Kanal auf dem Quell-Stamm und teilen dort einen Lauf bis zu Slots an ihren Zielen; die Pipeline routet
    /// mit und ohne und behält die Fassung mit weniger Routing-Verstößen, dann dem kleineren Zeichnungsmaß
    pub stemEnd: bool,
    /// boolean (m1, nur mit `compact`) Lücken-Schluss (seit v4.13.0, Default an): nach Routing und Reparatur schrumpfen
    /// Abstände über dem Normalmaß der x-Zuweisung auf dieses Maß — die Plätze der Dummies, die das Routing auf gemeinsame
    /// Stämme gelegt hat, bleiben nicht als leere Streifen stehen. Reihenfolge, Kreuzungen, Anschlüsse und Knicke bleiben;
    /// kein Quer-Lauf wird länger. Ein Wächter verwirft den Schluss, wenn sich Marken, Knicke, R5-Stellen oder
    /// Fehllesungen ändern (`stats.gapClose.kept`).
    pub gapClose: bool,
    /// boolean Quellen-Angleich (seit v4.15.0, Default an): im letzten x-Lauf rückt eine Quelle mit genau einem Nachfolger,
    /// der ein echter Knoten mit nur diesem Vorgänger ist, exakt auf dessen Spalte, wenn ihre Zeile das zulässt
    /// (`xcoords::align_sources`); die Kante wird eine Senkrechte, sonst ändert sich nichts
    pub srcAlign: bool,
    /// boolean Ketten-Tausch (seit v4.16.0, Default an): auf der fertigen Ordnung vor dem letzten x-Lauf tauschen zwei
    /// Geschwister-Ketten (Dummy-Ketten derselben Quelle bzw. desselben Ziels, unmittelbar nebeneinander), die sich am Ende
    /// ihres gemeinsamen Laufs kreuzen, in allen Zeilen des Laufs die Plätze (`chainswap::chain_swap`). Senkt die
    /// Kreuzungen der Ordnung; im Zeichnungsmaß im Mittel besser, einzelne Zeichnungen schlechter
    pub chainSwap: bool,
    /// boolean Bänder schließen (seit v4.17.0, Default an): nach dem Routing grenzen in y-Folge benachbarte Perioden-Bänder,
    /// Phasen derselben Periode und Subphasen derselben Mutter mit der Fuge `bandGap` aneinander, wenn dazwischen kein
    /// echter Knoten steht (`geometry::close_bands`); die Fuge hält MR+1 px Abstand zu waagerechten Läufen, soweit der
    /// Streifen das zulässt. Ändert nur `G.bands[].y1/y2`.
    pub bandClose: bool,
    /// number px (m1) Spur-Sperrzonen (seit v4.17.0, Default 6,5 = MR+1; 0 = aus): kein waagerechter Lauf zwischen
    /// `frameClear` px über der Oberkante eines Rahmens/Bands und der Knotenreihe darunter (Rahmenköpfe, Schriftzonen;
    /// über einem Band zusätzlich die Fuge `bandGap`) und keiner näher als `frameClear` unter einer Unterkante. Seit
    /// v4.18.0 je Lauf: nur wo der Lauf den Rahmen in x trifft (± `frameClear`; Bänder über die ganze Breite). Die übrigen
    /// Läufe bleiben auf ihrer Spurhöhe; der Kanal wächst nur um die längste Kette betroffener Läufe (`geometry::clear_zones`).
    pub frameClear: f64,
    /// boolean Komponenten getrennt (seit v4.5.0, Default an): unverbundene Subgraphen werden je für sich layert
    /// (eigene Breitenschranke, eigene Zeilen je Zelle) und als unsichtbare Top-Container geordnet und platziert;
    /// Perioden-/Phasen-Zellen bleiben gemeinsam. Ohne Wirkung bei einer Komponente.
    pub comps: bool,
    /// string[] Reihenfolge der Komponenten von links nach rechts: Knotennamen — die Komponente des genannten Knotens
    /// kommt in Nennfolge nach vorn, die übrigen danach in Default-Folge (kleinster Knotenindex). Seit v4.5.0.
    pub compOrder: Vec<String>,
    /// boolean Zeitlosgruppen automatisch (seit v4.6.0, Default aus): alle nach der Hülle undatierten Knoten, die in
    /// keiner Zeitlosgruppe liegen, werden je Zusammenhangskomponente (Kanten, Zeitgleich-Klassen) innerhalb desselben
    /// Containers eine Zeitlosgruppe; Knoten ohne datierte Nachbarn bleiben im Lückenband.
    pub zeitlosAuto: bool,
    /// boolean (m1) Testmodus ohne Dummies · routingOrtho.js:77/:294/:364
    pub noGhost: bool,
    /// number|null Runden der Breiten-Rückkopplung (`!=null ? p.xDefRounds : 3`) · pipeline.js:181
    pub xDefRounds: Option<usize>,
    /// boolean (m1) · pipeline.js:175, routingOrtho.js:1726
    pub compact: bool,
    /// boolean (m1) · pipeline.js:146
    pub yCompact: bool,
    /// false | true | 'list' | number[] (m1) · pipeline.js:204-206, routingOrtho.js:1722
    pub repair: RepairSel,
    /* Etappe 6 */
    /// 'arc' | 'gap' | 'dot' | 'off' · rules.js:85
    pub mark: String,
    /* Diagnose */
    /// boolean Konsolen-Log (setzt p.log) · pipeline.js:26-29
    pub verbose: bool,
}

impl Default for Params {
    fn default() -> Self {
        Params {
            zg: "contract".into(),
            lay: "lp".into(), layW: 8.0, layH: 2.0, layCap: 300000.0, layK: 4.0, layRepair: false,
            cellPack: true, ghostInGroup: false,
            method: "bary".into(), methodG: None, chainMoves: "each".into(),
            sweeps: 6, saSteps: 16000, saT0: 1.2, post: false, wSibOrd: false, ordBundle: "off".into(),
            fine: "greedy".into(), fineBB: true, fineCC: false, fineMir: true, fineSat: true, fineIter: 30, wSib: false,
            xmeth: "prio".into(), xsweeps: 12, xSnap: true, xSnapT: 0.0, xSwap: true, chainPass: false, dummyRoute: true,
            grpLbl: 15.0, periodLbl: 14.0, phaseLbl: 8.0, bandLbl: 18.0, bandGap: 6.0, grpPhaseLbl: 15.0,
            ports: true, route: "poly".into(), simplify: false,
            m1Up: false, srcStem: false, tgtStem: false, fanMerge: false, earlyTurn: false, joinAlign: true, stemEnd: true, gapClose: true, srcAlign: true, chainSwap: true, bandClose: true, frameClear: 6.5, comps: true, compOrder: Vec::new(), zeitlosAuto: false, noGhost: false,
            xDefRounds: None, compact: false, yCompact: false, repair: RepairSel::default(),
            mark: "arc".into(),
            verbose: false,
        }
    }
}

/* ═══ Gesamtergebnis — runPipeline (pipeline.js:14-237) ═════════════════ */

/// `stats.stemEnd` (seit v4.12.0): Vergleich Routing mit/ohne Stamm-Ende — `kept` = gebündelte Fassung gilt
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct StemEndStats { pub kept: bool, pub violOn: usize, pub violOff: usize,
    pub crossPtsOn: usize, pub crossPtsOff: usize, pub bendsOn: usize, pub bendsOff: usize }

/// `stats.gapClose` (seit v4.13.0): Lücken-Schluss der geltenden Fassung — Zeichnungsbreite vorher/nachher,
/// `kept` = der Schluss gilt (false: vom Wächter verworfen, Breite unverändert)
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct GapClose { pub kept: bool, pub wBefore: f64, pub wAfter: f64 }

/// `R.stats` — pipeline.js:221-236 (ms: Laufzeit; im Dump auf null gesetzt, dumpStages.js).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Stats {
    /// C.V
    pub V: usize,
    /// C.vE.length
    pub E: usize,
    /// Ras.L
    pub L: usize,
    /// Ord.cross
    pub cross: i64,
    /// Fin.cross
    pub crossFine: i64,
    /// Fin.moves
    pub fineMoves: usize,
    /// Fin.chain (undefined ohne chainPass)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chain: Option<ChainStats>,
    /// Fin.dummy (undefined ohne dummyRoute, seit v4.11.0)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dummy: Option<DummyRouteStats>,
    /// Ord.crossLocal
    pub crossLocal: i64,
    /// Ras.layMeta (null|string)
    pub layMeta: Option<String>,
    /// Ras.problems.length
    pub zeitK: usize,
    /// H.conflicts.length
    pub hullConf: usize,
    /// H.nImplicit
    pub nImplicit: usize,
    /// D.stats
    pub dec: DecStats,
    /// Zahl der 'd'-Entities
    pub dummies: usize,
    /// Zahl der 'bl'/'br'-Entities
    pub borders: usize,
    /// G.bands.length
    pub bands: usize,
    /// G.rects.length
    pub rects: usize,
    /// G.gpBands.length
    pub gpBands: usize,
    /// GP.nImplicit
    pub gpImplicit: usize,
    /// GP.contemporary.pairs.length
    pub gpZg: usize,
    /// C.zgClasses.length
    pub zg: usize,
    /// RT ? RT.crossPts.length : G.crossPts.length
    pub crossPts: usize,
    /// RT.dots.length (undefined ohne RT)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub merges: Option<usize>,
    /// RT.m2.length (undefined ohne RT)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub m2: Option<usize>,
    /// viol.length
    /// number|undefined Knicke der fertigen Zeichnung (seit v4.12.0, nur mit RT): Enden der Waagerechten (Ecken, T-Stücke)
    /// + Enden von Senkrechten im Inneren einer Waagerechten; `crossPts + bends` = Zeichnungsmaß
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bends: Option<usize>,
    /// StemEndStats|undefined (seit v4.12.0) nur, wenn `stemEnd` Kanten gebündelt hat und der Gegenlauf lief
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stemEnd: Option<StemEndStats>,
    /// GapClose|undefined (seit v4.13.0) nur, wenn der Lücken-Schluss lief (`gapClose`, m1 mit `compact`)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gapClose: Option<GapClose>,
    pub viol: usize,
    /// warnings.length (seit 3.15.0; fehlt in älteren Ergebnissen → 0)
    #[serde(default)]
    pub warnings: usize,
    /// number Laufzeit ms (nicht Teil der Bitidentität; Dump: null → NaN)
    #[serde(with = "jscoll::nanull")]
    pub ms: f64,
}

/// Vollständiges Ergebnis — pipeline.js:218-236.
/// Aliase (dasselbe JS-Objekt, im Dump zweimal serialisiert): `Fin3 === Fin` ohne chainPass; `Xc4 === Xc`
/// ohne relayout/chExtra/xDef-Runden/compact; `RT.relaid.Xc === Xc`, `RT.relaid.G` ≠ G nach fitFrames
/// (fitFrames erzeugt eine Kopie :521); `G.layerY === Xc.layerY`.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PipelineResult {
    pub m: Model,
    pub C: C,
    pub GP: GP,
    pub H: H,
    pub Ras: Ras,
    pub D: D,
    pub Lns: Lns,
    pub Ent: Ent,
    pub Ord: Ord,
    pub Fin: Fin,
    /// Etappe-3-Stand (vor chainPass) · pipeline.js:101
    pub Fin3: Fin,
    pub Xc: Xc,
    /// Etappe-4-Stand (vor Etappe-5-Änderungen) · pipeline.js:116
    pub Xc4: Xc,
    /// Geometrie (nach fitFrames, :212)
    pub G: G,
    /// RT|null (null bei route poly/ortho/spline) · pipeline.js:150
    pub RT: Option<RT>,
    /// Violation[] · pipeline.js:214 — ohne Warn-Regeln (`rules::WARN_RULES`, seit 3.15.0)
    pub viol: Vec<Violation>,
    /// Violation[] der Warn-Regeln (seit 3.15.0: R12); gleiche Struktur wie `viol`; fehlt in älteren Ergebnissen → leer
    #[serde(default)]
    pub warnings: Vec<Violation>,
    /// string[] = C.problems ++ GP.problems ++ H.conflicts ++ Ras.problems ++ [Ras.layMeta] ++ D.notes ++ Ord.notes · pipeline.js:219-220
    pub problems: Vec<String>,
    pub stats: Stats,
}

/// Abbruch bei Zyklus — pipeline.js:42 `{m, C, fatal, problems}`.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PipelineFatal {
    pub m: Model,
    pub C: C,
    /// 'Zyklus in der Stratigrafie'
    pub fatal: String,
    /// = C.problems
    pub problems: Vec<String>,
}

/// Rückgabe von `runPipeline` — Zyklus-Abbruch oder volles Ergebnis (untagged; `fatal` entscheidet).
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(untagged)]
pub enum PipelineOutcome {
    Fatal(PipelineFatal),
    Ok(std::boxed::Box<PipelineResult>),
}

/// Rückgabe von `layerNeeds(m, Ras, Ent, Lns, o)` — geometry.js:449-458: Mindest-Ebenenabstand je Reihe.
pub type LayerNeeds = Vec<f64>;

/// Zweites Argument von `checkRules` — pipeline.js:215 `{RT, crossRef: Fin.cross}` oder null.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Routed {
    pub RT: RT,
    /// Fin.cross (R12-Referenz)
    pub crossRef: i64,
}

/// Rückgabe von `laneMLA(C, eg, vGrp)` — entities.js:146 (stufenintern in ordering.js:212, hier nur
/// der Datenteil; `posOfTop` ist eine Funktion gi → Position und wird im Port als Vec geführt).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LaneMla {
    /// number[] Grobposition je Vertex
    pub posOfV: Vec<usize>,
    /// Port-Ersatz für die Funktion `posOfTop: gi => p[topIdx.get(gi)]` — je eg-Index die Grobposition
    /// des Top-Containers, −1 wenn gi kein Top-Container ist (im Dump nicht enthalten → serde-skip).
    #[serde(skip)]
    pub posOfTop: Vec<i64>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn params_default_roundtrip() {
        let p = Params::default();
        let s = serde_json::to_string(&p).unwrap();
        let q: Params = serde_json::from_str(&s).unwrap();
        assert_eq!(p, q);
        let r: Params = serde_json::from_str(r#"{"route":"m1","repair":"list","xDefRounds":0,"methodG":"gi"}"#).unwrap();
        assert_eq!(r.repair, RepairSel::Mode("list".into()));
        assert_eq!(r.xDefRounds, Some(0));
        assert_eq!(r.methodG.as_deref(), Some("gi"));
        let t: Params = serde_json::from_str(r#"{"repair":[0,2]}"#).unwrap();
        assert_eq!(t.repair, RepairSel::Indices(vec![0, 2]));
    }

    #[test]
    fn undefined_vs_null_fields() {
        let e: Entity = serde_json::from_str(r#"{"kind":"d","lay":3,"owner":-1,"e":5,"split":1}"#).unwrap();
        assert_eq!(serde_json::to_string(&e).unwrap(), r#"{"kind":"d","lay":3,"owner":-1,"e":5,"split":1}"#);
        let v: Violation = serde_json::from_str(r#"{"rule":12,"msg":"x"}"#).unwrap();
        assert!(v.r#ref.is_none());
        assert_eq!(serde_json::to_string(&v).unwrap(), r#"{"rule":12,"msg":"x"}"#);
        let c: Cell = serde_json::from_str(r#"{"type":"gap","p":-1,"f":-1}"#).unwrap();
        assert_eq!(c.r#type, "gap");
    }

    #[test]
    fn outcome_fatal_vs_ok() {
        let s = r#"{"m":{"nodes":[],"N":0,"E":[],"periods":[],"groups":[],"unit":[],"grpOf":[],"contemporary":[],"notes":[],"gphases":[],"gpOf":[],"gpContemporary":[],"bounds":[]},
                    "C":{"verts":[],"vOf":[],"V":0,"vE":[],"topo":[],"acyclic":false,"problems":["z"],"notes":[],"zgMode":"contract","zgClasses":[],"zgOf":[]},
                    "fatal":"Zyklus in der Stratigrafie","problems":["z"]}"#;
        match serde_json::from_str::<PipelineOutcome>(s).unwrap() {
            PipelineOutcome::Fatal(f) => assert_eq!(f.fatal, "Zyklus in der Stratigrafie"),
            _ => panic!("fatal erwartet"),
        }
    }
}
