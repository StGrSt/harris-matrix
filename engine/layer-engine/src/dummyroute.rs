//! Dummy-Neusetzung (Option `dummyRoute`, Etappe 4, seit v4.11.0; keine JS-Entsprechung).
//!
//! Nach Ordnung und Feinordnung stehen die Knoten fest. Jede Mehrebenen-Kante wird dann neu durch die
//! Zwischenzeilen gelegt: je Zwischenzeile eine Lücke zwischen zwei Nachbarn (im Container des Dummys), je Lücke
//! wenige Kandidaten-x (Quell-x, Ziel-x, Mitte — auf die Lücke geklemmt). Kürzester Weg (DP über die Zeilen) nach
//! dem Zeichnungsmaß: Kreuzungen im Kanal-Modell plus Knicke. Kanten nacheinander, teuerste zuerst, bis zu drei
//! Runden; angenommen wird nur, was die Kosten der Kante senkt. Ergebnis ist eine Ordnung (`Fin`), x-Zuweisung und
//! Routing laufen unverändert darauf.
//!
//! Kanal-Modell: jede Verbindung im Kanal ist ein waagerechter Lauf mit Senkrechten nach oben (Säulen vom Kanal-
//! Oberrand) und nach unten (Säulen zum Kanal-Unterrand) — eine Einzelkante hat je eine, ein Verteil-Balken einer
//! Fächer-Quelle hat die Quellsäule oben und alle Beine unten, ein Sammel-Trunk eines Ziels alle Zuläufe oben und die
//! Zielsäule unten (M1-Merging). Zwei Läufe kreuzen sich so oft, wie es die bessere der beiden Höhenlagen erzwingt:
//! min(#Oben-Säulen des anderen in meiner Spanne + #meiner Unten-Säulen in seiner Spanne, umgekehrt). Für zwei
//! Einzelkanten ist das genau die Inversion in x. Die Kante selbst ist im ersten Kanal unter einer Fächer-Quelle Teil
//! des Balkens, im letzten Kanal über einem Sammel-Ziel Teil des Trunks: dort zählt nur die Differenz des Trunks mit
//! und ohne sie. Sichtbare Rahmenwände (Senkrechte durch den ganzen Kanal) sind prohibitiv, unsichtbare Container
//! (Lanes, Blöcke, Komponenten) kosten nichts. Knicke: Sprung im Kanal = zwei Ecken, Abzweig vom Balken bzw.
//! Anschluss am Trunk = eine Ecke.
//!
//! Grundregeln bleiben: eine Lücke kommt nur in Frage, wenn ihr innerster Container der Eigentümer des Dummys in
//! dieser Zeile ist (R4, ghostInGroup, Lanes, Blöcke, Komponenten); Zeitgleich-Klassen werden nicht getrennt.

#![allow(non_snake_case)]

use crate::types::*;
use crate::xcoords::{sep_of, w_of};
use std::collections::HashMap;

const W_WIN: f64 = 120.0;       // Fenster um die Spanne Quelle–Ziel, in dem Lücken in Frage kommen
const MAX_SLOTS: usize = 40;    // höchstens so viele Lücken je Zeile (die nächsten an der Spanne)
const C_BEND: f64 = 2.0;        // Sprung im Kanal (zwei Ecken)
const C_TEE: f64 = 1.0;         // Abzweig vom Verteil-Balken / Anschluss am Sammel-Trunk (eine Ecke)
const C_WALL: f64 = 1000.0;     // Rahmenwand (fremder Rahmen im Kanal)
const EPS: f64 = 0.5;
const ROUNDS: usize = 3;

/// Fenwick-Baum über Buckets 0..n (Summen von Gewichten)
struct Fen { t: Vec<f64> }
impl Fen {
    fn new(n: usize) -> Fen { Fen { t: vec![0.0; n + 1] } }
    fn add(&mut self, mut i: usize, w: f64) { i += 1; while i < self.t.len() { self.t[i] += w; i += i & i.wrapping_neg(); } }
    fn prefix(&self, mut i: usize) -> f64 { let mut s = 0.0; i += 1; let n = self.t.len() - 1; if i > n { i = n; } while i > 0 { s += self.t[i]; i -= i & i.wrapping_neg(); } s }   // Summe Buckets 0..=i
}

