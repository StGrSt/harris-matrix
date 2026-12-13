//! src/geometry.js — Stufe 6: Geometrie, Routing (poly/ortho/spline), Kreuzungsmarkierungen,
//! Beschriftungs-Reserven (labelOpts, nestHeight, nestInner, layerNeeds), Rahmen-Mindestbreite
//! (applyMinWidths) und Rahmen-Verkleinerung nach dem Routing (fitFrames).
//! Literale Transkription: gleiche Rechenreihenfolge, Math.min/max über jsmath,
//! Map/Set als JsMap/JsSet, Objekt-Identität über Indizes.

#![allow(non_snake_case)]

use crate::constants::*;
use crate::jscoll::JsMap;
use crate::jsmath::{hypot, js_max, js_max_arr, js_min, to_fixed};
use crate::routing_poly::RT_TS;
use crate::types::*;
use std::cmp::Ordering;

/// Ergebnis eines JS-Sortier-Komparators (Zahl) → `Ordering`: `<0` Less, `>0` Greater, sonst
/// (0, −0, NaN) Equal — so wertet V8 `comparefn` aus.
/// PORT-RISK: liefert ein Komparator NaN, ist die Ordnung inkonsistent; Rust `sort_by` kann dann
/// anders sortieren (oder abbrechen) als V8-TimSort. In src/ sehen die Komparatoren keine NaN.
pub fn js_cmp(d: f64) -> Ordering {
    if d < 0.0 { Ordering::Less } else if d > 0.0 { Ordering::Greater } else { Ordering::Equal }
}
/// JS-Komparator `a-b || c-d`: erster Term, wenn er weder 0 noch NaN ist, sonst zweiter.
pub fn js_cmp2(d1: f64, d2: f64) -> Ordering {
    if d1 != 0.0 && !d1.is_nan() { js_cmp(d1) } else { js_cmp(d2) }
}
/// JS-Truthiness einer Zahl (`x ? … : …`): 0, −0 und NaN sind falsy.
pub fn truthy(x: f64) -> bool { x != 0.0 && !x.is_nan() }
/// `x || 1` bzw. `x || 1e-9` für Zahlen: falsy (0, −0, NaN) → Ersatzwert.
fn or_else(x: f64, d: f64) -> f64 { if truthy(x) { x } else { d } }

/// model.js:185 `phaseAnc(m, pi, a, f)`: ist Phase `a` eine Vorfahrin von Phase `f` (in Periode pi)?
pub fn phase_anc(m: &Model, pi: usize, a: i64, f: i64) -> bool {
    let ph = &m.periods[pi].phases;
    let mut x = if f >= 0 { ph[f as usize].parent } else { -1 };
    while x >= 0 {
        if x == a { return true; }
        x = ph[x as usize].parent;
    }
    false
}

/// labelOpts(o) — Beschriftungs-Reserven (geometry.js:394-398)
#[derive(Clone, Debug, PartialEq)]
pub struct LabelOpts {
    pub grpLbl: f64,
    pub periodLbl: f64,
    pub phaseLbl: f64,
    pub bandLbl: f64,
    pub bandGap: f64,
    pub grpPhaseLbl: f64,
}

/* ── Beschriftungs-Reserven (Rahmen und Bänder) ──────────────────────────
   Renderer-Parameter mit Defaults: grpLbl = Schriftband je Gruppen-Rahmen
   und Schachtel-Ebene (oben), periodLbl/phaseLbl = Reserve über der ersten
   Reihe eines Perioden-/Phasen-Bands, bandLbl = Perioden-Label über dem
   ersten Phasen-Band, bandGap = Abstand Periode unter letzter Phase. */
/// PORT-RISK: JS `(o && o[k]!==undefined && o[k]!==null) ? +o[k] : d` — `Params` trägt die Defaults
/// bereits (null/fehlend → Default beim Deserialisieren); ein `null` im Dump würde hier scheitern.
pub fn label_opts(o: &Params) -> LabelOpts {
    LabelOpts {
        grpLbl: o.grpLbl, periodLbl: o.periodLbl, phaseLbl: o.phaseLbl,
        bandLbl: o.bandLbl, bandGap: o.bandGap, grpPhaseLbl: o.grpPhaseLbl,
    }
}

/* Schachtel-Höhe eines Rahmens (0 = keine sichtbaren Unter-Rahmen); die
   Gruppenphasen-Bänder einer Gruppe zählen als eine eigene Ebene */
pub fn nest_height(eg: &[EgGroup], ent: &Ent, gi: usize) -> usize {
    let mut h = 0usize;
    for &c in &eg[gi].children {
        if !eg[c].hidden() && ent.gBorder[c].is_some() { h = h.max(1 + nest_height(eg, ent, c)); }
    }
    h + if eg[gi].gph == Some(true) { 1 } else { 0 }
}
/* Schriftzonen-Höhe (px) INNERHALB eines Rahmens über der Reihe: Köpfe der
   Untergruppen-Rahmen (grpLbl je Ebene) und, bei Gruppen mit Gruppenphasen,
   die Schriftzone des Phasen-Bands (grpPhaseLbl). Der Rahmen selbst legt
   grpLbl darüber; ohne Gruppenphasen ergibt das grpLbl·(h+1) wie bisher. */
pub fn nest_inner(eg: &[EgGroup], ent: &Ent, gi: usize, lb: &LabelOpts) -> f64 {
    let mut t = 0.0f64;
    for &c in &eg[gi].children {
        if !eg[c].hidden() && ent.gBorder[c].is_some() { t = js_max(t, lb.grpLbl + nest_inner(eg, ent, c, lb)); }
    }
    t + if eg[gi].gph == Some(true) { lb.grpPhaseLbl } else { 0.0 }
}

/// `f.color||p.color` — leerer String ist falsy (model.js liefert `color||null`, "" kommt nicht vor).
fn color_or(a: &Option<String>, b: &Option<String>) -> Option<String> {
    match a { Some(s) if !s.is_empty() => Some(s.clone()), _ => b.clone() }
}

/// Segment der Kreuzungssuche (geometry.js:298-310) — `allSegs[i]`
struct ASeg { a: Pt, b: Pt, e: usize, k: usize, y1: f64, y2: f64, i: usize }
fn gseg(s: &ASeg) -> GSeg { GSeg { a: s.a.clone(), b: s.b.clone(), e: s.e, k: s.k, y1: s.y1, y2: s.y2, i: s.i } }

/// Punkt auf dem Pfad bei Lauflänge s (geometry.js:338-342)
fn pt_at(p: &Path, c: &[f64], s: f64) -> Pt {
    let mut i = 0usize;
    while i + 2 < c.len() && c[i + 1] < s { i += 1; }
    let l = or_else(c[i + 1] - c[i], 1e-9);
    let t = js_min(1.0, js_max(0.0, (s - c[i]) / l));
    Pt { x: p.pts[i].x + (p.pts[i + 1].x - p.pts[i].x) * t,
         y: p.pts[i].y + (p.pts[i + 1].y - p.pts[i].y) * t }
}
/* größte Abweichung des Pfads von der Sehne über [sa,sb] */
fn dev(p: &Path, c: &[f64], sa: f64, sb: f64) -> f64 {
    let a = pt_at(p, c, sa);
    let b = pt_at(p, c, sb);
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    let l = or_else(hypot(dx, dy), 1e-9);
    let mut mx = 0.0f64;
    for i in 0..c.len() {
        if c[i] <= sa || c[i] >= sb { continue; }
        let q = &p.pts[i];
        mx = js_max(mx, ((q.x - a.x) * dy - (q.y - a.y) * dx).abs() / l);
    }
    mx
}

