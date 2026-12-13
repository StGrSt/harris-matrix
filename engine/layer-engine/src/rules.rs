//! src/rules.js — Stufe 7 (Etappe 5): Invarianten-Prüfung — die 15 Regeln.
/* ── Stufe 7 (Etappe 5): Invarianten-Prüfung — die 15 Regeln ───────────
   (R1–R11 Zeichenregeln, R12/R13/R15 Routing, R14 Gruppenphasen-Folge)
   Checker aus zonenSolver.html. Einzige beschlossene Anpassung:
   implizite Band-Mitglieder (Hülle der Perioden/Phasen) zählen in der
   Regel-4/6-Prüfung als zugehörig; bei Gruppen zählen nur echte Mitglieder. Alles andere unverändert.
   Mit `routed` ({RT, crossRef} aus routingOrtho) laufen die pfad-
   gebundenen Regeln 1/2/3/5/9 segmentbasiert auf dem gemergten Routing;
   dazu kommen Regel 12 (Kreuzungs-Invariante: Routing ≤ Ordnung — seit
   3.15.0 nur Warnung, s. `WARN_RULES`) und
   Regel 13 (M2: kein unerlaubtes Merging).
   Die Layout-Regeln 4/6/7/8/10/11 sind in beiden Fällen identisch. */

use crate::constants::*;
use crate::geometry::{js_cmp, phase_anc};
use crate::jscoll::{JsMap, JsSet};
use crate::jsmath::{hypot, js_max, js_min, js_min_arr, js_number_to_string, js_round, to_fixed};
use crate::routing_poly::RT_STUB;
use crate::spatial::{CellIndex, IvIndex};
use crate::types::*;

fn sref(s: &Seg) -> Rect4 { Rect4 { x1: s.x1, y1: s.y1, x2: s.x2, y2: s.y2 } }
fn pt(x: f64, y: f64) -> RefPt { RefPt { x, y, k: None } }
fn vref() -> ViolRef { ViolRef::default() }

/// Segment-Identität `a.hSeg===b.hSeg` (rules.js:110) auf Dump-Kopien (types.rs: `Seg` by value).
/// PORT-RISK: nur im poly-Zweig genutzt; dort sind die Segmente per Konstruktion eindeutig in
/// (x1,y1,x2,y2) (routingPoly.js:64 Dedupe-Schlüssel auf 0,01 px) — Wertgleichheit ⇔ Identität.
fn same_seg(a: &Seg, b: &Seg) -> bool {
    a.x1 == b.x1 && a.y1 == b.y1 && a.x2 == b.x2 && a.y2 == b.y2 && a.h == b.h
        && a.own.len() == b.own.len() && a.own.iter().zip(b.own.iter()).all(|(p, q)| p == q)
}

/// checkRules(m, C, Ras, Ent, G, Lns, H, opts, routed) — rules.js:12-516
/// Regeln, die nur **Warnung** sind (seit 3.15.0): `check_rules` liefert sie weiterhin
/// (Stufen-Vertrag unverändert), die Pipeline sortiert sie in `R.warnings` statt `R.viol` (`split_warnings`).
/// R12 (Routing ≤ 1,3 × Kreuzungen der Feinordnung) ist ein globales Maß, keine Lesbarkeits-Verletzung der Zeichnung.
pub const WARN_RULES: [u8; 1] = [12];
#[inline] pub fn is_warning(rule: u8) -> bool { WARN_RULES.contains(&rule) }
/// Trennt das Ergebnis von `check_rules` in (Verstöße, Warnungen); Reihenfolge je Liste bleibt.
pub fn split_warnings(all: Vec<Violation>) -> (Vec<Violation>, Vec<Violation>) { all.into_iter().partition(|v| !is_warning(v.rule)) }

