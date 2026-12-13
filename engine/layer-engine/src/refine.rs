//! Port von src/refine.js — Stufe 7: Feinordnung nach der Montage.
//! Verbund-Züge auf der obersten Ebene: ein starrer Block (Lane) tauscht mit der benachbarten
//! Einheit — einzelner Knoten, zusammenhängende Knoten-/Dummy-Kette oder anderer Block —
//! gleichzeitig in allen gemeinsamen Ebenen die Seite. Die Montage bewertet nur Einzel-Ebenen
//! und findet solche Züge nicht. Greedy bis zum Fixpunkt; ein Zug zählt nur, wenn die
//! Gesamtkreuzungen sinken. Zusätzlich (optional): Spiegel-Züge (rl-Spiegelung eines Lane-/
//! Gruppen-Inhalts — erhält die internen Kreuzungen, ändert nur die Außenwirkung) und dieselben
//! Züge innerhalb jeder Lane (Satellit wechselt die Seite seiner Gruppe, global bewertet statt
//! lane-blind). Sonst bleiben Blockinhalte unangetastet.
//!
//! Transkription: Einheiten-Namen `'b'+gi` / `'c'+find(ei)` → `TokU::B(gi)` /
//! `TokU::C(wurzel)`; die UF-Wurzel wird einmal je Entity vorberechnet (die Union-Find-Struktur
//! ändert sich nach dem Aufbau nicht mehr). `row.indexOf(x)` → `pos[x]` (pos ist nach jeder
//! Zeilenänderung synchron). Array-Identität `lo===s.ra` → Vergleich der Läufe.

use crate::jscoll::JsMap;
use crate::types::*;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
enum TokU { B(usize), C(usize) }

/// Token einer Scope-Zeile: `{u, seg, blk}` — seg als Indexbereich a..=b in `order[k]` (seit v3.5.1;
/// bis dahin eine Kopie der Einträge — Tokens leben nur, solange die Zeile unverändert ist)
#[derive(Clone, Debug)]
struct Tok { u: TokU, a: usize, b: usize, blk: bool }
/// Token-Folge mit den Grenzen des Scope-Segments (`out.s0`, `out.e0`)
struct Toks { toks: Vec<Tok>, s0: usize, e0: usize }

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Run { None, Mixed, At([usize; 2]) }

struct Shared { k: usize, toks: std::rc::Rc<Toks>, ra: [usize; 2], rb: [usize; 2] }
struct Swap { shared: Vec<Shared>, gaps: Vec<usize>, bak: Vec<Vec<usize>>, cbak: Vec<(usize, f64, f64)> }

/* Wände (Border-Ketten starrer Rahmen) wie in der Ordnung: ein Seiten-
   wechsel kostet W_WALL je Wand-Inversion im Zug-Ziel — berichtet wird
   weiterhin die reine Kanten-Kreuzungszahl. */
const W_WALL: f64 = 1.0;

struct R<'a> {
    c: &'a Ctr, ents: &'a [Entity], segs: &'a [EntSeg], eg: &'a [EgGroup], g_border: &'a [Option<GBorder>],
    l: usize, order: Vec<Vec<usize>>, pos: Vec<i64>, pk: i64, p_u: &'a [i32], p_v: &'a [i32],
    edge_segs_by_gap: Vec<Vec<usize>>, wall_segs_by_gap: Vec<Vec<usize>>,
    sibeps: f64, fine_bb: bool, fine_cc: bool, fine_wide: bool,
    zg_multi: Vec<usize>, zg_cell: bool, zg_of: &'a [i64],
    root: Vec<usize>,          // find(ei) je Entity (Union-Find, einmalig)
    moves: usize,
    /* Rechen-Abkürzungen (seit v3.5.1, Ergebnis bitidentisch):
       rows_c[w] = aufsteigende Ebenen aller Entities mit UF-Wurzel w — eine Ketten-Einheit kann nur dort
       als Token vorkommen; gc/gw = Rinnen-Cache für sum_g (Kanten- bzw. Wand-Term, NaN = ungültig),
       ungültig bei jeder Änderung einer der beiden Zeilen (sync_row), bei Rücknahme zurückgeschrieben */
    rows_c: Vec<Vec<usize>>, gc: Vec<f64>, gw: Vec<f64>,
    /* Tausch-Differenz statt Neuzählung (seit v3.6.1, Ergebnis identisch): es_of/ws_of = Kanten- bzw.
       Wand-Segmente je Entity; fast = Gewicht 1 je Paar (wSib aus) und jedes Segment verbindet
       Nachbarzeilen — dann ist die Zieländerung eines Tauschs exakt aus den Paaren der beiden Läufe
       bestimmbar und der Rinnen-Cache wird nachgeführt */
    es_of: Vec<Vec<usize>>, ws_of: Vec<Vec<usize>>, fast: bool,
    /* Token-Cache (seit v3.6.1, Ergebnis identisch): Token-Folge je (Zeile, Scope) hängt nur von
       order[k] ab; ver[k] zählt jede Änderung der Zeile, ein Eintrag gilt nur für seinen Stand */
    ver: Vec<u64>, tok_cache: std::cell::RefCell<std::collections::HashMap<(usize, i64), (u64, std::rc::Rc<Toks>)>>,
}