/* ── Stufe 6: Geometrie, Routing, Kreuzungsmarkierungen (zonenSolver) ── */
/// geometry(m, C, Ras, Ent, Ord, Xc, Lns, opts) — geometry.js:2-387. `Ord` (= Fin) wird im JS nicht gelesen.
pub fn geometry(m: &Model, c: &C, ras: &Ras, ent: &Ent, _ord: &Fin, xc: &Xc, lns: &Lns, opts: &Params) -> G {
    let rank = &ras.rank;
    let ents = &ent.ents;
    let x_ = &xc.X;
    let layer_y = &xc.layerY;
    let eg = &lns.eg;
    let lb = label_opts(opts);
    let mut bx: Vec<Option<Box>> = vec![None; m.N];
    let mut connectors: Vec<Connector> = Vec::new();
    for v in 0..c.graph.V {
        let mem = &c.graph.verts[v];
        let ei = ent.entOfV[v];
        let cw = mem.len() as f64 * NW + (mem.len() as f64 - 1.0) * ZGAP;
        let x0 = x_[ei] - cw / 2.0;
        let y = layer_y[rank[v]];
        for (i, &n) in mem.iter().enumerate() {
            bx[n] = Some(Box { x: x0 + i as f64 * (NW + ZGAP) + NW / 2.0, y, w: NW, h: NH });
        }
        for i in 0..mem.len().saturating_sub(1) {
            connectors.push(Connector { x1: x0 + (i + 1) as f64 * (NW + ZGAP) - ZGAP, x2: x0 + (i + 1) as f64 * (NW + ZGAP), y,
                                        zg: None, cls: None, xs: None, members: None });
        }
    }
    /* Zeitgleich-Zeile ('cell'): ein Verbinder je Klasse über die ganze
       Spanne — x1/x2 = Außenkanten der äußersten Boxen, xs = Mittelpunkte
       aller Mitglieder (links→rechts). Hinter Kanten und Knoten zeichnen,
       deutlich anders als eine Kante (Halo, Doppelstrich, Perlenschnur). */
    if c.zgMode == "cell" {
        for (ci, mem) in c.zgClasses.iter().enumerate() {
            let bs: Vec<&Box> = mem.iter().filter_map(|&n| bx[n].as_ref()).collect();
            if bs.len() < 2 { continue; }
            let mut xs: Vec<f64> = bs.iter().map(|b| b.x).collect();
            xs.sort_by(|a, b| js_cmp(a - b));
            connectors.push(Connector { x1: xs[0] - NW / 2.0, x2: xs[xs.len() - 1] + NW / 2.0, y: bs[0].y,
                                        zg: Some(true), cls: Some(ci), xs: Some(xs.clone()), members: Some(mem.clone()) });
        }
    }
    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    for (ei, e) in ents.iter().enumerate() {
        let w = if e.kind == "v" {
            c.graph.verts[e.v.expect("Entity 'v' ohne v")].len() as f64 * NW
        } else if e.kind == "d" {
            let sp = match e.split { Some(s) if s != 0 => s, _ => 1 };   // e.split||1
            DW + ((sp - 1) as f64) * RT_TS
        } else { 0.0 };
        min_x = js_min(min_x, x_[ei] - w / 2.0);
        max_x = js_max(max_x, x_[ei] + w / 2.0);
    }
    for (gi, _g) in eg.iter().enumerate() {
        if ent.gBorder[gi].is_none() { continue; }
        min_x = js_min(min_x, xc.gX[gi] - xc.gW[gi] / 2.0);
        max_x = js_max(max_x, xc.gX[gi] + xc.gW[gi] / 2.0);
    }
    let w_ = max_x - min_x;

    /* Bänder: Periode = Vereinigung ihrer Zellen; Phase = Spanne ihrer Zelle
       (gleiche Spannen-Logik, robust gegen mehrere Zellen je Einheit) */
    let mut bands: Vec<Band> = Vec::new();
    let span = |pred: &dyn Fn(&Cell) -> bool| -> Option<(usize, usize)> {
        let mut a = i64::MAX;
        let mut b = i64::MIN;
        for (ci, cell) in ras.cells.iter().enumerate() {
            if pred(cell) && ras.cellH[ci] > 0 {
                a = a.min(ras.cellOff[ci] as i64);
                b = b.max((ras.cellOff[ci] + ras.cellH[ci]) as i64 - 1);
            }
        }
        if a <= b { Some((a as usize, b as usize)) } else { None }
    };
    for (pi, p) in m.periods.iter().enumerate() {
        let Some((a, b)) = span(&|cc| cc.p == pi as i64) else { continue };
        bands.push(Band { name: p.name.clone(), color: p.color.clone(), depth: 0, pi, fi: -1, link: None,
                          y1: layer_y[a] - NH / 2.0 - lb.periodLbl, y2: layer_y[b] + NH / 2.0 + 14.0, k1: a, k2: b });
        for (fi, f) in p.phases.iter().enumerate() {                        // Subphasen (depth ≥ 2) zählen zur Spanne der Mutter
            /* verknüpfte Phasen (seit v3.0.0): jede Klassen-Phase hat ihr eigenes
               Band in ihrer Mutter; `link` = Phasen-Indizes der Klasse (Hinweis) */
            let Some((a2, b2)) = span(&|cc| cc.p == pi as i64 && (cc.f == fi as i64 || phase_anc(m, pi, fi as i64, cc.f))) else { continue };
            bands.push(Band { name: f.name.clone(), color: color_or(&f.color, &p.color), depth: f.depth, pi, fi: fi as i64,
                              link: if f.link >= 0 { Some(p.linkClasses[f.link as usize].clone()) } else { None },
                              y1: layer_y[a2] - NH / 2.0 - lb.phaseLbl, y2: layer_y[b2] + NH / 2.0 + 8.0, k1: a2, k2: b2 });
        }
    }

    /* Gruppen-Rahmen — nur echte Gruppen, Lanes bleiben unsichtbar.
       Oben reserviert jeder Rahmen ein Schriftband (RLBL) für seine
       Beschriftung; das Polster wächst mit der Verschachtelungshöhe, sodass
       das Label einer Gruppe nie Subgruppenränder oder Knoten überdeckt —
       Untergruppen beginnen erst unterhalb des Schriftbands der Mutter.
       Unten staffelt ein kleineres Polster die Kanten. */
    let rlbl = lb.grpLbl;
    let mut rects: Vec<Rect> = Vec::new();
    for (gi, g) in eg.iter().enumerate() {
        if g.hidden() { continue; }
        let Some(gb) = &ent.gBorder[gi] else { continue };
        let (a, b) = (gb.a, gb.b);
        let mut depth = 0usize;
        let mut x = g.parent;
        while x >= 0 { if !eg[x as usize].hidden() { depth += 1; } x = eg[x as usize].parent; }
        let h = nest_height(eg, ent, gi);
        let zeitlos = g.src >= 0 && m.groups[g.src as usize].zeitlos.is_some();
        rects.push(Rect { gi, name: g.name.clone(), color: g.color.clone(), depth, k1: a, k2: b, zeitlos,
                          x1: xc.gX[gi] - xc.gW[gi] / 2.0, x2: xc.gX[gi] + xc.gW[gi] / 2.0,
                          y1: layer_y[a] - NH / 2.0 - (rlbl + nest_inner(eg, ent, gi, &lb)),
                          y2: layer_y[b] + NH / 2.0 + 6.0 + (5 * h) as f64 });
    }

    /* Gruppenphasen-Bänder (seit v2.5.0): je Phase ein Band über die
       Innenbreite des Gruppenrahmens (GPIN px Abstand zur Wand), Zeilenbereich
       aus Ras.gpRows. Das Band zählt als eine Schachtel-Ebene der Gruppe:
       oben Schriftzone grpPhaseLbl über den Köpfen der Untergruppen-Rahmen,
       unten wie ein Rahmen dieser Ebene. Untergruppen-Rahmen überlagern es. */
    let mut gp_bands: Vec<GpBand> = Vec::new();
    for r in &ras.gpRows {
        let Some(rc) = rects.iter().find(|x| x.gi == r.g) else { continue };
        gp_bands.push(GpBand { gp: r.q, id: r.id.clone(), gi: r.g, ord: r.ord, name: r.name.clone(),
                               color: color_or(&r.color, &rc.color), k1: r.a, k2: r.b,
                               x1: rc.x1 + GPIN, x2: rc.x2 - GPIN,
                               y1: layer_y[r.a] - NH / 2.0 - nest_inner(eg, ent, r.g, &lb),
                               y2: layer_y[r.b] + NH / 2.0 + 6.0 + (5 * (nest_height(eg, ent, r.g) as i64 - 1)) as f64 });
    }
    /* Gruppenphasen ohne Lücke (seit v4.3.0): zwei in der Phasenfolge benachbarte
       Bänder derselben Gruppe schließen aneinander an, wenn auf den Ebenen dazwischen kein Mitglied
       der Gruppe (samt Untergruppen) steht — das jüngere (obere) Band wird bis zur Oberkante des
       älteren verlängert, Fuge bandGap. Steht dort ein Mitglied ohne Phase, bleibt die Lücke (R4).
       Fremde Knoten stehen außerhalb des Rahmens; im verlängerten Band liegen nur leere Ebenen und
       die Dummies gruppeneigener Kanten. Ränge, Reserven, Prüfungen unverändert. */
    {
        let mut idx: Vec<usize> = (0..gp_bands.len()).collect();
        idx.sort_by(|&i, &j| gp_bands[i].gi.cmp(&gp_bands[j].gi).then(gp_bands[i].ord.cmp(&gp_bands[j].ord)));
        for w in 0..idx.len().saturating_sub(1) {
            let (i, j) = (idx[w], idx[w + 1]);
            if gp_bands[i].gi != gp_bands[j].gi { continue; }
            let (k2, a2, gi) = (gp_bands[i].k2, gp_bands[j].k1, gp_bands[i].gi);
            if ent.gAll[gi].iter().any(|&v| rank[v] > k2 && rank[v] < a2) { continue; }
            let y_top = gp_bands[j].y1 - lb.bandGap;                 // auch bei direkt folgenden Ebenen: Polster schließen
            if y_top > gp_bands[i].y2 { gp_bands[i].y2 = y_top; if a2 > k2 + 1 { gp_bands[i].k2 = a2 - 1; } }
        }
    }

    /* Bänder nachpolstern: Rahmen (samt Schriftband) sollen die Bandlinie
       nicht kreuzen. Ein Band wächst, bis alle Rahmen hineinpassen, die
       vollständig in seinem Ebenenbereich liegen; Rahmen über mehrere
       Bänder hinweg bleiben unberücksichtigt (sie kreuzen legitim). Oben
       bleibt über dem Rahmen zusätzlich die Schriftzone des Bands frei
       (periodLbl/phaseLbl) — sonst läge das Band-Label im Rahmenkopf eines
       Rahmens, der in der ersten Reihe des Bands beginnt.
       Danach werden Phasen-Bänder wieder in ihrer Periode eingeschlossen:
       oben mit Schriftband (opts.bandLbl), damit das Perioden-Label nie vom
       Phasenrahmen überdeckt wird, unten mit Mindestabstand (opts.bandGap). */
    for bd in bands.iter_mut() {
        let lbl = if bd.depth == 0 { lb.periodLbl } else { lb.phaseLbl };
        for r in &rects {
            if r.k1 >= bd.k1 && r.k2 <= bd.k2 {
                bd.y1 = js_min(bd.y1, r.y1 - 4.0 - lbl);
                bd.y2 = js_max(bd.y2, r.y2 + 4.0);
            }
        }
    }
    let plbl = lb.bandLbl;
    let pgap = lb.bandGap;
    /* Subphasen zuerst in ihre Mutter-Phase einschließen (tiefste zuerst),
       mit denselben Maßen wie Phase in Periode */
    let mut deep: Vec<usize> = (0..bands.len()).filter(|&i| bands[i].depth >= 2).collect();
    deep.sort_by(|&a, &b| js_cmp(bands[b].depth as f64 - bands[a].depth as f64));
    for fi_ in deep {
        let fpi = bands[fi_].pi;
        let ph = &m.periods[fpi].phases;
        let par = ph[bands[fi_].fi as usize].parent;
        let bd = (0..bands.len()).find(|&x| bands[x].pi == fpi && bands[x].fi == par);   // bands.find — gemeinsames Band-Objekt wird mutiert
        if let Some(bd) = bd {
            let (fy1, fy2) = (bands[fi_].y1, bands[fi_].y2);
            bands[bd].y1 = js_min(bands[bd].y1, fy1 - plbl);
            bands[bd].y2 = js_max(bands[bd].y2, fy2 + pgap);
        }
    }
    for bi in 0..bands.len() {
        if bands[bi].depth != 0 { continue; }
        for fj in 0..bands.len() {
            if bands[fj].depth == 1 && bands[fj].pi == bands[bi].pi {
                let (fy1, fy2) = (bands[fj].y1, bands[fj].y2);
                bands[bi].y1 = js_min(bands[bi].y1, fy1 - plbl);
                bands[bi].y2 = js_max(bands[bi].y2, fy2 + pgap);
            }
        }
    }
    /* verknüpfte Subphasen (seit v3.0.0): die Blöcke zweier benachbarter
       Klassen-Phasen liegen direkt untereinander — ihre Bänder treffen sich
       in der Mitte zwischen beiden Blöcken, getrennt nur durch eine schmale
       optische Fuge (bandGap, seit v3.0.1; keine Ebene, kein Knoten). Bei
       verschiedenen Müttern grenzen deren Bänder an derselben Fuge; das
       untere Subphasen-Band beginnt dann eine Schriftzone (bandLbl) unter
       seiner Mutter, damit sich die Beschriftungen nicht überdecken — soweit
       der Platz bis zu den Knoten reicht. Kein Band überlagert ein anderes. */
    /* seit v4.18.0: mit Option bandClose bleibt die Geometrie hier regulär (jedes Band an seinen eigenen Reihen); die
       Fuge setzt close_bands nach dem Routing direkt über das untere Band — wie bei allen anderen Bändern, statt in
       die Kanalmitte, wo die Spuren liegen. Ohne bandClose wie bisher. */
    for (pi, p) in m.periods.iter().enumerate() {
        if opts.bandClose { break; }
        for fis in &p.linkClasses {
            let band_of_f = |bands: &Vec<Band>, fi: i64| (0..bands.len()).find(|&x| bands[x].pi == pi && bands[x].fi == fi);
            for i in 0..fis.len().saturating_sub(1) {
                let (Some(ai), Some(bi)) = (band_of_f(&bands, fis[i] as i64), band_of_f(&bands, fis[i + 1] as i64)) else { continue };
                if bands[ai].k2 >= bands[bi].k1 { continue; }
                let mid = (layer_y[bands[ai].k2] + layer_y[bands[bi].k1]) / 2.0;
                let ya = mid - pgap / 2.0;
                let yb = mid + pgap / 2.0;
                let b_top = layer_y[bands[bi].k1] - NH / 2.0 - lb.phaseLbl;      // Oberkante des unteren Bands ohne Verknüpfung
                bands[ai].y2 = ya;
                bands[bi].y1 = js_min(yb, b_top);
                let pa = p.phases[fis[i]].parent;
                let pb = p.phases[fis[i + 1]].parent;
                if pa == pb { continue; }
                let u = band_of_f(&bands, pa);
                let lo = band_of_f(&bands, pb);
                if let Some(u) = u { bands[u].y2 = ya; }
                if let Some(lo) = lo {
                    bands[lo].y1 = js_min(yb, b_top);
                    let lo_y1 = bands[lo].y1;
                    bands[bi].y1 = js_max(lo_y1, js_min(lo_y1 + plbl, b_top));
                }
            }
        }
    }

    /* Kantenpfade */
    let mut e_idx: JsMap<(usize, usize), usize> = JsMap::new();
    for (i, &[a, b]) in c.graph.vE.iter().enumerate() { e_idx.set((a, b), i); }
    let mut paths: Vec<Path> = Vec::new();
    for &[na, nb] in &m.E {
        let a = c.graph.vOf[na];
        let b = c.graph.vOf[nb];
        if a == b { continue; }
        let Some(&ei) = e_idx.get(&(a, b)) else { continue };
        let ba = bx[na].as_ref().expect("box[na] fehlt (JS: TypeError)");   // jeder Knoten liegt in einem Vertex
        let bb = bx[nb].as_ref().expect("box[nb] fehlt (JS: TypeError)");
        let mut pts = vec![Pt { x: ba.x, y: ba.y + NH / 2.0 }];
        for &d in &ent.chains[ei] {
            pts.push(Pt { x: x_[d], y: layer_y[ents[d].lay] - NH / 2.0 });
            pts.push(Pt { x: x_[d], y: layer_y[ents[d].lay] + NH / 2.0 });
        }
        pts.push(Pt { x: bb.x, y: bb.y - NH / 2.0 });
        paths.push(Path { na, nb, pts, d: None });
    }
    if opts.ports {
        let half = NW / 2.0 - 5.0;
        let mut bot: JsMap<usize, Vec<usize>> = JsMap::new();
        let mut top: JsMap<usize, Vec<usize>> = JsMap::new();
        for (i, p) in paths.iter().enumerate() {
            bot.entry_or_insert_with(p.na, Vec::new).push(i);
            top.entry_or_insert_with(p.nb, Vec::new).push(i);
        }
        fn spread(paths: &mut [Path], bx: &[Option<Box>], mp: &mut JsMap<usize, Vec<usize>>, is_bot: bool, half: f64) {
            for (&n, list) in mp.iter_mut() {
                if list.len() < 2 { continue; }
                let b = bx[n].as_ref().expect("box fehlt (JS: TypeError)");
                list.sort_by(|&i, &j| {
                    let pi = &paths[i].pts;
                    let pj = &paths[j].pts;
                    let xi = if is_bot { pi[1].x } else { pi[pi.len() - 2].x };
                    let xj = if is_bot { pj[1].x } else { pj[pj.len() - 2].x };
                    js_cmp(xi - xj)
                });
                let len = list.len();
                for (idx, &pi2) in list.iter().enumerate() {
                    let t = if len > 1 { idx as f64 / (len as f64 - 1.0) } else { 0.5 };
                    let px = b.x - half + 2.0 * half * t;
                    let pts = &mut paths[pi2].pts;
                    if is_bot { pts[0] = Pt { x: px, y: b.y + NH / 2.0 }; }
                    else { let l = pts.len(); pts[l - 1] = Pt { x: px, y: b.y - NH / 2.0 }; }
                }
            }
        }
        spread(&mut paths, &bx, &mut bot, true, half);
        spread(&mut paths, &bx, &mut top, false, half);
    }

    /* ── Vereinfachtes Routing (opts.simplify, nur poly/spline) ────────────
       Ghost-Knoten zwingen jeder langen Kante einen Knick pro Ebene auf,
       auch wo nichts zu umgehen ist. Zwischenpunkte werden gierig entfernt:
       vom aktuellen Punkt aus wird der fernste Punkt genommen, zu dem die
       direkte Strecke von jeder fremden Knoten-Box (aufgebläht um SIMP_PAD)
       frei bleibt (R2). y-Monotonie bleibt per Konstruktion erhalten (R1),
       die Andockpunkte bleiben unverändert (R9). Die eigenen Endknoten sind
       ausgenommen — die Strecke beginnt/endet auf deren Kante und bleibt
       wegen der Monotonie ober- bzw. unterhalb der Box. */
    if opts.simplify && (opts.route == "poly" || opts.route == "spline") {
        const SIMP_PAD: f64 = 4.0;
        struct Obs { n: usize, x1: f64, x2: f64, y1: f64, y2: f64 }
        let mut obs: Vec<Obs> = Vec::new();
        for (n, b) in bx.iter().enumerate() {
            if let Some(b) = b {
                obs.push(Obs { n, x1: b.x - b.w / 2.0 - SIMP_PAD, x2: b.x + b.w / 2.0 + SIMP_PAD,
                               y1: b.y - b.h / 2.0 - SIMP_PAD, y2: b.y + b.h / 2.0 + SIMP_PAD });
            }
        }
        obs.sort_by(|a, b| js_cmp(a.y1 - b.y1));
        let clear = |a: &Pt, b: &Pt, skip_a: usize, skip_b: usize| -> bool {
            for o in &obs {
                if o.y1 > b.y { break; }                            // sortiert: Rest liegt tiefer
                if o.y2 < a.y || o.n == skip_a || o.n == skip_b { continue; }
                let dx = b.x - a.x;
                let dy = b.y - a.y;                                 // Liang–Barsky Strecke×Rechteck
                let mut t0 = 0.0f64;
                let mut t1 = 1.0f64;
                let mut out = false;
                {
                    let mut cl = |p: f64, q: f64| {
                        if p.abs() < 1e-9 { if q < 0.0 { out = true; } return; }
                        let r = q / p;
                        if p < 0.0 { if r > t0 { t0 = r; } } else if r < t1 { t1 = r; }
                    };
                    cl(-dx, a.x - o.x1); cl(dx, o.x2 - a.x); cl(-dy, a.y - o.y1); cl(dy, o.y2 - a.y);
                }
                if !out && t0 < t1 { return false; }
            }
            true
        };
        for p in paths.iter_mut() {
            let q = &p.pts;
            if q.len() < 3 { continue; }
            let mut keep = vec![q[0].clone()];
            let mut i = 0usize;
            while i < q.len() - 1 {
                let mut j = q.len() - 1;
                while j > i + 1 && !clear(&q[i], &q[j], p.na, p.nb) { j -= 1; }
                keep.push(q[j].clone());
                i = j;
            }
            p.pts = keep;
        }
    }

    /* ── Routing (Stufe 7, wählbar): poly · ortho · spline ────────────────
       poly:   Polygonzug durch die Dummy-Positionen (Verhalten von ansatz5).
       ortho:  nur rechte Winkel — die waagerechten Läufe liegen in den
               Kanälen zwischen den Ebenen und werden dort per Erstpassung
               auf Spuren verteilt, damit sie nicht aufeinanderliegen.
       spline: jeder Knick wird ein quadratischer Bogen, Rundung ≤ halbe
               Segmentlänge — der Verlauf bleibt im Korridor des Polygonzugs.
               p.d ist der gezeichnete Pfad; p.pts wird durch die fein
               abgetastete Kurve ersetzt, damit Kreuzungspunkte und
               Regel-Checker die tatsächliche Geometrie sehen. */
    if opts.route == "ortho" {
        struct Run { p: usize, i: usize, xl: f64, xr: f64, t: usize }
        struct Chan { y1: f64, y2: f64, runs: Vec<Run> }
        let mut chans: JsMap<String, Chan> = JsMap::new();                 // Kanal = y-Paar des Segments
        for (pi, p) in paths.iter().enumerate() {
            for i in 0..p.pts.len().saturating_sub(1) {
                let a = &p.pts[i];
                let b = &p.pts[i + 1];
                if b.y <= a.y + 1e-6 || (b.x - a.x).abs() < 1e-6 { continue; }   // senkrecht/aufwärts bleibt
                let key = format!("{}·{}", to_fixed(a.y, 1), to_fixed(b.y, 1));
                if !chans.has(&key) { chans.set(key.clone(), Chan { y1: a.y, y2: b.y, runs: Vec::new() }); }
                chans.get_mut(&key).unwrap().runs.push(Run { p: pi, i, xl: js_min(a.x, b.x), xr: js_max(a.x, b.x), t: 0 });
            }
        }
        let mut ins_at: JsMap<usize, JsMap<usize, [Pt; 2]>> = JsMap::new();   // Pfad → (Segmentindex → Zwischenpunkte)
        for ch in chans.values_mut() {
            ch.runs.sort_by(|r, s| js_cmp2(r.xl - s.xl, r.xr - s.xr));
            let mut trk: Vec<f64> = Vec::new();                              // Erstpassung: rechte Kante je Spur
            for r in ch.runs.iter_mut() {
                match trk.iter().position(|&x| r.xl > x + 8.0) {
                    Some(t) => { trk[t] = r.xr; r.t = t; }
                    None => { r.t = trk.len(); trk.push(r.xr); }
                }
            }
            let nt = trk.len();
            for r in &ch.runs {
                let ty = ch.y1 + (r.t as f64 + 1.0) * (ch.y2 - ch.y1) / (nt as f64 + 1.0);
                let a = &paths[r.p].pts[r.i];
                let b = &paths[r.p].pts[r.i + 1];
                ins_at.entry_or_insert_with(r.p, JsMap::new).set(r.i, [Pt { x: a.x, y: ty }, Pt { x: b.x, y: ty }]);
            }
        }
        for (&p, ins) in ins_at.iter() {
            let mut np: Vec<Pt> = Vec::new();
            for (i, q) in paths[p].pts.iter().enumerate() {
                np.push(q.clone());
                if let Some(pair) = ins.get(&i) { np.push(pair[0].clone()); np.push(pair[1].clone()); }
            }
            paths[p].pts = np;
        }
    } else if opts.route == "spline" {
        fn push(fine: &mut Vec<Pt>, pt: Pt) {
            let l = &fine[fine.len() - 1];
            if (l.x - pt.x).abs() > 1e-9 || (l.y - pt.y).abs() > 1e-9 { fine.push(pt); }
        }
        for p in paths.iter_mut() {
            if p.pts.len() < 3 { continue; }
            let q = &p.pts;
            let mut d = format!("M{} {}", to_fixed(q[0].x, 1), to_fixed(q[0].y, 1));
            let mut fine = vec![q[0].clone()];
            for i in 1..q.len() - 1 {
                let (a, b, cc) = (&q[i - 1], &q[i], &q[i + 1]);
                let l1 = or_else(hypot(b.x - a.x, b.y - a.y), 1.0);
                let l2 = or_else(hypot(cc.x - b.x, cc.y - b.y), 1.0);
                let cr = (b.x - a.x) * (cc.y - b.y) - (b.y - a.y) * (cc.x - b.x);
                if cr.abs() < 1e-3 * l1 * l2 {                              // praktisch gerade: kein Bogen
                    d += &format!("L{} {}", to_fixed(b.x, 1), to_fixed(b.y, 1));
                    push(&mut fine, b.clone());
                    continue;
                }
                let r = js_min(l1, l2) / 2.0;
                let p1 = Pt { x: b.x - (b.x - a.x) / l1 * r, y: b.y - (b.y - a.y) / l1 * r };
                let p2 = Pt { x: b.x + (cc.x - b.x) / l2 * r, y: b.y + (cc.y - b.y) / l2 * r };
                d += &format!("L{} {}Q{} {} {} {}", to_fixed(p1.x, 1), to_fixed(p1.y, 1),
                              to_fixed(b.x, 1), to_fixed(b.y, 1), to_fixed(p2.x, 1), to_fixed(p2.y, 1));
                push(&mut fine, p1.clone());
                for k in 1..=8 {
                    let t = k as f64 / 8.0;
                    let u = 1.0 - t;
                    push(&mut fine, Pt { x: u * u * p1.x + 2.0 * u * t * b.x + t * t * p2.x,
                                         y: u * u * p1.y + 2.0 * u * t * b.y + t * t * p2.y });
                }
            }
            let z = q[q.len() - 1].clone();
            d += &format!("L{} {}", to_fixed(z.x, 1), to_fixed(z.y, 1));
            push(&mut fine, z);
            p.d = Some(d);
            p.pts = fine;
        }
    }

    /* Kreuzungen: Segmentpaare schneiden */
    let mut all_segs: Vec<ASeg> = Vec::new();
    for (pi, p) in paths.iter().enumerate() {
        for i in 0..p.pts.len().saturating_sub(1) {
            all_segs.push(ASeg { a: p.pts[i].clone(), b: p.pts[i + 1].clone(), e: pi, k: i, y1: 0.0, y2: 0.0, i: 0 });
        }
    }
    let mut cross_pts: Vec<GCrossPt> = Vec::new();
    let inter = |s: &ASeg, t: &ASeg| -> Option<Pt> {
        let d1x = s.b.x - s.a.x;
        let d1y = s.b.y - s.a.y;
        let d2x = t.b.x - t.a.x;
        let d2y = t.b.y - t.a.y;
        let den = d1x * d2y - d1y * d2x;
        if den.abs() < 1e-9 { return None; }
        let u = ((t.a.x - s.a.x) * d2y - (t.a.y - s.a.y) * d2x) / den;
        let w = ((t.a.x - s.a.x) * d1y - (t.a.y - s.a.y) * d1x) / den;
        if u <= 1e-6 || u >= 1.0 - 1e-6 || w <= 1e-6 || w >= 1.0 - 1e-6 { return None; }
        Some(Pt { x: s.a.x + u * d1x, y: s.a.y + u * d1y })
    };
    for (si, s) in all_segs.iter_mut().enumerate() { s.y1 = js_min(s.a.y, s.b.y); s.y2 = js_max(s.a.y, s.b.y); s.i = si; }
    /* y-Sweep statt aller Paare — Spline/Orthogonal vervielfachen die Segmentzahl */
    let mut by_y: Vec<usize> = (0..all_segs.len()).collect();
    by_y.sort_by(|&s, &t| js_cmp2(all_segs[s].y1 - all_segs[t].y1, all_segs[s].i as f64 - all_segs[t].i as f64));
    for i in 0..by_y.len() {
        let mut j = i + 1;
        while j < by_y.len() && all_segs[by_y[j]].y1 <= all_segs[by_y[i]].y2 {
            let (bi, bj) = (by_y[i], by_y[j]);
            if all_segs[bi].e != all_segs[bj].e {
                let (s, t) = if all_segs[bi].i < all_segs[bj].i { (bi, bj) } else { (bj, bi) };
                if let Some(p) = inter(&all_segs[s], &all_segs[t]) {
                    cross_pts.push(GCrossPt { x: p.x, y: p.y, e1: all_segs[s].e, e2: all_segs[t].e,
                                              seg1: gseg(&all_segs[s]), seg2: gseg(&all_segs[t]) });
                }
            }
            j += 1;
        }
    }
    /* ── Bogen-Optimierung (opts.simplify): wie RT.arcs, übertragen auf
       schräge Pfade. Kreuzungen je überbrücktem Pfad (e2) entlang der
       Lauflänge sortiert; bis drei Nachbarn unter 2·MR+MRG verschmelzen zu
       EINEM Bogen, sofern die Sehne den tatsächlichen Verlauf um höchstens
       DEV_MAX verlässt (ein Knick dazwischen scheitert daran automatisch);
       sonst schrumpfen die Radien auf halben Nachbarabstand bzw. Abstand
       zum Andockpunkt, Untergrenze ARC_MIN. Format wie die poly-Bögen von
       routingPoly (Loch als dicke Strecke, Bogen senkrecht zur Sehne). */
    let mut arcs: Option<Vec<GArc>> = None;
    if opts.simplify && (opts.route == "poly" || opts.route == "spline") && !cross_pts.is_empty() {
        const ARC_MIN: f64 = 2.5;
        const MRG: f64 = 0.5;
        const DEV_MAX: f64 = 1.5;
        let mut out: Vec<GArc> = Vec::new();
        let cum: Vec<Vec<f64>> = paths.iter().map(|p| {
            let mut cv = vec![0.0f64];
            for i in 0..p.pts.len().saturating_sub(1) {
                cv.push(cv[i] + hypot(p.pts[i + 1].x - p.pts[i].x, p.pts[i + 1].y - p.pts[i].y));
            }
            cv
        }).collect();
        let mut by_p: JsMap<usize, Vec<(usize, f64)>> = JsMap::new();     // {cp, s}
        for (ci, cp) in cross_pts.iter().enumerate() {
            let s = cum[cp.e2][cp.seg2.k] + hypot(cp.x - cp.seg2.a.x, cp.y - cp.seg2.a.y);
            by_p.entry_or_insert_with(cp.e2, Vec::new).push((ci, s));
        }
        for (&pi2, list) in by_p.iter_mut() {
            let p = &paths[pi2];
            let cv = &cum[pi2];
            let total = cv[cv.len() - 1];
            list.sort_by(|a, b| js_cmp(a.1 - b.1));
            let mut runs: Vec<Vec<(usize, f64)>> = Vec::new();
            let mut cur = vec![list[0]];
            for i in 1..list.len() {
                let it = list[i];
                let pv = cur[cur.len() - 1];
                if it.1 - pv.1 < 2.0 * MR + MRG && cur.len() < 3 && dev(p, cv, cur[0].1, it.1) <= DEV_MAX { cur.push(it); }
                else { runs.push(cur); cur = vec![it]; }
            }
            runs.push(cur);
            for ri in 0..runs.len() {
                let run = &runs[ri];
                let s0 = run[0].1;
                let s1 = run[run.len() - 1].1;
                let mut rl = js_min(MR, s0 - MRG);
                let mut rr = js_min(MR, total - s1 - MRG);
                if ri > 0 { let pv = &runs[ri - 1]; rl = js_min(rl, (s0 - pv[pv.len() - 1].1) / 2.0 - MRG); }
                if ri + 1 < runs.len() { rr = js_min(rr, (runs[ri + 1][0].1 - s1) / 2.0 - MRG); }
                rl = js_max(ARC_MIN, rl);
                rr = js_max(ARC_MIN, rr);
                while (rl > ARC_MIN || rr > ARC_MIN) && dev(p, cv, s0 - rl, s1 + rr) > DEV_MAX {
                    rl = js_max(ARC_MIN, rl - 1.0);
                    rr = js_max(ARC_MIN, rr - 1.0);
                }
                let sa = s0 - rl;
                let sb = s1 + rr;
                let pa = pt_at(p, cv, sa);
                let pb = pt_at(p, cv, sb);
                out.push(GArc { e2: pi2, poly: true, cps: run.iter().map(|r| cross_pts[r.0].clone()).collect(), sa, sb, len: total,
                                ax: pa.x, ay: pa.y, bx: pb.x, by: pb.y,
                                xa: js_min(pa.x, pb.x), xb: js_max(pa.x, pb.x), y: (pa.y + pb.y) / 2.0 });
            }
        }
        arcs = Some(out);
    }
    G { r#box: bx, connectors, bands, rects, gpBands: gp_bands, paths, crossPts: cross_pts, arcs,
        minX: min_x, maxX: max_x, W: w_, layerY: layer_y.clone() }
}

