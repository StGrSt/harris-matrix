//! Port von src/xcoords.js (v3.1.1) — bitidentisch.
//!
//! Stufe „X-Koordinaten": rekursive starre Blöcke (zonenSolver), alle `xmeth` außer `bk`
//! (prio / med / omega / naiv), Schwerpunkt-Nachrücken `xSnap`/`xSnapT`/`xSwap`, Rahmen-
//! Mindestbreite, Y je Ebene. Am Dateiende: vorübergehende Kopien der geometry.js-Helfer
//! (`labelOpts`, `nestHeight`, `nestInner`, `layerNeeds`, `applyMinWidths`, `phaseAnc`) und
//! von `medianKey` (sortkeys.js), bis geometry.rs / sortkeys.rs fertig sind.

#![allow(non_snake_case)]

use crate::constants::*;
use crate::jscoll::JsSet;
use crate::jsmath::{js_max, js_min};
use crate::types::*;
use std::collections::HashMap;

/// `RT_TS = 3*MR+1` (routingOrtho.js:24) — Wunschabstand zwischen Spuren; hier für die
/// Auftrennungsbreite der Dummies (xcoords.js:10, xcoordsBK.js:17).
pub const RT_TS: f64 = 3.0 * MR + 1.0;

/// Entity-Breite (xcoords.js:8-11 / xcoordsBK.js:15-18): Knoten `n·NW+(n−1)·ZGAP`,
/// Dummy `DW + ((split||1)−1)·RT_TS`, Rand 0.
pub fn w_of(C: &C, ents: &[Entity], ei: usize) -> f64 {
    let e = &ents[ei];
    if e.kind == "v" {
        // PORT: e.v ist bei kind 'v' immer gesetzt (entities.js:48)
        let n = C.graph.verts[e.v.unwrap()].len();
        return (n as f64) * NW + ((n as f64) - 1.0) * ZGAP;
    }
    if e.kind == "d" {
        // `(e.split||1)-1`: split 0/undefined → 1
        let sp = match e.split { Some(s) if s != 0 => s, _ => 1 };
        return DW + ((sp as f64) - 1.0) * RT_TS;
    }
    0.0
}

/* ── Stufe 6: X-Koordinaten — rekursive starre Blöcke (zonenSolver) ────
   x-Koordinaten einmal, zuletzt, global; Lanes sind unsichtbare Blöcke
   mit schmalem Innenabstand. */

/// Variable des Lösers (xcoords.js:38): `id` = 'e'+ei bzw. 'g'+gi.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
enum VarId { E(usize), G(usize) }

#[derive(Clone, Debug)]
struct Var { id: VarId, w: f64, x: f64, multi: bool, set: bool }

struct Row { #[allow(dead_code)] k: usize, row: Vec<usize> }

/// Zeilen + Variablen eines Containers (xcoords.js:45)
struct RowsVars { rows: Vec<Row>, vars: Vec<Var>, var_idx: std::collections::HashMap<VarId, usize> }

/// Zeilen-Element (xcoords.js:23/:26): `{t:'g', gi}` oder `{t:'e', ei}`
#[derive(Clone, Copy)]
enum Item { G(usize), E(usize) }

/// `Array.prototype.indexOf` für Zahlen-Arrays (−1 = nicht enthalten)
fn index_of(row: &[usize], x: usize) -> i64 {
    row.iter().position(|&y| y == x).map(|i| i as i64).unwrap_or(-1)
}

struct Ctx<'a> {
    C: &'a C,
    Ent: &'a Ent,
    Ord: &'a Fin,
    eg: &'a [EgGroup],
    L: usize,
    xmeth: &'a str,
    xsweeps: usize,
    gW: Vec<f64>,
    X: Vec<f64>,
    gX: Vec<f64>,
}

impl<'a> Ctx<'a> {
    fn pad_of(&self, gi: usize) -> f64 { if self.eg[gi].lane || self.eg[gi].comp { LPAD } else if self.eg[gi].zgBlock { 0.0 } else { PADG } }
    fn w_of(&self, ei: usize) -> f64 { w_of(self.C, &self.Ent.ents, ei) }

    /// xcoords.js:17-29
    fn items_of(&self, container: i64, k: usize) -> Vec<Item> {
        let ents = &self.Ent.ents;
        let row = &self.Ord.order[k];
        let mut out = Vec::new();
        let (start, end): (i64, i64) = if container < 0 { (0, row.len() as i64) } else {
            let b = self.Ent.gBorder[container as usize].as_ref().unwrap(); // PORT: Container mit Rand (Aufrufer prüft)
            (index_of(row, b.bl[k - b.a]) + 1, index_of(row, b.br[k - b.a]))
        };
        let mut i = start;
        while i < end {
            let e = &ents[row[i as usize]];
            if e.kind == "bl" {
                let g = e.g.unwrap();
                out.push(Item::G(g));
                let bg = self.Ent.gBorder[g].as_ref().unwrap(); // PORT: 'bl' existiert nur mit gBorder
                i = index_of(row, bg.br[k - bg.a]);
            } else if e.kind == "br" { /* übersprungen */ }
            else { out.push(Item::E(row[i as usize])); }
            i += 1;
        }
        out
    }

    /* Zeilen + Variablen eines Containers (Blöcke = eine Variable über alle
       Ebenen). Von Messung und Löser gemeinsam genutzt. */
    fn rows_vars(&self, container: i64) -> RowsVars {
        let span: [usize; 2] = if container < 0 { [0, self.L - 1] } else {
            let b = self.Ent.gBorder[container as usize].as_ref().unwrap();
            [b.a, b.b]
        };
        let mut rows = Vec::new();
        let mut var_idx = std::collections::HashMap::new();
        let mut vars: Vec<Var> = Vec::new();
        let mut mk_var = |id: VarId, w: f64, multi: bool| -> usize {
            if let Some(&i) = var_idx.get(&id) { return i; }
            let i = vars.len(); var_idx.insert(id, i);
            vars.push(Var { id, w, x: 0.0, multi, set: false }); i
        };
        for k in span[0]..=span[1] {
            let its = self.items_of(container, k);
            let row: Vec<usize> = its.iter().map(|it| match *it {
                Item::E(ei) => mk_var(VarId::E(ei), self.w_of(ei), false),
                Item::G(gi) => mk_var(VarId::G(gi), self.gW[gi], true),
            }).collect();
            rows.push(Row { k, row });
        }
        RowsVars { rows, vars, var_idx }
    }
}

/// `sep=(a,b)=>(vars[a].w+vars[b].w)/2+GX` (xcoords.js:94/:102)
#[inline]
fn sep(vars: &[Var], a: usize, b: usize) -> f64 { (vars[a].w + vars[b].w) / 2.0 + GX }

/* Linksbündige Fixpunkt-Packung; Rückgabe: rechte Außenkante.
   Dieselbe Packung misst die Blockbreite und initialisiert den Löser —
   damit ist die Startlage im Block per Konstruktion machbar (Ansatz 3/4
   maßen nur die breiteste Zeile; zeilenübergreifend ausgerichtete
   Sub-Blöcke brauchen mehr, die Startpackung lief über den Rand und
   Rahmen ragten aus ihrer Muttergruppe: die R4/R11-Restfehler). */
fn pack_rows(rows: &[Row], vars: &mut [Var], lo: f64) -> f64 {
    for v in vars.iter_mut() { v.set = false; v.x = 0.0; }
    for r in rows {
        let mut cur = lo;
        for &vi in &r.row {
            let want = cur + vars[vi].w / 2.0;
            if !vars[vi].set { vars[vi].x = want; vars[vi].set = true; }
            cur = js_max(cur, vars[vi].x + vars[vi].w / 2.0) + GX;
        }
    }
    for _g in 0..200 {
        let mut moved = false;
        for r in rows { for i in 1..r.row.len() {
            let a = r.row[i - 1]; let b = r.row[i]; let need = vars[a].x + sep(vars, a, b);
            if vars[b].x < need - 1e-6 { vars[b].x = need; moved = true; }
        } }
        if !moved { break; }
    }
    let mut mx = lo;
    for v in vars.iter() { if v.set { mx = js_max(mx, v.x + v.w / 2.0); } }
    mx
}

/* Spiegelbild: rechtsbündige Fixpunkt-Packung an der Kante hi. */
fn pack_rows_r(rows: &[Row], vars: &mut [Var], hi: f64) {
    for v in vars.iter_mut() { v.set = false; v.x = 0.0; }
    for r in rows {
        let mut cur = hi;
        for i in (0..r.row.len()).rev() {
            let vi = r.row[i];
            let want = cur - vars[vi].w / 2.0;
            if !vars[vi].set { vars[vi].x = want; vars[vi].set = true; }
            cur = js_min(cur, vars[vi].x - vars[vi].w / 2.0) - GX;
        }
    }
    for _g in 0..200 {
        let mut moved = false;
        for r in rows { if r.row.len() >= 2 { for i in (0..=r.row.len() - 2).rev() {
            let a = r.row[i]; let b = r.row[i + 1]; let need = vars[b].x - sep(vars, a, b);
            if vars[a].x > need + 1e-6 { vars[a].x = need; moved = true; }
        } } }
        if !moved { break; }
    }
}

