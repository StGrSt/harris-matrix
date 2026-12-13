//! src/routingPoly.js — Kantenrouting „line": gerade Kanal-Segmente, konstruktiv.
/* ── Kantenrouting „line": gerade Kanal-Segmente, konstruktiv ─────────────
   Gegenstück zu routingOrtho.js ohne Spuren, Trunks und Reparaturschleifen.
   Grundsätze (Existenz-Konstruktion, Schritte 4–5):
   · Jeder Knoten hat genau EINEN senkrechten Stub unten (ausgehend) und
     oben (eingehend), Länge RT_STUB. Fächer verzweigen am Stub-Ende
     (gleiche Quelle) bzw. laufen dort zusammen (gleiches Ziel) — M1.
   · Jeder Dummy ist eine senkrechte Säule vom oberen bis zum unteren
     Port-Niveau seiner Zeile. Zeitgleich-Paare, die sich eine kontrahierte
     Kette teilen, bekommen je Original-Kante eine eigene Säule (Abstand
     RT_TS) — eine geteilte Säule mit verschiedenen Quellen UND Zielen
     behauptet das Kreuzprodukt der Beziehungen.
   · Im Kanal zwischen zwei Zeilen läuft jede Kante als EIN gerades
     Segment vom unteren Port-Niveau yA der oberen Zeile zum oberen
     Port-Niveau yB der unteren Zeile. Alle Segment-Enden eines Kanals
     liegen auf yA bzw. yB — kein Segment-Inneres kann ein fremdes Ende
     enthalten, kollineare Überlappung fremder Kanten ist ausgeschlossen
     (M2 per Konstruktion; wird trotzdem geprüft und gemeldet).
   · Kreuzungen = Ordnungs-Inversionen je Kanal (Zeitgleich-Säulen
     kreuzen einzeln; Regel 12 mit Toleranz).
   · Regel 5 über Bögen wie RT.arcs (bis drei Kreuzungen je Bogen, kein
     Bogenfuß über einem Segment-Ende). Nicht auflösbar durch Höhe sind
     fast-konkurrente TRIPEL (drei Segmente, paarweise Schnitt innerhalb
     weniger Pixel — affin-invariant) und Kreuzungen dicht an einem
     Fächer-Apex (Stub-Ende; Abstand ∝ (1−t)·Δx, höhenunabhängig).
     Befund 2026-08-26: eine Störung der Dummy-Säulen im Zeilen-Korridor
     (±12 px) löst das nicht (wieder entfernt). Die kleinste Kanalhöhe
     ohne Bogen-Konflikt wird geometrisch gesucht (Deckel RT_HMAX);
     `chExtra` meldet das Defizit, die Pipeline zieht die Ebenen nach;
     der Rest bleibt gemeldeter Regel-5-Verstoß. */

use crate::constants::*;
use crate::geometry::js_cmp;
use crate::jscoll::{JsMap, JsSet};
use crate::jsmath::{hypot, js_max, js_min, js_min_arr, js_number_to_string, js_round};
use crate::types::*;

/// routingOrtho.js:23 — Mindestlänge der vertikalen Andock-Kanten (halbe Knotenhöhe)
pub const RT_STUB: f64 = NH / 2.0;
/// routingOrtho.js:24 — Wunschabstand zwischen Spuren (ein Marker + Rand)
pub const RT_TS: f64 = 3.0 * MR + 1.0;
/// Deckel je Kanalhöhe für die Regel-5-Suche
pub const RT_HMAX: f64 = 8.0 * GAPY;

/// Kreuzung (routingPoly.js:104) — hSeg/vSeg als Indizes in S; `y` erst nach :149/:176 gesetzt.
struct Cp { x: f64, t: f64, h: usize, v: usize, k: usize, y: f64 }
/// Bogen (routingPoly.js:138/:148) — hSeg Index in S, cps Indizes in crossPts.
struct ArcI { h: usize, cps: Vec<usize>, ta: f64, tb: f64, len: f64, ax: f64, ay: f64, bx: f64, by: f64, y: f64, xa: f64, xb: f64 }
struct Edge { na: usize, nb: usize, ei: usize, id: usize }