/* Mindest-Ebenenabstand je Reihe k (Mitte zu Mitte), damit Schriftbänder
   und Band-Polster, die über Reihe k beginnen bzw. unter Reihe k−1 enden,
   weder die Nachbarreihe noch das Nachbarband überdecken. Dieselben Maße
   wie in geometry(): Rahmen oben grpLbl·(h+1), unten 6+5h, Bänder ziehen
   4 px um Rahmen und oben zusätzlich ihre Schriftzone (periodLbl/phaseLbl),
   Periode zusätzlich bandLbl über / bandGap unter Phase. */
pub fn layer_needs(m: &Model, ras: &Ras, ent: &Ent, lns: &Lns, o: &Params) -> LayerNeeds {
    let lb = label_opts(o);
    let eg = &lns.eg;
    let l = ras.L;
    let mut top = vec![0.0f64; l];
    let mut bot = vec![0.0f64; l];                                        // Rahmen-Maße je Reihe
    for (gi, g) in eg.iter().enumerate() {
        if g.hidden() { continue; }
        let Some(gb) = &ent.gBorder[gi] else { continue };
        let (a, b) = (gb.a, gb.b);
        let h = nest_height(eg, ent, gi);
        top[a] = js_max(top[a], lb.grpLbl + nest_inner(eg, ent, gi, &lb));
        bot[b] = js_max(bot[b], (6 + 5 * h) as f64);
    }
    /* Gruppenphasen-Bänder: Maße wie in geometry() */
    for r in &ras.gpRows {
        if ent.gBorder[r.g].is_none() { continue; }
        top[r.a] = js_max(top[r.a], nest_inner(eg, ent, r.g, &lb));
        bot[r.b] = js_max(bot[r.b], (6 + 5 * (nest_height(eg, ent, r.g) as i64 - 1)) as f64);
    }
    /* fStart/fEnd zählen die Phasen-Bänder, die in der Reihe beginnen/enden:
       mehrere nur bei Subphasen (Mutter und Subphase in derselben Reihe) —
       jede weitere Ebene kostet bandLbl oben bzw. bandGap unten */
    let mut p_start = vec![false; l];
    let mut p_end = vec![false; l];
    let mut f_start = vec![0i64; l];
    let mut f_end = vec![0i64; l];
    for (pi, p) in m.periods.iter().enumerate() {
        let mut a = i64::MAX;
        let mut b = i64::MIN;
        for (ci, cc) in ras.cells.iter().enumerate() {
            if cc.p == pi as i64 && ras.cellH[ci] > 0 {
                a = a.min(ras.cellOff[ci] as i64);
                b = b.max((ras.cellOff[ci] + ras.cellH[ci]) as i64 - 1);
            }
        }
        if a > b { continue; }
        p_start[a as usize] = true;
        p_end[b as usize] = true;
        for (fi, _f) in p.phases.iter().enumerate() {
            let mut a2 = i64::MAX;
            let mut b2 = i64::MIN;
            for (ci, cc) in ras.cells.iter().enumerate() {
                if cc.p == pi as i64 && (cc.f == fi as i64 || phase_anc(m, pi, fi as i64, cc.f)) && ras.cellH[ci] > 0 {
                    a2 = a2.min(ras.cellOff[ci] as i64);
                    b2 = b2.max((ras.cellOff[ci] + ras.cellH[ci]) as i64 - 1);
                }
            }
            if a2 <= b2 { f_start[a2 as usize] += 1; f_end[b2 as usize] += 1; }
        }
    }
    let mut need = vec![0.0f64; l];
    for k in 1..l {
        let rt = if truthy(top[k]) { top[k] + 4.0 } else { 0.0 };
        let rb = if truthy(bot[k - 1]) { bot[k - 1] + 4.0 } else { 0.0 };
        let ft = if f_start[k] != 0 { lb.phaseLbl + rt + (f_start[k] - 1) as f64 * lb.bandLbl } else { 0.0 };
        let fb = if f_end[k - 1] != 0 { js_max(8.0, rb) + (f_end[k - 1] - 1) as f64 * lb.bandGap } else { 0.0 };
        let pt = if p_start[k] { js_max(lb.periodLbl + rt, if truthy(ft) { ft + lb.bandLbl } else { 0.0 }) } else { 0.0 };
        let pb = if p_end[k - 1] { js_max_arr(&[14.0, rb, if truthy(fb) { fb + lb.bandGap } else { 0.0 }]) } else { 0.0 };
        need[k] = NH + js_max_arr(&[top[k], rt, ft, pt]) + js_max_arr(&[bot[k - 1], rb, fb, pb]) + 4.0;
    }
    need
}