impl<'a> Ctx<'a> {
    /// xcoords.js:100-172
    fn solve(&mut self, container: i64, lo: Option<f64>, hi: Option<f64>) {
        let RowsVars { rows, mut vars, var_idx } = self.rows_vars(container);
        /* Startlage zentriert von Grund auf: Mittel aus links- und rechts-
           bündiger Packung. Beide erfüllen dieselben Abstands-Constraints
           (x_b ≥ x_a + sep), also auch ihr Mittel — machbar per Konstruktion,
           schmale Ebenen starten mittig statt am linken Rand. */
        let hi0 = pack_rows(&rows, &mut vars, lo.unwrap_or(0.0));
        let xL: Vec<f64> = vars.iter().map(|v| v.x).collect();
        pack_rows_r(&rows, &mut vars, hi.unwrap_or(hi0));
        for (i, v) in vars.iter_mut().enumerate() { v.x = (xL[i] + v.x) / 2.0; }
        let ents = &self.Ent.ents;
        let eg = self.eg;
        let inside = |ei: usize, gi: usize| -> bool {
            let e = &ents[ei];
            let mut g: i64 = if e.kind == "bl" || e.kind == "br" { e.g.unwrap() as i64 } else { e.owner };
            while g >= 0 { if g as usize == gi { return true; } g = eg[g as usize].parent; }
            false
        };
        /* Zielposition je Verfahren: prio = Baryzentrum · med = Median ·
           omega = Baryzentrum mit ω 1/2/8 (real–real / real–dummy /
           dummy–dummy, wie Graphviz — lange Kanten sollen gerade laufen). */
        let omega = |a: usize, b: usize| -> f64 {
            let da = ents[a].kind == "d"; let db = ents[b].kind == "d";
            if da && db { 8.0 } else if da || db { 2.0 } else { 1.0 }
        };
        let xmeth = self.xmeth;
        let target = |xs: &[f64], ws: &[f64]| -> Option<f64> {
            if xs.is_empty() { return None; }
            if xmeth == "med" { return Some(median_key(xs)); }
            if xmeth == "omega" {
                let mut s = 0.0; let mut w = 0.0;
                for (i, &x) in xs.iter().enumerate() { s += x * ws[i]; w += ws[i]; }
                return Some(s / w);
            }
            Some(xs.iter().fold(0.0, |a, &b| a + b) / (xs.len() as f64))
        };
        let prio = |v: &Var| -> i32 {
            if v.multi { 0 } else { match v.id { VarId::E(ei) => if ents[ei].kind == "d" { 1 } else { 2 }, VarId::G(_) => 2 } }
        };
        let mut order_vars: Vec<usize> = (0..vars.len()).collect();
        order_vars.sort_by(|&x, &y| prio(&vars[x]).cmp(&prio(&vars[y])));   // stabil, Komparator total
        for _it in 0..self.xsweeps {
            for &vi in &order_vars {
                // absX(ei): x der Variablen, sonst des umschließenden Blocks, sonst X[ei]||0
                let abs_x = |vars: &[Var], ei: usize| -> f64 {
                    let e = &ents[ei];
                    if let Some(&i) = var_idx.get(&VarId::E(ei)) { return vars[i].x; }
                    let mut g: i64 = if e.kind == "bl" || e.kind == "br" { e.g.unwrap() as i64 } else { e.owner };
                    while g >= 0 && !var_idx.contains_key(&VarId::G(g as usize)) { g = eg[g as usize].parent; }
                    if g >= 0 { return vars[var_idx[&VarId::G(g as usize)]].x; }
                    let x = self.X[ei];
                    if x == 0.0 || x.is_nan() { 0.0 } else { x }   // `X[ei]||0`
                };
                let d: f64 = {
                    let v = &vars[vi];
                    if !v.multi {
                        let ei = match v.id { VarId::E(ei) => ei, VarId::G(_) => unreachable!() };
                        let ns: Vec<usize> = self.Ent.pred[ei].iter().chain(self.Ent.succ[ei].iter()).copied().collect();
                        let xs: Vec<f64> = ns.iter().map(|&u| abs_x(&vars, u)).collect();
                        let ws: Vec<f64> = ns.iter().map(|&u| omega(ei, u)).collect();
                        match target(&xs, &ws) { None => v.x, Some(t) => t }
                    } else {
                        let gi = match v.id { VarId::G(gi) => gi, VarId::E(_) => unreachable!() };
                        let mut xs = Vec::new(); let mut ws = Vec::new();
                        for sg in &self.Ent.segs {
                            if !sg.edge { continue; }
                            let in_u = inside(sg.u, gi); let in_v = inside(sg.v, gi);
                            if in_u != in_v { xs.push(abs_x(&vars, if in_u { sg.v } else { sg.u })); ws.push(omega(sg.u, sg.v)); }
                        }
                        match target(&xs, &ws) { None => v.x, Some(t) => t }
                    }
                };
                let mut mn = f64::NEG_INFINITY; let mut mx = f64::INFINITY;
                for r in &rows {
                    let i = index_of(&r.row, vi); if i < 0 { continue; }
                    let i = i as usize;
                    if i > 0 { mn = js_max(mn, vars[r.row[i - 1]].x + sep(&vars, r.row[i - 1], vi)); }
                    if i + 1 < r.row.len() { mx = js_min(mx, vars[r.row[i + 1]].x - sep(&vars, vi, r.row[i + 1])); }
                }
                if let Some(lo) = lo { mn = js_max(mn, lo + vars[vi].w / 2.0); }
                if let Some(hi) = hi { mx = js_min(mx, hi - vars[vi].w / 2.0); }
                if mn > mx { continue; }
                vars[vi].x = js_min(mx, js_max(mn, d));
            }
        }
        for v in &vars {
            if !v.multi { let ei = match v.id { VarId::E(ei) => ei, VarId::G(_) => unreachable!() }; self.X[ei] = v.x; }
            else {
                let gi = match v.id { VarId::G(gi) => gi, VarId::E(_) => unreachable!() };
                self.gX[gi] = v.x;
                let p = self.pad_of(gi);
                self.solve(gi as i64, Some(v.x - self.gW[gi] / 2.0 + p), Some(v.x + self.gW[gi] / 2.0 - p));
            }
        }
        if container >= 0 {
            let B = self.Ent.gBorder[container as usize].as_ref().unwrap();
            // PORT: lo/hi sind für Container ≥ 0 immer gesetzt (Rekursion aus solve)
            let (lo, hi) = (lo.unwrap(), hi.unwrap());
            let p = self.pad_of(container as usize);
            for i in 0..B.bl.len() { self.X[B.bl[i]] = lo - p; self.X[B.br[i]] = hi + p; }
        }
    }
}