/* Zahl der Paare mit (a_i−a_j)·(b_i−b_j) < 0 (strikt gegenläufig; Gleichstand in a oder b zählt nicht)
   in O(m log m): nach (a, b) sortiert, Gruppen gleichen a erst abfragen, dann einfügen; Fenwick über
   die komprimierten b. Ersetzt die Paarschleife bei Gewicht 1 je Paar — ganzzahlig, also exakt. */
fn fen_add(t: &mut [i64], mut i: usize) { while i < t.len() { t[i] += 1; i += i & i.wrapping_neg(); } }
fn fen_sum(t: &[i64], mut i: usize) -> i64 { let mut s = 0; while i > 0 { s += t[i]; i -= i & i.wrapping_neg(); } s }
fn count_inv(mut v: Vec<(i64, i64)>) -> i64 {
    if v.len() < 2 { return 0; }
    v.sort_unstable();
    let mut bs: Vec<i64> = v.iter().map(|x| x.1).collect(); bs.sort_unstable(); bs.dedup();
    let mut fen = vec![0i64; bs.len() + 1];
    let (mut t, mut placed, mut s) = (0i64, 0i64, 0usize);
    while s < v.len() {
        let mut e = s; while e < v.len() && v[e].0 == v[s].0 { e += 1; }
        for x in &v[s..e] { let bi = bs.partition_point(|&y| y <= x.1); t += placed - fen_sum(&fen, bi); }
        for x in &v[s..e] { let bi = bs.partition_point(|&y| y < x.1) + 1; fen_add(&mut fen, bi); }
        placed += (e - s) as i64; s = e;
    }
    t
}
/* Paare (Kante, Wand) mit (a_e−a_w)·(b_e−b_w) < 0: gemeinsam nach a sortiert; je Gruppe gleichen a fragt
   eine Kante die früheren Wände mit größerem b ab, eine Wand die früheren Kanten mit größerem b. */
fn count_cross2(es: &[(i64, i64)], ws: &[(i64, i64)]) -> i64 {
    if es.is_empty() || ws.is_empty() { return 0; }
    let mut v: Vec<(i64, i64, bool)> = es.iter().map(|&(a, b)| (a, b, false)).chain(ws.iter().map(|&(a, b)| (a, b, true))).collect();
    v.sort_unstable();
    let mut bs: Vec<i64> = v.iter().map(|x| x.1).collect(); bs.sort_unstable(); bs.dedup();
    let mut fe = vec![0i64; bs.len() + 1]; let mut fw = vec![0i64; bs.len() + 1];
    let (mut t, mut ne, mut nw, mut s) = (0i64, 0i64, 0i64, 0usize);
    while s < v.len() {
        let mut e = s; while e < v.len() && v[e].0 == v[s].0 { e += 1; }
        for x in &v[s..e] { let bi = bs.partition_point(|&y| y <= x.1);
            if x.2 { t += ne - fen_sum(&fe, bi); } else { t += nw - fen_sum(&fw, bi); } }
        for x in &v[s..e] { let bi = bs.partition_point(|&y| y < x.1) + 1;
            if x.2 { fen_add(&mut fw, bi); nw += 1; } else { fen_add(&mut fe, bi); ne += 1; } }
        s = e;
    }
    t
}