/* ── Spur-Sperrzonen (Option frameClear, seit v4.17.0; je Lauf seit v4.18.0, nur route 'm1') ──────
   Kein waagerechter Lauf liegt zwischen `frameClear` px über der Oberkante eines Rahmens/Bands und der Knotenreihe
   darunter (Rahmenkopf, Schriftzone), keiner zwischen der Knotenreihe darüber und `frameClear` px unter einer
   Unterkante — aber nur dort, wo der Lauf den Rahmen in x trifft (± frameClear). Bänder gehen über die ganze Breite.
   Die Zonen kommen aus der fertigen Geometrie (G.rects, G.gpBands, G.bands), nicht aus einem zweiten Modell:
   - jede Oberkante hängt an ihrer ersten Reihe k1 (fester Abstand, unabhängig von der Kanalhöhe) → Zone im Kanal
     k1−1, gemessen ab der Oberkante der Reihe k1;
   - jede Unterkante hängt an ihrer letzten Reihe k2 → Zone im Kanal k2, gemessen ab der Unterkante der Reihe k2;
   - eine Fuge (bandGap) liegt immer direkt über einer Oberkante: die Unterkante darüber endet dort und hat keine
     eigene Zone, die Zone der Oberkante wächst um die Fuge. Das gilt für verlängerte Gruppenphasen-Bänder (v4.3.0,
     an der Geometrie erkannt) und für die Band-Paare, die close_bands nach dem Routing schließt (band_plan).
   Die Abstände `h` hängen nicht von den Ebenenabständen ab — sie gelten auch nach der y-Kompaktierung (relayout). */