/// `xcoords(m, C, Ras, Ent, Ord, Lns, o)` — xcoords.js:4-332. `Ord` ist der Etappe-3-Stand (`Fin`).
pub fn xcoords(m: &Model, C: &C, Ras: &Ras, Ent: &Ent, Ord: &Fin, Lns: &Lns, o: &Params) -> Xc {
    let L = Ras.L; let ents = &Ent.ents; let NE = Ent.NE; let eg = &Lns.eg;
    let xsweeps = if o.xmeth == "naiv" { 0 } else { o.xsweeps };   // naiv = reine Packung

    let mut post: Vec<usize> = Vec::new();
    fn visit(eg: &[EgGroup], list: &[usize], post: &mut Vec<usize>) {
        for &gi in list { visit(eg, &eg[gi].children, post); post.push(gi); }
    }
    let roots: Vec<usize> = (0..eg.len()).filter(|&gi| eg[gi].parent < 0).collect();
    visit(eg, &roots, &mut post);

    let mut cx = Ctx { C, Ent, Ord, eg, L, xmeth: &o.xmeth, xsweeps,
        gW: vec![0.0; eg.len()], X: vec![0.0; NE], gX: vec![0.0; eg.len()] };
    for &gi in &post {
        if Ent.gBorder[gi].is_none() { cx.gW[gi] = 0.0; continue; }
        let RowsVars { rows, mut vars, .. } = cx.rows_vars(gi as i64);
        cx.gW[gi] = js_max(NW, pack_rows(&rows, &mut vars, 0.0)) + 2.0 * cx.pad_of(gi);
    }

    cx.solve(-1, None, None);
    let Ctx { mut gW, mut X, mut gX, .. } = cx;

    /* Schwerpunkt-Nachrücken (o.xSnap): Knoten rücken zum Schwerpunkt ihrer
       Kanten-Nachbarn in der Zeile darüber/darunter — nur innerhalb des
       freien Zeilenraums, kein anderes Element muss weichen (Gruppen-Ränder
       zählen als Wände). Schwelle (o.xSnapT): 0 = alle Knoten im Sweep;
       > 0 = gezielte Suche, nur Ausreißer über der Schwelle, schlimmster
       zuerst — verhindert, dass Nachbarn ins falsche Zentrum eines noch
       unkorrigierten Knotens rücken. Tausch (o.xSwap): begrenzt ein Knoten
       das Zentrum, wird probeweise mit ihm getauscht — behalten nur, wenn
       die Kreuzungen (Ordnungs-Inversionen der Nachbar-Lücken) echt sinken.
       Arbeitet auf Kopien der Ordnungszeilen: inkrementelles Neurechnen
       bleibt bitidentisch. */
    if o.xSnap {
        let mut rows: Vec<Vec<usize>> = Ord.order.iter().map(|r| r.clone()).collect();
        let mut posL = vec![0i64; NE];
        for r in &rows { for (i, &ei) in r.iter().enumerate() { posL[ei] = i as i64; } }
        let ng = std::cmp::max(1, L as i64 - 1) as usize;
        let mut segs_by_gap: Vec<Vec<usize>> = vec![Vec::new(); ng];
        for (si, s) in Ent.segs.iter().enumerate() {
            if s.edge && s.lay >= 0 && (s.lay as usize) < segs_by_gap.len() { segs_by_gap[s.lay as usize].push(si); }
        }
        let gap_cross = |posL: &[i64], g: usize| -> i64 {
            let l: &[usize] = if g < segs_by_gap.len() { &segs_by_gap[g] } else { &[] };
            let mut t = 0;
            for i in 0..l.len() { for j in i + 1..l.len() {
                let (si, sj) = (&Ent.segs[l[i]], &Ent.segs[l[j]]);
                if (posL[si.u] - posL[sj.u]) * (posL[si.v] - posL[sj.v]) < 0 { t += 1; }
            } }
            t
        };
        let half_w = |ei: usize| -> f64 {
            let e = &ents[ei];
            if e.kind == "v" { return w_of(C, ents, ei) / 2.0; }
            if e.kind == "d" { return DW / 2.0; }
            0.0
        };
        let bary = |X: &[f64], ei: usize| -> Option<f64> {
            let ns: Vec<usize> = Ent.pred[ei].iter().chain(Ent.succ[ei].iter()).copied().collect();
            if !ns.is_empty() { Some(ns.iter().fold(0.0, |s, &u| s + X[u]) / (ns.len() as f64)) } else { None }
        };
        let window_of = |X: &[f64], rows: &[Vec<usize>], k: usize, i: usize| -> (f64, f64) {
            let row = &rows[k]; let ei = row[i];
            let mut mn = f64::NEG_INFINITY; let mut mx = f64::INFINITY;
            if i > 0 { mn = X[row[i - 1]] + half_w(row[i - 1]) + GX + half_w(ei); }
            if i + 1 < row.len() { mx = X[row[i + 1]] - half_w(row[i + 1]) - GX - half_w(ei); }
            (mn, mx)
        };
        // trySwapX(k,i,dir) — xcoords.js:206-221
        let try_swap_x = |X: &mut [f64], rows: &mut [Vec<usize>], posL: &mut [i64], k: usize, i: usize, dir: i64| -> bool {
            let j = i as i64 + dir;
            if j < 0 || j as usize >= rows[k].len() { return false; }   // row[j] === undefined
            let j = j as usize;
            let a = rows[k][i]; let b = rows[k][j];
            if ents[b].kind != "v" { return false; }
            let mut gs: Vec<usize> = Vec::new(); if k > 0 { gs.push(k - 1); } if k + 1 < L { gs.push(k); }
            let before: i64 = gs.iter().fold(0, |t, &g| t + gap_cross(posL, g));
            rows[k].swap(i, j); posL[a] = j as i64; posL[b] = i as i64;
            if gs.iter().fold(0, |t, &g| t + gap_cross(posL, g)) < before {
                let A = js_min(X[a] - half_w(a), X[b] - half_w(b));
                let B = js_max(X[a] + half_w(a), X[b] + half_w(b));
                let l = rows[k][std::cmp::min(i, j)]; let r = rows[k][std::cmp::max(i, j)];
                X[l] = A + half_w(l); X[r] = B - half_w(r);
                return true;
            }
            rows[k].swap(i, j); posL[a] = i as i64; posL[b] = j as i64;
            false
        };
        let x_swap = o.xSwap;
        let move_one = |X: &mut [f64], rows: &mut [Vec<usize>], posL: &mut [i64], k: usize, i: usize| -> bool {
            let mut i = i;
            let ei = rows[k][i];
            let t = match bary(X, ei) { None => return false, Some(t) => t };
            let (mut mn, mut mx) = window_of(X, rows, k, i);
            if mn > mx { return false; }
            let mut nx = js_min(mx, js_max(mn, t));
            /* Zentrum durch Knoten versperrt → Tausch versuchen, dann neu klemmen */
            if x_swap && (nx - t).abs() > 0.5 {
                let dir: i64 = if t > nx { 1 } else { -1 };
                if try_swap_x(X, rows, posL, k, i, dir) {
                    i = (i as i64 + dir) as usize;
                    let w = window_of(X, rows, k, i); mn = w.0; mx = w.1;
                    if mn <= mx { nx = js_min(mx, js_max(mn, t)); } else { nx = X[ei]; }
                }
            }
            if (nx - X[ei]).abs() > 0.5 { X[ei] = nx; return true; }
            false
        };
        /* Karawanen-Zug: ein dicht gepackter Zeilenabschnitt aus Knoten kann
           sich nur als Ganzes bewegen — jedes Einzel-Fenster ist leer, obwohl
           links/rechts des Abschnitts Platz wäre. Der Abschnitt verschiebt
           sich um den MEDIAN der Einzel-Wünsche (Abstand zum Schwerpunkt),
           geklemmt auf den freien Raum bis zur nächsten Wand (Dummy, Rand,
           lockerer Nachbar). Der Median lässt 1:1-Bündel exakt einrasten,
           wo das Mittel nur wieder zentrieren würde. Reihenfolge und
           Abstände im Abschnitt bleiben unverändert. */
        for _it in 0..10 {
            let mut moved = false;
            for k in 0..L {
                let row = &rows[k];
                let mut i = 0usize;
                while i < row.len() {
                    if ents[row[i]].kind != "v" { i += 1; continue; }
                    let mut j = i;
                    while j + 1 < row.len() && ents[row[j + 1]].kind == "v" &&
                          (X[row[j + 1]] - half_w(row[j + 1])) - (X[row[j]] + half_w(row[j])) <= GX + 0.5 { j += 1; }
                    if j > i {
                        let mut ds: Vec<f64> = Vec::new();
                        for q in i..=j { if let Some(t) = bary(&X, row[q]) { ds.push(t - X[row[q]]); } }
                        if !ds.is_empty() {
                            ds.sort_by(|a, b| a.partial_cmp(b).unwrap());   // PORT-RISK: `(a,b)=>a-b`, NaN ausgeschlossen (endliche X)
                            let mut mn = f64::NEG_INFINITY; let mut mx = f64::INFINITY;
                            if i > 0 { mn = (X[row[i - 1]] + half_w(row[i - 1]) + GX + half_w(row[i])) - X[row[i]]; }
                            if j + 1 < row.len() {
                                mx = (X[row[j + 1]] - half_w(row[j + 1]) - GX - half_w(row[j])) - X[row[j]]; }
                            if mn <= mx {
                                let d = js_min(mx, js_max(mn, ds[ds.len() >> 1]));
                                if d.is_finite() && d.abs() > 0.5 {
                                    for q in i..=j { X[row[q]] += d; }
                                    moved = true;
                                }
                            }
                        }
                    }
                    i = j + 1;
                }
            }
            if !moved { break; }
        }
        let T = js_max(0.0, if o.xSnapT.is_nan() { 0.0 } else { o.xSnapT });   // `Math.max(0, o.xSnapT||0)`
        if T > 0.0 {
            let mut skip: JsSet<usize> = JsSet::new();
            for _it in 0..200 {
                let mut bk: i64 = -1; let mut bi: i64 = -1; let mut bd = T;
                for k in 0..L { for i in 0..rows[k].len() {
                    let ei = rows[k][i];
                    if ents[ei].kind != "v" || skip.has(&ei) { continue; }
                    let t = match bary(&X, ei) { None => continue, Some(t) => t };
                    let d = (t - X[ei]).abs();
                    if d > bd { bd = d; bk = k as i64; bi = i as i64; }
                } }
                if bk < 0 { break; }
                if move_one(&mut X, &mut rows, &mut posL, bk as usize, bi as usize) { skip.clear(); }
                else { skip.add(rows[bk as usize][bi as usize]); }   // nach moveOne gelesen (Tausch möglich)
            }
        } else {
            for _it in 0..30 {
                let mut moved = 0;
                for k in 0..L { for i in 0..rows[k].len() {
                    if ents[rows[k][i]].kind != "v" { continue; }
                    if move_one(&mut X, &mut rows, &mut posL, k, i) { moved += 1; }
                } }
                if moved == 0 { break; }
            }
        }
    }

    /* Rahmen-Mindestbreite (groups[].minW): Wände und alles rechts davon
       nachrücken, Rahmenmaße aus den Wänden neu lesen (geometry.js) */
    if apply_min_widths(Ent, Lns, &mut X) {
        for gi in 0..eg.len() {
            let B = match &Ent.gBorder[gi] { None => continue, Some(b) => b };
            let mut x1 = f64::INFINITY; let mut x2 = f64::NEG_INFINITY;
            for &ei in &B.bl { x1 = js_min(x1, X[ei]); }
            for &ei in &B.br { x2 = js_max(x2, X[ei]); }
            gX[gi] = (x1 + x2) / 2.0; gW[gi] = x2 - x1;
        }
    }

    /* Y je Ebene: Extra-Abstand an Zellgrenzen (Bandränder); adaptiv mehr
       Raum, wo viele Kreuzungen liegen (Regel 5: Markerabstand); mindestens
       die Beschriftungs-Reserven der Rahmen und Bänder (layerNeeds). */
    let need = layer_needs(m, Ras, Ent, Lns, o);
    let layerY = layer_y(Ras, &Ord.crossGap, &need);
    Xc { X, gX, gW, layerY }
}