#[derive(Clone, Copy, PartialEq)]
enum SegKind { Wall, Hidden, Single, Fan, Sam, FanSam }

/// Waagerechter Lauf im Kanal mit Senkrechten nach oben (`tops`) und unten (`bots`), Spanne lo..hi
#[derive(Clone, Default)]
struct Trunk { tops: Vec<f64>, bots: Vec<f64>, lo: f64, hi: f64 }
impl Trunk {
    fn finish(&mut self) { self.tops.sort_by(fcmp); self.bots.sort_by(fcmp);
        let mut lo = f64::INFINITY; let mut hi = f64::NEG_INFINITY;
        for &x in self.tops.iter().chain(self.bots.iter()) { lo = lo.min(x); hi = hi.max(x); }
        self.lo = lo; self.hi = hi; }
}
fn inside(sorted: &[f64], lo: f64, hi: f64) -> usize {           // # Werte strikt in (lo, hi)
    let (a, b) = (lo + EPS, hi - EPS);
    if b <= a { return 0; }
    sorted.partition_point(|&x| x < b) - sorted.partition_point(|&x| x <= a)
}
/// Kreuzungen zweier Läufe bei bester Höhenlage (Läufe als Slices, ohne Allokation)
fn cross_s(a_tops: &[f64], a_bots: &[f64], a_lo: f64, a_hi: f64, b_tops: &[f64], b_bots: &[f64], b_lo: f64, b_hi: f64) -> f64 {
    if a_hi <= b_lo + EPS || b_hi <= a_lo + EPS { return 0.0; }
    let a_above = inside(b_tops, a_lo, a_hi) + inside(a_bots, b_lo, b_hi);
    let b_above = inside(a_tops, b_lo, b_hi) + inside(b_bots, a_lo, a_hi);
    a_above.min(b_above) as f64
}
fn cross_pair(a: &Trunk, b: &Trunk) -> f64 { cross_s(&a.tops, &a.bots, a.lo, a.hi, &b.tops, &b.bots, b.lo, b.hi) }
/// Lauf `c` gegen eine Einzelkante (xu, xv)
fn cross_single(c: &Trunk, xu: f64, xv: f64) -> f64 { cross_s(&c.tops, &c.bots, c.lo, c.hi, &[xu], &[xv], xu.min(xv), xu.max(xv)) }
fn fcmp(a: &f64, b: &f64) -> std::cmp::Ordering { a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal) }

/// Kontext eines Kanals für eine Kante: alles außer der Kante selbst, x aus `xo`
struct GapCtx {
    singles: Vec<(f64, f64)>,        // Einzelkanten (xu, xv), nach xu sortiert
    walls: Vec<f64>,                 // sichtbare Rahmenwände (Senkrechte durch den Kanal), sortiert
    trunks: Vec<Trunk>,              // fremde Verteil-Balken und Sammel-Trunks
    own: Option<Trunk>,              // eigener Balken (erster Kanal, Fächer-Quelle) bzw. Trunk (letzter Kanal, Sammel-Ziel) ohne die Kante
}

/// Kosten eines Laufs `c` gegen alles Fremde (ohne Knick)
fn cost_of(ctx: &GapCtx, c: &Trunk) -> f64 {
    let mut s = 0.0;
    for t in &ctx.trunks { s += cross_pair(c, t); }
    for &(xu, xv) in &ctx.singles { s += cross_single(c, xu, xv); }
    s + C_WALL * inside(&ctx.walls, c.lo, c.hi) as f64
}