#[derive(Clone, Debug)]
pub struct ClearZone {
    /// Kanal zwischen Reihe `ch` und `ch+1`
    pub ch: usize,
    /// true: ab der Unterkante der Reihe `ch` nach unten; false: ab der Oberkante der Reihe `ch+1` nach oben
    pub upper: bool,
    pub x1: f64,
    pub x2: f64,
    /// Mindestabstand eines Laufs zur Reihe (px), schon mit frameClear
    pub h: f64,
}

pub fn clear_zones(m: &Model, g: &G, layer_y: &[f64], o: &Params) -> Vec<ClearZone> {
    let d = o.frameClear;
    let l = layer_y.len();
    let mut out: Vec<ClearZone> = Vec::new();
    if !(d > 0.0) || o.route != "m1" || l < 2 { return out; }
    let gap = label_opts(o).bandGap;
    let top = |out: &mut Vec<ClearZone>, k1: usize, y1: f64, x1: f64, x2: f64, extra: f64| {
        if k1 >= 1 && k1 < l { out.push(ClearZone { ch: k1 - 1, upper: false, x1, x2, h: layer_y[k1] - NH / 2.0 - y1 + extra + d }); } };
    let bot = |out: &mut Vec<ClearZone>, k2: usize, y2: f64, x1: f64, x2: f64| {
        if k2 + 1 < l { out.push(ClearZone { ch: k2, upper: true, x1, x2, h: y2 - (layer_y[k2] + NH / 2.0) + d }); } };
    for r in &g.rects {
        top(&mut out, r.k1, r.y1, r.x1, r.x2, 0.0);
        bot(&mut out, r.k2, r.y2, r.x1, r.x2);
    }
    for b in &g.gpBands {
        let above = g.gpBands.iter().any(|a| a.gi == b.gi && (a.y2 - (b.y1 - gap)).abs() < 0.01);   // Vorgänger endet an der Fuge über b
        let below = g.gpBands.iter().any(|c| c.gi == b.gi && (b.y2 - (c.y1 - gap)).abs() < 0.01);   // b endet an der Fuge über dem Nachfolger
        top(&mut out, b.k1, b.y1, b.x1, b.x2, if above { gap } else { 0.0 });
        if !below { bot(&mut out, b.k2, b.y2, b.x1, b.x2); }
    }
    let plan = if o.bandClose { band_plan(m, g) } else { BandPlan::default() };
    let floating = if o.bandClose { Vec::new() } else { linked_floating(m, &g.bands) };
    for (i, b) in g.bands.iter().enumerate() {
        let fuge = plan.pairs.iter().any(|p| p.1 == i);                                             // close_bands legt die Fuge über b
        let moves = plan.pairs.iter().any(|p| p.0 == i) || plan.flush.iter().any(|f| f.0 == i);     // Unterkante wandert an eine Fuge
        if !floating.contains(&(i, true)) { top(&mut out, b.k1, b.y1, f64::NEG_INFINITY, f64::INFINITY, if fuge { gap } else { 0.0 }); }
        if !moves && !floating.contains(&(i, false)) { bot(&mut out, b.k2, b.y2, f64::NEG_INFINITY, f64::INFINITY); }
    }
    out
}