/// Y je Ebene (xcoords.js:321-330 = xcoordsBK.js:336-345): `y += max(need[k], GAPY + min(5·GAPY, cg·4) + BXTRA an Zellgrenzen)`
pub fn layer_y(Ras: &Ras, crossGap: &[i64], need: &[f64]) -> Vec<f64> {
    let L = Ras.L;
    let mut layerY = vec![0.0; L];
    let mut y = PAD + NH / 2.0;
    for k in 0..L {
        if k > 0 {
            let cg = crossGap.get(k - 1).copied().unwrap_or(0) as f64;   // `(Ord.crossGap && Ord.crossGap[k-1]) || 0`
            y += js_max(need[k], GAPY + js_min(5.0 * GAPY, cg * 4.0)
                + (if Ras.cellOfLayer[k] != Ras.cellOfLayer[k - 1] { BXTRA } else { 0.0 }));
        }
        layerY[k] = y;
    }
    layerY
}

/* ═══ vorübergehend: aus sortkeys.js, bis sortkeys.rs fertig ═══════════ */

/// `medianKey(ps)` — sortkeys.js:3-11 (gewichteter Median nach Gansner et al.)
pub fn median_key(ps: &[f64]) -> f64 {
    let d = ps.len();
    if d == 0 { return -1.0; }
    let mut m = ps.to_vec();
    m.sort_by(|x, y| x.partial_cmp(y).unwrap());   // PORT-RISK: `(x,y)=>x-y`, NaN ausgeschlossen
    let h = d >> 1;
    if d & 1 == 1 { return m[h]; }
    if d == 2 { return (m[0] + m[1]) / 2.0; }
    let lS = m[h - 1] - m[0]; let rS = m[d - 1] - m[h];
    if lS + rS != 0.0 { (m[h - 1] * rS + m[h] * lS) / (lS + rS) } else { (m[h - 1] + m[h]) / 2.0 }
}

/* ═══ vorübergehend: aus geometry.js, bis geometry.rs fertig ═══════════ */

/// `phaseAnc(m, pi, a, f)` — model.js:185-189: ist Phase `a` Vorfahrin von Phase `f`?
pub fn phase_anc(m: &Model, pi: usize, a: usize, f: i64) -> bool {
    let ph = &m.periods[pi].phases;
    let mut x: i64 = if f >= 0 { ph[f as usize].parent } else { -1 };
    while x >= 0 { if x as usize == a { return true; } x = ph[x as usize].parent; }
    false
}

/// Beschriftungs-Reserven — geometry.js:394-398 (`labelOpts(o)`); `Params` trägt die Defaults bereits.
pub struct LabelOpts { pub grpLbl: f64, pub periodLbl: f64, pub phaseLbl: f64, pub bandLbl: f64, pub bandGap: f64, pub grpPhaseLbl: f64 }
pub fn label_opts(o: &Params) -> LabelOpts {
    let g = |x: f64, d: f64| if x.is_nan() { d } else { x };   // `+o[k]` mit null/undefined → Default (Params: immer gesetzt)
    LabelOpts { grpLbl: g(o.grpLbl, 15.0), periodLbl: g(o.periodLbl, 14.0), phaseLbl: g(o.phaseLbl, 8.0),
                bandLbl: g(o.bandLbl, 18.0), bandGap: g(o.bandGap, 6.0), grpPhaseLbl: g(o.grpPhaseLbl, 15.0) }
}
/* Schachtel-Höhe eines Rahmens (0 = keine sichtbaren Unter-Rahmen); die
   Gruppenphasen-Bänder einer Gruppe zählen als eine eigene Ebene */
pub fn nest_height(eg: &[EgGroup], Ent: &Ent, gi: usize) -> i64 {
    let mut h: i64 = 0;
    for &c in &eg[gi].children {
        if !eg[c].hidden() && Ent.gBorder[c].is_some() { h = std::cmp::max(h, 1 + nest_height(eg, Ent, c)); }
    }
    h + if eg[gi].gph.unwrap_or(false) { 1 } else { 0 }
}
/* Schriftzonen-Höhe (px) INNERHALB eines Rahmens über der Reihe: Köpfe der
   Untergruppen-Rahmen (grpLbl je Ebene) und, bei Gruppen mit Gruppenphasen,
   die Schriftzone des Phasen-Bands (grpPhaseLbl). Der Rahmen selbst legt
   grpLbl darüber; ohne Gruppenphasen ergibt das grpLbl·(h+1) wie bisher. */
pub fn nest_inner(eg: &[EgGroup], Ent: &Ent, gi: usize, LB: &LabelOpts) -> f64 {
    let mut t = 0.0;
    for &c in &eg[gi].children {
        if !eg[c].hidden() && Ent.gBorder[c].is_some() { t = js_max(t, LB.grpLbl + nest_inner(eg, Ent, c, LB)); }
    }
    t + if eg[gi].gph.unwrap_or(false) { LB.grpPhaseLbl } else { 0.0 }
}
/* Mindest-Ebenenabstand je Reihe k (Mitte zu Mitte), damit Schriftbänder
   und Band-Polster, die über Reihe k beginnen bzw. unter Reihe k−1 enden,
   weder die Nachbarreihe noch das Nachbarband überdecken. Dieselben Maße
   wie in geometry(): Rahmen oben grpLbl·(h+1), unten 6+5h, Bänder ziehen
   4 px um Rahmen und oben zusätzlich ihre Schriftzone (periodLbl/phaseLbl),
   Periode zusätzlich bandLbl über / bandGap unter Phase. */
