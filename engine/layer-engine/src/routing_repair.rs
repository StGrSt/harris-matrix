//! Port von src/routingRepair.js (v3.1.1) — Reparatur-Nachpass (Option repair, nur route 'm1').
//! JS: `RT.repair = sel => repairRouting(ctx, sel)`; hier `repair_routing(&mut ctx, sel, log)` auf dem
//! `RouteCtx` aus `route_ortho` (bzw. nach `compact_routing`). Segmente werden in place umgelegt,
//! End-Brücken an `S`/Arena angehängt (JS `S.push`, `si:S.length`); Start-Marken = `ctx.marks`.

#![allow(non_snake_case)]

use crate::constants::*;
use crate::jscoll::JsSet;
use crate::jsmath::*;
use crate::routing_ortho::{ArcI, CpI, Log, Marks, RouteCtx, RT_GAPX, RT_TS};
use crate::rules::{false_readings, FalseReading, R15_TOL};
use crate::types::*;
use std::collections::HashSet;

/* ── Reparatur-Nachpass (Option repair, nur route 'm1') ──
   Punktueller Patch statt weiterer Voll-Routing-Läufe: R5-Stellen der
   Bögchen-Geometrie (Bogen-Fuß über einer Verbindungsstelle; überlappende
   Bögen) werden lokal behoben. Je Stelle wird eine beteiligte Senkrechte —
   als ganze Säule samt der an ihr endenden Quer-Läufe — im Fenster um die
   Stelle auf eine freie x-Position umgelegt. Wächter je Kandidat:
   · Kreuzungsmenge bleibt identisch, Knoten-Andockungen sind unantastbar (R9/ports),
   · Markerabstand zu allen Verbindungsstellen gekreuzter Läufe (R5),
   · Abstand RT_TS zu fremden Säulen (Rückfall 2·MR+Fuge), keine Koinzidenzen (M2/R13),
   · Schwenkbereich mitrückender Lauf-Enden frei (R2/M2), Knoten-Boxen auf der neuen Säulen-Lage frei (R2).
   Nach jeder Umlegung werden die Marken (marksNow) neu berechnet; verringert sich die Zahl
   der R5-Stellen nicht oder ändert sich die Kreuzungs-/M2-Bilanz, wird zurückgelegt.
   Auswahl (sel): undefined/true → alle Stellen · 'list' → nur erkennen · Index-Array → nur diese Stellen.
   Seit v3.5.0 danach R15-Stellen (Fehllesungen, nur bei Auswahl „alle") — siehe unten.
   (Die Stellen-Auswahl `RepairScope` des Repair-Einstiegs 3.9.0–3.15.0 ist in 4.0.0 entfallen.) */

#[derive(Clone)]
struct Viol { foot: bool, a: ArcI, b: Option<ArcI>, pp: f64 }
/// Säule: Senkrechten-Stücke gleicher x-Lage mit gleicher Eigentümer-Menge, Ende an Ende
struct Column { col: Vec<usize>, x: f64, y1: f64, y2: f64 }
#[derive(Clone)]
struct Site { foot: bool, x: f64, y: f64, h: usize, h2: Option<usize> }


/* Besitz-Zusammenhang (seit v4.9.0, Wächter aller Reparatur-Züge): die Segmente, die eine Kante im `own`-Set führen,
   müssen zusammenhängen (R9 c). Ein Säulenzug auf einem Stamm (Segmente mit mehreren Eigentümern, geteilte Stücke
   darüber bleiben stehen) zerriss den Besitz von fünf Kanten, ohne dass ein freies Fragment entstand (Testfall:
   R5-Reparatur am Fuß der Stamm-Säule von 4). Geprüft werden die Eigentümer der Säule vor und nach dem Zug. */
fn own_of(ctx: &RouteCtx, c: &Column) -> Vec<usize> {
    let mut v: Vec<usize> = c.col.iter().flat_map(|&s| ctx.segs[s].own.iter().copied().collect::<Vec<_>>()).collect();
    v.sort_unstable(); v.dedup(); v
}
fn own_parts(ctx: &RouteCtx, e: usize) -> usize {
    let segs: Vec<usize> = ctx.S.iter().copied().filter(|&s| ctx.segs[s].dead != Some(true) && ctx.segs[s].own.has(&e)).collect();
    let n = segs.len(); if n < 2 { return n; }
    let on = |s: usize, x: f64, y: f64| -> bool { let g = &ctx.segs[s];
        x >= js_min(g.x1, g.x2) - 0.3 && x <= js_max(g.x1, g.x2) + 0.3 && y >= js_min(g.y1, g.y2) - 0.3 && y <= js_max(g.y1, g.y2) + 0.3 };
    let mut par: Vec<usize> = (0..n).collect();
    fn find(par: &mut Vec<usize>, mut i: usize) -> usize { while par[i] != i { par[i] = par[par[i]]; i = par[i]; } i }
    for i in 0..n { for j in i + 1..n {
        let (a, b) = (&ctx.segs[segs[i]], &ctx.segs[segs[j]]);
        if on(segs[j], a.x1, a.y1) || on(segs[j], a.x2, a.y2) || on(segs[i], b.x1, b.y1) || on(segs[i], b.x2, b.y2) {
            let (ra, rb) = (find(&mut par, i), find(&mut par, j)); if ra != rb { par[ra] = rb; } } } }
    let mut roots: Vec<usize> = (0..n).map(|i| find(&mut par, i)).collect(); roots.sort_unstable(); roots.dedup(); roots.len()
}
fn own_parts_all(ctx: &RouteCtx, owners: &[usize]) -> Vec<usize> { owners.iter().map(|&e| own_parts(ctx, e)).collect() }