/// Kostenmatrix eines Kanals: A = Kandidaten-x oben (aufsteigend), B = unten (aufsteigend)
fn gap_matrix(ctx: &GapCtx, A: &[f64], B: &[f64], first_fan: bool, last_sam: bool, bend_w: f64) -> Vec<Vec<f64>> {
    let (na, nb) = (A.len(), B.len());
    let mut M = vec![vec![0.0f64; nb]; na];
    if let (true, Some(own)) = (first_fan || last_sam, ctx.own.as_ref()) {
        /* geteilter Balken/Trunk: Differenz mit und ohne die Kante */
        let base = cost_of(ctx, own);
        for (ai, &xa) in A.iter().enumerate() { for (bj, &xb) in B.iter().enumerate() {
            let mut t = own.clone();
            if first_fan { t.bots.push(xb); } else { t.tops.push(xa); }
            t.finish();
            let mut c = cost_of(ctx, &t) - base;
            if (xa - xb).abs() > EPS { c += bend_w; }
            M[ai][bj] = c;
        } }
        return M;
    }
    /* Einzelkanten: Inversion (xu<xa ∧ xv>xb) ∨ (xu>xa ∧ xv<xb), Sweep über xa mit zwei Fenwicks über B-Buckets */
    let idx_lt = |x: f64| B.partition_point(|&b| b < x);
    let idx_le = |x: f64| B.partition_point(|&b| b <= x);
    let mut tot_lt = vec![0.0f64; nb];
    for &(_, xv) in &ctx.singles { let k = idx_le(xv); for j in k..nb { tot_lt[j] += 1.0; } }
    let mut f1 = Fen::new(nb + 1); let mut f2 = Fen::new(nb + 1);
    let (mut p1, mut p2) = (0usize, 0usize);
    for (ai, &xa) in A.iter().enumerate() {
        while p1 < ctx.singles.len() && ctx.singles[p1].0 < xa { f1.add(idx_lt(ctx.singles[p1].1), 1.0); p1 += 1; }
        while p2 < ctx.singles.len() && ctx.singles[p2].0 <= xa { f2.add(idx_le(ctx.singles[p2].1), 1.0); p2 += 1; }
        let t1 = f1.prefix(nb);
        for (bj, &xb) in B.iter().enumerate() {
            let up = t1 - f1.prefix(bj);
            let down = tot_lt[bj] - f2.prefix(bj);
            let (lo, hi) = (xa.min(xb), xa.max(xb));
            let mut c = up + down + C_WALL * inside(&ctx.walls, lo, hi) as f64;
            for t in &ctx.trunks { c += cross_s(&[xa], &[xb], lo, hi, &t.tops, &t.bots, t.lo, t.hi); }
            if (xa - xb).abs() > EPS { c += bend_w; }
            M[ai][bj] = c;
        }
    }
    M
}