/// `refineOrder(C, Ras, Ent, Ord, Lns, o)` — refine.js:13-277. `log` = `o.log`.
pub fn refine_order<'l>(c: &C, ras: &Ras, ent: &Ent, ord: &Ord, lns: &Lns, o: &Params, mut log: Option<&'l mut (dyn FnMut(&str) + 'l)>) -> Fin {
    let order: Vec<Vec<usize>> = ord.order.clone();
    let l = ras.L;
    let ne = ent.NE;
    let segs = &ent.segs;
    /* Port-Ränge wie in der Ordnung (ordering.js, entities.js): pos·portK +
       Port je Segment-Ende, damit Ketten aus derselben Zeitgleich-Klasse
       gegen die Box-Reihenfolge ihrer Mitglieder als Kreuzung zählen */
    let pk: i64 = if ent.portK != 0 { ent.portK as i64 } else { 1 };
    let gaps = std::cmp::max(1, l as i64 - 1) as usize;
    let mut edge_segs_by_gap: Vec<Vec<usize>> = (0..gaps).map(|_| Vec::new()).collect();
    for (si, s) in segs.iter().enumerate() { if s.edge && s.lay >= 0 && (s.lay as usize) < gaps { edge_segs_by_gap[s.lay as usize].push(si); } }
    let mut wall_segs_by_gap: Vec<Vec<usize>> = (0..gaps).map(|_| Vec::new()).collect();
    for (si, s) in segs.iter().enumerate() { if !s.edge && s.lay >= 0 && (s.lay as usize) < gaps { wall_segs_by_gap[s.lay as usize].push(si); } }
    /* wt: Geschwister-Paare (gleiche Quelle/gleiches Ziel, nur Einzelknoten-
       Klassen) zählen nur ε — wie in der Ordnung; entschieden gewichtet,
       berichtet echt. */
    let sibeps = if !o.wSib { 1.0 } else { 0.01 };

    /* Zeitgleich-Zeilen (zg 'cell'): teilen sich zwei Klassen eine Zeile, hat
       die Ordnung ihre Mitglieder beieinander gestellt (zgGroupRows). Kein
       Zug darf das wieder verschränken — jede Zugart prüft die betroffenen
       Zeilen und nimmt den Zug sonst zurück (R10; bis v2.2.1 war das nur ein
       Befund, keine Bedingung: ZgGross lp/none/cell 1134 ⇄ Lane Gruppe 10). */
    let zg_multi: Vec<usize> = ras.zgRows.as_ref().map_or(Vec::new(), |zr| zr.iter().filter(|z| z.classes.len() > 1).map(|z| z.k).collect());
    let zg_cell = c.zgMode == "cell"; // `C.zgOf` ist stets ein Array (truthy)

    /* Einheiten je Geltungsbereich (Scope): Scope -1 = oberste Ebene, Scope
       gi = Inhalt des Containers gi (Lane). Block = Kind-Container des
       Scopes; Knoten und Dummies desselben Eigentümers verschmelzen über
       ihre Kanten-Segmente zu Ketten (Brücken-Pfade, freie Komponenten,
       Satellit + Anhang). Jede Einheit zieht als Ganzes. */
    let own_of = |ei: usize| -> i64 { let e = &ent.ents[ei]; if e.owner >= 0 { e.owner } else { -1 } };
    let mut uf: Vec<usize> = (0..ne).collect();
    fn find(uf: &mut Vec<usize>, v: usize) -> usize { if uf[v] == v { v } else { let r = find(uf, uf[v]); uf[v] = r; r } }
    for s in segs.iter() { if s.edge && own_of(s.u) == own_of(s.v) { let ru = find(&mut uf, s.u); let rv = find(&mut uf, s.v); uf[ru] = rv; } }
    let root: Vec<usize> = (0..ne).map(|v| find(&mut uf, v)).collect();
    let mut rows_c: Vec<Vec<usize>> = (0..ne).map(|_| Vec::new()).collect();
    for ei in 0..ne { rows_c[root[ei]].push(ent.ents[ei].lay); }
    for r in rows_c.iter_mut() { r.sort_unstable(); r.dedup(); }

    let mut r = R {
        c: &c.graph, ents: &ent.ents, segs, eg: &lns.eg, g_border: &ent.gBorder,
        l, order, pos: vec![0; ne], pk, p_u: &ent.portU, p_v: &ent.portV,
        edge_segs_by_gap, wall_segs_by_gap,
        sibeps, fine_bb: o.fineBB, fine_cc: o.fineCC, fine_wide: o.fine == "wide",
        zg_multi, zg_cell, zg_of: &c.zgOf, root, moves: 0,
        rows_c, gc: vec![f64::NAN; gaps], gw: vec![f64::NAN; gaps],
        es_of: (0..ne).map(|_| Vec::new()).collect(), ws_of: (0..ne).map(|_| Vec::new()).collect(), fast: false,
        ver: vec![0; l], tok_cache: std::cell::RefCell::new(std::collections::HashMap::new()),
    };
    for (si, sg) in segs.iter().enumerate() {
        if sg.edge { r.es_of[sg.u].push(si); r.es_of[sg.v].push(si); } else { r.ws_of[sg.u].push(si); r.ws_of[sg.v].push(si); }
    }
    r.fast = sibeps == 1.0 && segs.iter().all(|sg| sg.lay >= 0 && ent.ents[sg.u].lay as i64 == sg.lay && ent.ents[sg.v].lay as i64 == sg.lay + 1);
    for k in 0..l { r.sync_row(k); }
    if o.fine == "off" { return r.done(0); }

    /* Scopes: oberste Ebene immer; jede Lane, wenn Seitenwechsel erlaubt.
       Spiegel-Kandidaten: jeder Container mit Rändern (Lanes + Gruppen). */
    let mut scopes: Vec<i64> = vec![-1];
    /* Komponenten-Container (seit v4.5.0) sind wie die oberste Ebene immer ein Scope — ihre Liste trägt die freien Knoten */
    for (gi, g) in lns.eg.iter().enumerate() { if g.comp && ent.gBorder[gi].is_some() { scopes.push(gi as i64); } }
    if o.fineSat {
        for (gi, g) in lns.eg.iter().enumerate() { if g.lane && ent.gBorder[gi].is_some() { scopes.push(gi as i64); } }
    }
    let mirror_scopes: Vec<usize> = if !o.fineMir { vec![] } else { (0..lns.eg.len()).filter(|&gi| ent.gBorder[gi].is_some()).collect() };
    let iter = std::cmp::max(1, if o.fineIter != 0 { o.fineIter } else { 30 });
    let mut guard = 0; let mut moved = true;
    while moved && guard < iter {
        if let Some(lg) = log.as_mut() { let msg = format!("  Fein-Iteration {}/{}: {} Züge, {} Kreuzungen", guard + 1, iter, r.moves, r.total()); lg(&msg); }
        moved = false;
        for &ci in &scopes {
            if r.fine_wide {
                for (u, is_blk) in r.unit_list(ci) {
                    if r.try_shift(u, is_blk, 1, ci) { moved = true; }
                    if r.try_shift(u, is_blk, -1, ci) { moved = true; }
                }
            } else {
                let [k0, k1] = r.span_of(ci);
                for k in k0..=k1 {
                    let mut i: i64 = 0;
                    /* Token-Folge nur nach einem Zug neu (seit v3.5.1): ein verworfener Zug stellt
                       die Zeilen exakt wieder her, die Folge ist dann dieselbe */
                    let mut cur = r.tokens_at(k, ci);
                    loop {
                        let toks = match &cur { Some(t) => t, None => break };
                        if (i + 1) as usize >= toks.toks.len() { break; }
                        let a = &toks.toks[i as usize]; let b = &toks.toks[i as usize + 1];
                        if a.u == b.u || !r.pair_ok(a.blk, b.blk) { i += 1; continue; }
                        let (au, bu) = (a.u, b.u);
                        if r.try_swap(au, bu, ci) { moved = true; i = -1; cur = r.tokens_at(k, ci); }
                        i += 1;
                    }
                }
            }
        }
        for &ci in &mirror_scopes { if r.try_mirror(ci) { moved = true; } }
        guard += 1;
    }
    let moves = r.moves;
    r.done(moves)
}