pub fn layer_needs(m: &Model, Ras: &Ras, Ent: &Ent, Lns: &Lns, o: &Params) -> LayerNeeds {
    let LB = label_opts(o); let eg = &Lns.eg; let L = Ras.L;
    let mut top = vec![0.0f64; L]; let mut bot = vec![0.0f64; L];       // Rahmen-Maße je Reihe
    for (gi, g) in eg.iter().enumerate() {
        if g.hidden() { continue; }
        let B = match &Ent.gBorder[gi] { None => continue, Some(b) => b };
        let (a, b) = (B.a, B.b); let h = nest_height(eg, Ent, gi);
        top[a] = js_max(top[a], LB.grpLbl + nest_inner(eg, Ent, gi, &LB)); bot[b] = js_max(bot[b], 6.0 + 5.0 * (h as f64));
    }
    /* Gruppenphasen-Bänder: Maße wie in geometry() */
    for r in &Ras.gpRows {
        if Ent.gBorder[r.g].is_none() { continue; }
        top[r.a] = js_max(top[r.a], nest_inner(eg, Ent, r.g, &LB));
        bot[r.b] = js_max(bot[r.b], 6.0 + 5.0 * ((nest_height(eg, Ent, r.g) - 1) as f64));
    }
    /* fStart/fEnd zählen die Phasen-Bänder, die in der Reihe beginnen/enden:
       mehrere nur bei Subphasen (Mutter und Subphase in derselben Reihe) —
       jede weitere Ebene kostet bandLbl oben bzw. bandGap unten */
    let mut pStart = vec![false; L]; let mut pEnd = vec![false; L];
    let mut fStart = vec![0i64; L]; let mut fEnd = vec![0i64; L];
    for (pi, p) in m.periods.iter().enumerate() {
        let mut a = i64::MAX; let mut b = i64::MIN;   // Infinity / -Infinity (nur Ganzzahl-Vergleiche)
        for (ci, c) in Ras.cells.iter().enumerate() {
            if c.p == pi as i64 && Ras.cellH[ci] > 0 {
                a = std::cmp::min(a, Ras.cellOff[ci] as i64); b = std::cmp::max(b, (Ras.cellOff[ci] + Ras.cellH[ci]) as i64 - 1);
            }
        }
        if a > b { continue; }
        pStart[a as usize] = true; pEnd[b as usize] = true;
        for fi in 0..p.phases.len() {
            let mut a2 = i64::MAX; let mut b2 = i64::MIN;
            for (ci, c) in Ras.cells.iter().enumerate() {
                if c.p == pi as i64 && (c.f == fi as i64 || phase_anc(m, pi, fi, c.f)) && Ras.cellH[ci] > 0 {
                    a2 = std::cmp::min(a2, Ras.cellOff[ci] as i64); b2 = std::cmp::max(b2, (Ras.cellOff[ci] + Ras.cellH[ci]) as i64 - 1);
                }
            }
            if a2 <= b2 { fStart[a2 as usize] += 1; fEnd[b2 as usize] += 1; }
        }
    }
    let mut need = vec![0.0f64; L];
    for k in 1..L {
        let rt = if top[k] != 0.0 { top[k] + 4.0 } else { 0.0 };
        let rb = if bot[k - 1] != 0.0 { bot[k - 1] + 4.0 } else { 0.0 };
        let ft = if fStart[k] != 0 { LB.phaseLbl + rt + ((fStart[k] - 1) as f64) * LB.bandLbl } else { 0.0 };
        let fb = if fEnd[k - 1] != 0 { js_max(8.0, rb) + ((fEnd[k - 1] - 1) as f64) * LB.bandGap } else { 0.0 };
        let pt = if pStart[k] { js_max(LB.periodLbl + rt, if ft != 0.0 { ft + LB.bandLbl } else { 0.0 }) } else { 0.0 };
        let pb = if pEnd[k - 1] { js_max(js_max(14.0, rb), if fb != 0.0 { fb + LB.bandGap } else { 0.0 }) } else { 0.0 };
        need[k] = NH + js_max(js_max(js_max(top[k], rt), ft), pt) + js_max(js_max(js_max(bot[k - 1], rb), fb), pb) + 4.0;
    }
    need
}
/* Rahmen-Mindestbreite (groups[].minW, Etappe 4): ist ein Rahmen schmaler,
   rücken alle Entities ab seiner rechten Wand um die Differenz nach rechts —
   monoton, Reihenfolge und Trennabstände bleiben, Mutter-Rahmen wachsen
   mit. Innere Rahmen zuerst. Liefert true, wenn etwas verschoben wurde. */
pub fn apply_min_widths(Ent: &Ent, Lns: &Lns, X: &mut [f64]) -> bool {
    let eg = &Lns.eg;
    let depth = |gi: usize| -> i64 { let mut d = 0; let mut x = eg[gi].parent; while x >= 0 { d += 1; x = eg[x as usize].parent; } d };
    let min_w = |gi: usize| -> f64 { eg[gi].minW.unwrap_or(f64::NAN) };   // undefined → `minW>0` false
    let mut order: Vec<usize> = (0..eg.len()).filter(|&gi| Ent.gBorder[gi].is_some() && min_w(gi) > 0.0).collect();
    order.sort_by(|&a, &b| depth(b).cmp(&depth(a)));   // stabil, `depth(b)-depth(a)`
    let mut any = false;
    for gi in order {
        let B = Ent.gBorder[gi].as_ref().unwrap();
        let mut x1 = f64::INFINITY; let mut x2 = f64::NEG_INFINITY; let mut thr = f64::INFINITY;
        for &ei in &B.bl { x1 = js_min(x1, X[ei]); }
        for &ei in &B.br { x2 = js_max(x2, X[ei]); thr = js_min(thr, X[ei]); }
        let d = min_w(gi) - (x2 - x1);
        if d <= 1e-6 { continue; }
        for i in 0..X.len() { if X[i] >= thr - 1e-6 { X[i] += d; } }
        any = true;
    }
    any
}

/* ── Ketten-Glättung (seit v3.12.0, Etappe 4, nach jeder x-Zuweisung) ──
   Befund an einem großen Projekt: von 285 Richtungswechseln in 876 Dummy-Ketten lagen 154 „frei" — nichts
   liegt zwischen der geraden Linie und dem Ausflug; die Kette knickt nur, weil die x-Zuweisung (BK:
   Mittelwert aus vier Ausrichtungen, Ketten-Splitting) Teilstücke verschieden ausrichtet. Hier wird je
   Linie jedes Plateau (Folge gleicher x) auf die x-Lage des Nachbar-Plateaus (oder Ankers) gezogen, wenn in
   allen seinen Zeilen der Korridor zwischen den Ordnungs-Nachbarn das zulässt (Mindestabstände wie in der
   BK-Kompaktierung: Breiten/2 + GX, an Wänden PADG+2 bzw. PADG+10). Ordnung, Breite und Kreuzungen bleiben.
   Seit v4.5.1 (zwei Stellen):
   · Linien statt Dummy-Ketten: innere Glieder sind Dummies UND Knoten mit genau einem Vorgänger und einem
     Nachfolger; Anker (Knoten anderen Grads) begrenzen die Linie und bleiben fest. Vorher stand die Kette
     499–502 samt Folge-Dummies 240 px rechts ihrer Zulauf-Dummies (BK-Median zwischen Wand und Nachbarketten),
     und die Nachbarketten dahinter ebenso — ein Knoten-Plateau bewegte sich nie.
   · Plateau-Schnitt an der Container-Grenze (Zone = oberster Container des Eigentümers): Ghost-Dummies in
     einer Lane bilden ein eigenes Plateau und ziehen zum inneren Nachbarn; der Knick wandert in den Kanal vor
     dem Rahmen statt in den Rahmen (Obj. 1: 608 px breit für vier Knoten, weil die Ghost-Dummies gerade unter
     ihrer Quelle außen standen). Danach im Aufrufer: `tighten_walls`, `apply_min_widths`, `frames_from_walls`.
   Bis 8 Runden (Linien beeinflussen sich: 499 rückt, dann die Ketten rechts davon). */
#[inline]
pub fn sep_of(C: &C, ents: &[Entity], a: usize, b: usize) -> f64 {
    let is_b = |e: usize| ents[e].kind == "bl" || ents[e].kind == "br";
    let (ba, bb) = (is_b(a), is_b(b));
    (w_of(C, ents, a) + w_of(C, ents, b)) / 2.0 + if ba && bb { PADG + 10.0 } else if ba || bb { PADG + 2.0 } else { GX }
}

/// Inneres Glied einer Linie: Dummy oder Knoten mit genau einem Vorgänger und einem Nachfolger.
#[inline]
fn is_inner(Ent: &Ent, e: usize) -> bool {
    let k = &Ent.ents[e].kind;
    k == "d" || (k == "v" && Ent.pred[e].len() == 1 && Ent.succ[e].len() == 1)
}

/// Linien: ab jedem inneren Glied ohne inneren Vorgänger abwärts bis zum ersten Anker; Anfang und Ende sind Anker.
/// Reihenfolge = Zeilen von oben, darin Ordnungsfolge (deterministisch).
fn build_lines(Ent: &Ent, Ord: &Fin) -> Vec<Vec<usize>> {
    let NE = Ent.NE;
    let mut seen = vec![false; NE];
    let mut lines: Vec<Vec<usize>> = Vec::new();
    for row in &Ord.order { for &e0 in row {
        if seen[e0] || !is_inner(Ent, e0) { continue; }
        let up = Ent.pred[e0][0];
        if is_inner(Ent, up) { continue; }
        let mut seq = vec![up]; let mut cur = e0;
        loop {
            seq.push(cur); seen[cur] = true;
            let nx = Ent.succ[cur][0];
            if is_inner(Ent, nx) && !seen[nx] { cur = nx; } else { seq.push(nx); break; }
        }
        lines.push(seq);
    } }
    lines
}

