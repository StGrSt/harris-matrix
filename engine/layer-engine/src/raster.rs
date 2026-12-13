//! Port von src/raster.js (v3.1.1) — Stufe 3 (Etappe 2): Globales y-Raster.
//!
//! (a) Layerung ohne Bänder — Verfahren wählbar (Longest-Path, Coffman–Graham, Network Simplex,
//!     ILP, Vorgegebene Layer) — liefert die relative Ordnung, die den starren Zellfolgen von
//!     Ansatz 3/4 fehlte.
//! (b) Zellfolge aus den effektiv (inkl. implizit) belegten Einheiten; Fenster [low, high] je
//!     Klasse mit Konflikt-Zertifikaten (Maschinerie aus zonenSolver.html) — dank Hüllen-Regel
//!     erwartet: keine Konflikte.
//! (c) Bandgrenzen als Schnitte: Ränge je Zelle aus der globalen Layerung nachnummeriert
//!     (minimal-invasiv), Zellen jung→alt gestapelt.
//! Der Einschub liegt zwischen Layerung und Kreuzungsminimierung — nie nach x/Routing.
//!
//! Zeitgleich-Zeilen (C.zgMode 'cell'): der Kern läuft unverändert auf der kontrahierten Sicht
//! C.ctr (Klasse = Super-Knoten, wie im Modus 'contract'); danach wird auf die Einzelknoten
//! entfaltet und jede Ebene, in der eine Klasse mit fremden Knoten zusammensteht, in zwei Ebenen
//! geteilt — oben die Klasse(n), darunter der Rest (Kanten bleiben abwärts, weil alle Nachbarn in
//! anderen Ebenen liegen). o.zg 'cell': unverbundene Klassen derselben Ebene teilen sich die Zeile
//! (Sammelzeile); o.zg 'cellEach' (v2.1.0): jede Klasse bekommt ihre EIGENE Zeile (Befund 250zg:
//! 1042=1040 und 1046=1041 auf gleicher Höhe), gewöhnliche Knoten bleiben zusammen in der
//! Rest-Zeile. Zellen bleiben, nur cellH wächst; Ras.zgRows = [{k, classes}] nennt die exklusiven
//! Ebenen.
//!
//! Port-Hinweise: Objekt-Identität (`adoptedBy` → removed-Eintrag, raster.js:194/:296) über den
//! Index in `removed` (`AdoptedBy::Class(i)`); Zellen werden by value verglichen (Cell ist ein
//! reines Wertobjekt). `uName` (validate.js:89) und `phaseAnc` (model.js:185) sind hier lokal
//! transkribiert, bis die Module model/validate fertig sind (gleicher Wortlaut).

#![allow(non_snake_case)]

use crate::jscoll::{JsMap, JsSet};
use crate::layering::*;
use crate::types::{Cell, Ctr, GpRow, Model, Params, Ras, RejectLink, Unit, ZgRow, C, GP, H};

/* ═══ lokale Helfer aus model.js / validate.js ═══════════════════════════ */

/// model.js:185-189 — Phase a ist echte Vorfahrin der Phase f (a, f Indizes in periods[pi].phases;
/// f < 0 → false).
pub(crate) fn phase_anc(m: &Model, pi: usize, a: i64, f: i64) -> bool {
    let ph = &m.periods[pi].phases;
    let mut x = if f >= 0 { ph[f as usize].parent } else { -1 };
    while x >= 0 { if x == a { return true; } x = ph[x as usize].parent; }
    false
}

/// validate.js:89-92 — `uName(m, u)`
pub(crate) fn u_name(m: &Model, u: Option<&Unit>) -> String {
    match u {
        Some(u) => if u.f >= 0 { format!("Phase {}", m.periods[u.p].phases[u.f as usize].name) }
                   else { format!("Periode {}", m.periods[u.p].name) },
        None => "ohne Zuordnung".to_string(),
    }
}

/* ═══ globalRaster (raster.js:24-64) ═════════════════════════════════════ */

/// Reduzierte Hülle für `rasterCore` (`H` bzw. `Hc = {eff, implicit, flex}`, raster.js:31-32).
#[derive(Clone, Copy)]
pub struct HCore<'a> {
    pub eff: &'a [Option<Unit>],
    pub implicit: &'a [bool],
    pub flex: &'a [Option<Vec<usize>>],
    /// je Vertex der Rechensicht: Zeitgleich-Klasse mit eigener Zeile (zg 'auto': nur gemischte Klassen;
    /// None = alle Klassen mit ≥ 2 Mitgliedern, wie 'cell'/'cellEach')
    pub zg_row: Option<&'a [bool]>,
}

/// raster.js:24-64 — `globalRaster(m, C, H, oIn, GP, H0)`
pub fn global_raster(m: &Model, c: &C, h: &H, o_in: &Params, gp: Option<&GP>, h0: Option<&H>) -> Ras {
    if c.zgMode != "cell" || c.ctr.is_none() {
        let mut R0 = raster_core(m, &c.graph, HCore { eff: &h.eff, implicit: &h.implicit, flex: &h.flex, zg_row: None }, o_in, gp,
                                 h0.map(|x| x.eff.as_slice()));
        R0.gpRows = gp_rows_of(c, &R0.rank, gp);
        return R0;
    }
    let ctr = c.ctr.as_ref().unwrap();              // oben geprüft
    let N = c.graph.V;
    let g = &c.graph;
    /* H ist je Vertex von C.graph (hull_expand); Vertreter der Klasse = erstes Mitglied → dessen Vertex */
    let gv = |mem: &Vec<usize>| g.vOf[mem[0]];
    let hc_eff: Vec<Option<Unit>> = ctr.verts.iter().map(|mem| h.eff[gv(mem)].clone()).collect();
    let hc_implicit: Vec<bool> = ctr.verts.iter().map(|mem| h.implicit[gv(mem)]).collect();
    let hc_flex: Vec<Option<Vec<usize>>> = ctr.verts.iter().map(|mem| h.flex[gv(mem)].clone()).collect();   // `H.flex ? H.flex[mem[0]] : null` — H.flex immer vorhanden
    let hc0_eff: Option<Vec<Option<Unit>>> = h0.map(|h0| ctr.verts.iter().map(|mem| h0.eff[gv(mem)].clone()).collect());
    /* Klassen mit eigener Zeile: bei 'auto' nur die gemischten Klassen; Block-Klassen (C.zgBlock) bleiben in der
       Rest-Zeile ihres Rangs und zählen dort als gewöhnliche Knoten (Breite) */
    let zg_of = |v: usize| -> usize { c.zgOf[ctr.verts[v][0]] as usize };   // Klasse mit > 1 Mitgliedern: zgOf ≥ 0
    let row_v: Vec<bool> = (0..ctr.V).map(|v| ctr.verts[v].len() > 1 && !c.zg_is_block(zg_of(v))).collect();
    let blk_v: Vec<bool> = (0..ctr.V).map(|v| ctr.verts[v].len() > 1 && c.zg_is_block(zg_of(v))).collect();
    let R = raster_core(m, ctr, HCore { eff: &hc_eff, implicit: &hc_implicit, flex: &hc_flex, zg_row: Some(&row_v) }, o_in, gp, hc0_eff.as_deref());
    /* Ebenen-Abbildung: k' → [k für Klassen, k für Rest] */
    struct PerL { zg: Vec<usize>, blk: Vec<usize>, other: usize }
    let mut perL: Vec<PerL> = (0..R.L).map(|_| PerL { zg: Vec::new(), blk: Vec::new(), other: 0 }).collect();
    for v in 0..ctr.V { let k = R.rank[v];
        if row_v[v] { perL[k].zg.push(v); } else if blk_v[v] { perL[k].blk.push(v); } else { perL[k].other += 1; } }
    let each = o_in.zg == "cellEach" || o_in.zg == "auto";   // eigene Zeile je Klasse
    /* Klassen über Komponentengrenzen (Option comps, seit v4.5.0): ihre Mitglieder stehen in verschiedenen
       Komponenten-Containern und können in einer geteilten Zeile nicht beieinanderstehen — sie bekommen auch bei
       'cell' eine eigene Zeile (wie gemischte Klassen bei 'auto') */
    let cross = |v: usize| -> bool { o_in.comps && !m.compOf.is_empty() && { let mem = &ctr.verts[v]; mem.iter().any(|&n| m.compOf[n] != m.compOf[mem[0]]) } };
    let mut kZgV = vec![-1i64; ctr.V]; let mut kOther: Vec<Option<usize>> = vec![None; R.L];
    let mut cellOfLayer: Vec<usize> = Vec::new(); let mut zgRows: Vec<ZgRow> = Vec::new();
    let mut k = 0usize;
    for (k1, e) in perL.iter().enumerate() {
        let ci = R.cellOfLayer[k1];
        if each { for &v in &e.zg { kZgV[v] = k as i64; cellOfLayer.push(ci);
            zgRows.push(ZgRow { k, classes: vec![zg_of(v)] }); k += 1; } }
        else if !e.zg.is_empty() {
            let shared: Vec<usize> = e.zg.iter().copied().filter(|&v| !cross(v)).collect();
            for &v in e.zg.iter().filter(|&&v| cross(v)) { kZgV[v] = k as i64; cellOfLayer.push(ci);   // eigene Zeile
                zgRows.push(ZgRow { k, classes: vec![zg_of(v)] }); k += 1; }
            if !shared.is_empty() { for &v in &shared { kZgV[v] = k as i64; } cellOfLayer.push(ci);   // Sammelzeile
                zgRows.push(ZgRow { k, classes: shared.iter().map(|&v| zg_of(v)).collect() }); k += 1; } }
        /* 'auto': Block-Klassen — die erste bleibt in der Rest-Zeile (mit den gewöhnlichen Knoten), jede weitere
           desselben Rangs bekommt eine eigene Zeile (je Ebene höchstens eine Klasse) */
        for &v in e.blk.iter().skip(1) { kZgV[v] = k as i64; cellOfLayer.push(ci);
            zgRows.push(ZgRow { k, classes: vec![zg_of(v)] }); k += 1; }
        if e.other > 0 || !e.blk.is_empty() || e.zg.is_empty() { kOther[k1] = Some(k); cellOfLayer.push(ci); k += 1; }
    }
    let L = k;
    let mut cellH = vec![0usize; R.cells.len()];
    for &ci in &cellOfLayer { cellH[ci] += 1; }
    let mut cellOff = vec![0usize; R.cells.len()];
    let mut acc = 0usize; for ci in 0..R.cells.len() { cellOff[ci] = acc; acc += cellH[ci]; }
    /* Abbildung Rechensicht → C.graph: bei 'cell'/'cellEach' Identität (N = Knoten), bei 'auto' steht ein
       kontrahierter Vertex für alle seine Mitglieder (Vertreter = erstes Mitglied) */
    fn per<T: Clone>(arr: &[T], ctr: &Ctr, g: &Ctr, N: usize) -> Vec<T> { (0..N).map(|n| arr[ctr.vOf[g.verts[n][0]]].clone()).collect() }
    let mut rank = vec![0usize; N];
    for n in 0..N { let v = ctr.vOf[g.verts[n][0]]; let k1 = R.rank[v];
        rank[n] = if kZgV[v] >= 0 { kZgV[v] as usize } else { kOther[k1].expect("kOther: Ebene ohne Rest-Zeile hat keine gewöhnlichen Knoten") }; }
    let mut adopt: Vec<(usize, Unit)> = Vec::new();         // Klassen-Vertex → alle Vertices von C.graph (je einmal)
    for (v, u) in &R.adopt { let mut seen: Vec<usize> = Vec::new();
        for &n in &ctr.verts[*v] { let v2 = g.vOf[n]; if !seen.contains(&v2) { seen.push(v2); adopt.push((v2, u.clone())); } } }
    let gpRows = gp_rows_of(c, &rank, gp);
    Ras { cells: R.cells, cellOf: per(&R.cellOf, ctr, g, N), admis: per(&R.admis, ctr, g, N), low: per(&R.low, ctr, g, N), high: per(&R.high, ctr, g, N),
          problems: R.problems, layMeta: R.layMeta, rank0: per(&R.rank0, ctr, g, N), rank, L, cellH, cellOff, cellOfLayer,
          zgRows: Some(zgRows), gpRows, adopt, rejectLinks: R.rejectLinks }
}