impl<'a> R<'a> {
    #[inline] fn r_u(&self, si: usize) -> i64 { let s = &self.segs[si]; self.pos[s.u] * self.pk + match s.e { Some(e) => self.p_u[e] as i64, None => 0 } }
    #[inline] fn r_v(&self, si: usize) -> i64 { let s = &self.segs[si]; self.pos[s.v] * self.pk + match s.e { Some(e) => self.p_v[e] as i64, None => 0 } }
    fn sync_row(&mut self, k: usize) {
        self.ver[k] += 1;
        for i in 0..self.order[k].len() { let ei = self.order[k][i]; self.pos[ei] = i as i64; }
        if k > 0 && k - 1 < self.gc.len() { self.gc[k - 1] = f64::NAN; self.gw[k - 1] = f64::NAN; }
        if k < self.gc.len() { self.gc[k] = f64::NAN; self.gw[k] = f64::NAN; }
    }
    /// Cache-Stand der Rinnen an den Zeilen ks (vor einer Änderung), zum Zurückschreiben bei Rücknahme
    fn cache_of(&self, ks: &[usize]) -> Vec<(usize, f64, f64)> {
        let mut out = Vec::new();
        for &k in ks { for g in [k as i64 - 1, k as i64] {
            if g < 0 || g as usize >= self.gc.len() || out.iter().any(|x: &(usize, f64, f64)| x.0 == g as usize) { continue; }
            out.push((g as usize, self.gc[g as usize], self.gw[g as usize])); } }
        out
    }
    fn cache_restore(&mut self, c: &[(usize, f64, f64)]) { for &(g, a, b) in c { self.gc[g] = a; self.gw[g] = b; } }
    #[inline] fn border(&self, gi: usize) -> &'a GBorder { self.g_border[gi].as_ref().expect("Container ohne gBorder") }
    fn gap_wall_cross(&self, g: usize) -> i64 {
        let ws = &self.wall_segs_by_gap[g]; let es = &self.edge_segs_by_gap[g];
        /* Sortier-Zählung statt Paarschleife (seit v3.5.1): ganzzahlig, identisch */
        if !ws.is_empty() && !es.is_empty() {
            let ev: Vec<(i64, i64)> = es.iter().map(|&s| (self.r_u(s), self.r_v(s))).collect();
            let wv: Vec<(i64, i64)> = ws.iter().map(|&w| (self.r_u(w), self.r_v(w))).collect();
            return count_cross2(&ev, &wv);
        }
        let mut t = 0i64;
        for &w in ws { let (wu, wv) = (self.r_u(w), self.r_v(w));
            for &s in es { if (self.r_u(s) - wu) * (self.r_v(s) - wv) < 0 { t += 1; } } }
        t
    }
    #[inline] fn singl(&self, x: usize) -> bool { self.c.verts[x].len() == 1 }
    fn w_pair(&self, a: usize, b: usize) -> f64 {
        let aa = self.c.vE[a]; let bb = self.c.vE[b];
        if (aa[0] == bb[0] && self.singl(aa[0])) || (aa[1] == bb[1] && self.singl(aa[1])) { self.sibeps } else { 1.0 }
    }
    fn gap_cross(&self, g: usize, wt: bool) -> f64 {
        let l = &self.edge_segs_by_gap[g]; let mut t = 0.0f64;
        /* Gewicht 1 je Paar (ungewichtet oder sibeps = 1): Sortier-Zählung in O(m log m) statt O(m²);
           ganzzahlig, also exakt derselbe Wert (seit v3.5.1) */
        if !wt || self.sibeps == 1.0 {
            return count_inv(l.iter().map(|&s| (self.r_u(s), self.r_v(s))).collect()) as f64;
        }
        for i in 0..l.len() { let (ui, vi) = (self.r_u(l[i]), self.r_v(l[i]));
            for j in i + 1..l.len() {
                if (ui - self.r_u(l[j])) * (vi - self.r_v(l[j])) < 0 {
                    t += if wt { self.w_pair(self.segs[l[i]].e.unwrap(), self.segs[l[j]].e.unwrap()) } else { 1.0 };
                }
            } }
        t
    }
    fn total(&self) -> i64 { let mut t = 0i64; for g in 0..self.l.saturating_sub(1) { t += self.gap_cross(g, false) as i64; } t }
    fn done(&self, moves: usize) -> Fin {
        let mut cg = vec![0i64; std::cmp::max(1, self.l as i64 - 1) as usize];
        for g in 0..self.l.saturating_sub(1) { cg[g] = self.gap_cross(g, false) as i64; }
        Fin { order: self.order.clone(), pos: self.pos.iter().map(|&p| p as i32).collect(), cross: self.total(), crossGap: cg, moves, chain: None, dummy: None }
    }
    #[inline] fn zg_of_v(&self, v: usize) -> i64 { if self.zg_cell { self.zg_of[self.c.verts[v][0]] } else { -1 } }
    fn zg_row_ok(&self, k: usize) -> bool {
        if !self.zg_multi.contains(&k) { return true; }
        let mut first: JsMap<i64, usize> = JsMap::new(); let mut last: JsMap<i64, usize> = JsMap::new();
        for (i, &ei) in self.order[k].iter().enumerate() { let e = &self.ents[ei]; if e.kind != "v" { continue; }
            let c = self.zg_of_v(e.v.unwrap()); if c < 0 { continue; }
            if !first.has(&c) { first.set(c, i); } last.set(c, i); }
        let cls: Vec<i64> = first.keys().copied().collect();
        for a in 0..cls.len() { for b in a + 1..cls.len() {
            let (ca, cb) = (cls[a], cls[b]);
            if first[&ca] < last[&cb] && first[&cb] < last[&ca] { return false; }
        } }
        true
    }
    fn zg_rows_ok(&self, ks: &[usize]) -> bool { for &k in ks { if !self.zg_row_ok(k) { return false; } } true }
    fn span_of(&self, ci: i64) -> [usize; 2] { if ci < 0 { [0, self.l - 1] } else { let b = self.border(ci as usize); [b.a, b.b] } }
    /// `row.indexOf(x)` — pos ist synchron zu order (nach jeder Zeilenänderung syncRow)
    #[inline] fn index_of(&self, k: usize, x: usize) -> usize { let i = self.pos[x] as usize; debug_assert!(self.order[k][i] == x); i }
    fn tokens_at(&self, k: usize, ci: i64) -> Option<std::rc::Rc<Toks>> {
        if let Some((v, t)) = self.tok_cache.borrow().get(&(k, ci)) { if *v == self.ver[k] { return Some(t.clone()); } }
        let t = std::rc::Rc::new(self.tokens_at0(k, ci)?);
        self.tok_cache.borrow_mut().insert((k, ci), (self.ver[k], t.clone()));
        Some(t)
    }
    fn tokens_at0(&self, k: usize, ci: i64) -> Option<Toks> {          // Scope-Zeile als Token-Folge
        let row = &self.order[k]; let mut s = 0usize; let mut e = row.len();
        if ci >= 0 { let b = self.border(ci as usize);
            if k < b.a || k > b.b { return None; }
            s = self.index_of(k, b.bl[k - b.a]) + 1; e = self.index_of(k, b.br[k - b.a]); }
        let mut out: Vec<Tok> = Vec::new();
        let mut i = s;
        while i < e {
            let en = &self.ents[row[i]];
            if en.kind == "bl" && self.eg[en.g.unwrap()].parent == ci {
                let b = self.border(en.g.unwrap()); let j = self.index_of(k, b.br[k - b.a]);
                assert!(j >= i, "tokensAt: br vor bl");
                out.push(Tok { u: TokU::B(en.g.unwrap()), a: i, b: j, blk: true }); i = j;
            } else { out.push(Tok { u: TokU::C(self.root[row[i]]), a: i, b: i, blk: false }); }
            i += 1;
        }
        Some(Toks { toks: out, s0: s, e0: e })
    }
    fn run_of(toks: &[Tok], u: TokU) -> Run {                           // zusammenhängender Lauf der Einheit
        let mut a: i64 = -1; let mut b: i64 = -1;
        for (i, t) in toks.iter().enumerate() { if t.u == u { if a < 0 { a = i as i64; } b = i as i64; } }
        if a < 0 { return Run::None; }
        for i in a as usize..=b as usize { if toks[i].u != u { return Run::Mixed; } }
        Run::At([a as usize, b as usize])
    }
    /* Zugarten: Block ⇄ Knoten/Kette immer; Block ⇄ Block und Kette ⇄ Kette
       per Option (fineBB, fineCC). */
    fn pair_ok(&self, a_blk: bool, b_blk: bool) -> bool {
        if a_blk || b_blk { if a_blk && b_blk { self.fine_bb } else { true } } else { self.fine_cc }
    }
    /* Ebenen, in denen die Einheit vorkommen kann (aufsteigend): Block = seine Rahmen-Ebenen,
       Kette = Ebenen ihrer Entities. In allen übrigen Zeilen liefert run_of None (seit v3.5.1). */
    fn unit_rows(&self, u: TokU) -> Vec<usize> {
        match u { TokU::B(gi) => { let b = self.border(gi); (b.a..=b.b).collect() }, TokU::C(w) => self.rows_c[w].clone() }
    }
    fn find_swap(&self, ua: TokU, ub: TokU, ci: i64) -> Option<Swap> {
        let [k0, k1] = self.span_of(ci); let mut shared: Vec<Shared> = Vec::new();
        /* nur Zeilen, in denen eine der beiden Einheiten vorkommt — sonst sind beide None (continue) */
        let mut ks = self.unit_rows(ua); ks.extend(self.unit_rows(ub)); ks.sort_unstable(); ks.dedup();
        for k in ks.into_iter().filter(|&k| k >= k0 && k <= k1) {
            let toks = match self.tokens_at(k, ci) { Some(t) => t, None => continue };
            let ra = Self::run_of(&toks.toks, ua); let rb = Self::run_of(&toks.toks, ub);
            if ra == Run::None || rb == Run::None {                       // nur einer da: unbeteiligt
                if ra == Run::Mixed || rb == Run::Mixed { return None; }  // mit Dritten verschränkt
                continue;
            }
            if ra == Run::Mixed || rb == Run::Mixed { return None; }
            let (ra, rb) = match (ra, rb) { (Run::At(a), Run::At(b)) => (a, b), _ => unreachable!() };
            if ra[1] + 1 != rb[0] && rb[1] + 1 != ra[0] { return None; }  // nicht benachbart
            shared.push(Shared { k, toks, ra, rb });
        }
        if shared.is_empty() { return None; }
        let mut gaps: Vec<usize> = Vec::new();                           // Set-Einfügefolge
        for s in &shared { if s.k > 0 && !gaps.contains(&(s.k - 1)) { gaps.push(s.k - 1); } if s.k < self.l - 1 && !gaps.contains(&s.k) { gaps.push(s.k); } }
        Some(Swap { shared, gaps, bak: Vec::new(), cbak: Vec::new() })
    }
    /// `gs.reduce((t,g)=>t+gapCross(g,true)+W_WALL*gapWallCross(g),0)`
    fn sum_g(&mut self, gs: &[usize]) -> f64 {
        let mut t = 0.0f64;
        for &g in gs {
            if self.gc[g].is_nan() { self.gc[g] = self.gap_cross(g, true); self.gw[g] = self.gap_wall_cross(g) as f64; }
            t = t + self.gc[g] + W_WALL * self.gw[g];
        }
        t
    }
    /* Änderung (Kante×Kante, Kante×Wand) der Rinnen k−1 und k, wenn die zusammenhängenden Abschnitte
       lo = order[k][a1..=b1] und hi = order[k][a2..=b2] (a2 = b1+1) die Plätze tauschen: nur Paare
       (x ∈ lo, y ∈ hi) kehren ihre Reihenfolge in Zeile k um, Δ = sign(o_y − o_x) je Paar mit
       o = Rang am anderen Ende. Liefert [(Δc, Δw) Rinne k−1, (Δc, Δw) Rinne k]. */
    fn swap_delta(&self, k: usize, a1: usize, b1: usize, a2: usize, b2: usize) -> [(i64, i64); 2] {
        let mut res = [(0i64, 0i64); 2];
        for (t, up) in [(0usize, false), (1usize, true)] {
            let g = if up { k as i64 } else { k as i64 - 1 };
            if g < 0 || g as usize >= self.gc.len() { continue; }
            let grab = |a: usize, b: usize| -> (Vec<i64>, Vec<i64>) {
                let (mut ed, mut wa) = (Vec::new(), Vec::new());
                for &e in &self.order[k][a..=b] {
                    for &si in &self.es_of[e] { let sg = &self.segs[si];
                        if sg.lay == g && (if up { sg.u == e } else { sg.v == e }) { ed.push(if up { self.r_v(si) } else { self.r_u(si) }); } }
                    for &si in &self.ws_of[e] { let sg = &self.segs[si];
                        if sg.lay == g && (if up { sg.u == e } else { sg.v == e }) { wa.push(if up { self.r_v(si) } else { self.r_u(si) }); } }
                }
                ed.sort_unstable(); wa.sort_unstable(); (ed, wa)
            };
            let x = grab(a1, b1); let y = grab(a2, b2);
            let net = |a: &[i64], b: &[i64]| -> i64 { let mut s = 0i64;
                for &o in a { let lt = b.partition_point(|&v| v < o) as i64; let le = b.partition_point(|&v| v <= o) as i64; s += (b.len() as i64 - le) - lt; } s };
            res[t] = (net(&x.0, &y.0), net(&x.0, &y.1) + net(&x.1, &y.0));
        }
        res
    }
    fn do_swap(&mut self, sw: &mut Swap) -> f64 {
        sw.bak = Vec::with_capacity(sw.shared.len());
        let ks: Vec<usize> = sw.shared.iter().map(|s| s.k).collect();
        sw.cbak = self.cache_of(&ks);
        let mut tot = 0i64; let mut exact = self.fast;
        for s in &sw.shared {
            let (lo, hi) = if s.ra[0] < s.rb[0] { (s.ra, s.rb) } else { (s.rb, s.ra) };
            let toks = &s.toks.toks;
            let dl = if self.fast { Some(self.swap_delta(s.k, toks[lo[0]].a, toks[lo[1]].b, toks[hi[0]].a, toks[hi[1]].b)) } else { None };
            let row = &self.order[s.k];
            let mut mid: Vec<usize> = Vec::new();
            for t in &toks[..lo[0]] { mid.extend_from_slice(&row[t.a..=t.b]); }
            for t in &toks[hi[0]..=hi[1]] { mid.extend_from_slice(&row[t.a..=t.b]); }
            for t in &toks[lo[0]..=lo[1]] { mid.extend_from_slice(&row[t.a..=t.b]); }
            for t in &toks[hi[1] + 1..] { mid.extend_from_slice(&row[t.a..=t.b]); }
            /* nur das Scope-Segment ersetzen — außerhalb (Ränder, Rest der
               Zeile) bleibt alles stehen */
            let mut nr: Vec<usize> = Vec::with_capacity(row.len());
            nr.extend_from_slice(&row[..s.toks.s0]); nr.extend_from_slice(&mid); nr.extend_from_slice(&row[s.toks.e0..]);
            let old = std::mem::replace(&mut self.order[s.k], nr);
            sw.bak.push(old);
            match dl {
                None => self.sync_row(s.k),
                Some(dl) => {
                    self.ver[s.k] += 1;
                    for i in 0..self.order[s.k].len() { let ei = self.order[s.k][i]; self.pos[ei] = i as i64; }
                    for (t, g) in [(0usize, s.k as i64 - 1), (1usize, s.k as i64)] {
                        if g < 0 || g as usize >= self.gc.len() { continue; }
                        let g = g as usize;
                        if self.gc[g].is_nan() { self.gw[g] = f64::NAN; exact = false; continue; }
                        self.gc[g] += dl[t].0 as f64; self.gw[g] += dl[t].1 as f64;
                        tot += dl[t].0 + W_WALL as i64 * dl[t].1;
                    }
                }
            }
        }
        if exact { tot as f64 } else { f64::NAN }                     // NaN: Aufrufer zählt neu (sum_g)
    }
    fn undo_swap(&mut self, sw: &mut Swap) {
        let bak = std::mem::take(&mut sw.bak);
        for (i, row) in bak.into_iter().enumerate() { let k = sw.shared[i].k; self.order[k] = row; self.sync_row(k); }
        let cb = std::mem::take(&mut sw.cbak); self.cache_restore(&cb);   // Zeilen exakt wie vorher
    }
    fn try_swap(&mut self, ua: TokU, ub: TokU, ci: i64) -> bool {       // Nachbar-Tausch, nur bei Gewinn
        let mut sw = match self.find_swap(ua, ub, ci) { Some(s) => s, None => return false };
        let ks: Vec<usize> = sw.shared.iter().map(|s| s.k).collect();
        let before = self.sum_g(&sw.gaps);
        let d = self.do_swap(&mut sw);
        let after = if d.is_nan() { self.sum_g(&sw.gaps) } else { before + d };
        if after < before && self.zg_rows_ok(&ks) { self.moves += 1; return true; }
        self.undo_swap(&mut sw); false
    }
    /* Weite Züge: Einheit wandert schrittweise in eine Richtung; behalten
       wird das beste Präfix — auch wenn Zwischenschritte verschlechtern. */
    fn neighbor_of(&self, u: TokU, dir: i32, ci: i64) -> Option<(TokU, bool)> {
        let [k0, k1] = self.span_of(ci);
        /* erste Zeile mit Lauf der Einheit — liegt zwingend in ihren Ebenen (seit v3.5.1) */
        for k in self.unit_rows(u).into_iter().filter(|&k| k >= k0 && k <= k1) {
            let toks = match self.tokens_at(k, ci) { Some(t) => t, None => continue };
            let r = match Self::run_of(&toks.toks, u) { Run::At(r) => r, _ => continue };
            let i: i64 = if dir > 0 { r[1] as i64 + 1 } else { r[0] as i64 - 1 };
            if i >= 0 && (i as usize) < toks.toks.len() { let t = &toks.toks[i as usize]; return Some((t.u, t.blk)); }
        }
        None
    }
    fn try_shift(&mut self, u: TokU, is_blk: bool, dir: i32, ci: i64) -> bool {
        let mut cum = 0.0f64; let mut best = 0.0f64; let mut best_len = 0usize;
        let mut steps: Vec<Swap> = Vec::new();
        for _s in 0..60 {
            let nb = match self.neighbor_of(u, dir, ci) { Some(nb) => nb, None => break };
            if nb.0 == u || !self.pair_ok(is_blk, nb.1) { break; }
            let mut sw = match self.find_swap(u, nb.0, ci) { Some(s) => s, None => break };
            let ks: Vec<usize> = sw.shared.iter().map(|s| s.k).collect();
            let before = self.sum_g(&sw.gaps);
            let d = self.do_swap(&mut sw);
            if !self.zg_rows_ok(&ks) { self.undo_swap(&mut sw); break; }
            cum += if d.is_nan() { self.sum_g(&sw.gaps) - before } else { d };
            steps.push(sw);
            if cum < best { best = cum; best_len = steps.len(); }
        }
        let keep = if best < 0.0 { best_len } else { 0 };
        let mut i = steps.len();
        while i > keep { i -= 1; let mut sw = steps.pop().unwrap(); self.undo_swap(&mut sw); }
        if keep > 0 { self.moves += 1; return true; }
        false
    }
    fn unit_list(&self, ci: i64) -> Vec<(TokU, bool)> {
        let mut m: JsMap<TokU, bool> = JsMap::new(); let [k0, k1] = self.span_of(ci);
        for k in k0..=k1 { let toks = match self.tokens_at(k, ci) { Some(t) => t, None => continue };
            for t in &toks.toks { if !m.has(&t.u) { m.set(t.u, t.blk); } } }
        m.iter().map(|(&u, &b)| (u, b)).collect()
    }
    /* Spiegel-Zug: rl-Spiegelung des Inhalts eines Containers (Lane oder
       Gruppe) über alle seine Ebenen; Untergruppen werden rekursiv mit-
       gespiegelt, ihre Ränder bleiben geschachtelt (bl vor br). Interne
       Kreuzungen bleiben unter der Spiegelung gleich — bewertet wird die
       Wirkung auf die Außenwelt, global wie bei allen Zügen. */
    fn mirror_content(&self, seg: &[usize], k: usize) -> Vec<usize> {
        enum It { One(usize), Blk(Vec<usize>) }
        let mut items: Vec<It> = Vec::new();
        let mut i = 0usize;
        while i < seg.len() {
            let en = &self.ents[seg[i]];
            if en.kind == "bl" {
                let b = self.border(en.g.unwrap()); let br = b.br[k - b.a];
                // seg.indexOf(br, i): erste Fundstelle ab i
                let j = (i..seg.len()).find(|&x| seg[x] == br).expect("mirrorContent: br fehlt");
                items.push(It::Blk(seg[i..=j].to_vec())); i = j;
            } else { items.push(It::One(seg[i])); }
            i += 1;
        }
        let mut out: Vec<usize> = Vec::new();
        for it in items.iter().rev() {
            match it {
                It::Blk(v) => { out.push(v[0]); out.extend(self.mirror_content(&v[1..v.len() - 1], k)); out.push(v[v.len() - 1]); }
                It::One(x) => out.push(*x),
            }
        }
        out
    }
    fn try_mirror(&mut self, ci: usize) -> bool {
        let b = self.border(ci); let mut rows: Vec<(usize, usize, usize)> = Vec::new();
        for k in b.a..=b.b {
            let i = self.index_of(k, b.bl[k - b.a]); let j = self.index_of(k, b.br[k - b.a]);
            if j - i < 3 { continue; }                                   // ≤1 Inhalts-Element: Identität
            rows.push((k, i, j));
        }
        if rows.is_empty() { return false; }
        let mut gaps: Vec<usize> = Vec::new();
        for &(k, _, _) in &rows { if k > 0 && !gaps.contains(&(k - 1)) { gaps.push(k - 1); } if k < self.l - 1 && !gaps.contains(&k) { gaps.push(k); } }
        let before = self.sum_g(&gaps); let ks: Vec<usize> = rows.iter().map(|r| r.0).collect();
        let cbak = self.cache_of(&ks);
        let mut bak: Vec<Vec<usize>> = Vec::with_capacity(rows.len());
        for &(k, i, j) in &rows {
            let row = &self.order[k];
            let mut nr: Vec<usize> = Vec::with_capacity(row.len());
            nr.extend_from_slice(&row[..=i]); nr.extend(self.mirror_content(&row[i + 1..j], k)); nr.extend_from_slice(&row[j..]);
            let old = std::mem::replace(&mut self.order[k], nr);
            bak.push(old);
            self.sync_row(k);
        }
        if self.sum_g(&gaps) < before && self.zg_rows_ok(&ks) { self.moves += 1; return true; }
        for (x, row) in bak.into_iter().enumerate() { let k = rows[x].0; self.order[k] = row; self.sync_row(k); }
        self.cache_restore(&cbak);
        false
    }
}