fn disjoint(a: &JsSet<usize>, b: &JsSet<usize>) -> bool {
    for x in a.iter() { if b.has(x) { return false; } }
    true
}
/// Abstand Punkt → Strecke (routingPoly.js:111-113)
fn d_seg(px: f64, py: f64, x1: f64, y1: f64, x2: f64, y2: f64) -> f64 {
    let dx = x2 - x1;
    let dy = y2 - y1;
    let l2 = { let v = dx * dx + dy * dy; if v != 0.0 && !v.is_nan() { v } else { 1e-9 } };   // ||1e-9
    let u = js_max(0.0, js_min(1.0, ((px - x1) * dx + (py - y1) * dy) / l2));
    hypot(x1 + u * dx - px, y1 + u * dy - py)
}
fn seg_dist(a: &ArcI, b: &ArcI) -> f64 {
    js_min_arr(&[d_seg(a.ax, a.ay, b.ax, b.ay, b.bx, b.by), d_seg(a.bx, a.by, b.ax, b.ay, b.bx, b.by),
                 d_seg(b.ax, b.ay, a.ax, a.ay, a.bx, a.by), d_seg(b.bx, b.by, a.ax, a.ay, a.bx, a.by)])
}

/// routePoly(m, C, Ras, Ent, Xc, G, opts) — routingPoly.js:33-208 (`opts` wird im JS nicht gelesen).
pub fn route_poly(m: &Model, c: &C, ras: &Ras, ent: &Ent, xc: &Xc, g: &G, _opts: &Params) -> RT {
    let layer_y = &xc.layerY;
    let ents = &ent.ents;
    let bx = &g.r#box;
    let l_ = ras.L;
    let ya = |k: usize| layer_y[k] + NH / 2.0 + RT_STUB;             // unteres Port-Niveau Zeile k
    let yb = |k: usize| layer_y[k] - NH / 2.0 - RT_STUB;             // oberes Port-Niveau Zeile k
    const ARC_MIN: f64 = 2.5;
    const MRG: f64 = 0.5;

    /* Original-Kanten je kontrahierter Kante (Zeitgleich: mehrere);
       Gruppen-Reihenfolge nach Quell-x, damit die Parallelen nicht grundlos
       untereinander kreuzen */
    let mut e_idx: JsMap<(usize, usize), usize> = JsMap::new();
    for (i, &[a, b]) in c.graph.vE.iter().enumerate() { e_idx.set((a, b), i); }
    let mut edges: Vec<Edge> = Vec::new();
    let mut by_ce: JsMap<usize, Vec<usize>> = JsMap::new();
    for &[na, nb] in &m.E {
        let a = c.graph.vOf[na];
        let b = c.graph.vOf[nb];
        if a == b { continue; }
        let Some(&ei) = e_idx.get(&(a, b)) else { continue };
        let id = edges.len();
        edges.push(Edge { na, nb, ei, id });
        by_ce.entry_or_insert_with(ei, Vec::new).push(id);
    }
    let box_x = |n: usize| bx[n].as_ref().expect("box fehlt (JS: TypeError)").x;
    for gg in by_ce.values_mut() { gg.sort_by(|&p, &q| js_cmp(box_x(edges[p].na) - box_x(edges[q].na))); }
    let mut g_idx: JsMap<usize, (usize, usize)> = JsMap::new();
    for gg in by_ce.values() { for (i, &id) in gg.iter().enumerate() { g_idx.set(id, (i, gg.len())); } }

    let xa_: Vec<f64> = xc.X.clone();                                  // Säulen-x je Entity
    let col_x = |d: usize, id: usize| { let (i, k) = *g_idx.get(&id).unwrap(); xa_[d] + if k > 1 { (i as f64 - (k as f64 - 1.0) / 2.0) * RT_TS } else { 0.0 } };

    /* ── Segmente aus den aktuellen Säulen bauen ─────────────────────────── */
    let r2 = |x: f64| js_round(x * 100.0) / 100.0;
    let mut seg_map: JsMap<String, usize> = JsMap::new();
    let mut s_: Vec<Seg> = Vec::new();
    let mut paths: Vec<Path> = Vec::new();
    let mut chan: Vec<Vec<usize>> = (0..l_).map(|_| Vec::new()).collect();
    let mut add_seg = |s_: &mut Vec<Seg>, x1: f64, y1: f64, x2: f64, y2: f64, id: usize, kind: &str| -> Option<usize> {
        if (x1 - x2).abs() < 0.01 && (y1 - y2).abs() < 0.01 { return None; }
        let (mut x1, mut y1, mut x2, mut y2) = (x1, y1, x2, y2);
        if y2 < y1 || ((y1 - y2).abs() < 0.01 && x2 < x1) { std::mem::swap(&mut x1, &mut x2); std::mem::swap(&mut y1, &mut y2); }
        let key = format!("{},{},{},{}", js_number_to_string(r2(x1)), js_number_to_string(r2(y1)),
                          js_number_to_string(r2(x2)), js_number_to_string(r2(y2)));
        if !seg_map.has(&key) {
            seg_map.set(key.clone(), s_.len());
            s_.push(Seg { x1, y1, x2, y2, h: false, own: JsSet::new(), dead: None, si: None, stem: None, stemJog: None,
                          _tc: None, _nb: None, _sc: None, net: None,
                          v: Some((x1 - x2).abs() < 0.01), kind: Some(kind.to_string()), ce: None, dup: None, k: None, xa: None, xb: None });
        }
        let si = *seg_map.get(&key).unwrap();
        let s = &mut s_[si];
        if !s.own.has(&id) && s.ce.is_some() && s.ce != Some(edges[id].ei) && kind != "stub" { s.dup = Some(true); }
        s.own.add(id);
        if s.ce.is_none() { s.ce = Some(edges[id].ei); }
        Some(si)
    };
    for e in &edges {
        let a = c.graph.vOf[e.na];
        let b = c.graph.vOf[e.nb];
        let ba = bx[e.na].as_ref().expect("box fehlt (JS: TypeError)");
        let bb = bx[e.nb].as_ref().expect("box fehlt (JS: TypeError)");
        let mut seq: Vec<(f64, usize)> = vec![(ba.x, ras.rank[a])];       // {x, lay}
        for &d in &ent.chains[e.ei] { seq.push((col_x(d, e.id), ents[d].lay)); }
        seq.push((bb.x, ras.rank[b]));
        let mut pts = vec![Pt { x: ba.x, y: ba.y + NH / 2.0 }];
        add_seg(&mut s_, ba.x, ba.y + NH / 2.0, ba.x, ya(seq[0].1), e.id, "stub");
        pts.push(Pt { x: ba.x, y: ya(seq[0].1) });
        for i in 0..seq.len() - 1 {
            let p = seq[i];
            let q = seq[i + 1];
            let s = add_seg(&mut s_, p.0, ya(p.1), q.0, yb(q.1), e.id, "ch");
            if let Some(si) = s {
                if s_[si].k.is_none() { s_[si].k = Some(p.1); s_[si].xa = Some(p.0); s_[si].xb = Some(q.0); chan[p.1].push(si); }
            }
            pts.push(Pt { x: q.0, y: yb(q.1) });
            if i + 2 < seq.len() {
                add_seg(&mut s_, q.0, yb(q.1), q.0, ya(q.1), e.id, "col");
                pts.push(Pt { x: q.0, y: ya(q.1) });
            }
        }
        let last = seq[seq.len() - 1].1;
        add_seg(&mut s_, bb.x, yb(last), bb.x, bb.y - NH / 2.0, e.id, "stub");
        pts.push(Pt { x: bb.x, y: bb.y - NH / 2.0 });
        paths.push(Path { na: e.na, nb: e.nb, pts, d: None });
    }
    drop(add_seg);
    let s_ = s_;                                                         // S = [...segs.values()]

    /* Kreuzungen eines Kanals: Inversion zwischen yA und yB; t hängt nur von x ab */
    let crossings = |ss: &[usize], k: usize| -> Vec<Cp> {
        let mut cps: Vec<Cp> = Vec::new();
        let mut top: Vec<usize> = ss.to_vec();
        top.sort_by(|&p, &q| js_cmp(s_[p].xa.unwrap() - s_[q].xa.unwrap()));
        for i in 0..top.len() {
            for j in i + 1..top.len() {
                let p = &s_[top[i]];
                let q = &s_[top[j]];
                let (pxa, pxb, qxa, qxb) = (p.xa.unwrap(), p.xb.unwrap(), q.xa.unwrap(), q.xb.unwrap());
                let d0 = qxa - pxa;
                let d1 = qxb - pxb;
                if d0 <= 1e-9 || d1 >= -1e-9 { continue; }
                if !disjoint(&p.own, &q.own) { continue; }
                let t = d0 / (d0 - d1);
                let x = pxa + (pxb - pxa) * t;
                let flat_is_p = (pxb - pxa).abs() >= (qxb - qxa).abs();
                let (h, v) = if flat_is_p { (top[i], top[j]) } else { (top[j], top[i]) };
                cps.push(Cp { x, t, h, v, k, y: f64::NAN });
            }
        }
        cps
    };

    /* Bögen je Kanal bei Höhe H — Cluster ≤ 3 je Wirt, Schrumpfen an
       Nachbarn/Enden; liefert Bögen und Konfliktzahl */
    let arcs_at = |cross: &mut Vec<Cp>, cps: &[usize], hh: f64, k: usize, collect: bool| -> (Vec<ArcI>, usize, Option<JsSet<usize>>) {
        let mut by_h: JsMap<usize, Vec<usize>> = JsMap::new();
        for &ci in cps { by_h.entry_or_insert_with(cross[ci].h, Vec::new).push(ci); }
        let mut out: Vec<ArcI> = Vec::new();
        let mut bad = 0usize;
        let mut bad_segs: Option<JsSet<usize>> = if collect { Some(JsSet::new()) } else { None };
        for (&h, list) in by_h.iter_mut() {
            let hs = &s_[h];
            let (hxa, hxb) = (hs.xa.unwrap(), hs.xb.unwrap());
            let len = hypot(hxb - hxa, hh);
            list.sort_by(|&a, &b| js_cmp(cross[a].t - cross[b].t));
            let mut runs: Vec<Vec<usize>> = Vec::new();
            let mut cur = vec![list[0]];
            for i in 1..list.len() {
                let cp = list[i];
                let pv = cur[cur.len() - 1];
                if (cross[cp].t - cross[pv].t) * len < 2.0 * MR + MRG && cur.len() < 3 { cur.push(cp); } else { runs.push(cur); cur = vec![cp]; }
            }
            runs.push(cur);
            for ri in 0..runs.len() {
                let run = &runs[ri];
                let t0 = cross[run[0]].t;
                let t1 = cross[run[run.len() - 1]].t;
                let mut rl = js_min(MR, t0 * len - MRG);
                let mut rr = js_min(MR, (1.0 - t1) * len - MRG);
                if ri > 0 { let pv = &runs[ri - 1]; rl = js_min(rl, (t0 - cross[pv[pv.len() - 1]].t) * len / 2.0 - MRG); }
                if ri + 1 < runs.len() { rr = js_min(rr, (cross[runs[ri + 1][0]].t - t1) * len / 2.0 - MRG); }
                rl = js_max(ARC_MIN, rl);
                rr = js_max(ARC_MIN, rr);
                let ta = t0 - rl / len;
                let tb = t1 + rr / len;
                if ta <= 0.25 / len || tb >= 1.0 - 0.25 / len {
                    bad += 1;
                    if let Some(bs) = bad_segs.as_mut() { bs.add(h); for &ci in run { bs.add(cross[ci].v); } }
                }
                let ux = (hxb - hxa) / len;
                let uy = hh / len;
                out.push(ArcI { h, cps: run.clone(), ta, tb, len,
                                ax: hxa + ux * ta * len, ay: ya(k) + uy * ta * len, bx: hxa + ux * tb * len, by: ya(k) + uy * tb * len,
                                y: 0.0, xa: 0.0, xb: 0.0 });
            }
        }
        out.sort_by(|a, b| js_cmp(js_min(a.ax, a.bx) - js_min(b.ax, b.bx)));
        for i in 0..out.len() {
            let mut j = i + 1;
            while j < out.len() && js_min(out[j].ax, out[j].bx) < js_max(out[i].ax, out[i].bx) + 2.0 * MR {
                let (a, b) = (&out[i], &out[j]);
                if a.h != b.h && seg_dist(a, b) < 2.0 * MR {                 // a.hSeg===b.hSeg → Index
                    bad += 1;
                    if let Some(bs) = bad_segs.as_mut() {
                        bs.add(a.h); bs.add(b.h);
                        for &ci in &a.cps { bs.add(cross[ci].v); }
                        for &ci in &b.cps { bs.add(cross[ci].v); }
                    }
                }
                j += 1;
            }
        }
        for a in out.iter_mut() {
            a.y = (a.ay + a.by) / 2.0;
            a.xa = js_min(a.ax, a.bx);
            a.xb = js_max(a.ax, a.bx);
            for &ci in &a.cps { cross[ci].y = ya(k) + cross[ci].t * hh; }
        }
        (out, bad, bad_segs)
    };
    let h0f = |k: usize| yb(k + 1) - ya(k);

    /* ── Kreuzungen, Bögen, Höhen ─────────────────────────────────────────── */
    let mut cross: Vec<Cp> = Vec::new();
    let mut arcs: Vec<ArcI> = Vec::new();
    let mut ch_extra = vec![0.0f64; l_.saturating_sub(1)];
    for k in 0..l_.saturating_sub(1) {
        let ss = &chan[k];
        if ss.is_empty() { continue; }
        let cps = crossings(ss, k);
        let start = cross.len();
        cross.extend(cps);
        let idxs: Vec<usize> = (start..cross.len()).collect();
        if idxs.is_empty() { continue; }
        let h0 = h0f(k);
        let mut hh = h0;
        let mut best: Option<(f64, usize)> = None;
        loop {
            let (_, bad, _) = arcs_at(&mut cross, &idxs, hh, k, false);
            if best.map_or(true, |b| bad < b.1) { best = Some((hh, bad)); }
            if bad == 0 || hh >= js_max(h0, RT_HMAX) { break; }
            hh = js_min(js_max(h0, RT_HMAX), hh * 1.2);
        }
        ch_extra[k] = js_max(0.0, best.unwrap().0 - h0);
        arcs.extend(arcs_at(&mut cross, &idxs, h0, k, false).0);        // gezeichnet wird die aktuelle Geometrie
    }
    for cp in cross.iter_mut() { cp.y = ya(cp.k) + cp.t * h0f(cp.k); }

    /* M2: kollineare Überlappung / Berührung fremder Segmente — per
       Konstruktion ausgeschlossen, wird trotzdem geprüft (ehrlicher Befund) */
    let mut m2: Vec<(usize, usize)> = Vec::new();
    for (i, s) in s_.iter().enumerate() { if s.dup == Some(true) { m2.push((i, i)); } }
    let on_seg = |s: &Seg, x: f64, y: f64| -> bool {
        let dx = s.x2 - s.x1;
        let dy = s.y2 - s.y1;
        let l2 = dx * dx + dy * dy;
        if l2 < 1e-9 { return false; }
        let u = ((x - s.x1) * dx + (y - s.y1) * dy) / l2;
        if u <= 1e-6 || u >= 1.0 - 1e-6 { return false; }
        hypot(s.x1 + u * dx - x, s.y1 + u * dy - y) < 0.25
    };
    {
        let mut by_k: JsMap<i64, Vec<usize>> = JsMap::new();
        for (i, s) in s_.iter().enumerate() {
            let key = js_round(s.y1 / 10.0) as i64;
            for kk in [key - 1, key, key + 1] { by_k.entry_or_insert_with(kk, Vec::new).push(i); }
        }
        let mut seen: JsSet<(usize, usize)> = JsSet::new();
        for i in 0..s_.len() {
            let s = &s_[i];
            let key = js_round(s.y1 / 10.0) as i64;
            let Some(list) = by_k.get(&key) else { continue };
            for &j in list {
                let t = &s_[j];
                if j == i || !disjoint(&s.own, &t.own) { continue; }
                if s.y1 > t.y2 + 0.25 || t.y1 > s.y2 + 0.25 { continue; }
                let kk = if i < j { (i, j) } else { (j, i) };
                if seen.has(&kk) { continue; }
                /* Gemeinsame ENDEN sind Ports — dort treffen nur Kanten gleicher
                   Quelle (unten) bzw. gleichen Ziels (oben) zusammen: M1, erlaubt.
                   Verboten: fremdes Ende im Inneren (T-Stück), kollineare Überlappung. */
                if on_seg(t, s.x1, s.y1) || on_seg(t, s.x2, s.y2) || on_seg(s, t.x1, t.y1) || on_seg(s, t.x2, t.y2) {
                    seen.add(kk);
                    m2.push((i, j));
                }
            }
        }
    }

    let rt_cp = |ci: usize| -> RtCrossPt {
        let cp = &cross[ci];
        RtCrossPt { x: cp.x, y: cp.y, hSeg: s_[cp.h].clone(), vSeg: s_[cp.v].clone(), t: Some(cp.t), k: Some(cp.k) }
    };
    RT {
        crossPts: (0..cross.len()).map(rt_cp).collect(),
        m2: m2.iter().map(|&(a, b)| M2 { a: s_[a].clone(), b: s_[b].clone() }).collect(),
        arcs: arcs.iter().map(|a| RtArc { hSeg: s_[a.h].clone(), y: a.y, xa: a.xa, xb: a.xb, cps: a.cps.iter().map(|&ci| rt_cp(ci)).collect(),
                                          ta: Some(a.ta), tb: Some(a.tb), len: Some(a.len), poly: Some(true),
                                          ax: Some(a.ax), ay: Some(a.ay), bx: Some(a.bx), by: Some(a.by) }).collect(),
        segs: s_,
        dots: Vec::new(),
        raw: Vec::new(),
        nEdges: edges.len(),
        edgeEnds: edges.iter().map(|e| [e.na, e.nb]).collect(),
        chExtra: ch_extra,
        chTracks: None,
        relaid: None,
        xDef: Vec::new(),
        Xadj: xa_,
        paths: Some(paths),
        poly: Some(true),
        rep: None, comp: None, G: None, Xc: None,
    }
}