/// Zusammenhangskomponenten des Rechengraphen (ungerichtet über `vE`), nummeriert nach kleinstem Vertex (seit v4.5.0).
fn components_of(c: &Ctr) -> Vec<usize> {
    let mut par: Vec<usize> = (0..c.V).collect();
    fn find(par: &mut Vec<usize>, i: usize) -> usize { let mut r = i; while par[r] != r { r = par[r]; }
        let mut x = i; while par[x] != r { let nx = par[x]; par[x] = r; x = nx; } r }
    for &[a, b] in &c.vE { let (ra, rb) = (find(&mut par, a), find(&mut par, b)); if ra != rb { par[ra.max(rb)] = ra.min(rb); } }
    let mut id: Vec<i64> = vec![-1; c.V]; let mut k = 0usize; let mut out = vec![0usize; c.V];
    for v in 0..c.V { let r = find(&mut par, v); if id[r] < 0 { id[r] = k as i64; k += 1; } out[v] = id[r] as usize; }
    out
}

/// Teilgraph über `mem` (lokale Indizes in `mem`-Folge): verts/vOf der Mitglieder, Kanten und topologische Folge
/// gefiltert. Rückgabe (Ctr, lokaler Index je globalem Vertex, usize::MAX außerhalb).
fn sub_ctr(c: &Ctr, mem: &[usize]) -> (Ctr, Vec<usize>) {
    let mut loc = vec![usize::MAX; c.V];
    for (i, &v) in mem.iter().enumerate() { loc[v] = i; }
    let verts: Vec<Vec<usize>> = mem.iter().map(|&v| c.verts[v].clone()).collect();
    let mut v_of = vec![0usize; c.vOf.len()];
    for (i, vs) in verts.iter().enumerate() { for &n in vs { v_of[n] = i; } }
    let v_e: Vec<[usize; 2]> = c.vE.iter().filter(|&&[a, b]| loc[a] != usize::MAX && loc[b] != usize::MAX).map(|&[a, b]| [loc[a], loc[b]]).collect();
    let topo: Vec<usize> = c.topo.iter().filter(|&&v| loc[v] != usize::MAX).map(|&v| loc[v]).collect();
    (Ctr { V: mem.len(), verts, vOf: v_of, vE: v_e, topo, acyclic: c.acyclic }, loc)
}

/// raster.js:65-77 — Zeilenbereich je Gruppenphase (Mitglieder inkl. impliziter) auf dem
/// fertigen Raster: {q, g, ord, id, name, color, a, b, mem} — Grundlage für Beschriftungs-Reserven,
/// Band-Geometrie und Regelprüfung.
pub fn gp_rows_of(c: &C, rank: &[usize], gp: Option<&GP>) -> Vec<GpRow> {
    let mut out = Vec::new();
    let Some(gp) = gp else { return out; };
    for (q, f) in gp.phases.iter().enumerate() {
        let mut a = i64::MAX; let mut b = i64::MIN;             // Infinity / -Infinity
        for &n in &f.mem { let k = rank[c.graph.vOf[n]] as i64; a = a.min(k); b = b.max(k); }
        if a <= b { out.push(GpRow { q, g: f.g, ord: f.ord, id: f.id.clone(), name: f.name.clone(), color: f.color.clone(),
                                     a: a as usize, b: b as usize, mem: f.mem.clone() }); }
    }
    out
}

/* ═══ rasterCore (raster.js:83-428) ══════════════════════════════════════ */

/// `removed[]`-Eintrag (raster.js:160/:173): `{pi, ci, cells:[…]}` je Klasse.
struct Removed { pi: usize, ci: usize, cells: Vec<Cell> }

/// `adoptedBy` (raster.js:194): v → 'bound' | Klasse (removed-Eintrag, hier Index).
#[derive(Clone, Copy, PartialEq)]
enum AdoptedBy { Bound, Class(usize) }

/// `bnd[v]` (raster.js:226): `{lo, hi, txt}`
struct Bnd { lo: i64, hi: i64, txt: Vec<String> }

/// Rückgabe von `computeWindows` (raster.js:249-268)
struct Win { low: Vec<i64>, high: Vec<i64>, whyLow: Vec<i64>, whyHigh: Vec<i64>, confL: JsSet<usize>, confH: JsSet<usize> }