/// Plateau-Glättung auf den gegebenen Linien (`active`: nur diese Linien); Verfahren s. Kommentar oben.
fn straighten_lines(C: &C, Ent: &Ent, Ord: &Fin, Lns: &Lns, X: &mut [f64], lines: &[Vec<usize>], active: Option<&[bool]>) -> usize {
    let ents = &Ent.ents; let NE = Ent.NE; let _ = Lns;
    let mut pos = vec![0usize; NE];
    for row in &Ord.order { for (i, &e) in row.iter().enumerate() { pos[e] = i; } }
    let zone = |e: usize| -> i64 { ents[e].owner };                       // Container des Glieds (Gruppe, Lane, Block, Komponente, −1)
    let corridor = |X: &[f64], e: usize| -> (f64, f64) { let row = &Ord.order[ents[e].lay]; let p = pos[e];
        (if p > 0 { X[row[p - 1]] + sep_of(C, ents, row[p - 1], e) } else { f64::NEG_INFINITY },
         if p + 1 < row.len() { X[row[p + 1]] - sep_of(C, ents, e, row[p + 1]) } else { f64::INFINITY }) };
    let fits = |X: &[f64], els: &[usize], t: f64| -> bool { els.iter().all(|&e| { let (lo, hi) = corridor(X, e); t >= lo - 1e-9 && t <= hi + 1e-9 }) };
    let mut moved = 0usize;
    for _round in 0..8 {
        let mut any = false;
        for (li, seq) in lines.iter().enumerate() {
            if let Some(a) = active { if !a[li] { continue; } }
            let n = seq.len();
            let mut i = 1usize;                                              // seq[0] und seq[n-1] sind Anker
            while i + 1 < n {
                let mut j = i;
                while j + 2 < n && (X[seq[j + 1]] - X[seq[i]]).abs() < 0.25 && zone(seq[j + 1]) == zone(seq[i]) { j += 1; }
                let cur = X[seq[i]];
                /* Container-Eintritt (Ghost): liegt das Plateau im Container genau eines Nachbarn (q), zählt nur dieser als
                   Kandidat — eine Ausrichtung am äußeren Nachbarn verbreiterte den Rahmen, und sie machte in der nächsten
                   Runde die Annäherung an q wieder rückgängig (größerer Sprung zuerst). */
                let zp = zone(seq[i]);
                let q = if zone(seq[j + 1]) == zp && zone(seq[i - 1]) != zp { Some(seq[j + 1]) }
                        else if zone(seq[i - 1]) == zp && zone(seq[j + 1]) != zp { Some(seq[i - 1]) } else { None };
                let mut cands: Vec<f64> = match q { Some(q) => vec![X[q]], None => vec![X[seq[i - 1]], X[seq[j + 1]]] };
                /* bei zwei verschiedenen Nachbarlagen zuerst die, die den größeren Sprung tilgt */
                cands.sort_by(|a, b| (b - cur).abs().partial_cmp(&(a - cur).abs()).unwrap_or(std::cmp::Ordering::Equal));
                let mut done = false;
                for &t in &cands {
                    if (t - cur).abs() < 0.25 { continue; }
                    if fits(X, &seq[i..=j], t) { for &e in &seq[i..=j] { X[e] = t; } moved += j + 1 - i; any = true; done = true; break; }
                }
                /* Container-Eintritt: erreicht das Plateau q nicht (Nachbar im Korridor, z. B. ein Knoten neben dem Ziel),
                   rückt es so nah an q heran, wie der Korridor erlaubt — der große Knick wandert aus dem Rahmen in den
                   Kanal davor, innen bleibt der unvermeidliche Versatz (≥ 10 px, sonst nichts: keine Mini-Ecke). Anker
                   rücken hier nie (Kaskaden); Blöcke rückt der Gruppen-Block-Snap. */
                if !done {
                    /* Ankunfts-Plateau (seit v4.10.0): das letzte Plateau vor dem Zielknoten
                       rückt so nah an die Zielspalte, wie der Korridor erlaubt, wenn exakt nicht geht (Zielspalte von einem
                       anderen Zulauf besetzt) — sofern zwischen alter Lage und Ziel Knoten der Zielzeile stehen (ihre Abstiege
                       kreuzte der Sammel-Balken sonst: 4→47 lief 500 px unter dem Fächer von 20, acht Kreuzungen) oder das
                       Plateau ohnehin nicht an seinem oberen Nachbarn ausgerichtet ist (kein zusätzlicher Knick). Geprüft
                       werden Suffixe des Plateaus (ganz … nur die unterste Zeile): der obere Rest bleibt, der Knick wandert
                       in den Kanal darüber. Bliebe ein Mini-Versatz (< 10 px), wird stattdessen Slot-Abstand RT_TS neben
                       der Zielspalte versucht; sonst nichts (keine Mini-Ecke). */
                    if let Some(qq) = q {                                         // Container-Eintritt (s. o.)
                        let t = X[qq];
                        let mut lo = f64::NEG_INFINITY; let mut hi = f64::INFINITY;
                        for &e in &seq[i..=j] { let (l, h) = corridor(X, e); lo = js_max(lo, l); hi = js_min(hi, h); }
                        if lo <= hi {
                            let xc = js_min(hi, js_max(lo, t));
                            if (xc - cur).abs() >= 0.25 && (t - xc).abs() >= 10.0 && (xc - cur).abs() > (t - xc).abs() {
                                for &e in &seq[i..=j] { X[e] = xc; } moved += j + 1 - i; any = true;
                            }
                        }
                    } else if j + 1 == n - 1 && ents[seq[n - 1]].kind == "v" {   // Ankunfts-Plateau
                        let qq = seq[n - 1]; let t = X[qq];
                        let row_t = &Ord.order[ents[qq].lay]; let (a, b) = (js_min(cur, t), js_max(cur, t));
                        let between = row_t.iter().filter(|&&e| ents[e].kind == "v" && e != qq && X[e] > a + 0.25 && X[e] < b - 0.25).count();
                        /* Suffixe des Plateaus von ganz bis zur untersten Zeile: der obere Rest behält seine Lage, der Knick
                           wandert in den Kanal darüber (dort stehen meist weniger Säulen als im Kanal über dem Ziel) */
                        for s in i..=j {
                            let bent_above = (X[seq[s - 1]] - cur).abs() > 0.25;        // s > i: oberer Rest bleibt bei cur → neuer Knick
                            if !(bent_above || between >= 2) { continue; }
                            let mut lo = f64::NEG_INFINITY; let mut hi = f64::INFINITY;
                            for &e in &seq[s..=j] { let (l, h) = corridor(X, e); lo = js_max(lo, l); hi = js_min(hi, h); }
                            if lo > hi { continue; }
                            let mut xc = js_min(hi, js_max(lo, t));
                            if (t - xc).abs() < 10.0 && (t - xc).abs() >= 0.25 {           // Mini-Versatz → Slot-Abstand
                                let alt = if xc > t { t + RT_TS } else { t - RT_TS };
                                if alt >= lo - 1e-9 && alt <= hi + 1e-9 { xc = alt; } else { continue; }
                            }
                            if (xc - cur).abs() >= 0.25 && (xc - cur).abs() > (t - xc).abs() {
                                for &e in &seq[s..=j] { X[e] = xc; } moved += j + 1 - s; any = true; break;
                            }
                        }
                    }
                }
                i = j + 1;
            }
        }
        if !any { break; }
    }
    moved
}

pub fn straighten_chains(C: &C, Ent: &Ent, Ord: &Fin, Lns: &Lns, X: &mut [f64]) -> usize {
    let lines = build_lines(Ent, Ord);
    straighten_lines(C, Ent, Ord, Lns, X, &lines, None)
}

/* ── Quellen-Angleich (Option srcAlign, seit v4.15.0, im letzten x-Lauf nach Linien-Glättung und Block-Snap) ──
   Befund an einem Testfall: BK richtet eine Quelle über ihrem Einzelkind aus; die Linien-Glättung zieht
   danach den Strang (Plateau) auf die Spalte seines unteren Ankers — Anker rücken dort nie, die Quelle blieb 398 px
   daneben stehen (290 über 291, 0 über 1), obwohl ihre Zeile frei war.
   Hier folgt das obere Ende einer Einzelkette: eine Quelle (kein Vorgänger) mit genau einem Nachfolger, der ein echter
   Knoten mit nur diesem einen Vorgänger ist, rückt exakt auf dessen Spalte, wenn der Korridor ihrer Zeile das zulässt
   (Ordnungs-Nachbarn mit den Abständen der BK-Kompaktierung, Wände eingeschlossen); sonst bleibt sie. Die Kette
   darunter steht schon (Glättung von unten her). Bis 8 Runden (Nachbar-Quellen geben einander den Platz frei).
   Die Bedingungen sind gemessen, nicht gewählt:
   · Kind = echter Knoten mit einem Vorgänger: die Kante wird eine Senkrechte zwischen zwei Knoten, die das Routing
     starr übernimmt (−2 Knicke, sonst ändert sich nichts). Dummy-Spalten verlegt das Routing später (Stämme, Slots) —
     eine Quelle über einem Dummy verlor die Ausrichtung wieder und hinterließ eine Mini-Ecke.
   · nur im letzten x-Lauf: Ketten-Nachlauf und Dummy-Neusetzung entscheiden auf den x der Läufe davor; ein Angleich
     dort veränderte die Ordnung. */
pub fn align_sources(C: &C, Ent: &Ent, Ord: &Fin, X: &mut [f64]) -> usize {
    let ents = &Ent.ents; let NE = Ent.NE;
    let mut pos = vec![0usize; NE];
    for row in &Ord.order { for (i, &e) in row.iter().enumerate() { pos[e] = i; } }
    let mut moved = 0usize;
    for _round in 0..8 {
        let mut any = false;
        for row in &Ord.order { for &e in row {
            if ents[e].kind != "v" || !Ent.pred[e].is_empty() || Ent.succ[e].len() != 1 { continue; }
            let ch = Ent.succ[e][0];
            if ents[ch].kind != "v" || Ent.pred[ch].len() != 1 { continue; }
            let t = X[ch];
            if (t - X[e]).abs() < 0.25 { continue; }
            let p = pos[e];
            let lo = if p > 0 { X[row[p - 1]] + sep_of(C, ents, row[p - 1], e) } else { f64::NEG_INFINITY };
            let hi = if p + 1 < row.len() { X[row[p + 1]] - sep_of(C, ents, e, row[p + 1]) } else { f64::INFINITY };
            if t >= lo - 1e-9 && t <= hi + 1e-9 { X[e] = t; moved += 1; any = true; }
        } }
        if !any { break; }
    }
    moved
}