pub fn check_rules(m: &Model, c: &C, ras: &Ras, ent: &Ent, g: &G, lns: &Lns, h: &H, opts: &Params, routed: Option<&Routed>) -> Vec<Violation> {
    let mut v_: Vec<Violation> = Vec::new();
    /* ref: Zeig-Referenzen je Verstoß für die UI (Hinzoomen + Hervorheben) —
       ns: Knoten-Indizes · ss: Segmente {x1,y1,x2,y2} · ps: Punkte {x,y} ·
       rs: Rechtecke {x1,y1,x2,y2}. Rein additiv, msg bleibt maßgeblich. */
    let mut add = |r: u8, msg: String, rf: Option<ViolRef>| v_.push(Violation { rule: r, msg, r#ref: rf });
    let eps = 0.5f64;
    let name = |n: usize| -> &str { &m.nodes[n].name };
    /* effektive Einheit / Gruppe je Original-Knoten (inkl. implizit) */
    let mut eff_u: Vec<Option<Unit>> = vec![None; m.N];
    for v in 0..c.graph.V {
        if let Some(Some(u)) = h.eff.get(v) { for &n in &c.graph.verts[v] { eff_u[n] = Some(u.clone()); } }
    }
    let eg = &lns.eg;
    let grp_of_e = &lns.grpOfE;
    let _ = ent;
    let rt: Option<&RT> = routed.map(|r| &r.RT);
    let e_name = |s: &Seg| -> String {
        let rt = rt.expect("eName ohne RT");
        let id = *s.own.iter().next().expect("Segment ohne Eigentümer (JS: TypeError)");
        let [na, nb] = rt.edgeEnds[id];
        format!("{}→{}", name(na), name(nb))
    };
    /* R1: keine Aufwärts-Segmente. Waagerechte Läufe (orthogonales Routing)
       sind zulässig — verboten ist nur aufwärts. Gemergtes Routing kennt
       nur H/V-Segmente; geprüft werden dessen rohe Rückfall-Polylinien. */
    match rt {
        Some(rt) if rt.poly == Some(true) => {
            /* Polylinien-Routing (routingPoly): Pfade in Zeichenrichtung prüfen */
            for p in rt.paths.as_ref().expect("RT.poly ohne paths") {
                for i in 0..p.pts.len().saturating_sub(1) {
                    if p.pts[i + 1].y < p.pts[i].y - 1e-6 {
                        add(1, format!("Kante {}→{} läuft aufwärts", name(p.na), name(p.nb)),
                            Some(ViolRef { ns: Some(vec![p.na, p.nb]), ps: Some(vec![(&p.pts[i]).into(), (&p.pts[i + 1]).into()]), ..vref() }));
                    }
                }
            }
        }
        Some(rt) => {
            for p in &rt.raw {
                for i in 0..p.pts.len().saturating_sub(1) {
                    if p.pts[i + 1].y < p.pts[i].y - 1e-6 {
                        add(1, format!("Kante {}→{} läuft aufwärts (roher Rückfall)", name(p.na), name(p.nb)),
                            Some(ViolRef { ns: Some(vec![p.na, p.nb]), ps: Some(vec![(&p.pts[i]).into(), (&p.pts[i + 1]).into()]), ..vref() }));
                    }
                }
            }
        }
        None => {
            for p in &g.paths {
                for i in 0..p.pts.len().saturating_sub(1) {
                    if p.pts[i + 1].y < p.pts[i].y - 1e-6 {
                        add(1, format!("Kante {}→{} läuft aufwärts", name(p.na), name(p.nb)),
                            Some(ViolRef { ns: Some(vec![p.na, p.nb]), ps: Some(vec![(&p.pts[i]).into(), (&p.pts[i + 1]).into()]), ..vref() }));
                    }
                }
            }
        }
    }
    /* R2: Segment schneidet fremde Box */
    let seg_rect = |a: (f64, f64), b: (f64, f64), r: &Box| -> bool {
        let x1 = r.x - r.w / 2.0 + eps;
        let x2 = r.x + r.w / 2.0 - eps;
        let y1 = r.y - r.h / 2.0 + eps;
        let y2 = r.y + r.h / 2.0 - eps;
        let dx = b.0 - a.0;
        let dy = b.1 - a.1;
        let mut t0 = 0.0f64;
        let mut t1 = 1.0f64;
        for (p, q) in [(-dx, a.0 - x1), (dx, x2 - a.0), (-dy, a.1 - y1), (dy, y2 - a.1)] {
            if p.abs() < 1e-12 { if q < 0.0 { return false; } continue; }
            let t = q / p;
            if p < 0.0 { if t > t1 { return false; } if t > t0 { t0 = t; } }
            else { if t < t0 { return false; } if t < t1 { t1 = t; } }
        }
        t0 < t1 - 1e-9
    };
    if let Some(rt) = rt {
        /* Kandidaten-Boxen je Segment über einen Zellen-Index (seit v3.5.1): seg_rect verlangt, dass die
           Segment-Hülle die Box schneidet; gesucht mit Rand 1 px, aufsteigend nach n wie zuvor */
        let bw = (0..m.N).filter_map(|n| g.r#box[n].as_ref().map(|b| b.w)).fold(0.0f64, f64::max);
        let bix = CellIndex::new(32.0, 1.0, (0..m.N).filter_map(|n| g.r#box[n].as_ref().map(|b| (b.x, b.y - b.h / 2.0, b.y + b.h / 2.0, n))));
        let mut cand: Vec<usize> = Vec::new();
        for s in &rt.segs {
            cand.clear();
            bix.query_range(js_min(s.y1, s.y2), js_max(s.y1, s.y2), js_min(s.x1, s.x2) - bw / 2.0 - 1.0, js_max(s.x1, s.x2) + bw / 2.0 + 1.0, &mut cand);
            cand.sort_unstable(); cand.dedup();
            for &n in &cand {
                let Some(b) = &g.r#box[n] else { continue };
                let mut owned = false;
                for &id in s.own.iter() { let [na, nb] = rt.edgeEnds[id]; if na == n || nb == n { owned = true; break; } }
                if owned { continue; }
                if seg_rect((s.x1, s.y1), (s.x2, s.y2), b) {
                    add(2, format!("Routing-Segment ({}) läuft durch SU {}", e_name(s), name(n)),
                        Some(ViolRef { ns: Some(vec![n]), ss: Some(vec![sref(s)]), ..vref() }));
                }
            }
        }
    } else {
        for p in &g.paths {
            for i in 0..p.pts.len().saturating_sub(1) {
                for n in 0..m.N {
                    if n == p.na || n == p.nb { continue; }
                    let Some(b) = &g.r#box[n] else { continue };
                    if seg_rect((p.pts[i].x, p.pts[i].y), (p.pts[i + 1].x, p.pts[i + 1].y), b) {
                        add(2, format!("Kante {}→{} läuft durch SU {}", name(p.na), name(p.nb), name(n)),
                            Some(ViolRef { ns: Some(vec![n]), ss: Some(vec![Rect4 { x1: p.pts[i].x, y1: p.pts[i].y, x2: p.pts[i + 1].x, y2: p.pts[i + 1].y }]), ..vref() }));
                    }
                }
            }
        }
    }
    /* R3/R5 hängen am Markierungs-Modus der Stufe 7:
       arc/gap — jede Kreuzung trägt eine Lücke (ggf. + Bogen): R3 per
                 Konstruktion erfüllt, R5 prüft die Markerabstände.
       dot     — Konvention „Punkt = gewollte Kreuzung": ungewollte bleiben
                 blank und lesen sich per Konvention nicht als Verbindung;
                 keine Marker, also auch kein R5.
       off     — unmarkiert: jede Kreuzung verletzt Regel 3. */
    let mk: &str = if opts.mark.is_empty() { "arc" } else { &opts.mark };
    let path_name = |e: usize| format!("{}→{}", name(g.paths[e].na), name(g.paths[e].nb));
    if mk == "off" {
        if let Some(rt) = rt {
            for cp in &rt.crossPts {
                add(3, format!("Kreuzung {} × {} unmarkiert", e_name(&cp.hSeg), e_name(&cp.vSeg)),
                    Some(ViolRef { ps: Some(vec![pt(cp.x, cp.y)]), ss: Some(vec![sref(&cp.hSeg), sref(&cp.vSeg)]), ..vref() }));
            }
        } else {
            for cp in &g.crossPts {
                add(3, format!("Kreuzung {} × {} unmarkiert", path_name(cp.e1), path_name(cp.e2)),
                    Some(ViolRef { ps: Some(vec![pt(cp.x, cp.y)]), ..vref() }));
            }
        }
    }
    if mk == "arc" || mk == "gap" {
        let d_seg = |px: f64, py: f64, x1: f64, y1: f64, x2: f64, y2: f64| -> f64 {
            let dx = x2 - x1;
            let dy = y2 - y1;
            let l2 = { let v = dx * dx + dy * dy; if v != 0.0 && !v.is_nan() { v } else { 1e-9 } };
            let u = js_max(0.0, js_min(1.0, ((px - x1) * dx + (py - y1) * dy) / l2));
            hypot(x1 + u * dx - px, y1 + u * dy - py)
        };
        let seg_dist = |aax: f64, aay: f64, abx: f64, aby: f64, bax: f64, bay: f64, bbx: f64, bby: f64| -> f64 {
            js_min_arr(&[d_seg(aax, aay, bax, bay, bbx, bby), d_seg(abx, aby, bax, bay, bbx, bby),
                         d_seg(bax, bay, aax, aay, abx, aby), d_seg(bbx, bby, aax, aay, abx, aby)])
        };
        // RT.arcs ist im Port immer ein Array (JS: truthy) → `RT && RT.arcs` ⇔ RT
        if let Some(rt) = rt.filter(|rt| rt.poly == Some(true)) {
            /* Polylinien-Routing: Bögen liegen schräg auf ihrem Wirts-Segment.
               Gleicher Wirt: Lauf-Intervalle (ta,tb) dürfen sich nicht schneiden.
               Verschiedene Wirte: Sehnen-Abstand ≥ 2·MR. Fuß nie über einem
               Segment-Ende (Verbindungsstelle). */
            let a_ = &rt.arcs;
            let f = |a: &RtArc| (a.ax.unwrap(), a.ay.unwrap(), a.bx.unwrap(), a.by.unwrap(), a.ta.unwrap(), a.tb.unwrap(), a.len.unwrap());
            for i in 0..a_.len() {
                for j in i + 1..a_.len() {
                    let (a, b) = (&a_[i], &a_[j]);
                    let (aax, aay, abx, aby, ata, atb, _) = f(a);
                    let (bax, bay, bbx, bby, bta, btb, _) = f(b);
                    if (a.y - b.y).abs() > 4.0 * MR + (aay - aby).abs() + (bay - bby).abs() { continue; }
                    let bad = if same_seg(&a.hSeg, &b.hSeg) { atb > bta + 1e-9 && btb > ata + 1e-9 }
                              else { seg_dist(aax, aay, abx, aby, bax, bay, bbx, bby) < 2.0 * MR };
                    if bad {
                        add(5, format!("Kreuzungsmarkierungen überlappen ({} × {})", e_name(&a.hSeg), e_name(&a.cps[0].vSeg)),
                            Some(ViolRef { ps: Some(vec![pt(a.cps[0].x, a.cps[0].y), pt(b.cps[0].x, b.cps[0].y)]), ..vref() }));
                    }
                }
            }
            for a in a_ {
                let (_, _, _, _, ta, tb, len) = f(a);
                if ta <= 0.25 / len || tb >= 1.0 - 0.25 / len {
                    add(5, format!("Kreuzungsmarker auf {} zu nah an Anschluss/Ende", e_name(&a.hSeg)),
                        Some(ViolRef { ps: Some(vec![pt(a.cps[0].x, a.cps[0].y)]), ss: Some(vec![sref(&a.hSeg)]), ..vref() }));
                }
            }
        } else if let Some(rt) = rt {
            /* Geprüft werden die TATSÄCHLICHEN Bogen-Maße (Verschmelzung und
               Schrumpfung aus dem Routing) — nicht der Nennradius MR. */
            let a_ = &rt.arcs;
            let d_cps = |a: &RtArc, b: &RtArc| -> f64 {
                let mut d = f64::INFINITY;
                for p in &a.cps { for q in &b.cps { d = js_min(d, hypot(p.x - q.x, p.y - q.y)); } }
                d
            };
            /* Kandidaten-Paare über nach y sortierte Bögen (seit v3.6.1), danach in der alten (i, j)-Folge */
            let mut by_y: Vec<usize> = (0..a_.len()).collect();
            by_y.sort_by(|&p, &q| a_[p].y.partial_cmp(&a_[q].y).unwrap_or(std::cmp::Ordering::Equal));
            let mut prs: Vec<(usize, usize)> = Vec::new();
            for x in 0..by_y.len() { let i = by_y[x];
                let mut z = x + 1;
                while z < by_y.len() && a_[by_y[z]].y - a_[i].y < 2.0 * MR + 1e-6 { let j = by_y[z]; prs.push((i.min(j), i.max(j))); z += 1; }
            }
            prs.sort_unstable(); prs.dedup();
            for (i, j) in prs {
                {
                    let (a, b) = (&a_[i], &a_[j]);
                    if (a.y - b.y).abs() < 2.0 * MR && a.xa < b.xb - 0.25 && b.xa < a.xb - 0.25 {
                        add(5, format!("Kreuzungsmarkierungen überlappen (Abstand {}px, {} × {})", to_fixed(d_cps(a, b), 1), e_name(&a.hSeg), e_name(&a.cps[0].vSeg)),
                            Some(ViolRef { ps: Some(vec![pt(a.cps[0].x, a.y), pt(b.cps[0].x, b.y)]), ..vref() }));
                    }
                }
            }
            /* Bogen-Fuß darf keine Verbindungsstelle überdecken: Enden und
               Einmündungspunkte des unterbrochenen Laufs müssen außerhalb der
               Bogen-Spanne liegen — sonst liest sich die Kante als abgerissen. */
            let mut dot_y: std::collections::HashMap<i64, Vec<usize>> = std::collections::HashMap::new();
            for (di, dt) in rt.dots.iter().enumerate() { dot_y.entry(dt.y.floor() as i64).or_default().push(di); }
            let mut dc: Vec<usize> = Vec::new();
            for a in a_ {
                let hs = &a.hSeg;
                let mut prot = vec![hs.x1, hs.x2];
                /* Punkte auf Höhe des Laufs über einen y-Index (seit v3.6.1), in der alten Folge */
                dc.clear(); let yk = hs.y1.floor() as i64;
                for k in yk - 1..=yk + 1 { if let Some(v) = dot_y.get(&k) { dc.extend_from_slice(v); } }
                dc.sort_unstable();
                for &di in &dc { let dt = &rt.dots[di];
                    if (dt.y - hs.y1).abs() < 0.3 && dt.x > hs.x1 - 0.3 && dt.x < hs.x2 + 0.3 { prot.push(dt.x); }
                }
                for pp in prot {
                    if pp > a.xa + 0.25 && pp < a.xb - 0.25 {
                        let ds: Vec<f64> = a.cps.iter().map(|cc| (pp - cc.x).abs()).collect();
                        let d = js_min_arr(&ds);
                        add(5, format!("Kreuzungsmarker auf {} zu nah an Anschluss/Ende ({}px)", e_name(hs), to_fixed(d, 1)),
                            Some(ViolRef { ps: Some(vec![pt(a.cps[0].x, a.y)]), ss: Some(vec![sref(hs)]), ..vref() }));
                        break;
                    }
                }
            }
        } else if let Some(a_) = &g.arcs {
            /* Vereinfachtes poly/spline-Routing (opts.simplify): geprüft werden
               die TATSÄCHLICHEN Bogen-Maße (verschmolzen/geschrumpft). Gleicher
               Pfad: Lauflängen-Intervalle disjunkt; fremde Pfade: Sehnen-Abstand
               ≥ 2·MR. Bogenfuß nie über einem Andockpunkt (Pfad-Ende). */
            let pn = |a: &GArc| path_name(a.e2);
            for i in 0..a_.len() {
                for j in i + 1..a_.len() {
                    let (a, b) = (&a_[i], &a_[j]);
                    if (a.y - b.y).abs() > 4.0 * MR + (a.ay - a.by).abs() + (b.ay - b.by).abs() { continue; }
                    let bad = if a.e2 == b.e2 { a.sb > b.sa + 1e-9 && b.sb > a.sa + 1e-9 }
                              else { seg_dist(a.ax, a.ay, a.bx, a.by, b.ax, b.ay, b.bx, b.by) < 2.0 * MR };
                    if bad {
                        add(5, format!("Kreuzungsmarkierungen überlappen ({} × {})", pn(a), pn(b)),
                            Some(ViolRef { ps: Some(vec![pt(a.cps[0].x, a.cps[0].y), pt(b.cps[0].x, b.cps[0].y)]), ..vref() }));
                    }
                }
            }
            for a in a_ {
                if a.sa <= 0.25 || a.sb >= a.len - 0.25 {
                    add(5, format!("Kreuzungsmarker auf {} zu nah am Andockpunkt", pn(a)),
                        Some(ViolRef { ps: Some(vec![pt(a.cps[0].x, a.cps[0].y)]), ..vref() }));
                }
            }
        } else {
            // ohne RT (RT.arcs ist nie undefined): XP = G.crossPts
            let xp = &g.crossPts;
            for i in 0..xp.len() {
                for j in i + 1..xp.len() {
                    let d = hypot(xp[i].x - xp[j].x, xp[i].y - xp[j].y);
                    if d < 2.0 * MR {
                        add(5, format!("Kreuzungsmarkierungen überlappen (Abstand {}px)", to_fixed(d, 1)),
                            Some(ViolRef { ps: Some(vec![pt(xp[i].x, xp[i].y), pt(xp[j].x, xp[j].y)]), ..vref() }));
                    }
                }
            }
            /* Marker-Loch darf keine Verbindungsstelle wegstanzen (nur RT —
               hier unerreichbar, da RT.arcs stets ein Array ist) */
        }
    }
    /* R4+R11 Gruppen — Zugehörigkeit nur echte Mitglieder (grpOfE; Satelliten → Lane) */
    let in_g = |n: usize, gi: usize| -> bool {
        let mut gg = grp_of_e[n];
        while gg >= 0 { if gg as usize == gi { return true; } gg = eg[gg as usize].parent; }
        false
    };
    for r in &g.rects {
        for n in 0..m.N {
            let Some(b) = &g.r#box[n] else { continue };
            if in_g(n, r.gi) { continue; }
            if b.x + b.w / 2.0 > r.x1 + eps && b.x - b.w / 2.0 < r.x2 - eps && b.y + b.h / 2.0 > r.y1 + eps && b.y - b.h / 2.0 < r.y2 - eps {
                add(4, format!("SU {} liegt im fremden Rahmen „{}\"", name(n), r.name),
                    Some(ViolRef { ns: Some(vec![n]), rs: Some(vec![Rect4 { x1: r.x1, y1: r.y1, x2: r.x2, y2: r.y2 }]), ..vref() }));
            }
        }
    }
    for i in 0..g.rects.len() {
        for j in i + 1..g.rects.len() {
            let (a, b) = (&g.rects[i], &g.rects[j]);
            let ov = a.x1 < b.x2 - eps && b.x1 < a.x2 - eps && a.y1 < b.y2 - eps && b.y1 < a.y2 - eps;
            if !ov { continue; }
            let anc = |x: &Rect, y: &Rect| { let mut gg = eg[y.gi].parent; while gg >= 0 { if gg as usize == x.gi { return true; } gg = eg[gg as usize].parent; } false };
            let nested = |o: &Rect, i2: &Rect| i2.x1 >= o.x1 - eps && i2.x2 <= o.x2 + eps && i2.y1 >= o.y1 - eps && i2.y2 <= o.y2 + eps;
            if anc(a, b) && nested(a, b) { continue; }
            if anc(b, a) && nested(b, a) { continue; }
            add(11, format!("Rahmen „{}\" und „{}\" überlappen ohne Verschachtelung", a.name, b.name),
                Some(ViolRef { rs: Some(vec![Rect4 { x1: a.x1, y1: a.y1, x2: a.x2, y2: a.y2 }, Rect4 { x1: b.x1, y1: b.y1, x2: b.x2, y2: b.y2 }]), ..vref() }));
        }
    }
    /* R4/R6/R7/R11 Bänder — Zugehörigkeit inkl. impliziter Mitglieder (effU) */
    /* verknüpfte Phasen (seit v3.0.0): jede Klassen-Phase hat ihr eigenes Band;
       Mitglied ist, wer in der Phase oder ihren Subphasen liegt (phasenerhaltend) */
    let member_of_band = |n: usize, b: &Band| -> bool {
        let Some(u) = &eff_u[n] else { return false };
        if b.depth == 0 { return u.p == b.pi; }
        if u.p != b.pi { return false; }
        u.f == b.fi || phase_anc(m, b.pi, b.fi, u.f)
    };
    /* R6 prüft jeden Knoten nur gegen das Band seiner eigenen (tiefsten)
       Einheit — die Bänder der Mütter schließen es ein (R11) */
    let own_band = |n: usize, b: &Band| -> bool {
        let u = eff_u[n].as_ref().expect("effU[n] (nach memberOfBand gesetzt)");
        if b.depth == 0 { u.f < 0 } else { u.f == b.fi }
    };
    /* x-Spanne der Zeichnung — Bänder laufen volle Breite, für die Zeig-
       Referenz brauchen sie ein Rechteck */
    let mut bx1 = f64::INFINITY;
    let mut bx2 = f64::NEG_INFINITY;
    for n in 0..m.N {
        if let Some(b) = &g.r#box[n] { bx1 = js_min(bx1, b.x - 60.0); bx2 = js_max(bx2, b.x + 60.0); }
    }
    let band_rect = |b: &Band| Rect4 { x1: bx1, y1: b.y1, x2: bx2, y2: b.y2 };
    for b in &g.bands {
        for n in 0..m.N {
            let Some(bxn) = &g.r#box[n] else { continue };
            let inside_y = bxn.y + bxn.h / 2.0 > b.y1 + eps && bxn.y - bxn.h / 2.0 < b.y2 - eps;
            if inside_y && !member_of_band(n, b) {
                add(4, format!("SU {} liegt im Band „{}\" ohne Zugehörigkeit", name(n), b.name),
                    Some(ViolRef { ns: Some(vec![n]), rs: Some(vec![Rect4 { x1: bxn.x - 150.0, y1: b.y1, x2: bxn.x + 150.0, y2: b.y2 }]), ..vref() }));
            }
            if !inside_y && member_of_band(n, b) && own_band(n, b) {
                add(6, format!("SU {} liegt außerhalb ihres Bandes „{}\"", name(n), b.name),
                    Some(ViolRef { ns: Some(vec![n]), rs: Some(vec![Rect4 { x1: bxn.x - 150.0, y1: b.y1, x2: bxn.x + 150.0, y2: b.y2 }]), ..vref() }));
            }
        }
    }
    for (pi, p) in m.periods.iter().enumerate() {
        let has = |v: &[usize]| v.iter().any(|&n| g.r#box[n].is_some());
        let ns_of = |v: &[usize]| -> Vec<usize> { v.iter().copied().filter(|&n| g.r#box[n].is_some()).take(12).collect() };
        let mut all: Vec<usize> = p.members.clone();
        for f in &p.phases { all.extend(f.members.iter().copied()); }
        if has(&all) && !g.bands.iter().any(|b| b.pi == pi && b.depth == 0) {
            add(7, format!("Band für Periode „{}\" fehlt", p.name), Some(ViolRef { ns: Some(ns_of(&all)), ..vref() }));
        }
        for (fi, f) in p.phases.iter().enumerate() {
            if has(&f.members) && !g.bands.iter().any(|b| b.pi == pi && b.fi == fi as i64) {
                add(7, format!("Band für Phase „{}\" fehlt", f.name), Some(ViolRef { ns: Some(ns_of(&f.members)), ..vref() }));
            }
        }
    }
    for i in 0..g.bands.len() {
        for j in i + 1..g.bands.len() {
            let (a, b) = (&g.bands[i], &g.bands[j]);
            let ov = a.y1 < b.y2 - eps && b.y1 < a.y2 - eps;
            if !ov { continue; }
            /* echte Verschachtelung: Phase in ihrer Periode, Subphase in ihrer Mutter-Phase;
               verknüpfte Subphasen haben seit v3.0.0 je ein eigenes Band in ihrer
               Mutter — kein Sonderfall, sie grenzen nur aneinander */
            let nest = |o: &Band, i2: &Band| i2.pi == o.pi && i2.depth >= 1 && (
                (o.depth == 0 && i2.y1 >= o.y1 - eps && i2.y2 <= o.y2 + eps)
                || (phase_anc(m, o.pi, o.fi, i2.fi) && i2.y1 >= o.y1 - eps && i2.y2 <= o.y2 + eps));
            if nest(a, b) || nest(b, a) { continue; }
            add(11, format!("Bänder „{}\" und „{}\" überlappen", a.name, b.name),
                Some(ViolRef { rs: Some(vec![band_rect(a), band_rect(b)]), ..vref() }));
        }
    }
    /* R8: Knotenflächen */
    let bs: Vec<usize> = (0..m.N).filter(|&n| g.r#box[n].is_some()).collect();
    for i in 0..bs.len() {
        for j in i + 1..bs.len() {
            let a = g.r#box[bs[i]].as_ref().unwrap();
            let b = g.r#box[bs[j]].as_ref().unwrap();
            if (a.x - b.x).abs() < (a.w + b.w) / 2.0 - eps && (a.y - b.y).abs() < (a.h + b.h) / 2.0 - eps {
                add(8, format!("SU {} und {} überlappen", name(bs[i]), name(bs[j])), Some(ViolRef { ns: Some(vec![bs[i], bs[j]]), ..vref() }));
            }
        }
    }
    /* R9: Andocken. Gemergtes Routing: Stub-Regel —
       je Knoten genau EIN vertikales Andock-Segment unten (ausgehend) bzw.
       oben (eingehend), Mindestlänge halbe Knotenhöhe; gemergte Kanten
       gelten als angedockt, weil sie per M1 in einen Weg zum selben Ziel
       münden. Rohe Rückfall-Kanten sind ausgenommen. */
    if let Some(rt) = rt {
        let mut raw_n: JsSet<usize> = JsSet::new();
        for p in &rt.raw { raw_n.add(p.na); raw_n.add(p.nb); }
        let mut has_out = vec![false; m.N];
        let mut has_in = vec![false; m.N];
        for &[na, nb] in &rt.edgeEnds { has_out[na] = true; has_in[nb] = true; }
        /* Senkrechte je gerundetem x (seit v3.6.1): Kandidaten aus den Nachbar-Fächern, Ergebnis in Segment-Folge */
        let mut v_at: std::collections::HashMap<i64, Vec<usize>> = std::collections::HashMap::new();
        for (si, s) in rt.segs.iter().enumerate() { if !s.h { v_at.entry(s.x1.round() as i64).or_default().push(si); } }
        let seg_at = |x: f64, y: f64, at_top: bool| -> Vec<&Seg> {
            let mut c: Vec<usize> = Vec::new(); let xk = x.round() as i64;
            for k in xk - 1..=xk + 1 { if let Some(v) = v_at.get(&k) { c.extend_from_slice(v); } }
            c.sort_unstable();
            c.into_iter().map(|i| &rt.segs[i]).filter(|s| !s.h && (s.x1 - x).abs() < eps && ((if at_top { s.y1 } else { s.y2 }) - y).abs() < eps).collect()
        };
        for n in 0..m.N {
            let Some(b) = &g.r#box[n] else { continue };
            if raw_n.has(&n) { continue; }
            if has_out[n] {
                let ss = seg_at(b.x, b.y + NH / 2.0, true);
                if ss.len() != 1 {
                    add(9, format!("SU {}: {} statt 1 ausgehender Stub", name(n), ss.len()),
                        Some(ViolRef { ns: Some(vec![n]), ss: Some(ss.iter().map(|s| sref(s)).collect()), ..vref() }));
                } else if ss[0].y2 - ss[0].y1 < RT_STUB - eps {
                    add(9, format!("SU {}: ausgehender Stub unter Mindestlänge", name(n)),
                        Some(ViolRef { ns: Some(vec![n]), ss: Some(vec![sref(ss[0])]), ..vref() }));
                }
            }
            if has_in[n] {
                let ss = seg_at(b.x, b.y - NH / 2.0, false);
                if ss.len() != 1 {
                    add(9, format!("SU {}: {} statt 1 eingehender Stub", name(n), ss.len()),
                        Some(ViolRef { ns: Some(vec![n]), ss: Some(ss.iter().map(|s| sref(s)).collect()), ..vref() }));
                } else if ss[0].y2 - ss[0].y1 < RT_STUB - eps {
                    add(9, format!("SU {}: eingehender Stub unter Mindestlänge", name(n)),
                        Some(ViolRef { ns: Some(vec![n]), ss: Some(vec![sref(ss[0])]), ..vref() }));
                }
            }
        }
        /* Geister-Fragmente: jedes Segment-Ende muss an einem Knoten andocken,
           in einer Ecke weiterlaufen oder als T-Stück auf einem anderen
           Segment liegen — frei endende Kantenfragmente sind verboten */
        let poly = rt.poly == Some(true);
        let on_seg = |s: &Seg, x: f64, y: f64| -> bool {
            if poly {
                let dx = s.x2 - s.x1;                                        // schräge Segmente: Punkt auf Strecke
                let dy = s.y2 - s.y1;
                let l2 = dx * dx + dy * dy;
                if l2 < 1e-9 { return hypot(x - s.x1, y - s.y1) < 0.3; }
                let u = js_max(0.0, js_min(1.0, ((x - s.x1) * dx + (y - s.y1) * dy) / l2));
                hypot(s.x1 + u * dx - x, s.y1 + u * dy - y) < 0.3
            } else if s.h {
                (y - s.y1).abs() < 0.3 && x > s.x1 - 0.3 && x < s.x2 + 0.3
            } else {
                (x - s.x1).abs() < 0.3 && y > s.y1 - 0.3 && y < s.y2 + 0.3
            }
        };
        let key = |x: f64, y: f64| format!("{},{}", js_number_to_string(js_round(x)), js_number_to_string(js_round(y)));
        let mut dock_at: JsSet<String> = JsSet::new();
        for n in 0..m.N {
            let Some(b) = &g.r#box[n] else { continue };
            dock_at.add(key(b.x, b.y - NH / 2.0));
            dock_at.add(key(b.x, b.y + NH / 2.0));
        }
        /* Orthogonal: Kandidaten über Indizes statt Lauf über alle Segmente (seit v3.5.1); gefragt ist nur,
           OB ein anderes Segment den Punkt trägt — Reihenfolge unerheblich, Ergebnis unverändert */
        let (hix, vix) = if poly { (None, None) } else {
            (Some(IvIndex::new(rt.segs.iter().enumerate().filter(|(_, s)| s.h).map(|(i, s)| (s.y1, s.x1, s.x2, i)))),
             Some(IvIndex::new(rt.segs.iter().enumerate().filter(|(_, s)| !s.h).map(|(i, s)| (s.x1, s.y1, s.y2, i))))) };
        let mut cand: Vec<usize> = Vec::new();
        for (si, s) in rt.segs.iter().enumerate() {
            for (x, y) in [(s.x1, s.y1), (s.x2, s.y2)] {
                if dock_at.has(&key(x, y)) { continue; }
                let mut ok = false;
                if let (Some(hix), Some(vix)) = (&hix, &vix) {
                    cand.clear(); hix.query(y, 0.5, x, x, 0.5, &mut cand); vix.query(x, 0.5, y, y, 0.5, &mut cand);
                    for &ti in &cand { if ti != si && on_seg(&rt.segs[ti], x, y) { ok = true; break; } }
                } else {
                for (ti, t) in rt.segs.iter().enumerate() {
                    if ti == si { continue; }                                   // t===s → Index
                    if on_seg(t, x, y) { ok = true; break; }
                }
                }
                if !ok {
                    add(9, format!("Kantenfragment ({}) endet frei bei ({}, {})", e_name(s), to_fixed(x, 0), to_fixed(y, 0)),
                        Some(ViolRef { ps: Some(vec![pt(x, y)]), ss: Some(vec![sref(s)]), ..vref() }));
                }
            }
        }
        /* c) Besitz-Zusammenhang (seit v4.5.0): die Segmente, die eine Kante im `own`-Set führen, müssen von der
           Quelle bis zum Ziel zusammenhängen (Endpunkt des einen auf dem anderen, ± 0,3 px wie bei b). Die Tinte kann
           durchgehen, während der Besitz zerfällt (joinAlign 4.4.0) — R15 sieht das nicht, die App findet keinen Weg. */
        {
            let mut by_e: Vec<Vec<usize>> = vec![Vec::new(); m.E.len()];
            for (si, s) in rt.segs.iter().enumerate() {
                if s.dead == Some(true) { continue; }
                for &e in s.own.iter() { if e < by_e.len() { by_e[e].push(si); } }
            }
            fn find(par: &mut Vec<usize>, mut i: usize) -> usize { while par[i] != i { par[i] = par[par[i]]; i = par[i]; } i }
            for (e, ss) in by_e.iter().enumerate() {
                let n = ss.len(); if n < 2 { continue; }
                let mut par: Vec<usize> = (0..n).collect();
                for i in 0..n { let a = &rt.segs[ss[i]];
                    for j in i + 1..n { let b = &rt.segs[ss[j]];
                        if on_seg(b, a.x1, a.y1) || on_seg(b, a.x2, a.y2) || on_seg(a, b.x1, b.y1) || on_seg(a, b.x2, b.y2) {
                            let (ra, rb) = (find(&mut par, i), find(&mut par, j)); if ra != rb { par[ra] = rb; } } } }
                let mut parts: std::collections::HashMap<usize, Vec<usize>> = std::collections::HashMap::new();
                for i in 0..n { let r = find(&mut par, i); parts.entry(r).or_default().push(ss[i]); }
                if parts.len() < 2 { continue; }
                let mut pv: Vec<Vec<usize>> = parts.into_values().collect();
                pv.sort_by(|a, b| b.len().cmp(&a.len()).then(a[0].cmp(&b[0])));            // größter Teil zuerst, deterministisch
                let [na, nb] = m.E[e];
                add(9, format!("Kante {}→{}: Besitz zerfällt in {} Teile", name(na), name(nb), pv.len()),
                    Some(ViolRef { ns: Some(vec![na, nb]), ss: Some(pv[1..].iter().flatten().map(|&si| sref(&rt.segs[si])).collect()), ..vref() }));
            }
        }
    } else {
        for p in &g.paths {
            let a = g.r#box[p.na].as_ref().expect("box fehlt (JS: TypeError)");
            let b = g.r#box[p.nb].as_ref().expect("box fehlt (JS: TypeError)");
            let s = &p.pts[0];
            let t = &p.pts[p.pts.len() - 1];
            if (s.y - (a.y + a.h / 2.0)).abs() > eps || s.x < a.x - a.w / 2.0 - eps || s.x > a.x + a.w / 2.0 + eps {
                add(9, format!("Kante dockt nicht an SU {} an", name(p.na)), Some(ViolRef { ns: Some(vec![p.na]), ps: Some(vec![pt(s.x, s.y)]), ..vref() }));
            }
            if (t.y - (b.y - b.h / 2.0)).abs() > eps || t.x < b.x - b.w / 2.0 - eps || t.x > b.x + b.w / 2.0 + eps {
                add(9, format!("Kante dockt nicht an SU {} an", name(p.nb)), Some(ViolRef { ns: Some(vec![p.nb]), ps: Some(vec![pt(t.x, t.y)]), ..vref() }));
            }
        }
    }
    /* R4/R6/R11/R14 Gruppenphasen-Bänder (seit v2.5.0) — Zugehörigkeit inkl.
       impliziter Mitglieder (Ras.gpRows[].mem). R4: Gruppenmitglied ohne
       Zugehörigkeit auf Höhe des Bands; R6: Mitglied außerhalb; R11: Band
       nicht im Rahmen seiner Gruppe; R14: eine
       ältere Gruppenphase liegt nicht vollständig unter jeder jüngeren
       derselben Gruppe. */
    if !g.gpBands.is_empty() {
        let mut row_of: JsMap<usize, &GpRow> = JsMap::new();
        for r in &ras.gpRows { row_of.set(r.q, r); }
        let b_rect = |b: &GpBand| Rect4 { x1: b.x1, y1: b.y1, x2: b.x2, y2: b.y2 };
        for b in &g.gpBands {
            let rc = g.rects.iter().find(|x| x.gi == b.gi);
            if rc.map_or(true, |rc| b.x1 < rc.x1 - eps || b.x2 > rc.x2 + eps || b.y1 < rc.y1 - eps || b.y2 > rc.y2 + eps) {
                add(11, format!("Gruppenphase „{}\" liegt nicht im Rahmen ihrer Gruppe", b.name), Some(ViolRef { rs: Some(vec![b_rect(b)]), ..vref() }));
            }
            let Some(r) = row_of.get(&b.gp) else { continue };
            let mem: JsSet<usize> = r.mem.iter().copied().collect();
            for n in 0..m.N {
                let Some(bxn) = &g.r#box[n] else { continue };
                if !in_g(n, b.gi) { continue; }
                let inside_y = bxn.y + bxn.h / 2.0 > b.y1 + eps && bxn.y - bxn.h / 2.0 < b.y2 - eps;
                if inside_y && !mem.has(&n) {
                    add(4, format!("SU {} liegt in der Gruppenphase „{}\" ohne Zugehörigkeit", name(n), b.name),
                        Some(ViolRef { ns: Some(vec![n]), rs: Some(vec![b_rect(b)]), ..vref() }));
                }
                if mem.has(&n) && !(bxn.y - bxn.h / 2.0 >= b.y1 - eps && bxn.y + bxn.h / 2.0 <= b.y2 + eps) {
                    add(6, format!("SU {} liegt außerhalb ihrer Gruppenphase „{}\"", name(n), b.name),
                        Some(ViolRef { ns: Some(vec![n]), rs: Some(vec![b_rect(b)]), ..vref() }));
                }
            }
        }
        for i in 0..g.gpBands.len() {
            for j in 0..g.gpBands.len() {
                let (a, b) = (&g.gpBands[i], &g.gpBands[j]);
                if a.gi != b.gi || a.ord >= b.ord { continue; }            // a jünger als b
                if b.y1 < a.y2 - eps {
                    add(14, format!("Gruppenphase „{}\" liegt nicht vollständig unter der jüngeren „{}\"", b.name, a.name),
                        Some(ViolRef { rs: Some(vec![b_rect(a), b_rect(b)]), ..vref() }));
                }
            }
        }
    }
    /* R10: Zeitgleich nebeneinander auf gleicher Höhe. Modus 'cell'
       (Zeitgleich-Zeile): gleiche Höhe je Klasse, Abstand frei, und die
       Zeile ist exklusiv — kein fremder Knoten auf der Höhe einer zg-Zelle. */
    let box_of = |n: usize| g.r#box[n].as_ref().expect("box fehlt (JS: TypeError)");
    if c.zgMode == "cell" {
        for mem in &c.zgClasses {
            for i in 0..mem.len().saturating_sub(1) {
                let (a, b) = (box_of(mem[i]), box_of(mem[i + 1]));
                if (a.y - b.y).abs() > eps {
                    add(10, format!("Zeitgleiche {}/{} nicht auf gleicher Höhe", name(mem[i]), name(mem[i + 1])),
                        Some(ViolRef { ns: Some(vec![mem[i], mem[i + 1]]), ..vref() }));
                }
            }
        }
        let nm = |cc: usize| c.zgClasses[cc].iter().map(|&n| name(n).to_string()).collect::<Vec<_>>().join("=");
        for zr in ras.zgRows.as_deref().unwrap_or(&[]) {
            let mut allowed: JsSet<usize> = JsSet::new();
            for &ci in &zr.classes { for &n in &c.zgClasses[ci] { allowed.add(n); } }
            let y = g.layerY[zr.k];
            let lbl = zr.classes.iter().map(|&ci| nm(ci)).collect::<Vec<_>>().join(" · ");
            for n in 0..m.N {
                if let Some(bxn) = &g.r#box[n] {
                    if !allowed.has(&n) && (bxn.y - y).abs() < eps {
                        add(10, format!("SU {} liegt in der Zeitgleich-Zeile {}", name(n), lbl), Some(ViolRef { ns: Some(vec![n]), ..vref() }));
                    }
                }
            }
            /* Verschränkung: teilen sich Klassen die Zeile, liegt zwischen zwei
               Mitgliedern einer Klasse kein Mitglied einer anderen (sonst
               behauptet der Klassen-Verbinder eine Zugehörigkeit, die nicht besteht) */
            if zr.classes.len() > 1 {
                let mut row: Vec<(usize, usize, f64)> = Vec::new();        // {n, ci, x}
                for &ci in &zr.classes { for &n in &c.zgClasses[ci] { if let Some(b) = &g.r#box[n] { row.push((n, ci, b.x)); } } }
                row.sort_by(|a, b| js_cmp(a.2 - b.2));
                let mut seen: JsSet<(usize, usize)> = JsSet::new();
                for &ci in &zr.classes {
                    let ix: Vec<usize> = (0..row.len()).filter(|&i| row[i].1 == ci).collect();
                    if ix.len() < 2 { continue; }
                    for i in ix[0] + 1..ix[ix.len() - 1] {
                        let o = row[i];
                        if o.1 == ci { continue; }
                        let key = (ci.min(o.1), ci.max(o.1));
                        if seen.has(&key) { continue; }
                        seen.add(key);
                        let mut ns: Vec<usize> = c.zgClasses[ci].clone();
                        ns.extend(c.zgClasses[o.1].iter().copied());
                        add(10, format!("Zeitgleich-Klassen {} und {} verschränkt", nm(ci), nm(o.1)), Some(ViolRef { ns: Some(ns), ..vref() }));
                    }
                }
            }
        }
        /* Block-Klassen (zg 'auto'): in der gewöhnlichen Ebene, kein fremder Knoten zwischen erstem und letztem
           Mitglied, keine zweite Klasse auf derselben Ebene */
        let mut rows_y: Vec<(f64, usize)> = Vec::new();
        for (ci, mem) in c.zgClasses.iter().enumerate() {
            if !c.zg_is_block(ci) { continue; }
            let bs: Vec<&Box> = mem.iter().filter_map(|&n| g.r#box[n].as_ref()).collect();
            if bs.len() < 2 { continue; }
            let y = bs[0].y;
            let x1 = bs.iter().map(|b| b.x - b.w / 2.0).fold(f64::INFINITY, f64::min);
            let x2 = bs.iter().map(|b| b.x + b.w / 2.0).fold(f64::NEG_INFINITY, f64::max);
            for n in 0..m.N {
                if mem.contains(&n) { continue; }
                if let Some(b) = &g.r#box[n] {
                    if (b.y - y).abs() < eps && b.x + b.w / 2.0 > x1 + eps && b.x - b.w / 2.0 < x2 - eps {
                        add(10, format!("SU {} liegt zwischen den Zeitgleichen {}", name(n), nm(ci)), Some(ViolRef { ns: Some(vec![n]), ..vref() }));
                    }
                }
            }
            for &(y0, cj) in &rows_y {
                if (y0 - y).abs() < eps {
                    let mut ns: Vec<usize> = c.zgClasses[cj].clone(); ns.extend(mem.iter().copied());
                    add(10, format!("Zeitgleich-Klassen {} und {} auf derselben Ebene", nm(cj), nm(ci)), Some(ViolRef { ns: Some(ns), ..vref() }));
                }
            }
            rows_y.push((y, ci));
        }
    }
    /* kontrahierte Klassen ('contract'; bei 'cell'/'cellEach'/'auto' gibt es keine): gleiche Höhe (bei 'cell'
       oben schon geprüft) und Boxen direkt nebeneinander */
    {
        for mem in &c.graph.verts {
            if mem.len() < 2 { continue; }
            for i in 0..mem.len() - 1 {
                let (a, b) = (box_of(mem[i]), box_of(mem[i + 1]));
                if c.zgMode != "cell" && (a.y - b.y).abs() > eps {
                    add(10, format!("Zeitgleiche {}/{} nicht auf gleicher Höhe", name(mem[i]), name(mem[i + 1])),
                        Some(ViolRef { ns: Some(vec![mem[i], mem[i + 1]]), ..vref() }));
                }
                if ((b.x - b.w / 2.0) - (a.x + a.w / 2.0) - ZGAP).abs() > eps {
                    add(10, format!("Zeitgleiche {}/{} nicht direkt nebeneinander", name(mem[i]), name(mem[i + 1])),
                        Some(ViolRef { ns: Some(vec![mem[i], mem[i + 1]]), ..vref() }));
                }
            }
        }
    }
    /* R12/R13 (nur gemergtes Routing):
       Kreuzungs-Invariante und Merging-Verbot */
    if let (Some(rt), Some(rd)) = (rt, routed) {
        /* Toleranz 1.3 (Entscheid 2026-08-26): Zeitgleich-Säulen laufen
           getrennt und kreuzen einzeln, Bündel-Merges senken anderswo */
        const R12_TOL: f64 = 1.3;
        if rt.crossPts.len() as f64 > R12_TOL * rd.crossRef as f64 {
            add(12, format!("Routing erzeugt {} Kreuzungen — die Ordnung hatte {} (Toleranz ×{})",
                            rt.crossPts.len(), rd.crossRef, js_number_to_string(R12_TOL)), None);
        }
        for v in &rt.m2 {
            add(13, format!("Unerlaubte Überlappung/Berührung {} × {}", e_name(&v.a), e_name(&v.b)),
                Some(ViolRef { ss: Some(vec![sref(&v.a), sref(&v.b)]), ..vref() }));
        }
    }
    /* R15 (nur gemergtes Routing): keine Fehllesung — Lesemodell in false_readings */
    if let Some(rt) = rt.filter(|rt| rt.poly != Some(true)) {
        let real: JsSet<(usize, usize)> = m.E.iter().map(|&[a, b]| (c.graph.vOf[a], c.graph.vOf[b])).collect();
        let refs: Vec<&Seg> = rt.segs.iter().collect();
        for fr in false_readings(&refs, &g.r#box[..m.N], &c.graph.vOf, &real) {
            let ss: Vec<Rect4> = fr.path.iter().take(60).map(|&j| sref(&rt.segs[j])).collect();
            add(15, format!("Fehllesung: {}→{} liest sich als Verbindung — Kante existiert nicht", name(fr.src), name(fr.t)),
                Some(ViolRef { ns: Some(vec![fr.src, fr.t]), ss: Some(ss), ..vref() }));
        }
    }
    drop(add);
    v_
}

/// R15-Berührungstoleranz (seit v3.10.0 4 px; v3.7.0–v3.9.0 1,5 px; v3.5.0–v3.6.1 1,0 px, davor 0,3 px):
/// Linien, die näher als 4 px beieinander liegen, lesen sich als EINE Linie — bei 1,5 px Strichbreite
/// berühren sich zwei Striche bis 3 px Abstand, bei 4 px bleibt 1 px Weiß. Befunde: H5000_2 1034→1062
/// (gleich-zielige Säulen 1,2 px auseinander, am nahen Verteil-Trunk ein anderes Ziel, mit 1,0 px
/// unsichtbar), H5000_1 5346→5362 (1,5 px) und 5594+→5618 (2,5 px, mit 1,5 px unsichtbar). Grundsatz
/// Prüf-Toleranzen nur verschärfen. Fremde Säulen hält das Layout ≥ 12 px auseinander;
/// gleich-zielige dürfen nur noch ohne Verbindungsstelle im Überlapp zusammenlaufen (converge_ok).
pub const R15_TOL: f64 = 4.0;

/// Eine Fehllesung: Knoten `src` liest sich mit Knoten `t` verbunden, ohne dass die Kante existiert.
/// `path` = Segment-Indizes des Lesewegs, vom Einlauf in `t` rückwärts bis zum Ausgangs-Stub von `src`.
pub struct FalseReading { pub src: usize, pub t: usize, pub path: Vec<usize> }

/* R15-Lesemodell (Regelprüfung und Reparatur-Nachpass). Das Liniennetz wird
   gelesen, wie ein Betrachter es liest: einem Segment entlang, an jeder
   Berührung (T-Stück, gemeinsamer Endpunkt, kollineare Überlappung) auf
   das berührte Segment, waagerecht in beide Richtungen, senkrecht nur
   abwärts. Markierte Kreuzungen (Innen × Innen) verbinden nicht; Knoten
   beenden den Weg. Jeder Zielknoten, der so vom Ausgangs-Stub einer
   Quelle aus erreichbar ist, ohne dass die Kante existiert, ist eine
   Fehllesung: die Zeichnung behauptet eine Beziehung, die nicht besteht.
   R13 prüft nur den einzelnen Kontakt zweier fremder Segmente; R15 die
   Folge erlaubter Kontakte. Vergleich auf den kontrahierten Knoten
   (Zeitgleich-Klasse = eine Einheit): `real` enthält (vOf[a], vOf[b]) je Kante.
   Berührungen gelten bis R15_TOL; Lauf-Vergleiche (abwärts, schon besucht) mit 0,3 px. */
pub fn false_readings(s_: &[&Seg], boxes: &[Option<Box>], v_of: &[usize], real: &JsSet<(usize, usize)>) -> Vec<FalseReading> {
    let eps = 0.5f64;
    let t_ = 0.3f64;
    let tc = R15_TOL;
    let n = s_.len();
    let prof = std::env::var_os("SW_PROF").is_some(); let t0 = std::time::Instant::now();
    struct Contact { p: f64, s2: usize, q: f64 }                           // Kontakt bei p, auf s2 bei q
    let mut pts: Vec<Vec<Contact>> = (0..n).map(|_| Vec::new()).collect();
    let mut link = |a: usize, pa: f64, b: usize, pb: f64| {
        pts[a].push(Contact { p: pa, s2: b, q: pb });
        pts[b].push(Contact { p: pb, s2: a, q: pa });
    };
    let vs: Vec<usize> = (0..n).filter(|&i| !s_[i].h).collect();
    let hs: Vec<usize> = (0..n).filter(|&i| s_[i].h).collect();
    /* Senkrechte × Waagerechte: Berührung, aber keine Kreuzung */
    let bw = 64.0f64;
    let mut vb: JsMap<i64, Vec<usize>> = JsMap::new();
    for &v in &vs { let k = (s_[v].x1 / bw).floor() as i64; vb.entry_or_insert_with(k, Vec::new).push(v); }
    for &hi in &hs {
        let hseg = &s_[hi];
        let k0 = ((hseg.x1 - tc) / bw).floor() as i64;
        let k1 = ((hseg.x2 + tc) / bw).floor() as i64;
        let mut k = k0;
        while k <= k1 {
            if let Some(l) = vb.get(&k) {
                for &v in l {
                    let vseg = &s_[v];
                    if vseg.x1 < hseg.x1 - tc || vseg.x1 > hseg.x2 + tc || hseg.y1 < vseg.y1 - tc || hseg.y1 > vseg.y2 + tc { continue; }
                    if vseg.x1 > hseg.x1 + tc && vseg.x1 < hseg.x2 - tc && hseg.y1 > vseg.y1 + tc && hseg.y1 < vseg.y2 - tc { continue; }   // Kreuzung
                    link(hi, vseg.x1, v, hseg.y1);
                }
            }
            k += 1;
        }
    }
    /* kollinear: Waagerechte auf gleicher Höhe, Senkrechte auf gleicher Säule —
       Kontakt an beiden Enden der Überlappung (Abstand ≤ tc ⇒ Nachbar-Bucket genügt) */
    let mut coll = |list: &[usize], key: &dyn Fn(&Seg) -> f64, lo: &dyn Fn(&Seg) -> f64, hi: &dyn Fn(&Seg) -> f64| {
        let mut b_: JsMap<i64, Vec<usize>> = JsMap::new();
        for &s in list { let k = js_round(key(s_[s])) as i64; b_.entry_or_insert_with(k, Vec::new).push(s); }
        let keys: Vec<i64> = b_.keys().copied().collect();
        for k in keys {
            let l: Vec<usize> = b_.get(&k).unwrap().clone();
            let mut m_: Vec<usize> = l.clone();
            if let Some(nx) = b_.get(&(k + 1)) { m_.extend(nx.iter().copied()); }
            /* Kandidaten über nach lo sortierte Intervalle mit laufendem Maximum von hi (seit v3.6.1):
               nur b, deren [lo, hi] das von a bis auf tc berührt (sonst p > q + tc); abgearbeitet in der
               alten m_-Folge mit unveränderten Bedingungen */
            let mut srt: Vec<(f64, f64, usize)> = m_.iter().enumerate().map(|(pi, &b)| (lo(s_[b]), hi(s_[b]), pi)).collect();
            srt.sort_by(|x, y| x.0.partial_cmp(&y.0).unwrap_or(std::cmp::Ordering::Equal));
            let mut mx: Vec<f64> = Vec::with_capacity(srt.len()); { let mut m0 = f64::NEG_INFINITY; for e in &srt { if e.1 > m0 { m0 = e.1; } mx.push(m0); } }
            let mut cpos: Vec<usize> = Vec::new();
            for &a in &l {
                let (la, ha) = (lo(s_[a]), hi(s_[a]));
                cpos.clear();
                let mut i = srt.partition_point(|e| e.0 <= ha + tc + 1e-9);
                while i > 0 { i -= 1; if mx[i] < la - tc - 1e-9 { break; } if srt[i].1 >= la - tc - 1e-9 { cpos.push(srt[i].2); } }
                cpos.sort_unstable();
                for &b in cpos.iter().map(|&pi| &m_[pi]) {
                    if a == b || (key(s_[a]) - key(s_[b])).abs() > tc { continue; }
                    let p = js_max(lo(s_[a]), lo(s_[b]));
                    let q = js_min(hi(s_[a]), hi(s_[b]));
                    if p > q + tc { continue; }
                    link(a, p, b, p);
                    if q - p > t_ { link(a, q, b, q); }
                }
            }
        }
    };
    if prof { eprintln!("[prof] false_readings: {} Segmente, V×H {:.0} ms", n, t0.elapsed().as_secs_f64() * 1e3); }
    coll(&hs, &|s| s.y1, &|s| s.x1, &|s| s.x2);
    coll(&vs, &|s| s.x1, &|s| s.y1, &|s| s.y2);
    drop(coll);
    drop(link);
    if prof { eprintln!("[prof] false_readings: kollinear {:.0} ms, Kontakte {}", t0.elapsed().as_secs_f64() * 1e3, pts.iter().map(|v| v.len()).sum::<usize>()); }
    /* Stubs: ausgehend = Senkrechte, die oben an der Unterkante der Box
       beginnt; eingehend = Senkrechte, die unten an der Oberkante endet */
    let mut out_of: JsMap<usize, usize> = JsMap::new();                  // Segment-Index -> Knoten
    let mut in_of: JsMap<usize, usize> = JsMap::new();
    let mut vx: std::collections::HashMap<i64, Vec<usize>> = std::collections::HashMap::new();
    for &s in &vs { vx.entry(s_[s].x1.round() as i64).or_default().push(s); }
    let mut vc: Vec<usize> = Vec::new();
    for (v, b) in boxes.iter().enumerate() {
        let Some(b) = b else { continue };
        /* Senkrechte nahe b.x über einen x-Index (seit v3.6.1), in der alten vs-Folge (aufsteigend) */
        vc.clear(); let xk = b.x.round() as i64;
        for k in xk - 1..=xk + 1 { if let Some(l) = vx.get(&k) { vc.extend_from_slice(l); } }
        vc.sort_unstable();
        for &s in &vc {
            if (s_[s].x1 - b.x).abs() >= eps { continue; }
            if (s_[s].y1 - (b.y + b.h / 2.0)).abs() < eps { out_of.set(s, v); }
            if (s_[s].y2 - (b.y - b.h / 2.0)).abs() < eps { in_of.set(s, v); }
        }
    }
    if prof { eprintln!("[prof] false_readings: Stubs {:.0} ms ({} Quellen)", t0.elapsed().as_secs_f64() * 1e3, out_of.len()); }
    let mut visits: u64 = 0;
    let mut out: Vec<FalseReading> = Vec::new();
    let mut seen = vec![0.0f64; n];                                      // je Segment: kleinste bereits besuchte Position (Senkrechte) / Marke
    let mut stamp = vec![0i32; n];
    let mut gen = 0i32;
    let mut par = vec![0i32; n];
    let mut reported: JsSet<(usize, usize)> = JsSet::new();
    for (&si, &src) in out_of.iter() {
        gen += 1;
        let mut q: Vec<(usize, f64)> = vec![(si, s_[si].y1)];
        stamp[si] = gen;
        seen[si] = s_[si].y1;
        par[si] = -1;
        while let Some((i, pos)) = q.pop() {
            visits += 1;
            let s = &s_[i];
            if !s.h {
                if let Some(&t) = in_of.get(&i) {
                    if t != src {
                        let key = (v_of[src], v_of[t]);
                        let rk = (src, t);
                        if v_of[src] != v_of[t] && !real.has(&key) && !reported.has(&rk) {
                            reported.add(rk);
                            let mut path: Vec<usize> = Vec::new();
                            let mut j = i as i64;
                            while j >= 0 { path.push(j as usize); j = par[j as usize] as i64; }
                            out.push(FalseReading { src, t, path });
                        }
                        continue;                                        // Knoten beendet den Weg
                    }
                }
            }
            for cc in &pts[i] {
                if !s.h && cc.p < pos - t_ { continue; }                 // senkrecht nur abwärts
                let j = cc.s2;
                let s2 = &s_[j];
                let q0 = if s2.h { 0.0 } else { cc.q };
                if stamp[j] == gen && (s2.h || seen[j] <= q0 + t_) { continue; }
                stamp[j] = gen;
                seen[j] = q0;
                par[j] = i as i32;
                q.push((j, q0));
            }
        }
    }
    if prof { eprintln!("[prof] false_readings: Suche {:.0} ms, {} Besuche, {} Fehllesungen", t0.elapsed().as_secs_f64() * 1e3, visits, out.len()); }
    out
}