pub fn repair_routing(ctx: &mut RouteCtx, sel: &RepairSel, mut lg: Log) -> RT {
    const MRG: f64 = 0.5; let PROT_MIN: f64 = MR + MRG; let WIN: f64 = 5.0 * RT_TS;
    let G = ctx.G.clone();
    let boxes: Vec<Box> = G.r#box.iter().flatten().cloned().collect();

    /* R5-Stellen aus den Marken — gleiche Kriterien wie rules.js (RT.arcs) */
    let viols_of = |ctx: &RouteCtx, mk: &Marks| -> Vec<Viol> {
        let A = &mk.arcs; let dots = &mk.dots; let mut out = Vec::new();
        for i in 0..A.len() { for j in i + 1..A.len() { let (a, b) = (&A[i], &A[j]);
            if (a.y - b.y).abs() < 2.0 * MR && a.xa < b.xb - 0.25 && b.xa < a.xb - 0.25 { out.push(Viol { foot: false, a: a.clone(), b: Some(b.clone()), pp: 0.0 }); } } }
        for a in A { let h = &ctx.segs[a.h]; let mut prot = vec![h.x1, h.x2];
            for dt in dots { if (dt.y - h.y1).abs() < 0.3 && dt.x > h.x1 - 0.3 && dt.x < h.x2 + 0.3 { prot.push(dt.x); } }
            for &pp in &prot { if pp > a.xa + 0.25 && pp < a.xb - 0.25 { out.push(Viol { foot: true, a: a.clone(), b: None, pp }); break; } } }
        out
    };

    let same_own = |ctx: &RouteCtx, a: usize, b: usize| { let (a, b) = (&ctx.segs[a].own, &ctx.segs[b].own);
        if a.len() != b.len() { return false; } for x in a.iter() { if !b.has(x) { return false; } } true };
    let column_of = |ctx: &RouteCtx, v: usize| -> Column {
        let mut col = vec![v]; let (mut y1, mut y2) = (ctx.segs[v].y1, ctx.segs[v].y2); let mut grow = true;
        /* nur Senkrechte auf derselben x-Lage, in S-Folge (seit v3.6.1): alle übrigen scheitern ohnehin am
           x-Test — dieselbe Wachstumsfolge, ein Durchlauf über S statt einer je Wachstumsschritt */
        let vx = ctx.segs[v].x1;
        let near: Vec<usize> = ctx.S.iter().copied().filter(|&s| { let sg = &ctx.segs[s]; !sg.h && (sg.x1 - vx).abs() < 0.25 }).collect();
        while grow { grow = false;
            for &s in &near { let sg = &ctx.segs[s]; if sg.h || col.contains(&s) { continue; }
                if (sg.x1 - ctx.segs[v].x1).abs() >= 0.25 || !same_own(ctx, s, v) { continue; }
                if (sg.y1 - y2).abs() < 0.25 { col.push(s); y2 = sg.y2; grow = true; }
                else if (sg.y2 - y1).abs() < 0.25 { col.push(s); y1 = sg.y1; grow = true; }
            }
        }
        Column { col, x: ctx.segs[v].x1, y1, y2 }
    };
    /* unantastbar: Säule dockt an einer Knoten-Box an oder fällt mit einer Säule DERSELBEN Kante
       bzw. einer unverwandten zusammen. Rein VERWANDTE Koinzidenzen dürfen getrennt werden. */
    let immovable = |ctx: &RouteCtx, c: &Column| -> bool {
        for b in &boxes { if (c.x - b.x).abs() < b.w / 2.0 + 0.5 && ((c.y1 - (b.y + b.h / 2.0)).abs() < 0.5 || (c.y2 - (b.y - b.h / 2.0)).abs() < 0.5) { return true; } }
        for &s in &ctx.S { let sg = &ctx.segs[s]; if sg.h || c.col.contains(&s) { continue; }
            if (sg.x1 - c.x).abs() < 0.25 && sg.y1 < c.y2 - 0.25 && sg.y2 > c.y1 + 0.25
               && (c.col.iter().any(|&p| !RouteCtx::disjoint(&ctx.segs[p].own, &sg.own)) || !c.col.iter().any(|&p| ctx.related(p, s))) { return true; } }
        false
    };
    /* Quer-Läufe, deren Ende auf der Säule liegt — sie rücken mit */
    let attached_h = |ctx: &RouteCtx, c: &Column| -> Vec<(usize, u8)> { let mut out = Vec::new();
        for &h in &ctx.S { let hg = &ctx.segs[h]; if !hg.h { continue; }
            if hg.y1 < c.y1 - 0.25 || hg.y1 > c.y2 + 0.25 { continue; }
            if (hg.x1 - c.x).abs() < 0.25 { out.push((h, 1)); } else if (hg.x2 - c.x).abs() < 0.25 { out.push((h, 2)); } }
        out };

    /* Start-Marken aus RT übernehmen (dort frisch berechnet) */
    let mut marks: Marks = ctx.marks.clone();
    let mut dots_now: Vec<Pt> = marks.dots.clone();
    /* Verbindungsstellen eines Laufs (Enden + Punkte), ohne die auf der bewegten Säule selbst */
    let prots_of = |ctx: &RouteCtx, dots_now: &Vec<Pt>, h: usize, ex_x: f64| -> Vec<f64> { let hg = &ctx.segs[h]; let mut out = Vec::new();
        if (hg.x1 - ex_x).abs() >= 0.25 { out.push(hg.x1); }
        if (hg.x2 - ex_x).abs() >= 0.25 { out.push(hg.x2); }
        for dt in dots_now { if (dt.y - hg.y1).abs() < 0.3 && dt.x > hg.x1 - 0.3 && dt.x < hg.x2 + 0.3 && (dt.x - ex_x).abs() >= 0.25 { out.push(dt.x); } }
        out };
    let rel_col = |ctx: &RouteCtx, c: &Column, s: usize| c.col.iter().any(|&p| !RouteCtx::disjoint(&ctx.segs[p].own, &ctx.segs[s].own) || ctx.related(p, s));

    /* End-Brücken: ein Säulen-Ende, das weder auf einem Quer-Lauf sitzt noch andockt, sondern auf
       einer anderen Senkrechten stößt, wird beim Umlegen mit einem kurzen Quer-Stück angebunden.
       None = ein Ende hängt frei (vorbestehendes R9) — nicht anfassen. */
    let bridges_of = |ctx: &RouteCtx, c: &Column, hs: &Vec<(usize, u8)>| -> Option<Vec<f64>> { let mut out = Vec::new();
        for y_end in [c.y1, c.y2] {
            let on_h = hs.iter().any(|&(h, _)| (ctx.segs[h].y1 - y_end).abs() < 0.25)
                || ctx.S.iter().any(|&s| { let sg = &ctx.segs[s]; sg.h && (sg.y1 - y_end).abs() < 0.25 && c.x > sg.x1 - 0.25 && c.x < sg.x2 + 0.25 });
            if on_h { continue; }
            let meet = ctx.S.iter().any(|&s| { let sg = &ctx.segs[s]; !sg.h && !c.col.contains(&s) && (sg.x1 - c.x).abs() < 0.25 && y_end > sg.y1 - 0.25 && y_end < sg.y2 + 0.25 });
            if !meet { return None; }
            out.push(y_end);
        }
        Some(out) };
    /* sep_all (R15): Markerabstand auch zu VERWANDTEN Säulen, nur Säulen derselben Kante ausgenommen */
    let ok_pos = |ctx: &RouteCtx, ss: &[usize], dots_now: &Vec<Pt>, c: &Column, hs: &Vec<(usize, u8)>, bridges: &Vec<f64>, nx: f64, min_sep: f64, sep_all: bool| -> bool {
        for b in &boxes { if b.y + b.h / 2.0 > c.y1 + 0.25 && b.y - b.h / 2.0 < c.y2 - 0.25 && (nx - b.x).abs() < b.w / 2.0 + 2.0 { return false; } }   // R2 Säule
        for &s in ss {
            if c.col.contains(&s) { continue; }
            let sg = &ctx.segs[s];
            if !sg.h {
                if sg.y1 < c.y2 - 0.25 && sg.y2 > c.y1 + 0.25 {
                    let d = (sg.x1 - nx).abs();
                    if d < 0.5 { return false; }                                       // Koinzidenz
                    if d <= R15_TOL + 0.5 { return false; }                            // Fast-Koinzidenz: läse sich als eine Linie (seit v3.10.0)
                    if d < min_sep && !rel_col(ctx, c, s) { return false; }           // R5-Parallele
                    if d < min_sep && sep_all && !c.col.iter().any(|&p| ctx.share_owner(p, s)) { return false; }   // R15: Abstand auch zu Verwandten
                }
                continue;
            }
            let hy = sg.y1; let att = hs.iter().any(|&(h, _)| h == s);
            if att { continue; }
            if hy > c.y1 + 0.25 && hy < c.y2 - 0.25 {                                  // Säulen-Inneres
                let old_c = c.x > sg.x1 + 0.25 && c.x < sg.x2 - 0.25;
                let new_c = nx > sg.x1 + 0.25 && nx < sg.x2 - 0.25;
                if old_c != new_c { return false; }                                    // Kreuzungsmenge fix
                if new_c { for pp in prots_of(ctx, dots_now, s, f64::INFINITY) { if (pp - nx).abs() < PROT_MIN { return false; } } }   // Bogenfuß-Freiraum
            } else if (hy - c.y1).abs() < 0.25 || (hy - c.y2).abs() < 0.25 {          // Säulen-Ende
                let on_old = c.x > sg.x1 - 0.25 && c.x < sg.x2 + 0.25;
                let on_new = nx > sg.x1 - 0.25 && nx < sg.x2 + 0.25;
                if on_old {                                                            // T-Einmündung rutscht
                    if nx < sg.x1 + PROT_MIN || nx > sg.x2 - PROT_MIN { return false; }
                    for pp in prots_of(ctx, dots_now, s, c.x) { if (pp - nx).abs() < PROT_MIN { return false; } }
                    for &w in ss { let wg = &ctx.segs[w];                            // Abstand zu Kreuzungen auf s
                        if !wg.h && !c.col.contains(&w) && wg.x1 > sg.x1 + 0.25 && wg.x1 < sg.x2 - 0.25
                           && wg.y1 < hy - 0.25 && wg.y2 > hy + 0.25 && (wg.x1 - nx).abs() < PROT_MIN { return false; } }
                } else if on_new && !rel_col(ctx, c, s) { return false; }               // neuer Fremdkontakt (M2)
            }
        }
        for &(h, end) in hs {                                                          // Schwenk der Lauf-Enden
            let hg = &ctx.segs[h];
            let other = if end == 1 { hg.x2 } else { hg.x1 };
            if end == 1 && nx > other - RT_GAPX { return false; }                      // Mindestlänge/Orientierung
            if end == 2 && nx < other + RT_GAPX { return false; }
            let lo = js_min(c.x, nx); let hi = js_max(c.x, nx);
            for &s in ss {
                if c.col.contains(&s) || s == h { continue; }
                let sg = &ctx.segs[s];
                if !sg.h {                                                             // Senkrechte im Schwenk
                    if sg.x1 > lo + 0.25 && sg.x1 < hi - 0.25 && sg.y1 < hg.y1 + 0.25 && sg.y2 > hg.y1 - 0.25 { return false; }
                    if sg.y1 < hg.y1 - 0.25 && sg.y2 > hg.y1 + 0.25                       // Kreuzung nahe dem neuen Lauf-Ende
                       && sg.x1 > js_min(other, nx) + 0.25 && sg.x1 < js_max(other, nx) - 0.25
                       && (sg.x1 - nx).abs() < PROT_MIN { return false; }
                } else if (sg.y1 - hg.y1).abs() < 0.25 {                                 // kollinear (M2)
                    if sg.x1 < hi + MRG && sg.x2 > lo - MRG && RouteCtx::disjoint(&sg.own, &hg.own) && !ctx.related(s, h) { return false; }
                }
            }
            for b in &boxes { if hg.y1 > b.y - b.h / 2.0 - 0.25 && hg.y1 < b.y + b.h / 2.0 + 0.25 && lo < b.x + b.w / 2.0 + 2.0 && hi > b.x - b.w / 2.0 - 2.0 { return false; } }   // R2 im Schwenk
        }
        for &y_end in bridges {                                                        // End-Brücken frei?
            let lo = js_min(c.x, nx); let hi = js_max(c.x, nx);
            for &s in ss {
                if c.col.contains(&s) { continue; }
                let sg = &ctx.segs[s];
                if !sg.h {
                    if (sg.x1 - c.x).abs() < 0.25 { continue; }                          // Stoß-Partner am alten Punkt
                    if sg.x1 > lo + 0.25 && sg.x1 < hi - 0.25 && sg.y1 < y_end + 0.25 && sg.y2 > y_end - 0.25 { return false; }
                } else if (sg.y1 - y_end).abs() < 0.25 {                                 // kollinear (M2)
                    if sg.x1 < hi + MRG && sg.x2 > lo - MRG && c.col.iter().all(|&p| RouteCtx::disjoint(&sg.own, &ctx.segs[p].own) && !ctx.related(s, p)) { return false; }
                }
            }
            for b in &boxes { if y_end > b.y - b.h / 2.0 - 0.25 && y_end < b.y + b.h / 2.0 + 0.25 && lo < b.x + b.w / 2.0 + 2.0 && hi > b.x - b.w / 2.0 - 2.0 { return false; } }   // R2 der Brücke
        }
        true
    };
    /* Fenster der Prüfung (seit v3.6.1, Ergebnis identisch): jede Bedingung in ok_pos betrifft nur
       Segmente, die das Rechteck x ∈ c.x ± (WIN + RT_TS + 3), y ∈ [c.y1 − 1, c.y2 + 1] berühren
       (Senkrechte im Markerabstand um nx, Quer-Läufe über c.x/nx auf Säulenhöhe, Schwenk- und
       Brücken-Bereich zwischen c.x und nx). ok_pos ist ein reines UND über alle Segmente — mit der
       Teilmenge im Fenster dasselbe Ergebnis, statt je Ziel-Lage alle Segmente zu durchlaufen. */
    let try_fix = |ctx: &RouteCtx, dots_now: &Vec<Pt>, c: &Column, hs: &Vec<(usize, u8)>, bridges: &Vec<f64>, sep_all: bool| -> Option<f64> {
        let rx = WIN + RT_TS + 3.0; let (wx1, wx2, wy1, wy2) = (c.x - rx, c.x + rx, c.y1 - 1.0, c.y2 + 1.0);
        let ss: Vec<usize> = ctx.S.iter().copied().filter(|&s| { let g = &ctx.segs[s];
            js_min(g.x1, g.x2) <= wx2 && js_max(g.x1, g.x2) >= wx1 && js_min(g.y1, g.y2) <= wy2 && js_max(g.y1, g.y2) >= wy1 }).collect();
        for min_sep in [RT_TS, 2.0 * MR + MRG] { let mut k = 3.0f64; while k <= WIN { for dir in [1.0f64, -1.0] {
            let nx = c.x + dir * k;
            if ok_pos(ctx, &ss, dots_now, c, hs, bridges, nx, min_sep, sep_all) { return Some(nx); }
        } k += 1.0; } }
        None };
    /* Fragment-Wächter (R9): im betroffenen Bereich darf nach der Umlegung kein Segment-Ende frei in der Luft hängen */
    let mut dock_at: HashSet<(i64, i64)> = HashSet::new();
    for b in &boxes { dock_at.insert((js_round(b.x) as i64, js_round(b.y - NH / 2.0) as i64)); dock_at.insert((js_round(b.x) as i64, js_round(b.y + NH / 2.0) as i64)); }
    let on_seg = |s: &Seg, x: f64, y: f64| if s.h { (y - s.y1).abs() < 0.3 && x > s.x1 - 0.3 && x < s.x2 + 0.3 } else { (x - s.x1).abs() < 0.3 && y > s.y1 - 0.3 && y < s.y2 + 0.3 };
    /* Träger-Suche über Intervall-Indizes (seit v3.6.1): gezählt wird nur, OB ein anderes Segment den
       Punkt trägt — Reihenfolge unerheblich, dieselbe Zahl. Indizes nur über Segmente nahe der Box. */
    let frag_free = |ctx: &RouteCtx, bb: &Rect4| -> usize { let mut n = 0;
        let near: Vec<usize> = ctx.S.iter().copied().filter(|&t| { let g = &ctx.segs[t];
            js_min(g.x1, g.x2) <= bb.x2 + 1.0 && js_max(g.x1, g.x2) >= bb.x1 - 1.0 && js_min(g.y1, g.y2) <= bb.y2 + 1.0 && js_max(g.y1, g.y2) >= bb.y1 - 1.0 }).collect();
        let hix = crate::spatial::IvIndex::new(near.iter().filter(|&&t| ctx.segs[t].h).map(|&t| { let g = &ctx.segs[t]; (g.y1, g.x1, g.x2, t) }));
        let vix = crate::spatial::IvIndex::new(near.iter().filter(|&&t| !ctx.segs[t].h).map(|&t| { let g = &ctx.segs[t]; (g.x1, g.y1, g.y2, t) }));
        let mut cand: Vec<usize> = Vec::new();
        for &s in &near { let sg = &ctx.segs[s];
            for (x, y) in [(sg.x1, sg.y1), (sg.x2, sg.y2)] {
                if x < bb.x1 - 0.5 || x > bb.x2 + 0.5 || y < bb.y1 - 0.5 || y > bb.y2 + 0.5 { continue; }
                if dock_at.contains(&(js_round(x) as i64, js_round(y) as i64)) { continue; }
                cand.clear(); hix.query(y, 0.5, x, x, 0.5, &mut cand); vix.query(x, 0.5, y, y, 0.5, &mut cand);
                let ok = cand.iter().any(|&t| t != s && on_seg(&ctx.segs[t], x, y));
                if !ok { n += 1; }
            }
        }
        n };
    let bbox_of = |ctx: &RouteCtx, c: &Column, hs: &Vec<(usize, u8)>, nx: f64| -> Rect4 {
        let (mut x1, mut x2, mut y1, mut y2) = (js_min(c.x, nx), js_max(c.x, nx), c.y1, c.y2);
        for &(h, _) in hs { let hg = &ctx.segs[h]; x1 = js_min(x1, hg.x1); x2 = js_max(x2, hg.x2); y1 = js_min(y1, hg.y1); y2 = js_max(y2, hg.y1); }
        Rect4 { x1: x1 - 1.0, x2: x2 + 1.0, y1: y1 - 1.0, y2: y2 + 1.0 } };
    struct Undo { coords: Vec<(usize, f64, f64)>, added: usize }
    let apply = |ctx: &mut RouteCtx, c: &Column, hs: &Vec<(usize, u8)>, bridges: &Vec<f64>, nx: f64| -> Undo {
        let mut undo = Undo { coords: vec![], added: 0 };
        for &s in &c.col { undo.coords.push((s, ctx.segs[s].x1, ctx.segs[s].x2)); ctx.segs[s].x1 = nx; ctx.segs[s].x2 = nx; }
        for &(h, end) in hs { undo.coords.push((h, ctx.segs[h].x1, ctx.segs[h].x2)); if end == 1 { ctx.segs[h].x1 = nx; } else { ctx.segs[h].x2 = nx; } }
        let mut own: JsSet<usize> = JsSet::new(); for &p in &c.col { for &id in ctx.segs[p].own.iter() { own.add(id); } }
        for &y_end in bridges {
            let si = ctx.S.len();
            let s = ctx.segs.push(Seg { x1: js_min(c.x, nx), y1: y_end, x2: js_max(c.x, nx), y2: y_end, h: true, own: own.clone(), dead: Some(false), si: Some(si),
                _tc: None, _nb: None, _sc: None, stem: None, stemJog: None, net: None, v: None, kind: None, ce: None, dup: None, k: None, xa: None, xb: None });
            ctx.S.push(s);
            undo.added += 1;
        }
        undo };
    let revert = |ctx: &mut RouteCtx, u: &Undo| { for &(s, a, b) in &u.coords { ctx.segs[s].x1 = a; ctx.segs[s].x2 = b; }
        if u.added > 0 { let n = ctx.S.len() - u.added; ctx.S.truncate(n); } };

    let n_cross0 = marks.cross.len(); let mut n_m20 = marks.m2.len();       // Bezugswerte; der R13-Teil zieht n_m20 nach
    /* Kreuzungs-Wächter des R13-/R15-Teils (seit v3.8.0): Menge statt Zahl. Die Säule c rückt von c.x nach nx;
       zulässig sind nur (a) Kreuzungen, die mit ihr von c.x nach nx wandern, (b) Kreuzungen auf nx, die es auf
       c.x schon gab — eine deckungsgleiche VERWANDTE Säule teilte sich dort den Kreuzungspunkt (marks_now zählt
       solche einmal), nach dem Auseinanderrücken sind es zwei Punkte derselben Läufe —, (c) Kreuzungen auf c.x
       in Höhe eines mitgerückten Laufs (die in der Einmündung verdeckte Kreuzung wird sichtbar und markiert).
       Alles andere ist eine neue oder verlorene Kreuzung ⇒ ablehnen. Der reine Zahl-Vergleich (R5-Teil) lehnte
       Fall (b) immer ab — darum griff der R15-Teil an Stellen deckungsgleicher Ziel-Säulen nie. */
    let ckey = |x: f64, y: f64| (js_round(x * 100.0) as i64, js_round(y * 100.0) as i64);
    let cross_ok = |ctx: &RouteCtx, old: &[CpI], new: &[CpI], c: &Column, nx: f64, hs: &Vec<(usize, u8)>| -> bool {
        let ok: HashSet<(i64, i64)> = old.iter().map(|cp| ckey(cp.x, cp.y)).collect();
        let nk: HashSet<(i64, i64)> = new.iter().map(|cp| ckey(cp.x, cp.y)).collect();
        for cp in old { if nk.contains(&ckey(cp.x, cp.y)) { continue; }
            if (cp.x - c.x).abs() < 0.25 && nk.contains(&ckey(nx, cp.y)) { continue; }           // (a) gewandert
            return false; }
        for cp in new { if ok.contains(&ckey(cp.x, cp.y)) { continue; }
            if (cp.x - nx).abs() < 0.25 && ok.contains(&ckey(c.x, cp.y)) { continue; }          // (a) gewandert / (b) aufgespalten
            if (cp.x - c.x).abs() < 0.25 && hs.iter().any(|&(h, _)| (ctx.segs[h].y1 - cp.y).abs() < 0.25) { continue; }   // (c) aufgedeckt
            return false; }
        true };
    let mut viols = viols_of(ctx, &marks);
    let v0 = viols.len();
    /* Stellen-Liste in stabiler Erst-Erkennungs-Reihenfolge; Wiedererkennung nach Umlegungen über die
       Wirts-Lauf-Identität (Segmente werden nie neu erzeugt, nur verschoben). Indizes in sel beziehen sich auf rep.sites. */
    let site_of = |v: &Viol| -> Site { if v.foot { Site { foot: true, x: v.pp, y: v.a.y, h: v.a.h, h2: None } }
        else { let b = v.b.as_ref().unwrap(); Site { foot: false, x: (js_max(v.a.xa, b.xa) + js_min(v.a.xb, b.xb)) / 2.0, y: v.a.y, h: v.a.h, h2: Some(b.h) } } };
    let sites: Vec<Site> = viols.iter().map(site_of).collect();
    let matches = |v: &Viol, s: &Site| v.foot == s.foot && if v.foot { v.a.h == s.h && (v.pp - s.x).abs() < 0.5 }
        else { let b = v.b.as_ref().unwrap(); (v.a.h == s.h && Some(b.h) == s.h2) || (Some(v.a.h) == s.h2 && b.h == s.h) };
    /* Auswahl: Indizes in rep.sites (Parameter repair) */
    let selected: Option<Vec<Site>> = match sel {
        RepairSel::Indices(idx) => Some(idx.iter().filter_map(|&i| sites.get(i).cloned()).collect()),
        _ => None };
    let in_scope = |v: &Viol| selected.as_ref().map_or(true, |sel| sel.iter().any(|s| matches(v, s)));
    let sites_out = |viols: &Vec<Viol>| -> Vec<RepSite> { sites.iter().map(|s| RepSite { kind: if s.foot { "foot".into() } else { "overlap".into() }, x: s.x, y: s.y, fixed: !viols.iter().any(|v| matches(v, s)) }).collect() };
    let mut out = ctx.rt.clone();
    if matches!(sel, RepairSel::Mode(s) if s == "list") {
        if let Some(f) = lg.as_mut() { f(&format!("  Reparatur: {} R5-Stellen (nur Liste)", v0)); }
        out.rep = Some(Rep { found: v0, moved: 0, left: v0, sites: sites_out(&viols), m2Found: marks.m2.len(), m2Left: marks.m2.len(), ..Default::default() });
        ctx.rt = out.clone();
        return out;
    }
    let mut moved = 0usize;
    let mut guard = 0usize;
    while viols.iter().any(|v| in_scope(v)) && guard < 3 * v0 + 10 {
        let mut fixed = false;
        for vi in 0..viols.len() {
            let vio = viols[vi].clone();
            if !in_scope(&vio) { continue; }
            /* Kandidaten: die kreuzenden Senkrechten der beteiligten Bögen — und beim Bogenfuß-Fall
               zusätzlich die Säule der Verbindungsstelle selbst (T-Stück/Ecke bei pp) */
            let mut cands: Vec<usize> = if !vio.foot { vio.a.cps.iter().chain(vio.b.as_ref().unwrap().cps.iter()).map(|cp| cp.v).collect() } else { vio.a.cps.iter().map(|cp| cp.v).collect() };
            if vio.foot { let h = &ctx.segs[vio.a.h]; let (hy1, pp) = (h.y1, vio.pp);
                for &s in &ctx.S { let sg = &ctx.segs[s]; if !sg.h && (sg.x1 - pp).abs() < 0.3 && sg.y1 < hy1 + 0.3 && sg.y2 > hy1 - 0.3 { cands.push(s); } } }
            for cv in cands {
                let c = column_of(ctx, cv);
                if immovable(ctx, &c) { continue; }
                let hs = attached_h(ctx, &c);
                let bridges = match bridges_of(ctx, &c, &hs) { Some(b) => b, None => continue };
                let nx = match try_fix(ctx, &dots_now, &c, &hs, &bridges, false) { Some(nx) => nx, None => continue };
                let bb = bbox_of(ctx, &c, &hs, nx);
                let frag0 = frag_free(ctx, &bb);
                let owners = own_of(ctx, &c); let parts0 = own_parts_all(ctx, &owners);
                let undo = apply(ctx, &c, &hs, &bridges, nx);
                if frag_free(ctx, &bb) > frag0 { revert(ctx, &undo); continue; }
                if own_parts_all(ctx, &owners).iter().zip(parts0.iter()).any(|(a, b)| a > b) { revert(ctx, &undo); continue; }   // Besitz zerrissen (R9 c)
                let mk2 = ctx.marks_now();
                let v2 = viols_of(ctx, &mk2);
                if v2.len() < viols.len() && mk2.cross.len() == n_cross0 && mk2.m2.len() <= n_m20 {
                    dots_now = mk2.dots.clone(); marks = mk2; viols = v2; moved += 1; fixed = true; break;
                }
                revert(ctx, &undo);
            }
            if fixed { break; }
        }
        if !fixed { break; }
        guard += 1;
    }
    let mut left = viols.iter().filter(|v| in_scope(v)).count();
    if let Some(f) = lg.as_mut() { f(&format!("  Reparatur: {} R5-Stellen, {} Umlegungen, {} verbleibend", v0, moved, left)); }

    /* ── R13-Stellen (seit v3.8.0, nur bei Auswahl „alle") ──
       M2-Kontakte fremder, nicht verwandter Segmente (marks.m2). Befund H3000_1/H4000_2/H5000_2 (v3.6.1,
       alle fünf Stellen gleich gebaut): der Verteil-Lauf einer Quelle X mit zwei Zielen (X→T, X→T') endet an
       der Säule einer fremden Kante nach T — X→T mündet dort ein (M1), der Lauf trägt aber auch X→T'. Von
       der T-Säule aus liest sich der Lauf als Anschluss bis zum Abgang von X→T' (R15 der Säulen-Quellen zu
       T'). Mittel: die Säule, auf der der Lauf endet bzw. die vom Lauf-Ende abgeht (hier die von X→T),
       umlegen; das Lauf-Ende rückt mit, unten bindet eine End-Brücke an die T-Säule an. Kandidaten je Stelle:
       die senkrechten Segmente der Stelle und die Säulen an den Enden der waagerechten. Wächter wie bei
       R5/R15 (Markerabstand auch zu Verwandten, Rückfall ohne), dazu: M2 sinkt, Fehllesungen steigen nicht,
       R5-Stellen steigen nicht. Kreuzungen: die Menge bleibt — bis auf Kreuzungen, die auf der ALTEN
       Säulen-Lage in Höhe eines mitgerückten Laufs neu entstehen (die bisher in der Einmündung verdeckte
       Kreuzung wird sichtbar und markiert). */
    let (mut m2_found, mut m2_moved, mut m2_left_v) = (0usize, 0usize, marks.m2.len());
    let (mut f15_found, mut f15_moved, mut f15_left) = (0usize, 0usize, 0usize);
    if !matches!(sel, RepairSel::Indices(_)) {
        let r15_of = |ctx: &RouteCtx| -> Vec<FalseReading> { let segs: Vec<&Seg> = ctx.S.iter().map(|&s| &ctx.segs[s]).collect(); false_readings(&segs, &ctx.G.r#box, &ctx.v_of, &ctx.real_v) };
        let cols_at = |ctx: &RouteCtx, x: f64, y: f64, out: &mut Vec<usize>| {
            for &v in &ctx.S { let vg = &ctx.segs[v]; if vg.h || out.contains(&v) { continue; }
                if (vg.x1 - x).abs() < 0.25 && y > vg.y1 - 0.25 && y < vg.y2 + 0.25 { out.push(v); } } };
        let cands_m2 = |ctx: &RouteCtx, a: usize, b: usize| -> Vec<usize> { let mut out: Vec<usize> = Vec::new();
            for &s in &[a, b] { let sg = &ctx.segs[s];
                if !sg.h { if !out.contains(&s) { out.push(s); } }
                else { cols_at(ctx, sg.x1, sg.y1, &mut out); cols_at(ctx, sg.x2, sg.y1, &mut out); } }
            out };
        let mut frs = r15_of(ctx);
        m2_found = marks.m2.len();
        /* Zähler der Ablehnungen je Wächter (Log) */
        let (mut d_cand, mut d_immov, mut d_free, mut d_nofix, mut d_frag, mut d_r15, mut d_m2, mut d_r5, mut d_cross) = (0usize, 0usize, 0usize, 0usize, 0usize, 0usize, 0usize, 0usize, 0usize);
        let mut guard13 = 0usize;
        while !marks.m2.is_empty() && guard13 < 3 * m2_found + 10 {
            let mut fixed = false;
            let sites: Vec<(usize, usize)> = marks.m2.clone();
            for &(a, b) in &sites {
                for cv in cands_m2(ctx, a, b) {
                    d_cand += 1;
                    let c = column_of(ctx, cv);
                    if immovable(ctx, &c) { d_immov += 1; continue; }
                    let hs = attached_h(ctx, &c);
                    let bridges = match bridges_of(ctx, &c, &hs) { Some(b) => b, None => { d_free += 1; continue } };
                    let nx = match try_fix(ctx, &dots_now, &c, &hs, &bridges, true).or_else(|| try_fix(ctx, &dots_now, &c, &hs, &bridges, false)) { Some(nx) => nx, None => { d_nofix += 1; continue } };
                    let bb = bbox_of(ctx, &c, &hs, nx);
                    let frag0 = frag_free(ctx, &bb);
                    let owners = own_of(ctx, &c); let parts0 = own_parts_all(ctx, &owners);
                    let undo = apply(ctx, &c, &hs, &bridges, nx);
                    if frag_free(ctx, &bb) > frag0 { revert(ctx, &undo); d_frag += 1; continue; }
                    if own_parts_all(ctx, &owners).iter().zip(parts0.iter()).any(|(a, b)| a > b) { revert(ctx, &undo); continue; }   // Besitz zerrissen (R9 c)
                    let f2 = r15_of(ctx);
                    if f2.len() <= frs.len() {
                        let mk2 = ctx.marks_now();
                        let v2 = viols_of(ctx, &mk2);
                        let (g_m2, g_r5, g_cross) = (mk2.m2.len() < marks.m2.len(), v2.len() <= viols.len(), cross_ok(ctx, &marks.cross, &mk2.cross, &c, nx, &hs));
                        if g_m2 && g_r5 && g_cross {
                            n_m20 = mk2.m2.len();
                            dots_now = mk2.dots.clone(); marks = mk2; viols = v2; frs = f2; m2_moved += 1; fixed = true; break;
                        }
                        if !g_m2 { d_m2 += 1; } else if !g_r5 { d_r5 += 1; } else { d_cross += 1; }
                    } else { d_r15 += 1; }
                    revert(ctx, &undo);
                }
                if fixed { break; }
            }
            if !fixed { break; }
            guard13 += 1;
        }
        m2_left_v = marks.m2.len();
        if let Some(f) = lg.as_mut() { f(&format!("  Reparatur: {} R13-Stellen, {} Umlegungen, {} verbleibend (Kandidaten {}: unverschiebbar {}, freies Ende {}, keine Lage {}, Fragmente {}, Fehllesungen {}, M2 nicht gesunken {}, R5 {}, Kreuzungen {})",
            m2_found, m2_moved, m2_left_v, d_cand, d_immov, d_free, d_nofix, d_frag, d_r15, d_m2, d_r5, d_cross)); }
    }

    /* ── R15-Stellen (seit v3.5.0, nur bei Auswahl „alle") ──
       Fehllesungen nach demselben Lesemodell wie die Regelprüfung (rules::false_readings). Kandidaten je
       Stelle: die Säulen des Lesewegs und die Säulen, an denen ein Quer-Lauf des Lesewegs endet — dort sitzt
       meist die Berührung, die sich als Anschluss liest (z. B. ein Lauf, der neben der Säule einer fremden
       Quelle mit demselben Ziel abknickt). Umgelegt wird mit vollem Markerabstand auch zu VERWANDTEN Säulen,
       denn die Fehllesung entsteht gerade aus zu enger verwandter Nachbarschaft. Wächter wie bei R5, dazu:
       die Zahl der Fehllesungen sinkt, die der R5-Stellen steigt nicht. */
    if !matches!(sel, RepairSel::Indices(_)) {
        let r15_of = |ctx: &RouteCtx| -> Vec<FalseReading> { let segs: Vec<&Seg> = ctx.S.iter().map(|&s| &ctx.segs[s]).collect(); false_readings(&segs, &ctx.G.r#box, &ctx.v_of, &ctx.real_v) };
        let cands_of = |ctx: &RouteCtx, fr: &FalseReading| -> Vec<usize> { let mut out: Vec<usize> = Vec::new();
            for &j in &fr.path { let s = ctx.S[j]; let sg = &ctx.segs[s];
                if !sg.h { if !out.contains(&s) { out.push(s); } continue; }
                for &v in &ctx.S { let vg = &ctx.segs[v]; if vg.h || out.contains(&v) { continue; }
                    if sg.y1 < vg.y1 - 0.25 || sg.y1 > vg.y2 + 0.25 { continue; }
                    if (vg.x1 - sg.x1).abs() < 0.25 || (vg.x1 - sg.x2).abs() < 0.25 { out.push(v); } } }
            out };
        let prof = std::env::var_os("SW_PROF").is_some(); let (mut n_try, mut t_mk, mut t_fr) = (0usize, 0f64, 0f64);
        let (mut d15_cand, mut d15_immov, mut d15_free, mut d15_nofix, mut d15_frag, mut d15_nor15, mut d15_r5, mut d15_cross, mut d15_m2) = (0usize, 0usize, 0usize, 0usize, 0usize, 0usize, 0usize, 0usize, 0usize);
        let mut frs = r15_of(ctx);
        let f0 = frs.len(); let mut moved15 = 0usize;
        let mut guard15 = 0usize;
        while !frs.is_empty() && guard15 < 3 * f0 + 10 {
            let mut fixed = false;
            for fi in 0..frs.len() {
                let detail = f0 <= 3;                                            // wenige Stellen: je Kandidat eine Log-Zeile
                let mut note = |ctx: &RouteCtx, c: &Column, why: &str| { if detail { if let Some(f) = lg.as_mut() {
                    let own: Vec<String> = c.col.iter().flat_map(|&s| ctx.segs[s].own.iter().map(|&id| { let [a, b] = ctx.rt.edgeEnds[id]; format!("{}→{}", ctx.G.r#box.get(a).map(|_| a).unwrap_or(a), b) })).collect();
                    f(&format!("    R15 {}→{}: Säule x={} y={}–{} ({}) — {}", frs[fi].src, frs[fi].t, c.x, c.y1, c.y2, own.join(","), why)); } } };
                for cv in cands_of(ctx, &frs[fi]) {
                    let c = column_of(ctx, cv);
                    d15_cand += 1;
                    if immovable(ctx, &c) { d15_immov += 1; note(ctx, &c, "unverschiebbar (Andockung oder fremde Koinzidenz)"); continue; }
                    let hs = attached_h(ctx, &c);
                    let bridges = match bridges_of(ctx, &c, &hs) { Some(b) => b, None => { d15_free += 1; note(ctx, &c, "freies Ende (vorbestehend)"); continue } };
                    /* voller Markerabstand auch zu Verwandten; Rückfall (seit v3.10.0, wie R13-Teil): nur zu Fremden —
                       die Nähe zu Verwandten begrenzt dann ok_pos auf > R15_TOL, die Fehllesungs-Zählung wacht */
                    let nx = match try_fix(ctx, &dots_now, &c, &hs, &bridges, true).or_else(|| try_fix(ctx, &dots_now, &c, &hs, &bridges, false)) { Some(nx) => nx, None => { d15_nofix += 1; note(ctx, &c, "keine zulässige Lage im Fenster"); continue } };
                    let bb = bbox_of(ctx, &c, &hs, nx);
                    let frag0 = frag_free(ctx, &bb);
                    let owners = own_of(ctx, &c); let parts0 = own_parts_all(ctx, &owners);
                    let undo = apply(ctx, &c, &hs, &bridges, nx);
                    if frag_free(ctx, &bb) > frag0 { revert(ctx, &undo); d15_frag += 1; note(ctx, &c, "neues freies Fragment"); continue; }
                    if own_parts_all(ctx, &owners).iter().zip(parts0.iter()).any(|(a, b)| a > b) { revert(ctx, &undo); continue; }   // Besitz zerrissen (R9 c)
                    /* Annahme verlangt BEIDES: Marken-Wächter (marks_now, teuer) und weniger Fehllesungen
                       (false_readings, billig). Beide Prüfungen sind seiteneffektfrei — seit v3.6.1 zuerst die
                       billige; marks_now nur, wenn sie besteht. Gleiche Entscheidung wie zuvor. */
                    n_try += 1; let tt = std::time::Instant::now();
                    let f2 = r15_of(ctx);
                    t_fr += tt.elapsed().as_secs_f64();
                    if f2.len() < frs.len() {
                        let tt = std::time::Instant::now();
                        let mk2 = ctx.marks_now();
                        let v2 = viols_of(ctx, &mk2);
                        t_mk += tt.elapsed().as_secs_f64();
                        /* Kreuzungen als Menge (seit v3.8.0, cross_ok) — vorher reine Zahl, die an deckungsgleichen
                           verwandten Säulen jede Umlegung ablehnte */
                        let (g_r5, g_cross, g_m2) = (v2.len() <= viols.len(), cross_ok(ctx, &marks.cross, &mk2.cross, &c, nx, &hs), mk2.m2.len() <= n_m20);
                        if g_r5 && g_cross && g_m2 {
                            note(ctx, &c, &format!("umgelegt nach x={}", nx));
                            dots_now = mk2.dots.clone(); marks = mk2; viols = v2; frs = f2; moved15 += 1; fixed = true; break;
                        }
                        if !g_r5 { d15_r5 += 1; note(ctx, &c, "R5-Stellen stiegen"); } else if !g_cross { d15_cross += 1; note(ctx, &c, "Kreuzungsmenge verändert"); } else { d15_m2 += 1; note(ctx, &c, "neue M2-Berührung"); }
                    } else { d15_nor15 += 1; note(ctx, &c, &format!("Fehllesungen sinken nicht ({} → {})", frs.len(), f2.len())); }
                    revert(ctx, &undo);
                }
                if fixed { break; }
            }
            if !fixed { break; }
            guard15 += 1;
        }
        if prof { eprintln!("[prof] R15-Reparatur: {} Versuche, marks_now+viols {:.1} s, false_readings {:.1} s", n_try, t_mk, t_fr); }
        f15_found = f0; f15_moved = moved15; f15_left = frs.len();
        if let Some(f) = lg.as_mut() { f(&format!("  Reparatur: {} R15-Stellen, {} Umlegungen, {} verbleibend (Kandidaten {}: unverschiebbar {}, freies Ende {}, keine Lage {}, Fragmente {}, Fehllesungen nicht gesunken {}, R5 {}, Kreuzungen {}, M2 {})",
            f0, moved15, f15_left, d15_cand, d15_immov, d15_free, d15_nofix, d15_frag, d15_nor15, d15_r5, d15_cross, d15_m2)); }
    }
    left = viols.iter().filter(|v| in_scope(v)).count();                  // R13-/R15-Umlegungen können R5-Stellen mitbeheben
    out.segs = ctx.rt_segs(); out.dots = marks.dots.clone(); out.crossPts = ctx.rt_cross(&marks); out.m2 = ctx.rt_m2(&marks); out.arcs = ctx.rt_arcs(&marks);
    out.rep = Some(Rep { found: v0, moved, left, sites: sites_out(&viols), m2Found: m2_found, m2Moved: m2_moved, m2Left: m2_left_v,
                         r15Found: f15_found, r15Moved: f15_moved, r15Left: f15_left, ..Default::default() });
    ctx.rt = out.clone(); ctx.marks = marks;                  // Closure nicht weiterreichen — ihre Start-Marken wären veraltet
    out
}