/* ── Gruppen-Block-Snap (seit v4.8.0, nach der Linien-Glättung) ──
   Befund an einem großen Projekt: zwei Zuläufe in die Gruppe — ein Ghost 413→421→412 (Säule 7629) und zwei Kanten
   in 416 (Säulen 7732 und 8544; 416 liegt im BK-Mittel dazwischen). Nach der Glättung saß die Gruppe bei 8013/8079,
   der Ghost knickte oberhalb des Rahmens um 384 px, obwohl die Gruppe unter 7629/7732 mit zwei Knicken weniger
   auskäme. Die Plateau-Glättung minimiert je Plateau die Knicklänge — nach dem Maß ist die alte Lage besser; der
   Betrachter zählt Knicke. Hier wird je sichtbarer Gruppe (innere zuerst) der GESAMTE Inhalt — Mitglieder, ihre
   inneren Ketten, Ghost-Dummies in den Rahmenzeilen, Wände der Untergruppen — starr auf Lagen probiert, an denen
   eine äußere Verbindung gerade wird (Kandidaten = Säulen der Zuläufe/Abgänge, nach Häufigkeit, höchstens sechs).
   Zuläufe in Sammel-Knoten (≥ 2 Vorgänger) und Abgänge aus Verteil-Knoten (≥ 2 Nachfolger) zählen nicht: dort liegt
   ohnehin ein Quer-Trunk. Je Kandidat: Korridor in allen Zeilen gegen den nächsten fremden Nachbarn (eigene Wände —
   der Gruppe und ihrer Vorfahren — werden übersprungen, ihre Abstände summiert), dann Probe auf einer Kopie: Block
   verschieben, eigene Wände an den Inhalt legen (fit_walls), betroffene Linien glätten; angenommen wird der Kandidat
   mit der kleinsten Knickzahl der äußeren Verbindungen, wenn sie unter der bisherigen liegt (Gleichstand: kleinste
   Verschiebung). Ordnung, Kreuzungen und Abstände bleiben; Rahmenwände folgen dem Inhalt nach innen und außen. */
pub fn group_block_snap(C: &C, Ent: &Ent, Ord: &Fin, Lns: &Lns, X: &mut Vec<f64>) -> usize {
    let ents = &Ent.ents; let NE = Ent.NE; let eg = &Lns.eg;
    let mut pos = vec![0usize; NE];
    for row in &Ord.order { for (i, &e) in row.iter().enumerate() { pos[e] = i; } }
    let lines = build_lines(Ent, Ord);
    let mut line_of: Vec<Vec<usize>> = vec![Vec::new(); NE];
    for (li, l) in lines.iter().enumerate() { for &e in l { line_of[e].push(li); } }
    let is_wall = |e: usize| ents[e].kind == "bl" || ents[e].kind == "br";
    let cont_of = |e: usize| -> i64 { if is_wall(e) { ents[e].g.unwrap() as i64 } else { ents[e].owner } };
    let is_anc = |g: usize, x: i64| -> bool { let mut x = x; while x >= 0 { if x as usize == g { return true; } x = eg[x as usize].parent; } false };
    let depth = |gi: usize| -> usize { let mut d = 0; let mut p = eg[gi].parent; while p >= 0 { d += 1; p = eg[p as usize].parent; } d };
    let mut groups: Vec<usize> = (0..eg.len()).filter(|&gi| !eg[gi].hidden() && Ent.gBorder[gi].is_some()).collect();
    groups.sort_by(|&a, &b| depth(b).cmp(&depth(a)).then(a.cmp(&b)));
    /* Wände der eigenen Container nach einem Zug: jede Wand muss in ALLEN Zeilen ihrer Kette zwischen ihren
       Ordnungs-Nachbarn liegen (eine Wand ist über alle Zeilen ein x — die zeilenweise Korridorprüfung reicht nicht,
       Befund 14.11.2026: Rahmen über fremde Satelliten, R4) */
    let walls_ok = |X: &[f64], own: &[usize]| -> bool {
        for &c in own {
            let Some(B) = &Ent.gBorder[c] else { continue };
            for (i, (&bl, &br)) in B.bl.iter().zip(B.br.iter()).enumerate() { let row = &Ord.order[B.a + i];
                for &w in [bl, br].iter() { let p = pos[w];
                    if p > 0 && X[row[p - 1]] + sep_of(C, ents, row[p - 1], w) > X[w] + 1e-6 { return false; }
                    if p + 1 < row.len() && X[w] > X[row[p + 1]] - sep_of(C, ents, w, row[p + 1]) + 1e-6 { return false; } } }
        }
        true
    };
    let mut moved = 0usize;
    for gi in groups {
        let in_s: Vec<bool> = (0..NE).map(|e| { let c = cont_of(e); if c < 0 { return false; }
            if is_wall(e) { c as usize != gi && is_anc(gi, c) } else { is_anc(gi, c) } }).collect();
        let own_wall = |e: usize| -> bool { is_wall(e) && is_anc(ents[e].g.unwrap(), gi as i64) };   // Wand von gi oder einem Vorfahren
        let members: Vec<usize> = (0..NE).filter(|&e| in_s[e]).collect();
        if members.is_empty() { continue; }
        let mut conns: Vec<(usize, usize)> = Vec::new();
        for &e in &members { if is_wall(e) { continue; }
            for &p in &Ent.pred[e] { if !in_s[p] && !(ents[p].kind == "v" && Ent.succ[p].len() >= 2) { conns.push((e, p)); } }
            for &s in &Ent.succ[e] { if !in_s[s] && !(ents[s].kind == "v" && Ent.pred[s].len() >= 2) { conns.push((e, s)); } } }
        if conns.is_empty() { continue; }
        let bends = |X: &[f64]| -> usize { conns.iter().filter(|&&(e, n)| (X[e] - X[n]).abs() > 0.25).count() };
        let b0 = bends(X);
        if b0 == 0 { continue; }
        let mut cands: Vec<(i64, usize)> = vec![(0, 0)];                      // Δ = 0: nur Anker-Snap im Block
        for &(e, n) in &conns { let d = X[n] - X[e]; if d.abs() <= 0.25 { continue; } let k = (d * 2.0).round() as i64;
            if let Some(c) = cands.iter_mut().find(|c| c.0 == k) { c.1 += 1; } else { cands.push((k, 1)); } }
        cands.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.abs().cmp(&b.0.abs())));
        cands.truncate(7);
        /* Korridor einer Menge (Maske) bei Verschiebung d: je Zeile äußerstes Element links/rechts gegen den nächsten
           fremden Nachbarn, eigene Wände übersprungen (Abstände summiert) */
        let fits = |X: &[f64], mask: &[bool], d: f64| -> bool {
            let mut rows_m: HashMap<usize, (usize, usize)> = HashMap::new();
            for e in 0..NE { if !mask[e] { continue; } let k = ents[e].lay; let p = pos[e]; let ent = rows_m.entry(k).or_insert((p, p)); if p < ent.0 { ent.0 = p; } if p > ent.1 { ent.1 = p; } }
            for (&k, &(pl, pr)) in &rows_m { let row = &Ord.order[k];
                let mut prev = row[pl]; let mut acc = 0.0; let mut j = pl as i64 - 1;
                while j >= 0 { let n = row[j as usize];
                    if mask[n] { j -= 1; continue; }
                    if own_wall(n) { acc += sep_of(C, ents, n, prev); prev = n; j -= 1; continue; }
                    if X[row[pl]] + d < X[n] + sep_of(C, ents, n, prev) + acc - 1e-9 { return false; } break; }
                let mut prev = row[pr]; let mut acc = 0.0; let mut j = pr + 1;
                while j < row.len() { let n = row[j];
                    if mask[n] { j += 1; continue; }
                    if own_wall(n) { acc += sep_of(C, ents, prev, n); prev = n; j += 1; continue; }
                    if X[row[pr]] + d > X[n] - sep_of(C, ents, prev, n) - acc + 1e-9 { return false; } break; }
            }
            true
        };
        let mut active = vec![false; lines.len()];
        for &e in &members { for &li in &line_of[e] { active[li] = true; } }
        for &(_, n) in &conns { for &li in &line_of[n] { active[li] = true; } }
        let own_containers: Vec<usize> = { let mut v = Vec::new(); let mut x = gi as i64; while x >= 0 { v.push(x as usize); x = eg[x as usize].parent; } v };
        let anchors: Vec<usize> = members.iter().copied().filter(|&e| ents[e].kind == "v" && !is_inner(Ent, e)).collect();
        /* Anker-Snap im Block: Anker samt gleich-x-Kette innerer Glieder in S (über Vor-/Nachfolger) auf die Säule
           eines äußeren Nachbarn, wenn dort mehr Verbindungen gerade werden als an der alten Lage verloren gehen */
        let anchor_snap = |X: &mut Vec<f64>| -> bool {
            let mut any = false;
            for &a in &anchors {
                let xa = X[a];
                let mut pm = vec![false; NE]; let mut st = vec![a]; pm[a] = true; let mut pl: Vec<usize> = vec![a];
                while let Some(x) = st.pop() {
                    for &y in Ent.pred[x].iter().chain(Ent.succ[x].iter()) {
                        if !pm[y] && in_s[y] && is_inner(Ent, y) && (X[y] - xa).abs() < 0.25 { pm[y] = true; pl.push(y); st.push(y); } } }
                let mut nbs: Vec<usize> = Vec::new();
                for &e in &pl { for &y in Ent.pred[e].iter().chain(Ent.succ[e].iter()) { if !pm[y] { nbs.push(y); } } }
                let at = |X: &[f64], t: f64| nbs.iter().filter(|&&y| (X[y] - t).abs() < 0.25).count();
                let cur_hits = at(X, xa);
                let mut best: Option<(usize, f64)> = None;
                for &y in &nbs { let t = X[y]; if (t - xa).abs() < 0.25 { continue; }
                    let h = at(X, t); if h > cur_hits && best.map_or(true, |(bh, bt)| h > bh || (h == bh && (t - xa).abs() < (bt - xa).abs())) { best = Some((h, t)); } }
                let Some((_, t)) = best else { continue };
                if !fits(X, &pm, t - xa) { continue; }
                let backup = X.clone();
                for &e in &pl { X[e] = t; }
                fit_walls_sel(C, Ent, Ord, X, Some(&own_containers));
                if walls_ok(X, &own_containers) { any = true; } else { *X = backup; }
            }
            any
        };
        let mut best: Option<(usize, f64, Vec<f64>)> = None;
        for &(k, _) in &cands { let d = k as f64 / 2.0;
            if d != 0.0 && !fits(X, &in_s, d) { continue; }
            let mut trial: Vec<f64> = X.clone();
            if d != 0.0 { for &e in &members { trial[e] += d; } fit_walls_sel(C, Ent, Ord, &mut trial, Some(&own_containers)); if !walls_ok(&trial, &own_containers) { continue; } }
            straighten_lines(C, Ent, Ord, Lns, &mut trial, &lines, Some(&active));
            for _r in 0..3 { if !anchor_snap(&mut trial) { break; } straighten_lines(C, Ent, Ord, Lns, &mut trial, &lines, Some(&active)); }
            fit_walls_sel(C, Ent, Ord, &mut trial, Some(&own_containers));
            if !walls_ok(&trial, &own_containers) { continue; }
            let b = bends(&trial);
            let better = match &best { None => b < b0, Some((bb, bd, _)) => b < *bb || (b == *bb && d.abs() < bd.abs()) };
            if better { best = Some((b, d, trial)); }
        }
        if let Some((_, _, t)) = best { *X = t; moved += 1; }
    }
    moved
}