/// raster.js:177-181 — `admitted(u, c)`
fn admitted(u: Option<&Unit>, c: &Cell) -> bool {
    let Some(u) = u else { return c.r#type == "gap"; };
    if u.f >= 0 { return c.r#type == "phase" && c.p == u.p as i64 && c.f == u.f; }   // verknüpfte Phasen: phasenerhaltend
    (c.r#type == "period" || c.r#type == "pgap") && c.p == u.p as i64
}
/// raster.js:182 — `admisOf(u, list)`
fn admis_of(u: Option<&Unit>, list: &[Cell]) -> Vec<usize> {
    let mut out = Vec::new();
    for (ci, c) in list.iter().enumerate() { if admitted(u, c) { out.push(ci); } }
    out
}
/// raster.js:187-189 — `admisFlex(pi, fs, list)`: Set der Zellen aller Kandidaten-Phasen, aufsteigend.
fn admis_flex(pi: usize, fs: &[usize], list: &[Cell]) -> Vec<usize> {
    let mut out: JsSet<usize> = JsSet::new();
    for &g in fs { for ci in admis_of(Some(&Unit { p: pi, f: g as i64 }), list) { out.add(ci); } }
    let mut v: Vec<usize> = out.into_iter().collect();
    v.sort();                                                  // `[...out].sort((a,b)=>a-b)` — eindeutige Ganzzahlen
    v
}

/// Zustand des Kerns, soweit ihn `tryAdopt` und die Meldungs-Helfer teilen (raster.js:190-215).
struct Core<'a> {
    m: &'a Model,
    c: &'a Ctr,
    cells: Vec<Cell>,
    eff: Vec<Option<Unit>>,
    admis: Vec<Vec<usize>>,
    problems: Vec<String>,
    adopt: Vec<(usize, Unit)>,
    adoptedBy: JsMap<usize, AdoptedBy>,
}
impl<'a> Core<'a> {
    /// raster.js:195 — `vName(v)`
    fn v_name(&self, v: usize) -> String {
        self.c.verts[v].iter().map(|&x| self.m.nodes[x].name.as_str()).collect::<Vec<&str>>().join("=")
    }
    /// raster.js:196 — `nameOf(u)`
    fn name_of(&self, u: &Unit) -> String {
        if u.f >= 0 { format!("Phase {}", self.m.periods[u.p].phases[u.f as usize].name) }
        else { format!("Periode {}", self.m.periods[u.p].name) }
    }
    /// raster.js:197-200 — `rangeOf(u)`: Zellbereich der Einheit (Phase: Block samt Subphasen), null ohne Zellen
    fn range_of(&self, u: &Unit) -> Option<(usize, usize)> {
        let mut lo = usize::MAX; let mut hi: i64 = -1;          // Infinity / -Infinity
        for (ci, c) in self.cells.iter().enumerate() { if c.p != u.p as i64 { continue; }
            if u.f < 0 || (c.f >= 0 && (c.f == u.f || phase_anc(self.m, u.p, u.f, c.f))) { lo = lo.min(ci); hi = hi.max(ci as i64); } }
        if hi >= 0 && (lo as i64) <= hi { Some((lo, hi as usize)) } else { None }
    }
    /// raster.js:201-215 — nicht zugeordnete SU in eine Einheit aufnehmen, wenn der Zellbereich
    /// [lo,hi] in genau einer Periode liegt: tiefste Phase, deren Block den Bereich ganz enthält,
    /// sonst die Periode
    fn try_adopt(&mut self, v: usize, lo: i64, hi: i64) -> bool {
        let mut ps: JsSet<i64> = JsSet::new();
        let mut ci = lo; while ci <= hi { if self.cells[ci as usize].p >= 0 { ps.add(self.cells[ci as usize].p); } ci += 1; }
        if ps.len() != 1 { return false; }
        let pi = *ps.first().unwrap() as usize; let p = &self.m.periods[pi];
        let mut best = Unit { p: pi, f: -1 }; let mut bestD: usize = 0;
        for (fi, f) in p.phases.iter().enumerate() {
            let r = self.range_of(&Unit { p: pi, f: fi as i64 });
            if let Some((r0, r1)) = r { if (r0 as i64) <= lo && hi <= (r1 as i64) && f.depth > bestD { best = Unit { p: pi, f: fi as i64 }; bestD = f.depth; } }
        }
        let mut out = Vec::new();
        for (ci, c) in self.cells.iter().enumerate() { if (ci as i64) >= lo && (ci as i64) <= hi && admitted(Some(&best), c) { out.push(ci); } }
        if out.is_empty() { return false; }
        self.eff[v] = Some(best.clone()); self.admis[v] = out; self.adopt.push((v, best)); self.adoptedBy.set(v, AdoptedBy::Bound);
        true
    }
}

/// raster.js:83-428 — `rasterCore(m, C, H, oIn, GP, H0)`. Gruppenphasen (GP): das Raster rechnet
/// auf dem um die Zwangskanten GP.rE (echter Vertex → echter Vertex; hull.js, groupPhaseRule)
/// erweiterten Graphen — Layerung, Fenster, Zonen-Sweeps und Straffung halten die Phasenfolge
/// damit wie eine Kante ein. Gezeichnet werden die Zwangskanten nie (die Entities bauen auf C.vE).
/// Ohne Gruppenphasen unverändert. Liefert `Ras` ohne `zgRows` (None) und mit leerem `gpRows`.
pub fn raster_core(m: &Model, c_in: &Ctr, h: HCore<'_>, o: &Params, gp: Option<&GP>, h0: Option<&[Option<Unit>]>) -> Ras {
    // `o = Object.assign({lay:'lp', layW:8, layH:2, layCap:300000, layK:4, layRepair:false}, oIn||{})` —
    // Params trägt alle Felder mit denselben Defaults (types.rs).
    let vEd: &[[usize; 2]] = &c_in.vE;                         // gezeichnete Kanten (ohne Zwangskanten)
    let mut c_owned: Option<Ctr> = None;
    if let Some(gp) = gp { if !gp.rE.is_empty() {
        let mut vEA: Vec<[usize; 2]> = c_in.vE.clone(); vEA.extend(gp.rE.iter().cloned());
        let mut indeg = vec![0i32; c_in.V]; let mut adj: Vec<Vec<usize>> = (0..c_in.V).map(|_| Vec::new()).collect();
        for &[a, b] in &vEA { adj[a].push(b); indeg[b] += 1; }
        let mut q: Vec<usize> = Vec::new(); let mut topoA: Vec<usize> = Vec::new();
        for v in 0..c_in.V { if indeg[v] == 0 { q.push(v); } }
        let mut i = 0; while i < q.len() { let v = q[i]; topoA.push(v);
            for &w in &adj[v] { indeg[w] -= 1; if indeg[w] == 0 { q.push(w); } } i += 1; }
        c_owned = Some(Ctr { V: c_in.V, vE: vEA, topo: topoA, verts: c_in.verts.clone(), vOf: c_in.vOf.clone(), acyclic: c_in.acyclic });
    } }
    let c: &Ctr = c_owned.as_ref().unwrap_or(c_in);
    let V = c.V; let vE = &c.vE; let topo = &c.topo;
    let mut IN: Vec<Vec<usize>> = (0..V).map(|_| Vec::new()).collect(); let mut OUTv: Vec<Vec<usize>> = (0..V).map(|_| Vec::new()).collect();
    for &[a, b] in vE { OUTv[a].push(b); IN[b].push(a); }

    /* (a) globale Layerung ohne Bänder — seit v4.5.0 (Option comps) je Zusammenhangskomponente des Rechengraphen
       (Kanten inkl. Gruppenphasen-Zwangskanten; bei 'auto' verbindet eine komponentenübergreifende Zeitgleich-
       Klasse als ein Vertex ihre Komponenten — gewollte Kopplung): jede Komponente bekommt die volle Breiten-
       schranke (cg) und ihre eigenen Ränge ab 0. `giv` (Vorgabe aus den Daten) bleibt global. */
    let layer = |c: &Ctr, IN: &[Vec<usize>], OUTv: &[Vec<usize>]| -> (Vec<i64>, Option<String>) {
        let topo = &c.topo;
        let mut rank0: Vec<i64>; let mut layMeta: Option<String> = None;
        if o.lay == "cg"      { rank0 = lay_coffman_graham(c, IN, o.layW); }
        else if o.lay == "ns" { rank0 = lay_network_simplex(c, IN, OUTv); }
        else if o.lay == "ilp" {
            let lp = lay_longest_path(c, IN);
            // `Math.max(0,...lp)+1+o.layH`
            let mx = lp.iter().copied().fold(0i64, i64::max);
            let R = lay_ilp(c, IN, OUTv, o.layW, (mx as f64 + 1.0) + o.layH, o.layCap);
            rank0 = R.rank; layMeta = R.msg;
        }
        else if o.lay == "giv" {
            let R = lay_given(m, c, IN, o.layK, o.layRepair);
            rank0 = R.rank; layMeta = R.msg;
        }
        else {
            rank0 = lay_longest_path(c, IN);
            for i in (0..topo.len()).rev() { let v = topo[i];     // Quellen straffen
                if !IN[v].is_empty() { continue; }
                let mut mn = i64::MAX;                             // Infinity
                for &w in &OUTv[v] { mn = mn.min(rank0[w]); }
                if mn != i64::MAX && mn - 1 > rank0[v] { rank0[v] = mn - 1; }
            }
        }
        (rank0, layMeta)
    };
    let comp_of: Vec<usize> = components_of(c);
    let n_comp = comp_of.iter().copied().max().map_or(0, |x| x + 1);
    let split = o.comps && n_comp >= 2 && o.lay != "giv";
    let comp_mem: Vec<Vec<usize>> = { let mut mm: Vec<Vec<usize>> = vec![Vec::new(); n_comp]; for v in 0..V { mm[comp_of[v]].push(v); } mm };
    let mut rank0: Vec<i64>; let mut layMeta: Option<String> = None;
    if !split { let r = layer(c, &IN, &OUTv); rank0 = r.0; layMeta = r.1; }
    else {
        rank0 = vec![0; V];
        let mut metas: Vec<String> = Vec::new();
        for mem in &comp_mem {
            let (sc, _) = sub_ctr(c, mem);
            let mut IN_s: Vec<Vec<usize>> = (0..sc.V).map(|_| Vec::new()).collect(); let mut OUT_s: Vec<Vec<usize>> = (0..sc.V).map(|_| Vec::new()).collect();
            for &[a, b] in &sc.vE { OUT_s[a].push(b); IN_s[b].push(a); }
            let (r, meta) = layer(&sc, &IN_s, &OUT_s);
            for (i, &v) in mem.iter().enumerate() { rank0[v] = r[i]; }
            if let Some(s) = meta { metas.push(s); }
        }
        if !metas.is_empty() { layMeta = Some(metas.join(" · ")); }
    }

    /* (b) Zellfolge aus effektiver Belegung */
    let mut eff: Vec<Option<Unit>> = h.eff.to_vec();          // Kopie: Schranken/Verknüpfungen können Einheiten zuweisen (adopt)
    let eff0: &[Option<Unit>] = h0.unwrap_or(h.eff);           // Grundzustand: Hülle ohne Verknüpfungen
    /* Zeitlosgruppen (seit v4.6.0): die Mitglieder bekommen die gewählte Periode als effektive Einheit (Periodenebene,
       f = −1: alle Zellen der Periode zulässig) und verlassen damit das Lückenband; Kandidaten `zeitlos::period_candidates`
       (Vorgabe `periodId`, sonst Mehrheit der Kanten zu datierten Nachbarn, dann jüngere). Scheitert eine Wahl an der
       Stratigrafie (Fenster leer), kommt die nächste; zuletzt bleibt die Gruppe im Lückenband (Meldung) — Prüfung unten
       nach den Fenstern. Die Zellen der Periode entstehen auch dann, wenn nur Zeitlos-Mitglieder sie belegen. */
    let mut zl: Vec<(usize, Vec<usize>, Vec<usize>, usize)> = Vec::new();   // (Gruppe, Vertices, Kandidaten, gewählter Index)
    let mut zl_notes: Vec<String> = Vec::new();
    for (gi, g) in m.groups.iter().enumerate() {
        if g.zeitlos.is_none() { continue; }
        let mut vs: Vec<usize> = g.members.iter().map(|&n| c.vOf[n]).collect(); vs.sort_unstable(); vs.dedup();
        let cands = crate::zeitlos::period_candidates(m, c, &h.eff, gi);
        if cands.is_empty() { zl_notes.push(format!("Zeitlosgruppe „{}\": keine datierten Nachbarn — bleibt im Lückenband", g.name)); continue; }
        for &v in &vs { eff[v] = Some(Unit { p: cands[0], f: -1 }); }
        zl.push((gi, vs, cands, 0));
    }
    let mut hasP = vec![false; m.periods.len()];
    let mut hasF: Vec<Vec<bool>> = m.periods.iter().map(|p| vec![false; p.phases.len()]).collect();
    for u in eff.iter().flatten() { hasP[u.p] = true;
        let mut x = u.f; while x >= 0 { hasF[u.p][x as usize] = true; x = m.periods[u.p].phases[x as usize].parent; } }
    let mut cellsFull: Vec<Cell> = vec![Cell { r#type: "gap".into(), p: -1, f: -1 }];
    fn act_of(m: &Model, hasF: &[Vec<bool>], pi: usize, par: i64) -> Vec<usize> {
        m.periods[pi].phases.iter().enumerate().filter(|(fi, f)| f.parent == par && hasF[pi][*fi]).map(|(fi, _)| fi).collect()
    }
    /* Phase mit belegten Subphasen (seit v2.6.0): wie die Periode intern
       `Phase, Subphase, Phase, …, Phase` — die 'phase'-Zellen der Mutter
       sind die Lücken für ihre direkt zugeordneten Mitglieder */
    fn emit(cells: &mut Vec<Cell>, m: &Model, hasF: &[Vec<bool>], pi: usize, fi: usize) {
        cells.push(Cell { r#type: "phase".into(), p: pi as i64, f: fi as i64 });
        for ci in act_of(m, hasF, pi, fi as i64) { emit(cells, m, hasF, pi, ci); cells.push(Cell { r#type: "phase".into(), p: pi as i64, f: fi as i64 }); }
    }
    for (pi, _p) in m.periods.iter().enumerate() {
        if !hasP[pi] { continue; }
        let act = act_of(m, &hasF, pi, -1);
        if !act.is_empty() {
            cellsFull.push(Cell { r#type: "pgap".into(), p: pi as i64, f: -1 });
            for fi in act {
                emit(&mut cellsFull, m, &hasF, pi, fi);
                cellsFull.push(Cell { r#type: "pgap".into(), p: pi as i64, f: -1 });
            }
        } else { cellsFull.push(Cell { r#type: "period".into(), p: pi as i64, f: -1 }); }
        cellsFull.push(Cell { r#type: "gap".into(), p: -1, f: -1 });
    }
    /* Verknüpfte Phasen (model.js linkClasses, seit v2.11.0; phasenerhaltend
       seit v2.13.0): jede Klassen-Phase behält ihre Zellen (admitted hält die
       Phase fest, nur flex-Knoten dürfen in mehrere); die Zellen ZWISCHEN den Blöcken zweier verknüpfter Phasen
       (Lücken der Mutter-Phasen, Perioden-Lücke) entfallen. Wer dort stehen
       müsste, ist implizites Mitglied (Hülle, Fall A), wird unten der Klasse
       zugewiesen (Fall A, Verfeinerung) oder rückt über bzw. unter die Zone
       (Fall B). Erzeugt die Verknüpfung dennoch einen Zeitkonflikt, der ohne
       sie nicht bestünde, ist sie nicht abschließbar und wird zurückgewiesen
       (rejectLinks; pipeline.js wiederholt Hülle und Raster ohne sie). */
    let mut cells: Vec<Cell> = cellsFull.clone();
    let mut removed: Vec<Removed> = Vec::new();                // {pi, ci, cells:[…]} je Klasse
    for (pi, p) in m.periods.iter().enumerate() {
        for (ci, fis) in p.linkClasses.iter().enumerate() {
            if fis.len() < 2 { continue; }
            let in_block = |c: &Cell, fi: usize| -> bool { c.p == pi as i64 && c.f >= 0 && (c.f == fi as i64 || phase_anc(m, pi, fi as i64, c.f)) };
            let mut drop: Vec<usize> = Vec::new();
            for i in 0..fis.len() - 1 {
                let mut endA: i64 = -1; let mut startB: i64 = -1;
                for x in 0..cells.len() { if in_block(&cells[x], fis[i]) { endA = x as i64; } }
                for x in 0..cells.len() { if in_block(&cells[x], fis[i + 1]) { startB = x as i64; break; } }
                if endA < 0 || startB < 0 { continue; }
                let mut x = endA + 1; while x < startB { drop.push(x as usize); x += 1; }
            }
            if !drop.is_empty() { removed.push(Removed { pi, ci, cells: drop.iter().map(|&x| cells[x].clone()).collect() });
                for k in (0..drop.len()).rev() { cells.remove(drop[k]); } }
        }
    }
    /* flex: Knoten einer verknüpften Klasse ohne eigene Klassen-Phase (Hülle
       bzw. Fall A unten) — zulässig in den Zellen jeder Kandidaten-Phase; die
       Zone entscheidet, die Zuordnung folgt danach der Zelle */
    let mut flex: Vec<Option<Vec<usize>>> = h.flex.to_vec();   // `H.flex ? H.flex.slice() : new Array(V).fill(null)` — immer vorhanden
    let mut admis: Vec<Vec<usize>> = Vec::with_capacity(V);
    for v in 0..V { admis.push(match (&flex[v], &eff[v]) { (Some(fs), Some(u)) => admis_flex(u.p, fs, &cells), _ => admis_of(eff[v].as_ref(), &cells) }); }
    let mut K = Core { m, c, cells, eff, admis, problems: zl_notes, adopt: Vec::new(), adoptedBy: JsMap::new() };

    /* Datierungsschranken (model.js bounds, seit v2.11.0): Fenster auf der
       Zellfolge. Bezug = Zellbereich der genannten Einheit (Periode: alle
       ihre Zellen; Phase: ihr Block samt Subphasen und Verknüpfung).
       jünger-als: davor; jünger-gleich: bis zu ihrem Ende; älter-als: danach;
       älter-gleich: ab ihrem Anfang. Eine nicht zugeordnete SU, deren
       Fenster keine Lücke mehr enthält, aber in genau einer Periode liegt,
       wird deren Einheit zugewiesen (adopt → H.eff, pipeline.js). Eine
       Schranke, die der Zuordnung, den übrigen Schranken oder (unten) der
       Stratigrafie widerspricht, wird mit Meldung ignoriert. */
    let mut bnd: Vec<Option<Bnd>> = (0..V).map(|_| None).collect();   // {lo, hi, txt}
    if m.bounds.iter().any(|b| b.is_some()) {
        for v in 0..V {
            let mut lo: i64 = 0; let mut hi: i64 = K.cells.len() as i64 - 1; let mut txt: Vec<String> = Vec::new();
            for &n in &c.verts[v] { let Some(b) = &m.bounds[n] else { continue; };
                for (u, key, label) in [(&b.yt, "yt", "jünger als"), (&b.ye, "ye", "jünger/gleich"), (&b.ot, "ot", "älter als"), (&b.oe, "oe", "älter/gleich")] {
                    let Some(u) = u else { continue; };
                    let r = K.range_of(u);
                    let Some((r0, r1)) = r else {
                        K.problems.push(format!("Datierung SU {}: {} {} — Einheit ohne Mitglieder in der Zeichnung, Schranke ignoriert", m.nodes[n].name, label, K.name_of(u)));
                        continue; };
                    let (r0, r1) = (r0 as i64, r1 as i64);
                    if key == "yt" { hi = hi.min(r0 - 1); } else if key == "ye" { hi = hi.min(r1); }
                    else if key == "ot" { lo = lo.max(r1 + 1); } else { lo = lo.max(r0); }
                    txt.push(format!("{} {}", label, K.name_of(u)));
                }
            }
            if txt.is_empty() { continue; }
            if lo > hi { K.problems.push(format!("Datierung {}: Schranken widersprechen einander ({}) — ignoriert", K.v_name(v), txt.join(", "))); continue; }
            let narrowed: Vec<usize> = K.admis[v].iter().copied().filter(|&ci| (ci as i64) >= lo && (ci as i64) <= hi).collect();
            if !narrowed.is_empty() { K.admis[v] = narrowed; bnd[v] = Some(Bnd { lo, hi, txt }); continue; }
            if let Some(u) = K.eff[v].clone() { K.problems.push(format!("Datierung {}: Schranken ({}) widersprechen der Zuordnung {} — ignoriert", K.v_name(v), txt.join(", "), K.name_of(&u))); continue; }
            if K.try_adopt(v, lo, hi) { bnd[v] = Some(Bnd { lo, hi, txt }); continue; }
            K.problems.push(format!("Datierung {}: Fenster ({}) enthält weder eine Lücke noch eine eindeutige Einheit — ignoriert", K.v_name(v), txt.join(", ")));
        }
    }

    /* Fenster [low, high] + Zertifikate (aus zonenSolver.html) */
    let compute_windows = |adm: &Vec<Vec<usize>>, nCells: usize| -> Win {
        let mut low = vec![0i64; V]; let mut high = vec![nCells as i64 - 1; V];
        let mut whyLow = vec![-1i64; V]; let mut whyHigh = vec![-1i64; V];
        let mut confL: JsSet<usize> = JsSet::new(); let mut confH: JsSet<usize> = JsSet::new();
        for &v in topo {
            // PORT-RISK: `adm[v][0]` bei leerer Zulässigkeitsliste wäre `undefined` (NaN-Kaskade);
            // in src/ ausgeschlossen (gap-Zelle 0 bleibt immer, Blöcke werden nie entfernt) → Panik.
            let mut lb = *adm[v].first().expect("computeWindows: admis[v] leer") as i64; let mut why: i64 = -1;
            for &u in &IN[v] { if low[u] > lb { lb = low[u]; why = u as i64; } }
            whyLow[v] = why;
            let cc = adm[v].iter().copied().find(|&x| (x as i64) >= lb);
            match cc { None => { confL.add(v); low[v] = lb; } Some(cc) => { low[v] = cc as i64; } }
        }
        for i in (0..topo.len()).rev() { let v = topo[i];
            let mut ub = *adm[v].last().expect("computeWindows: admis[v] leer") as i64; let mut why: i64 = -1;
            for &w in &OUTv[v] { if high[w] < ub { ub = high[w]; why = w as i64; } }
            whyHigh[v] = why;
            let mut cc: i64 = -1; for &x in &adm[v] { if (x as i64) <= ub { cc = x as i64; } else { break; } }
            if cc < 0 { confH.add(v); high[v] = ub; } else { high[v] = cc; }
        }
        Win { low, high, whyLow, whyHigh, confL, confH }
    };
    let conf_of = |W: &Win| -> JsSet<usize> {
        let mut s: JsSet<usize> = JsSet::new();
        for &v in W.confL.iter() { s.add(v); } for &v in W.confH.iter() { s.add(v); }
        for v in 0..V { if W.low[v] > W.high[v] { s.add(v); } }
        s
    };
    /* Grundzustand ohne Verknüpfungen und Schranken: vorbestehende
       Zeitkonflikte (reine Stratigrafie/Zuordnung) bleiben, wie sie sind */
    let mut rejectLinks: Vec<RejectLink> = Vec::new();
    let mut W = compute_windows(&K.admis, K.cells.len());
    /* Zeitlosgruppen: Perioden-Wahl gegen die Stratigrafie prüfen (s. o.) */
    if !zl.is_empty() {
        let conflict = |W: &Win, vs: &[usize]| vs.iter().any(|&v| W.low[v] > W.high[v] || W.confL.has(&v) || W.confH.has(&v));
        for item in zl.iter_mut() {
            while conflict(&W, &item.1) {
                item.3 += 1;
                if item.3 < item.2.len() {
                    for &v in &item.1 { K.eff[v] = Some(Unit { p: item.2[item.3], f: -1 }); K.admis[v] = admis_of(K.eff[v].as_ref(), &K.cells); }
                    W = compute_windows(&K.admis, K.cells.len());
                } else {
                    for &v in &item.1 { K.eff[v] = h.eff[v].clone(); K.admis[v] = admis_of(K.eff[v].as_ref(), &K.cells); }
                    K.problems.push(format!("Zeitlosgruppe „{}\": passt in keine Periode ({}) — bleibt im Lückenband", m.groups[item.0].name,
                        item.2.iter().map(|&p| m.periods[p].name.clone()).collect::<Vec<_>>().join(", ")));
                    W = compute_windows(&K.admis, K.cells.len()); break;
                }
            }
        }
        /* gewählte Periode in die Hülle übernehmen (pipeline: H.eff, implicit) — Bänder, R4/R6/R7 sehen die Mitglieder
           als Angehörige der Periode */
        for item in &zl { if item.3 < item.2.len() { for &v in &item.1 { K.adopt.push((v, Unit { p: item.2[item.3], f: -1 })); } } }
    }
    if !removed.is_empty() || bnd.iter().any(|b| b.is_some()) {
        let mut admisBase: Vec<Vec<usize>> = Vec::with_capacity(V); for v in 0..V { admisBase.push(admis_of(eff0[v].as_ref(), &cellsFull)); }
        let confBase = conf_of(&compute_windows(&admisBase, cellsFull.len()));
        for _it in 0..=V {
            let mut changed = false; let mut stop = false;
            for &v in conf_of(&W).iter() {
                if confBase.has(&v) { continue; }
                /* 1) Schranke der SU selbst: Zuweisung im kanten-zulässigen Bereich
                   versuchen (nicht zugeordnete SU), sonst Schranke fallen lassen */
                if let Some(b) = &bnd[v] {
                    let mut lb = b.lo; let mut ub = b.hi;
                    for &u in &IN[v] { lb = lb.max(W.low[u]); }
                    for &w in &OUTv[v] { ub = ub.min(W.high[w]); }
                    if eff0[v].is_none() && !K.adoptedBy.has(&v) && lb <= ub && K.try_adopt(v, lb, ub) { changed = true; break; }
                    K.problems.push(format!("Datierung {}: Schranken ({}) widersprechen der Stratigrafie — ignoriert", K.v_name(v), b.txt.join(", ")));
                    if K.adoptedBy.get(&v) == Some(&AdoptedBy::Bound) { K.eff[v] = h.eff[v].clone(); K.adopt.retain(|(x, _)| *x != v); K.adoptedBy.delete(&v); }
                    K.admis[v] = match (&flex[v], &K.eff[v]) { (Some(fs), Some(u)) => admis_flex(u.p, fs, &K.cells), _ => admis_of(K.eff[v].as_ref(), &K.cells) };
                    bnd[v] = None; changed = true; break;
                }
                /* 2) Verknüpfung: Zwischenknoten der Klasse zuweisen (Mutter-Phase
                   oder Periode der Klassen-Phasen), sonst Verknüpfung verwerfen */
                let u = K.eff[v].clone();
                let ab = K.adoptedBy.get(&v).copied();         // vom Raster in eine Klasse aufgenommen → diese Klasse
                let mut rm: Option<usize> = match ab { Some(AdoptedBy::Class(i)) => Some(i),
                    _ => removed.iter().position(|r| r.cells.iter().any(|cc| admitted(u.as_ref(), cc))) };
                if rm.is_none() { if let Some(uh) = &h.eff[v] { if uh.f >= 0 { let L = m.periods[uh.p].phases[uh.f as usize].link;
                    if L >= 0 { rm = removed.iter().position(|r| r.pi == uh.p && r.ci as i64 == L); } } } }
                let Some(rmi) = rm else { continue; };
                let rm = &removed[rmi];
                let fis = &m.periods[rm.pi].linkClasses[rm.ci];   // `rep=fis[0]` im JS ungenutzt
                /* verfeinerbar: Periode oder Mutter-Phase einer Klassen-Phase — wer
                   schon in der Klasse ist (explizit oder über die Hülle) und trotzdem
                   im Konflikt steht, macht die Verknüpfung unabschließbar */
                let refinable = match &u { Some(u) => u.p == rm.pi && !fis.iter().any(|&g| g as i64 == u.f)
                    && (u.f < 0 || fis.iter().any(|&g| phase_anc(m, rm.pi, u.f, g as i64))), None => false };
                /* phasenerhaltend: nur Klassen-Phasen unter der eigenen Einheit
                   (Periode: alle — welche, entscheidet die Zone) */
                let cand: Vec<usize> = if refinable { let u = u.as_ref().unwrap();
                    fis.iter().copied().filter(|&g| u.f < 0 || phase_anc(m, rm.pi, u.f, g as i64)).collect() } else { Vec::new() };
                let out: Vec<usize> = if !cand.is_empty() && !K.adoptedBy.has(&v) { admis_flex(rm.pi, &cand, &K.cells) } else { Vec::new() };
                if !out.is_empty() { let unit = Unit { p: rm.pi, f: cand[0] as i64 };
                    K.eff[v] = Some(unit.clone()); K.admis[v] = out; flex[v] = if cand.len() > 1 { Some(cand) } else { None };
                    K.adopt.push((v, unit)); K.adoptedBy.set(v, AdoptedBy::Class(rmi)); changed = true; break; }
                rejectLinks.push(RejectLink { pi: rm.pi, ci: rm.ci, why: format!("{} ({}) geriete in einen Zeitkonflikt", K.v_name(v), u_name(m, h.eff[v].as_ref())) });
                stop = true; break;
            }
            if stop || !changed { break; }
            W = compute_windows(&K.admis, K.cells.len());
        }
    }
    let Win { low, high, whyLow, whyHigh, confL, confH } = W;
    let Core { cells, mut eff, admis, mut problems, mut adopt, .. } = K;
    let v_name = |v: usize| -> String { c.verts[v].iter().map(|&x| m.nodes[x].name.as_str()).collect::<Vec<&str>>().join("=") };
    let e_name = |v: usize, eff: &Vec<Option<Unit>>| -> String {
        u_name(m, eff[v].as_ref()) + if eff[v].is_some() && h.implicit[v] { " (implizit)" } else { "" } };
    let c_name = |ci: i64| -> String {
        if ci < 0 || ci >= cells.len() as i64 { return format!("Zelle {}", ci); }   // `cells[ci]` undefined
        let cc = &cells[ci as usize];
        if cc.r#type == "phase" { return format!("Phase {}", m.periods[cc.p as usize].phases[cc.f as usize].name)
            + if cells.iter().any(|x| x.p == cc.p && x.f >= 0 && m.periods[cc.p as usize].phases[x.f as usize].parent == cc.f) { " (zwischen Subphasen)" } else { "" }; }
        if cc.r#type == "period" { return format!("Periode {}", m.periods[cc.p as usize].name); }
        if cc.r#type == "pgap" { return format!("Periode {} (zwischen Phasen)", m.periods[cc.p as usize].name); }
        let mut i = ci - 1; while i >= 0 { if cells[i as usize].p >= 0 { return format!("Lücke nach {}", m.periods[cells[i as usize].p as usize].name); } i -= 1; }
        "Lücke vor der ersten Periode".to_string() };
    let root = |v: usize, why: &Vec<i64>, eff: &Vec<Option<Unit>>| -> i64 { let mut r = why[v];
        while r >= 0 && eff[r as usize].is_none() && why[r as usize] >= 0 { r = why[r as usize]; }
        r };
    let mut seenConf: JsSet<usize> = JsSet::new();
    for &v in confL.iter() { seenConf.add(v);
        let r = root(v, &whyLow, &eff);
        problems.push(format!("Zeitkonflikt: {} ({}) — ", v_name(v), e_name(v, &eff))
            + &(if r >= 0 { format!("{} ({}) erzwingt ≥ „{}\"", v_name(r as usize), e_name(r as usize, &eff), c_name(low[v])) } else { format!("Vorfahren erzwingen ≥ „{}\"", c_name(low[v])) })
            + &format!(", eigene Zone endet bei „{}\"", c_name(admis[v][admis[v].len() - 1] as i64)));
    }
    for &v in confH.iter() { if seenConf.has(&v) { continue; } seenConf.add(v);
        let r = root(v, &whyHigh, &eff);
        problems.push(format!("Zeitkonflikt: {} ({}) — ", v_name(v), e_name(v, &eff))
            + &(if r >= 0 { format!("{} ({}) erzwingt ≤ „{}\"", v_name(r as usize), e_name(r as usize, &eff), c_name(high[v])) } else { format!("Nachfahren erzwingen ≤ „{}\"", c_name(high[v])) })
            + &format!(", eigene Zone beginnt bei „{}\"", c_name(admis[v][0] as i64)));
    }
    for v in 0..V {
        if seenConf.has(&v) || low[v] <= high[v] { continue; }
        seenConf.add(v);
        let ra = root(v, &whyLow, &eff); let rb = root(v, &whyHigh, &eff);
        problems.push(format!("Zeitkonflikt: {} ({}) eingeklemmt — ", v_name(v), e_name(v, &eff))
            + &format!("{} ⇒ ≥ „{}\", ", if ra >= 0 { format!("{} ({})", v_name(ra as usize), e_name(ra as usize, &eff)) } else { "Vorfahren".to_string() }, c_name(low[v]))
            + &format!("{} ⇒ ≤ „{}\"", if rb >= 0 { format!("{} ({})", v_name(rb as usize), e_name(rb as usize, &eff)) } else { "Nachfahren".to_string() }, c_name(high[v])));
    }

    /* Zonen-Zuweisung: Start = low, Median-Sweeps im Fenster (zonenSolver) */
    let mut z = vec![0usize; V]; let mut fixed = vec![false; V];
    for v in 0..V {
        if confL.has(&v) { z[v] = (cells.len() as i64 - 1).min(low[v].max(0)) as usize; fixed[v] = true; }
        else if low[v] > high[v] { z[v] = low[v] as usize; fixed[v] = true; }   // low[v] = zulässige Zelle (kein confL)
        else { z[v] = low[v] as usize; }
    }
    let topo_rev: Vec<usize> = topo.iter().rev().copied().collect();
    for it in 0..10 {
        let mut changed = false;
        let seq: &Vec<usize> = if it % 2 == 1 { &topo_rev } else { topo };
        for &v in seq {
            if fixed[v] || admis[v].len() < 2 { continue; }
            let mut lb2 = low[v]; let mut ub2 = high[v];
            for &u in &IN[v]   { lb2 = lb2.max(z[u] as i64); }
            for &w in &OUTv[v] { ub2 = ub2.min(z[w] as i64); }
            let mut best = z[v] as i64; let mut bestC = i64::MAX;   // Infinity-Sentinel
            for &cc in &admis[v] { let cc = cc as i64;
                if cc < lb2 || cc > ub2 { continue; }
                let mut s: i64 = 0;
                for &u in &IN[v]   { s += (cc - z[u] as i64).abs(); }
                for &w in &OUTv[v] { s += (cc - z[w] as i64).abs(); }
                if s < bestC || (s == bestC && (cc - z[v] as i64).abs() < (best - z[v] as i64).abs()) { bestC = s; best = cc; }
            }
            if bestC < i64::MAX && best != z[v] as i64 { z[v] = best as usize; changed = true; }
        }
        if !changed { break; }
    }

    /* flex-Knoten verknüpfter Klassen: Zuordnung = Phase der Zelle */
    for v in 0..V {
        let (Some(fs), Some(u)) = (&flex[v], &eff[v]) else { continue; };
        let cc = &cells[z[v]];
        if cc.p != u.p as i64 || !fs.iter().any(|&g| g as i64 == cc.f) { continue; }
        let unit = Unit { p: cc.p as usize, f: cc.f };
        eff[v] = Some(unit.clone()); adopt.retain(|(x, _)| *x != v); adopt.push((v, unit));
    }

    /* (c) Schnitte: Ränge je Zelle aus rank0 nachnummeriert + Straffung */
    let mut lr = vec![0i64; V];
    /* je Zelle — mit Option comps je (Zelle, Komponente): die Ränge einer Komponente werden für sich verdichtet */
    let n_grp = if split { n_comp } else { 1 };
    let renumber = |lr: &mut Vec<i64>, z: &Vec<usize>| {
        let mut perCell: Vec<Vec<usize>> = (0..cells.len() * n_grp).map(|_| Vec::new()).collect();
        for v in 0..V { perCell[z[v] * n_grp + if split { comp_of[v] } else { 0 }].push(v); }
        for vs in &perCell {
            if vs.is_empty() { continue; }
            // `[...new Set(vs.map(v=>lr[v]))].sort((a,b)=>a-b)` — eindeutige Ganzzahlen aufsteigend
            let mut rs: Vec<i64> = vs.iter().map(|&v| lr[v]).collect(); rs.sort(); rs.dedup();
            let at = |r: i64| -> i64 { rs.binary_search(&r).unwrap() as i64 };   // jeder Wert ist enthalten
            for &v in vs { lr[v] = at(lr[v]); }
        }
    };
    for v in 0..V { lr[v] = rank0[v]; }
    renumber(&mut lr, &z);
    for i in (0..topo.len()).rev() { let v = topo[i];         // zell-interne Quellen straffen
        let mut hasPred = false;
        for &u in &IN[v] { if z[u] == z[v] { hasPred = true; break; } }
        if hasPred { continue; }
        let mut mn = i64::MAX;
        for &w in &OUTv[v] { if z[w] == z[v] { mn = mn.min(lr[w]); } }
        if mn != i64::MAX && mn - 1 > lr[v] { lr[v] = mn - 1; }
    }
    renumber(&mut lr, &z);
    /* seit v3.11.0 auch, wenn das ILP auf Longest-Path ausgewichen ist (layMeta „… Longest-Path verwendet"): bisher
       prüfte die Bedingung den ANGEFORDERTEN Layerer, cellPack blieb dann stumm (zwei Testprojekte mit lay:'ilp') */
    /* seit v3.14.1 auch bei 'ns': Network Simplex minimiert die Kantenlängen global; nach dem Schnitt in Zellen
       bleiben davon nur verstreute Ränge je Zelle (Reissbrett220: 69 statt 36 Ebenen, test_1: 238 statt 97) —
       die y-Kompaktierung kann Ebenen nicht zusammenlegen, nur Kanäle schmälern. pack_cells übernimmt eine Zelle
       ohnehin nur, wenn sie nicht höher und die Zeichnung nicht breiter wird. */
    let eff_lp = o.lay == "lp" || o.lay == "cg" || o.lay == "ns" || layMeta.as_deref().map_or(false, |s| s.contains("Longest-Path verwendet"));
    if o.cellPack && eff_lp {
        if !split { pack_cells(c, &cells, &z, &mut lr, &IN, &OUTv, vEd, topo, o, h.zg_row); }
        else {
            /* je Komponente auf ihrem Teilgraphen: eigene Breitenschranke (breiteste eigene Zeile), eigene Zeilen je
               Zelle; die Zellhöhe ist unten das Maximum über die Komponenten */
            for mem in &comp_mem {
                let (sc, loc) = sub_ctr(c, mem);
                let mut IN_s: Vec<Vec<usize>> = (0..sc.V).map(|_| Vec::new()).collect(); let mut OUT_s: Vec<Vec<usize>> = (0..sc.V).map(|_| Vec::new()).collect();
                for &[a, b] in &sc.vE { OUT_s[a].push(b); IN_s[b].push(a); }
                let vEd_s: Vec<[usize; 2]> = vEd.iter().filter(|&&[a, b]| loc[a] != usize::MAX && loc[b] != usize::MAX).map(|&[a, b]| [loc[a], loc[b]]).collect();
                let z_s: Vec<usize> = mem.iter().map(|&v| z[v]).collect();
                let mut lr_s: Vec<i64> = mem.iter().map(|&v| lr[v]).collect();
                let zg_s: Option<Vec<bool>> = h.zg_row.map(|r| mem.iter().map(|&v| r[v]).collect());
                pack_cells(&sc, &cells, &z_s, &mut lr_s, &IN_s, &OUT_s, &vEd_s, &sc.topo, o, zg_s.as_deref());
                for (i, &v) in mem.iter().enumerate() { lr[v] = lr_s[i]; }
            }
        }
        renumber(&mut lr, &z);
    }
    let mut cellH = vec![0usize; cells.len()];
    for v in 0..V { cellH[z[v]] = cellH[z[v]].max((lr[v] + 1) as usize); }
    let mut cellOff = vec![0usize; cells.len()];
    let mut acc = 0usize;
    for ci in 0..cells.len() { cellOff[ci] = acc; acc += cellH[ci]; }
    let L = acc.max(1);
    let mut rank = vec![0usize; V];
    for v in 0..V { rank[v] = cellOff[z[v]] + lr[v] as usize; }
    let mut cellOfLayer = vec![0usize; L];
    for ci in 0..cells.len() { for k in cellOff[ci]..cellOff[ci] + cellH[ci] { cellOfLayer[k] = ci; } }
    Ras { cells, cellOf: z, admis, low, high, problems, layMeta, rank0, rank, L, cellH, cellOff, cellOfLayer,
          zgRows: None, gpRows: Vec::new(), adopt, rejectLinks }
}

/* ── Zell-Layerung (Option cellPack, seit v2.12.0, nur lay 'lp'/'cg') ────
   Die Ränge je Zelle stammen aus der globalen Layerung und sind nur
   nachnummeriert: Knoten ohne Beziehung innerhalb der Zelle blieben auf
   verschiedenen Ebenen, nur weil ihre globalen Ränge verschieden waren —
   die Bänder wurden unnötig hoch. Hier wird jede Zelle neu geschichtet,
   nur nach zellinternen Kanten (inkl. Zwangskanten der Gruppenphasen):
   Knoten in der bisherigen Reihenfolge (Rang, dann topologisch) auf die
   oberste zulässige Zeile, die noch Breite frei hat; danach zellinterne
   Quellen wie bisher straffen (bis über den obersten Nachfolger).
   Breite je Zelle: die größte Zeilenbreite (Binärsuche), bei der Knoten +
   Dummies keiner Zeile die breiteste Ebene der bisherigen Schichtung
   übersteigen (Dummies exakt gezählt), mindestens die breiteste bisherige
   Zeile der Zelle — damit landet kein
   Knoten tiefer als bisher. Zeitgleich-Klassen mit eigener Zeile (zg
   'cell'/'cellEach') zählen nicht zur Breite; eine Zelle wird nur
   übernommen, wenn sie samt dieser Zeilen nicht höher wird. */
pub fn pack_cells(c: &Ctr, cells: &[Cell], z: &[usize], lr: &mut Vec<i64>, IN: &[Vec<usize>], OUTv: &[Vec<usize>],
                  vEd: &[[usize; 2]], topo: &[usize], o: &Params, zg_row: Option<&[bool]>) {
    let V = c.V; let nC = cells.len();
    let zgOwn = o.zg == "cell" || o.zg == "cellEach" || o.zg == "auto"; let each = o.zg == "cellEach" || o.zg == "auto";
    let isZg = |v: usize| -> bool { zgOwn && c.verts[v].len() > 1 && zg_row.map_or(true, |r| r[v]) };
    let wt = |v: usize| -> f64 { if isZg(v) { 0.0 } else { c.verts[v].len() as f64 } };
    let mut pos = vec![0i32; V]; for (i, &v) in topo.iter().enumerate() { pos[v] = i as i32; }
    let mut hC = vec![0i64; nC];
    for v in 0..V { hC[z[v]] = hC[z[v]].max(lr[v] + 1); }
    let mut off = vec![0i64; nC]; let mut L0: i64 = 0;
    for ci in 0..nC { off[ci] = L0; L0 += hC[ci]; }
    /* bisherige Breite je Ebene (Knoten + Dummies) und Kanten je Zelle */
    let mut wk = vec![0.0f64; (L0 + 1) as usize]; let mut dd = vec![0.0f64; (L0 + 2) as usize];
    let mut tc = vec![0.0f64; nC + 1];
    for v in 0..V { wk[(off[z[v]] + lr[v]) as usize] += wt(v); }
    for &[a, b] in vEd {
        let ka = off[z[a]] + lr[a]; let kb = off[z[b]] + lr[b]; let k1 = ka.min(kb); let k2 = ka.max(kb);
        if k2 > k1 + 1 { dd[(k1 + 1) as usize] += 1.0; dd[k2 as usize] -= 1.0; }
        let c1 = z[a].min(z[b]); let c2 = z[a].max(z[b]);
        if c2 > c1 + 1 { tc[c1 + 1] += 1.0; tc[c2] -= 1.0; }
    }
    let mut Wmax = 0.0f64; let mut run = 0.0f64;
    for k in 0..L0 as usize { run += dd[k]; Wmax = Wmax.max(wk[k] + run); }
    let mut perCell: Vec<Vec<usize>> = (0..nC).map(|_| Vec::new()).collect();
    for v in 0..V { perCell[z[v]].push(v); }
    let mut edgesOf: Vec<Vec<[usize; 2]>> = (0..nC).map(|_| Vec::new()).collect();   // Kanten mit einem Ende in der Zelle
    for e in vEd { edgesOf[z[e[0]]].push(*e); if z[e[1]] != z[e[0]] { edgesOf[z[e[1]]].push(*e); } }
    let mut thr = 0.0f64;
    for ci in 0..nC {
        thr += tc[ci];                                         // Kanten, die die Zelle ganz durchlaufen
        let vs = &mut perCell[ci];
        if vs.len() < 2 { continue; }
        let mut rowMax = 0.0f64; let mut sumW = 0.0f64;
        for k in off[ci]..off[ci] + hC[ci] { rowMax = rowMax.max(wk[k as usize]); }
        for &v in vs.iter() { sumW += wt(v); }
        vs.sort_by(|&x, &y| lr[x].cmp(&lr[y]).then(pos[x].cmp(&pos[y])));   // `lr[x]-lr[y] || pos[x]-pos[y]` — total (pos eindeutig)
        let vs: &Vec<usize> = vs;
        /* Schichtung bei Zeilenbreite cap (nur Knoten) */
        let pack = |cap: f64| -> JsMap<usize, i64> {
            let mut r: JsMap<usize, i64> = JsMap::new(); let mut rowW: Vec<f64> = Vec::new(); let mut rowZg: Vec<Option<i64>> = Vec::new();   // rowZg: bisherige Zeile der Klassen in der neuen (Sammelzeile)
            let row_w = |rowW: &Vec<f64>, k: i64| -> f64 { rowW.get(k as usize).copied().unwrap_or(0.0) };   // `rowW[k]||0`
            let row_zg = |rowZg: &Vec<Option<i64>>, k: i64| -> Option<i64> { rowZg.get(k as usize).copied().flatten() };
            let fits = |rowW: &Vec<f64>, rowZg: &Vec<Option<i64>>, v: usize, k: i64, w: f64| -> bool {
                (w == 0.0 || row_w(rowW, k) + w <= cap)
                && !(zgOwn && !each && isZg(v) && row_zg(rowZg, k).is_some() && row_zg(rowZg, k) != Some(lr[v])) };
            let put = |r: &mut JsMap<usize, i64>, rowW: &mut Vec<f64>, rowZg: &mut Vec<Option<i64>>, v: usize, k: i64, w: f64| {
                r.set(v, k); let ku = k as usize;
                if rowW.len() <= ku { rowW.resize(ku + 1, 0.0); } rowW[ku] = row_w(rowW, k) + w;
                if zgOwn && !each && isZg(v) { if rowZg.len() <= ku { rowZg.resize(ku + 1, None); } rowZg[ku] = Some(lr[v]); } };
            for &v in vs {
                let mut k: i64 = 0;
                for &u in &IN[v] { if z[u] == ci { if let Some(&ru) = r.get(&u) { k = k.max(ru + 1); } } }
                let w = wt(v);
                while !fits(&rowW, &rowZg, v, k, w) { k += 1; }
                put(&mut r, &mut rowW, &mut rowZg, v, k, w);
            }
            for i in (0..vs.len()).rev() { let v = vs[i];     // zellinterne Quellen straffen
                if IN[v].iter().any(|&u| z[u] == ci) { continue; }
                let mut mn = i64::MAX;                         // Infinity
                for &x in &OUTv[v] { if z[x] == ci { mn = mn.min(*r.get(&x).expect("pack: Nachfolger in der Zelle ohne Zeile")); } }
                if mn == i64::MAX { continue; }
                let w = wt(v); let k0 = *r.get(&v).unwrap();   // v wurde oben gesetzt
                let mut t = mn - 1; while t > k0 { if fits(&rowW, &rowZg, v, t, w) { rowW[k0 as usize] -= w; put(&mut r, &mut rowW, &mut rowZg, v, t, w); break; } t -= 1; }
            }
            r
        };
        /* exakte Breite der Zelle bei Rängen get: Knoten + Dummies je Zeile
           (durchlaufende Kanten, Kanten von oben bis zum Knoten, vom Knoten
           nach unten, zellinterne dazwischen) */
        let width = |get: &dyn Fn(usize) -> i64| -> f64 {
            let mut H: i64 = 0; for &v in vs { H = H.max(get(v) + 1); }
            let mut d = vec![0.0f64; (H + 1) as usize]; let mut rw = vec![0.0f64; H as usize];
            for &v in vs { rw[get(v) as usize] += wt(v); }
            for &[a, b] in &edgesOf[ci] {
                if z[a] == ci && z[b] == ci { let x = get(a); let y = get(b); let lo = x.min(y); let hi = x.max(y);
                    if hi > lo + 1 { d[(lo + 1) as usize] += 1.0; d[hi as usize] -= 1.0; } continue; }
                let inn = if z[a] == ci { a } else { b }; let oth = if inn == a { b } else { a }; let k = get(inn);
                if z[oth] < ci { if k > 0 { d[0] += 1.0; d[k as usize] -= 1.0; } }
                else if k + 1 < H { d[(k + 1) as usize] += 1.0; d[H as usize] -= 1.0; }
            }
            let mut mx = 0.0f64; let mut run = 0.0f64;
            for k in 0..H as usize { run += d[k]; mx = mx.max(rw[k] + run + thr); }
            mx
        };
        /* größte Zeilenbreite, bei der die Zelle nicht breiter wird als die
           breiteste Ebene ohne Option (Wmax); mindestens die breiteste
           bisherige Zeile der Zelle (kein Knoten tiefer als bisher) */
        let mut best = pack(rowMax); let mut lo = rowMax; let mut hi = sumW;
        while hi - lo > 0.5 {
            let mid = ((lo + hi) / 2.0).ceil(); let r2 = pack(mid);
            if width(&|v| *r2.get(&v).unwrap()) <= Wmax { best = r2; lo = mid; } else { hi = mid - 1.0; }
        }
        let r = best;
        let height = |get: &dyn Fn(usize) -> i64| -> i64 { let mut rows: JsMap<i64, (i64, i64)> = JsMap::new();   // {zg, ot}
            for &v in vs { let k = get(v); let e = rows.entry_or_insert_with(k, || (0, 0));
                if isZg(v) { e.0 += 1; } else { e.1 += 1; } }
            let mut h: i64 = 0; for (_, e) in rows.iter() { h += (if each { e.0 } else if e.0 > 0 { 1 } else { 0 }) + (if e.1 > 0 || e.0 == 0 { 1 } else { 0 }); }
            h };
        if height(&|v| *r.get(&v).unwrap()) <= height(&|v| lr[v]) { for &v in vs { lr[v] = *r.get(&v).unwrap(); } }
    }
}