pub fn dummy_route(C: &C, Ras: &Ras, Ent: &Ent, Lns: &Lns, Fin: &Fin, Xc: &Xc) -> (Fin, DummyRouteStats) {
    let ents = &Ent.ents; let NE = Ent.NE; let segs = &Ent.segs; let chains = &Ent.chains; let L = Ras.L;
    let g = &C.graph; let vE = &g.vE;
    let mut order: Vec<Vec<usize>> = Fin.order.clone();
    let mut xo: Vec<f64> = Xc.X.clone();
    /* Wände sichtbarer Rahmen: je Zeile stehen sie am Inhalt (fit_walls), gezeichnet wird das Rechteck über alle Zeilen —
       im Modell bekommen alle Wand-Entities eines Rahmens dessen äußerste Lage */
    for (gi, gb) in Ent.gBorder.iter().enumerate() {
        if let Some(gb) = gb { if Lns.eg[gi].hidden() { continue; }
            let l = gb.bl.iter().map(|&e| Xc.X[e]).fold(f64::INFINITY, f64::min); let r = gb.br.iter().map(|&e| Xc.X[e]).fold(f64::NEG_INFINITY, f64::max);
            for &e in &gb.bl { xo[e] = l; } for &e in &gb.br { xo[e] = r; } }
    }
    let mut outdeg = vec![0usize; g.V]; let mut indeg = vec![0usize; g.V];
    for &[a, b] in vE { outdeg[a] += 1; indeg[b] += 1; }
    let is_fan = |e: usize| ents[e].kind == "v" && outdeg[ents[e].v.unwrap()] >= 2;
    let is_sam = |e: usize| ents[e].kind == "v" && indeg[ents[e].v.unwrap()] >= 2;
    let zg_cell = C.zgMode == "cell";
    let zg_of = |e: usize| -> i64 { if zg_cell && ents[e].kind == "v" { C.zgOf[g.verts[ents[e].v.unwrap()][0]] } else { -1 } };
    let NG = std::cmp::max(1, L.saturating_sub(1));
    let mut segs_by_gap: Vec<Vec<usize>> = vec![Vec::new(); NG];
    for (si, s) in segs.iter().enumerate() { if s.lay >= 0 && (s.lay as usize) < NG { segs_by_gap[s.lay as usize].push(si); } }
    let kind_of: Vec<SegKind> = segs.iter().map(|s| if !s.edge { if Lns.eg[ents[s.u].g.unwrap()].hidden() { SegKind::Hidden } else { SegKind::Wall } } else {
        match (is_fan(s.u), is_sam(s.v)) { (true, true) => SegKind::FanSam, (true, false) => SegKind::Fan, (false, true) => SegKind::Sam, _ => SegKind::Single } }).collect();
    /* Kandidaten: Mehrebenen-Kanten mit lückenloser Dummy-Kette */
    let mut cand: Vec<usize> = Vec::new();
    for (ei, ch) in chains.iter().enumerate() {
        if ch.is_empty() { continue; }
        let [a, b] = vE[ei]; let (ra, rb) = (ents[Ent.entOfV[a]].lay, ents[Ent.entOfV[b]].lay);
        if rb <= ra + 1 || ch.len() != rb - ra - 1 { continue; }
        if ch.iter().enumerate().any(|(i, &d)| ents[d].lay != ra + 1 + i) { continue; }
        cand.push(ei);
    }
    let mut pos = vec![0usize; NE];
    let sync = |order: &[Vec<usize>], pos: &mut [usize], k: usize| { for (i, &e) in order[k].iter().enumerate() { pos[e] = i; } };
    for k in 0..L { sync(&order, &mut pos, k); }

    /* Kanal-Kontext für Kante ei (first/last: eigener Balken bzw. Trunk ohne die Kante) */
    let build_ctx = |g_: usize, ei: usize, s_ent: usize, t_ent: usize, first_fan: bool, last_sam: bool, xo: &[f64]| -> GapCtx {
        let mut singles: Vec<(f64, f64)> = Vec::new(); let mut walls: Vec<f64> = Vec::new();
        let mut fan_idx: HashMap<usize, usize> = HashMap::new(); let mut fans: Vec<(usize, Trunk)> = Vec::new();
        let mut sam_idx: HashMap<usize, usize> = HashMap::new(); let mut sams: Vec<(usize, Trunk)> = Vec::new();
        for &si in &segs_by_gap[g_] {
            let s = &segs[si];
            if s.e == Some(ei) { continue; }
            let (xu, xv) = (xo[s.u], xo[s.v]);
            match kind_of[si] {
                SegKind::Wall => walls.push(xu),
                SegKind::Hidden => {}
                SegKind::Single => singles.push((xu, xv)),
                k => {
                    if matches!(k, SegKind::Fan | SegKind::FanSam) {
                        let i = *fan_idx.entry(s.u).or_insert_with(|| { fans.push((s.u, Trunk { tops: vec![xu], ..Default::default() })); fans.len() - 1 });
                        fans[i].1.bots.push(xv);
                    }
                    if matches!(k, SegKind::Sam | SegKind::FanSam) {
                        let i = *sam_idx.entry(s.v).or_insert_with(|| { sams.push((s.v, Trunk { bots: vec![xv], ..Default::default() })); sams.len() - 1 });
                        sams[i].1.tops.push(if matches!(k, SegKind::FanSam) { xv } else { xu });   // Fächer-Quelle läuft auf der Zielspalte ein
                    }
                }
            }
        }
        singles.sort_by(|a, b| fcmp(&a.0, &b.0)); walls.sort_by(fcmp);
        let mut own: Option<Trunk> = None; let mut trunks: Vec<Trunk> = Vec::new();
        for (u, mut t) in fans { t.finish(); if first_fan && u == s_ent { own = Some(t); } else { trunks.push(t); } }
        for (v, mut t) in sams { t.finish(); if last_sam && v == t_ent { own = Some(t); } else { trunks.push(t); } }
        if first_fan && own.is_none() { let mut t = Trunk { tops: vec![xo[s_ent]], ..Default::default() }; t.finish(); own = Some(t); }
        if last_sam && own.is_none() { let mut t = Trunk { bots: vec![xo[t_ent]], ..Default::default() }; t.finish(); own = Some(t); }
        GapCtx { singles, walls, trunks, own }
    };
    /* Kosten eines Pfads (x je Zeile von Quelle bis Ziel) */
    let path_cost = |ei: usize, s_ent: usize, t_ent: usize, xs: &[f64], xo: &[f64]| -> f64 {
        let r0 = ents[s_ent].lay; let n = xs.len() - 1; let mut c = 0.0;
        for i in 0..n {
            let (ff, ls) = (i == 0 && is_fan(s_ent), i + 1 == n && is_sam(t_ent));
            let ctx = build_ctx(r0 + i, ei, s_ent, t_ent, ff, ls, xo);
            let bend_w = if ff || ls { C_TEE } else { C_BEND };
            c += gap_matrix(&ctx, &[xs[i]], &[xs[i + 1]], ff, ls, bend_w)[0][0];
        }
        c
    };
    /* Lücken einer Zeile für Dummy d: (Einfügeindex in der Zeile ohne d, Kandidaten-x); cur_idx = pos[d] */
    let slots_of = |order: &[Vec<usize>], k: usize, d: usize, cur_idx: usize, xs: f64, xt: f64, xo: &[f64]| -> Vec<(usize, f64)> {
        let others: Vec<usize> = order[k].iter().copied().filter(|&e| e != d).collect();
        let owner = ents[d].owner;
        let mut inner: Vec<i64> = Vec::with_capacity(others.len() + 1);     // innerster Container je Lücke i (vor others[i])
        let mut stack: Vec<i64> = Vec::new();
        for i in 0..=others.len() {
            inner.push(*stack.last().unwrap_or(&-1));
            if i < others.len() { let e = &ents[others[i]];
                if e.kind == "bl" { stack.push(e.g.unwrap() as i64); } else if e.kind == "br" { stack.pop(); } }
        }
        let want = if inner[cur_idx] == owner { owner } else { inner[cur_idx] };   // Sicherung: Container der aktuellen Lage
        let (lo_w, hi_w) = (xs.min(xt) - W_WIN, xs.max(xt) + W_WIN);
        let mut out: Vec<(usize, f64, f64, f64)> = Vec::new();                 // (i, lo, hi, Abstand zur Spanne)
        for i in 0..=others.len() {
            if inner[i] != want { continue; }
            let (l, r) = (if i > 0 { Some(others[i - 1]) } else { None }, if i < others.len() { Some(others[i]) } else { None });
            if let (Some(l), Some(r)) = (l, r) { let (zl, zr) = (zg_of(l), zg_of(r)); if zl >= 0 && zl == zr { continue; } }   // Zeitgleich-Klasse nicht trennen
            let mut lo = l.map_or(f64::NEG_INFINITY, |l| xo[l] + sep_of(C, ents, l, d));
            let mut hi = r.map_or(f64::INFINITY, |r| xo[r] - sep_of(C, ents, d, r));
            /* zu enge Lücke (Abstände nicht erfüllbar, BK weitet später): x strikt zwischen den Nachbarn selbst — nie
               außerhalb (ein Kandidaten-x jenseits der Rahmenwand ließ den Balken durch die Wand „wandern“, test 17:18) */
            if lo > hi { match (l, r) {
                (Some(l), Some(r)) => { if xo[l] >= xo[r] - 1.0 { if i != cur_idx { continue; } } let m = (xo[l] + xo[r]) / 2.0; lo = m; hi = m; }
                _ => { let m = if lo.is_finite() { lo } else { hi }; lo = m; hi = m; } } }
            let dist = if hi < xs.min(xt) { xs.min(xt) - hi } else if lo > xs.max(xt) { lo - xs.max(xt) } else { 0.0 };
            if i != cur_idx && (hi < lo_w || lo > hi_w) { continue; }
            out.push((i, lo, hi, dist));
        }
        if out.len() > MAX_SLOTS {
            let mut idx: Vec<usize> = (0..out.len()).collect();
            idx.sort_by(|&a, &b| fcmp(&out[a].3, &out[b].3).then(a.cmp(&b)));
            let keep: std::collections::HashSet<usize> = idx.iter().take(MAX_SLOTS).copied().chain(out.iter().enumerate().filter(|(_, o)| o.0 == cur_idx).map(|(j, _)| j)).collect();
            out = out.into_iter().enumerate().filter(|(j, _)| keep.contains(j)).map(|(_, o)| o).collect();
        }
        let mut res: Vec<(usize, f64)> = Vec::new();
        for (i, lo, hi, _) in out {
            let mut pts: Vec<f64> = Vec::new();
            {
                for x in [xs, xt] { pts.push(x.max(lo).min(hi)); }
                if lo.is_finite() && hi.is_finite() { pts.push((lo + hi) / 2.0); }
                else if lo.is_finite() { pts.push(lo + w_of(C, ents, d)); } else if hi.is_finite() { pts.push(hi - w_of(C, ents, d)); }
                if i == cur_idx { let xc = xo[d]; if xc >= lo - 1e-9 && xc <= hi + 1e-9 { pts.push(xc); } }
            }
            pts.sort_by(fcmp);
            let mut last = f64::NAN;
            for x in pts { if !x.is_finite() { continue; } if last.is_nan() || (x - last).abs() > EPS { res.push((i, x)); last = x; } }
        }
        res
    };

    let n_cand = cand.len();
    let mut cost_before = 0.0; let mut moved = 0usize; let mut rounds = 0usize;
    let mut cur_cost: Vec<f64> = vec![0.0; vE.len()];
    for &ei in &cand { let [a, b] = vE[ei]; let (se, te) = (Ent.entOfV[a], Ent.entOfV[b]);
        let xs: Vec<f64> = std::iter::once(xo[se]).chain(chains[ei].iter().map(|&d| xo[d])).chain(std::iter::once(xo[te])).collect();
        cur_cost[ei] = path_cost(ei, se, te, &xs, &xo); cost_before += cur_cost[ei]; }
    for round in 0..ROUNDS {
        rounds = round + 1; let mut any = false;
        let mut ord_c: Vec<usize> = cand.clone();
        ord_c.sort_by(|&a, &b| fcmp(&cur_cost[b], &cur_cost[a]).then(a.cmp(&b)));
        for &ei in &ord_c {
            let [a, b] = vE[ei]; let (se, te) = (Ent.entOfV[a], Ent.entOfV[b]); let ch = &chains[ei];
            let (xs, xt) = (xo[se], xo[te]); let r0 = ents[se].lay;
            let states: Vec<Vec<(usize, f64)>> = ch.iter().map(|&d| slots_of(&order, ents[d].lay, d, pos[d], xs, xt, &xo)).collect();
            if std::env::var("SW_DR_EDGE").map_or(false, |v| v == ei.to_string()) {
                for (i, &d) in ch.iter().enumerate() { let k = ents[d].lay;
                    eprintln!("DR-SLOTS e{} Zeile {} owner {} pos {} x {:.0}: {:?}", ei, k, ents[d].owner, pos[d], xo[d], states[i].iter().map(|s| (s.0, s.1.round())).collect::<Vec<_>>());
                    eprintln!("   Zeile {}: {:?}", k, order[k].iter().map(|&e| format!("{}{}@{:.0}", ents[e].kind, ents[e].g.map_or(String::new(), |g| g.to_string()), xo[e])).collect::<Vec<_>>()); }
            }
            if states.iter().any(|s| s.is_empty()) { continue; }
            let n = ch.len();
            let mut from: Vec<Vec<usize>> = Vec::with_capacity(n + 1);
            let mut prev_x: Vec<f64> = vec![xs]; let mut prev_cost: Vec<f64> = vec![0.0];
            for i in 0..=n {
                let (ff, ls) = (i == 0 && is_fan(se), i == n && is_sam(te));
                let ctx = build_ctx(r0 + i, ei, se, te, ff, ls, &xo);
                let bend_w = if ff || ls { C_TEE } else { C_BEND };
                let cur_x: Vec<f64> = if i < n { states[i].iter().map(|s| s.1).collect() } else { vec![xt] };
                let M = gap_matrix(&ctx, &prev_x, &cur_x, ff, ls, bend_w);
                let mut bc = vec![f64::INFINITY; cur_x.len()]; let mut bf = vec![0usize; cur_x.len()];
                for (pj, &pc) in prev_cost.iter().enumerate() { for cj in 0..cur_x.len() {
                    let v = pc + M[pj][cj]; if v < bc[cj] - 1e-9 { bc[cj] = v; bf[cj] = pj; } } }
                from.push(bf); prev_x = cur_x; prev_cost = bc;
            }
            let total = prev_cost[0];
            if total < cur_cost[ei] - 1e-9 {
                let mut sel: Vec<usize> = vec![0; n]; let mut j = from[n][0];
                for i in (0..n).rev() { sel[i] = j; j = from[i][j]; }
                for (i, &d) in ch.iter().enumerate() {
                    let k = ents[d].lay; let (slot, x) = states[i][sel[i]];
                    let mut row: Vec<usize> = order[k].iter().copied().filter(|&e| e != d).collect();
                    row.insert(slot, d); order[k] = row; sync(&order, &mut pos, k);
                    xo[d] = x;
                }
                moved += 1; any = true; cur_cost[ei] = total;
            }
        }
        if !any { break; }
    }
    let cost_after: f64 = cand.iter().map(|&ei| cur_cost[ei]).sum();
    if std::env::var("SW_DR_TRACE").is_ok() {                                   // Diagnose: Kosten je Kante vorher/nachher
        for &ei in &cand { let [a, b] = vE[ei]; let (se, te) = (Ent.entOfV[a], Ent.entOfV[b]);
            let xs0: Vec<f64> = std::iter::once(Xc.X[se]).chain(chains[ei].iter().map(|&d| Xc.X[d])).chain(std::iter::once(Xc.X[te])).collect();
            let xs1: Vec<f64> = std::iter::once(xo[se]).chain(chains[ei].iter().map(|&d| xo[d])).chain(std::iter::once(xo[te])).collect();
            eprintln!("DR e{} {}->{} vorher {:?} = {}  nachher {:?} = {}", ei, a, b, xs0.iter().map(|x| x.round()).collect::<Vec<_>>(), path_cost(ei, se, te, &xs0, &Xc.X), xs1.iter().map(|x| x.round()).collect::<Vec<_>>(), cur_cost[ei]); }
    }

    /* Kreuzungszahl je Rinne und gesamt wie in refine/chainpass (reine Kanten-Zählung, Port-Ränge) */
    let PK: i64 = if Ent.portK != 0 { Ent.portK as i64 } else { 1 };
    let rU = |t: &EntSeg| -> i64 { pos[t.u] as i64 * PK + match t.e { Some(e) => Ent.portU[e] as i64, None => 0 } };
    let rV = |t: &EntSeg| -> i64 { pos[t.v] as i64 * PK + match t.e { Some(e) => Ent.portV[e] as i64, None => 0 } };
    let mut crossGap = vec![0i64; NG]; let mut cross = 0i64;
    for g_ in 0..L.saturating_sub(1) {
        let l: Vec<usize> = segs_by_gap[g_].iter().copied().filter(|&si| segs[si].edge).collect(); let mut t = 0i64;
        for i in 0..l.len() { for j in i + 1..l.len() {
            let (si, sj) = (&segs[l[i]], &segs[l[j]]);
            if (rU(si) - rU(sj)) * (rV(si) - rV(sj)) < 0 { t += 1; }
        } }
        crossGap[g_] = t; cross += t;
    }
    let st = DummyRouteStats { edges: n_cand, moved, rounds, costBefore: cost_before, costAfter: cost_after };
    (Fin { order, pos: pos.iter().map(|&p| p as i32).collect(), cross, crossGap, moves: Fin.moves, chain: Fin.chain.clone(), dummy: Some(st.clone()) }, st)
}