/// Wände an den Inhalt legen — nach innen UND außen (im Gegensatz zu `tighten_walls`): jede Wand auf den Abstand
/// zum äußersten inneren Element über alle Zeilen ihrer Kette; bis Fixpunkt (Mutter-Wände folgen Kind-Wänden).
/// `sel`: nur diese Container. Voraussetzung für Bewegungen nach außen: der Inhalt wurde gegen die fremden Nachbarn
/// geprüft (Gruppen-Block-Snap). Liefert true, wenn etwas gerückt ist.
pub fn fit_walls_sel(C: &C, Ent: &Ent, Ord: &Fin, X: &mut [f64], sel: Option<&[usize]>) -> bool {
    let ents = &Ent.ents; let NE = Ent.NE; let order = &Ord.order;
    let mut pos = vec![0usize; NE];
    for row in order { for (i, &e) in row.iter().enumerate() { pos[e] = i; } }
    let list: Vec<usize> = match sel { Some(s) => s.to_vec(), None => (0..Ent.gBorder.len()).collect() };
    let mut any = false; let mut moved = true; let mut guard = 0usize;
    while moved && guard < 50 {
        moved = false;
        for &gi in &list {
            let B = match &Ent.gBorder[gi] { None => continue, Some(b) => b };
            let mut lim = f64::INFINITY;
            for (i, &ei) in B.bl.iter().enumerate() { let row = &order[B.a + i]; let p = pos[ei];
                if p + 1 < row.len() { lim = js_min(lim, X[row[p + 1]] - sep_of(C, ents, ei, row[p + 1])); } }
            if lim < f64::INFINITY && (lim - X[B.bl[0]]).abs() > 1e-6 { for &ei in &B.bl { X[ei] = lim; } moved = true; }
            lim = f64::NEG_INFINITY;
            for (i, &ei) in B.br.iter().enumerate() { let row = &order[B.a + i]; let p = pos[ei];
                if p > 0 { lim = js_max(lim, X[row[p - 1]] + sep_of(C, ents, row[p - 1], ei)); } }
            if lim > f64::NEG_INFINITY && (lim - X[B.br[0]]).abs() > 1e-6 { for &ei in &B.br { X[ei] = lim; } moved = true; }
        }
        if moved { any = true; }
        guard += 1;
    }
    any
}

/* Wände nachziehen (aus xcoordsBK, seit v4.5.1 gemeinsam; nach BK und nach der Ketten-Glättung): die
   Kompaktierung setzt jede Rand-Kette so weit außen, wie ihre Nachbarn es zulassen; der Inhalt hängt dagegen
   oft an einer langen starren Säule, die tiefere Ebenen nach außen drückt — er rückt von der Wand ab, der
   Rahmen wird grundlos breit. Jede linke Wand so weit nach rechts, jede rechte so weit nach links, wie es die
   Trennabstände in ALLEN Ebenen ihrer Kette erlauben — monoton nach innen, nie nach außen; bis Fixpunkt,
   damit Mutter-Wände hinter nachgerückten Kind-Wänden folgen. Liefert true, wenn etwas gerückt ist. */
pub fn tighten_walls(C: &C, Ent: &Ent, Ord: &Fin, X: &mut [f64]) -> bool {
    let ents = &Ent.ents; let NE = Ent.NE; let order = &Ord.order;
    let is_border = |e: usize| ents[e].kind == "bl" || ents[e].kind == "br";
    let sep = |a: usize, b: usize| -> f64 { let (ba, bb) = (is_border(a), is_border(b));
        (w_of(C, ents, a) + w_of(C, ents, b)) / 2.0 + if ba && bb { PADG + 10.0 } else if ba || bb { PADG + 2.0 } else { GX } };
    let mut pos = vec![0usize; NE];
    for row in order { for (i, &e) in row.iter().enumerate() { pos[e] = i; } }
    let mut any = false; let mut moved = true; let mut guard = 0usize;
    while moved && guard < 50 {
        moved = false;
        for gi in 0..Ent.gBorder.len() {
            let B = match &Ent.gBorder[gi] { None => continue, Some(b) => b };
            let mut lim = f64::INFINITY; let mut cur = f64::NEG_INFINITY;
            for (i, &ei) in B.bl.iter().enumerate() { let row = &order[B.a + i]; let p = pos[ei];
                cur = js_max(cur, X[ei]);
                if p + 1 < row.len() { lim = js_min(lim, X[row[p + 1]] - sep(ei, row[p + 1])); } }
            if lim < f64::INFINITY && lim > cur + 1e-6 { for &ei in &B.bl { X[ei] = lim; } moved = true; }
            lim = f64::NEG_INFINITY; cur = f64::INFINITY;
            for (i, &ei) in B.br.iter().enumerate() { let row = &order[B.a + i]; let p = pos[ei];
                cur = js_min(cur, X[ei]);
                if p > 0 { lim = js_max(lim, X[row[p - 1]] + sep(row[p - 1], ei)); } }
            if lim > f64::NEG_INFINITY && lim < cur - 1e-6 { for &ei in &B.br { X[ei] = lim; } moved = true; }
        }
        if moved { any = true; }
        guard += 1;
    }
    any
}

/// Rahmen-Geometrie aus den Rand-Ketten (gX = Mitte, gW = Breite); Gruppen ohne Rand bleiben unverändert.
pub fn frames_from_walls(Ent: &Ent, X: &[f64], gX: &mut [f64], gW: &mut [f64]) {
    for gi in 0..Ent.gBorder.len() {
        let B = match &Ent.gBorder[gi] { None => continue, Some(b) => b };
        let mut x1 = f64::INFINITY; let mut x2 = f64::NEG_INFINITY;
        for &ei in &B.bl { x1 = js_min(x1, X[ei]); }
        for &ei in &B.br { x2 = js_max(x2, X[ei]); }
        gX[gi] = (x1 + x2) / 2.0; gW[gi] = x2 - x1;
    }
}