/// Schließ-Plan der Bänder (Option bandClose): `pairs` = (oberes, unteres) Band gleicher Art, in y-Folge benachbart,
/// kein echter Knoten dazwischen — das obere endet an der Fuge über dem unteren. `flush` = (Band, Vorbild): Bänder auf
/// der Mutter-Kette einer verknüpften Subphase unterhalb des oberen Paar-Bands enden mit ihm an derselben Fuge
/// (verknüpfte Subphasen grenzen aneinander, ebenso ihre Mütter — seit v3.0.0).
#[derive(Default)]
pub struct BandPlan { pub pairs: Vec<(usize, usize)>, pub flush: Vec<(usize, usize)> }

pub fn band_plan(m: &Model, g: &G) -> BandPlan {
    let bands = &g.bands;
    let boxes: Vec<(f64, f64)> = g.r#box.iter().flatten().map(|b| (b.y - b.h / 2.0, b.y + b.h / 2.0)).collect();
    /* Geschwister: Perioden untereinander; Phasen je (Periode, Mutter-Phase) */
    let key = |b: &Band| -> (i64, i64) {
        if b.depth == 0 { (-1, -1) } else { (b.pi as i64, m.periods[b.pi].phases[b.fi as usize].parent) }
    };
    let mut idx: Vec<usize> = (0..bands.len()).collect();
    idx.sort_by(|&i, &j| key(&bands[i]).cmp(&key(&bands[j]))
        .then(js_cmp(bands[i].y1 - bands[j].y1)).then(js_cmp(bands[i].y2 - bands[j].y2)));
    let mut plan = BandPlan::default();
    for w in 0..idx.len().saturating_sub(1) {
        let (i, j) = (idx[w], idx[w + 1]);
        if key(&bands[i]) != key(&bands[j]) { continue; }
        let (lo, top) = (bands[i].y2, bands[j].y1);
        if boxes.iter().any(|&(a, b)| b > lo && a < top) { continue; }      // echter Knoten dazwischen: Abstand bleibt
        plan.pairs.push((i, j));
    }
    for (pi, p) in m.periods.iter().enumerate() {
        let band_of = |fi: i64| (0..bands.len()).find(|&x| bands[x].pi == pi && bands[x].fi == fi);
        let chain = |f: usize| -> Vec<usize> { let mut c = vec![f]; let mut x = p.phases[f].parent; while x >= 0 { c.push(x as usize); x = p.phases[x as usize].parent; } c };
        for fis in &p.linkClasses {
            for w in 0..fis.len().saturating_sub(1) {
                let (Some(ai), Some(bi)) = (band_of(fis[w] as i64), band_of(fis[w + 1] as i64)) else { continue };
                if bands[ai].k2 >= bands[bi].k1 { continue; }
                let (ca, cb) = (chain(fis[w]), chain(fis[w + 1]));
                /* Geschwister-Ebene: erstes Glied der Kette von A, das mit einem Glied der Kette von B die Mutter teilt */
                let mut hit: Option<(usize, usize, usize)> = None;           // (Platz in ca, Phase a', Phase b')
                'f: for (ia, &xa) in ca.iter().enumerate() {
                    if cb.contains(&xa) { break; }                           // gemeinsame Vorfahrin erreicht
                    for &xb in &cb { if xa != xb && p.phases[xa].parent == p.phases[xb].parent { hit = Some((ia, xa, xb)); break 'f; } }
                }
                let Some((ia, xa, xb)) = hit else { continue };
                let (Some(sa), Some(sb)) = (band_of(xa as i64), band_of(xb as i64)) else { continue };
                if !plan.pairs.contains(&(sa, sb)) { continue; }
                for &x in &ca[..ia] { if let Some(bx) = band_of(x as i64) { if !plan.flush.iter().any(|f| f.0 == bx) { plan.flush.push((bx, sa)); } } }
            }
        }
    }
    plan
}

/// Bandkanten, die ohne bandClose an der Fuge verknüpfter Subphasen in der Kanalmitte liegen (geometry(), seit v3.0.0):
/// (Band, true = Oberkante). Ihr Abstand zur Reihe hängt von der Kanalhöhe ab — keine Sperrzone.
fn linked_floating(m: &Model, bands: &[Band]) -> Vec<(usize, bool)> {
    let mut out: Vec<(usize, bool)> = Vec::new();
    for (pi, p) in m.periods.iter().enumerate() {
        let band_of = |fi: i64| (0..bands.len()).find(|&x| bands[x].pi == pi && bands[x].fi == fi);
        for fis in &p.linkClasses {
            for w in 0..fis.len().saturating_sub(1) {
                let (Some(ai), Some(bi)) = (band_of(fis[w] as i64), band_of(fis[w + 1] as i64)) else { continue };
                if bands[ai].k2 >= bands[bi].k1 { continue; }
                out.push((ai, false)); out.push((bi, true));
                let (pa, pb) = (p.phases[fis[w]].parent, p.phases[fis[w + 1]].parent);
                if pa == pb { continue; }
                if let Some(u) = band_of(pa) { out.push((u, false)); }
                if let Some(lo) = band_of(pb) { out.push((lo, true)); }
            }
        }
    }
    out
}

/* Rahmen-Mindestbreite (groups[].minW, Etappe 4): ist ein Rahmen schmaler,
   rücken alle Entities ab seiner rechten Wand um die Differenz nach rechts —
   monoton, Reihenfolge und Trennabstände bleiben, Mutter-Rahmen wachsen
   mit. Innere Rahmen zuerst. Liefert true, wenn etwas verschoben wurde. */
pub fn apply_min_widths(ent: &Ent, lns: &Lns, x: &mut [f64]) -> bool {
    let eg = &lns.eg;
    let depth = |gi: usize| { let mut d = 0usize; let mut p = eg[gi].parent; while p >= 0 { d += 1; p = eg[p as usize].parent; } d };
    let mut order: Vec<usize> = (0..eg.len())
        .filter(|&gi| ent.gBorder[gi].is_some() && eg[gi].minW.map_or(false, |w| w > 0.0))
        .collect();
    order.sort_by(|&a, &b| js_cmp(depth(b) as f64 - depth(a) as f64));
    let mut any = false;
    for gi in order {
        let bd = ent.gBorder[gi].as_ref().unwrap();
        let mut x1 = f64::INFINITY;
        let mut x2 = f64::NEG_INFINITY;
        let mut thr = f64::INFINITY;
        for &ei in &bd.bl { x1 = js_min(x1, x[ei]); }
        for &ei in &bd.br { x2 = js_max(x2, x[ei]); thr = js_min(thr, x[ei]); }
        let d = eg[gi].minW.unwrap() - (x2 - x1);
        if d <= 1e-6 { continue; }
        for xi in x.iter_mut() { if *xi >= thr - 1e-6 { *xi += d; } }
        any = true;
    }
    any
}

/* Rahmen auf ihren Inhalt verkleinern (seit v3.1.1, nach dem Routing):
   die Wände stammen aus den Etappe-4-Lagen der Rand-Entities. Ghosts im
   Rahmen (ghostInGroup) stehen dort oft weit außen, das Routing legt ihre
   Kanten danach per Stamm auf gemeinsame Säulen zwischen den Mitgliedern —
   zurück blieb ein leerer Streifen im Rahmen. Inhalt eines Rahmens: Boxen
   seiner Mitglieder (inkl. Untergruppen), Rahmen der Untergruppen und die
   Linienpunkte gruppeneigener Kanten im Rahmen (Segment-Enden, Senkrechte);
   Wand = Inhalt ± (PADG+2), nie weiter außen als bisher, mindestens minW.
   Seit v4.7.0 zählen nur Kanten, deren beide Enden in der
   Gruppe (samt Untergruppen) liegen: Ghost-Kanten sind für den Betrachter
   der Gruppe irrelevant, ghostInGroup soll nur ihr Abbiegen innerhalb der
   Lane glätten — der Rahmen umschließt die echten Knoten, Ghost-Säulen
   stehen dann außerhalb des Rahmens in der Lane. Innere Rahmen zuerst;
   Gruppenphasen-Bänder folgen ihrem Rahmen. */
pub fn fit_frames(m: &Model, g: &G, rt: Option<&RT>, lns: &Lns) -> G {
    let eg = &lns.eg;
    let pd = PADG + 2.0;
    let mut rects: Vec<Rect> = g.rects.clone();                             // Kopien (Identität zu G.rects gebrochen)
    let mut by_gi: JsMap<usize, usize> = JsMap::new();
    for (i, r) in rects.iter().enumerate() { by_gi.set(r.gi, i); }
    let depth = |gi: usize| { let mut d = 0usize; let mut p = eg[gi].parent; while p >= 0 { d += 1; p = eg[p as usize].parent; } d };
    let in_g = |n: usize, gi: usize| { let mut x = m.grpOf[n]; while x >= 0 { if x as usize == gi { return true; } x = m.groups[x as usize].parent; } false };
    /* Liniensegmente: geroutet (RT.segs) oder Polygonzüge der Geometrie — je Segment die Endpunkt-Paare seiner Kanten */
    let segs: Vec<(f64, f64, f64, f64, Vec<[usize; 2]>)> = match rt {
        Some(rt) => rt.segs.iter().filter(|s| s.dead != Some(true))
            .map(|s| (s.x1, s.y1, s.x2, s.y2, s.own.iter().filter_map(|&e| m.E.get(e).copied()).collect())).collect(),
        None => g.paths.iter().flat_map(|p| (1..p.pts.len()).map(move |i| (p.pts[i - 1].x, p.pts[i - 1].y, p.pts[i].x, p.pts[i].y, vec![[p.na, p.nb]]))).collect(),
    };
    let mut order: Vec<usize> = (0..rects.len()).collect();
    order.sort_by(|&a, &b| js_cmp(depth(rects[b].gi) as f64 - depth(rects[a].gi) as f64));
    for ri in order {
        let r_gi = rects[ri].gi;
        let (rx1, rx2, ry1, ry2) = (rects[ri].x1, rects[ri].x2, rects[ri].y1, rects[ri].y2);
        let mut lo = f64::INFINITY;
        let mut hi = f64::NEG_INFINITY;
        for n in 0..m.N {
            let Some(b) = &g.r#box[n] else { continue };
            if !in_g(n, r_gi) { continue; }
            lo = js_min(lo, b.x - b.w / 2.0 - pd);
            hi = js_max(hi, b.x + b.w / 2.0 + pd);
        }
        for &cc in &eg[r_gi].children {
            let Some(&ci) = by_gi.get(&cc) else { continue };
            let cr = &rects[ci];
            lo = js_min(lo, cr.x1 - pd);
            hi = js_max(hi, cr.x2 + pd);
        }
        let inside = |x: f64, y: f64| x > rx1 && x < rx2 && y > ry1 && y < ry2;
        for s in &segs {
            if !s.4.iter().any(|&[a, b]| in_g(a, r_gi) && in_g(b, r_gi)) { continue; }   // nur gruppeneigene Kanten (seit v4.7.0)
            for (x, y) in [(s.0, s.1), (s.2, s.3)] {
                if inside(x, y) { lo = js_min(lo, x - pd); hi = js_max(hi, x + pd); }
            }
            if (s.0 - s.2).abs() < 0.01 && s.0 > rx1 && s.0 < rx2 && js_min(s.1, s.3) < ry2 && js_max(s.1, s.3) > ry1 {
                lo = js_min(lo, s.0 - pd);
                hi = js_max(hi, s.0 + pd);
            }
        }
        if lo > hi { continue; }
        let mut x1 = js_max(rx1, lo);
        let mut x2 = js_min(rx2, hi);
        let min_w = match eg[r_gi].minW { Some(w) if truthy(w) => w, _ => 0.0 };   // eg[r.gi].minW||0
        if x2 - x1 < min_w {
            x2 = js_min(rx2, x1 + min_w);
            if x2 - x1 < min_w { x1 = js_max(rx1, x2 - min_w); }
        }
        rects[ri].x1 = x1;
        rects[ri].x2 = x2;
    }
    let gp_bands: Vec<GpBand> = g.gpBands.iter().map(|b| {
        let mut nb = b.clone();
        if let Some(&ci) = by_gi.get(&b.gi) { nb.x1 = rects[ci].x1 + GPIN; nb.x2 = rects[ci].x2 - GPIN; }
        nb
    }).collect();
    G { rects, gpBands: gp_bands, ..g.clone() }
}

/* Bänder schließen (Option bandClose, seit v4.17.0, nach dem Routing): zwischen zwei in y-Folge
   benachbarten Bändern gleicher Art — Periode/Periode, Phasen derselben Periode, Subphasen derselben Mutter — bleibt
   kein Streifen, wenn dazwischen kein echter Knoten steht (nur Kanten/Dummies). Beide Bänder grenzen dann mit der Fuge
   bandGap aneinander (wie Gruppenphasen-Bänder seit v4.3.0, verknüpfte Subphasen seit v3.0.1): das obere wächst nach
   unten bis `Oberkante des unteren − bandGap`. Kein waagerechter Lauf soll entlang einer der beiden Bandkanten liegen:
   liegt einer näher als BAND_CLR an der Fuge (oder in ihr), rückt die Fuge nach oben auf die nächste Höhe mit diesem
   Abstand — nie über die bisherige Unterkante des oberen Bands hinaus, das untere Band wächst dann nach oben mit.
   Gibt es keine solche Höhe, gilt die mit dem größten Abstand. Ebenenabstände, Knoten, Routing und k1/k2 (Reihen der
   Mitglieder) bleiben. Seit v4.18.0 auch verknüpfte Subphasen: ihre Fuge liegt nicht mehr in der Kanalmitte
   (geometry() lässt sie mit bandClose regulär), sondern wie alle anderen über dem unteren Band; bei verschiedenen
   Müttern schließt das Mütter-Paar, die obere Subphase endet mit ihrer Mutter an derselben Fuge (band_plan.flush).
   Liefert die Geometrie und die Zahl der geschlossenen Grenzen. */
pub const BAND_CLR: f64 = MR + 1.0;
pub fn close_bands(m: &Model, g: &G, rt: Option<&RT>, o: &Params) -> (G, usize) {
    let gap = label_opts(o).bandGap;
    /* Höhen aller waagerechten Läufe: geroutet (RT.segs) oder aus den Polygonzügen der Geometrie */
    let mut hs: Vec<f64> = match rt {
        Some(rt) => rt.segs.iter().filter(|s| s.dead != Some(true) && (s.y1 - s.y2).abs() < 0.01 && (s.x1 - s.x2).abs() > 0.01)
            .map(|s| s.y1).collect(),
        None => g.paths.iter().flat_map(|p| (1..p.pts.len())
            .filter(move |&i| (p.pts[i - 1].y - p.pts[i].y).abs() < 0.01 && (p.pts[i - 1].x - p.pts[i].x).abs() > 0.01)
            .map(move |i| p.pts[i].y)).collect(),
    };
    hs.sort_by(|a, b| js_cmp(a - b));
    hs.dedup_by(|a, b| (*a - *b).abs() < 0.01);
    let plan = band_plan(m, g);                                             // Geschwister-Paare ohne Knoten dazwischen (+ verknüpfte Ketten)
    let mut bands = g.bands.clone();
    let mut n = 0usize;
    for &(i, j) in &plan.pairs {
        let (lo, top) = (g.bands[i].y2, g.bands[j].y1);                    // bisherige Unterkante oben / Oberkante unten
        let hi = top - gap;                                                 // tiefste Lage der oberen Fugenkante
        if hi <= lo + 0.01 { continue; }                                    // grenzen schon aneinander oder überlagern sich
        let near: Vec<f64> = hs.iter().copied().filter(|&h| h > lo - BAND_CLR - 0.01 && h < top + BAND_CLR + 0.01).collect();
        /* Abstand der Fuge [yf, yf+gap] zum nächsten Lauf (0 = Lauf in der Fuge) */
        let clr = |yf: f64| near.iter().map(|&h| if h < yf { yf - h } else if h > yf + gap { h - yf - gap } else { 0.0 })
            .fold(f64::INFINITY, js_min);
        let mut best = hi;
        let mut best_c = clr(hi);
        if best_c < BAND_CLR - 1e-6 {
            let mut cand: Vec<f64> = vec![lo];
            for (q, &h) in near.iter().enumerate() {
                cand.push(h - BAND_CLR - gap);                              // Fuge knapp über dem Lauf
                cand.push(h + BAND_CLR);                                    // … knapp darunter
                if q + 1 < near.len() { cand.push((h + near[q + 1]) / 2.0 - gap / 2.0); }   // mittig zwischen zwei Läufen
            }
            cand.retain(|&y| y >= lo - 1e-6 && y <= hi + 1e-6);
            cand.sort_by(|a, b| js_cmp(b - a));                             // unten zuerst: Schriftzone des unteren Bands bleibt knapp
            match cand.iter().copied().find(|&y| clr(y) >= BAND_CLR - 1e-6) {
                Some(y) => best = y,
                None => for &y in &cand { let c = clr(y); if c > best_c + 1e-6 { best = y; best_c = c; } },
            }
        }
        bands[i].y2 = best;
        bands[j].y1 = best + gap;
        n += 1;
    }
    /* verknüpfte Subphasen: die Bänder unter dem oberen Paar-Band enden mit ihm an derselben Fuge */
    for &(b, a) in &plan.flush { bands[b].y2 = bands[a].y2; }
    (G { bands, ..g.clone() }, n)
}
