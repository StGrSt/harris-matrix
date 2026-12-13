//! Port von src/routingCompact.js (v3.1.1) — Kompaktierung des fertigen Routings (Option compact, nur route 'm1').
//! JS: `RT.compact = () => compactRouting(ctx, o)`; hier `compact_routing(&mut ctx, o, log)` auf dem `RouteCtx`
//! aus `route_ortho`. Mutiert die Segmente in place (x-Lagen der Säulen), setzt `ctx.G` (= G2), `ctx.rt`
//! (= Rückgabe) und `ctx.marks` fort — ein anschließendes `repair_routing(&mut ctx, …)` arbeitet wie die
//! JS-Closure `out.repair` auf der kompaktierten Geometrie.

#![allow(non_snake_case)]

use crate::constants::*;
use crate::jscoll::JsMap;
use crate::jsmath::*;
use crate::routing_ortho::{Log, RouteCtx};
use crate::rules::R15_TOL;
use crate::types::*;
use std::collections::{HashSet, VecDeque};

/* ── Kompaktierung des fertigen Routings (Option compact, nur route 'm1') ──
   Konstruktive Alternative zur xDef-Rückkopplung: statt Engstellen zu
   melden, Stufe-8-Spalten pauschal zu verschieben und neu zu routen, werden
   die x-Lagen aller senkrechten Elemente direkt aus Abstandsbedingungen
   berechnet (Brandes–Köpf-artige Kompaktierung auf dem Routing-Graphen).
   · Elemente: Säulen (Ketten senkrechter Segmente gleicher x-Lage, Ende an
     Ende), Knoten-Boxen, Rahmenwände. Knoten + andockende Säulen (Stubs,
     Ankunfts-Slots) bilden einen Block mit festen Offsets.
   · Bedingungen (nur nach rechts, Reihenfolge fix): jedes Paar mit
     y-Überlapp, das sich sieht, behält mindestens seinen heutigen Abstand;
     fremde Säulen-Paare zusätzlich ≥ 2·MR+1 (Markerabstand, R5). Verwandte
     Paare (gleicher Eigentümer / gleiches Ziel) dürfen eng bleiben.
     Quer-Läufe halten ihre Länge, Rahmen ihre Breite.
   · Lösung: längster Pfad (Relaxation) über den Bedingungen; nichts rückt
     nach links. Danach Marken neu (marksNow), kein neues Routing. */

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind { Col, Node, Wall }
#[allow(dead_code)]
struct El { kind: Kind, x: f64, xl: f64, xr: f64, y1: f64, y2: f64, segs: Vec<usize>, n: usize, root: usize, off: f64 }
struct Con { a: usize, b: usize, need: f64, extra: bool }

#[inline]
fn fcmp(a: f64, b: f64) -> std::cmp::Ordering { a.partial_cmp(&b).unwrap_or(std::cmp::Ordering::Equal) }   // PORT-RISK: NaN nie in Koordinaten

pub fn compact_routing(ctx: &mut RouteCtx, o: &Params, lg: Log) -> RT { compact_core(ctx, o, lg, None) }

/* ── Lücken-Schluss (Option gapClose, seit v4.13.0, nur route 'm1' mit compact) ──
   Die x-Zuweisung (Etappe 4) gibt jedem Dummy einen eigenen Platz; das Routing legt Kanten danach auf gemeinsame
   Stämme (srcStem, tgtStem, stemEnd, fanMerge) — die verlassenen Plätze bleiben als knoten- und säulenlose Streifen
   stehen (Testdatensatz: 31–35 Plätze je Zeile des Fächers von 6666, 1348 px leer). Zweiter Durchlauf
   der Kompaktierung auf der FERTIGEN Zeichnung (nach dem Reparatur-Nachpass), diesmal schrumpfend:
   · dieselben Elemente, Blöcke und Sichtbarkeits-Paare; jedes Paar behält seinen heutigen Abstand, höchstens aber
     das Normalmaß der x-Zuweisung (GX zwischen Inhalten, PADG an Wänden, DW je Säule) — nur was darüber liegt, schrumpft;
     fremde Säulen nie unter den Markerabstand; die Reihenfolge bleibt, damit jede Kreuzung und jeder Anschluss.
   · kein Quer-Lauf wird länger (Gegenbedingung je Lauf) — nichts wandert von seinen Anschlüssen weg.
   · Lösung: kleinste Lage je Block (längster Pfad ab dem linken Rand); die Ausgangslage erfüllt alle Bedingungen,
     Positivzyklen gibt es nicht.
   Wächter: Kreuzungspunkte, Anschlüsse, M2-Berührungen, Bögen, Knicke, R5-Stellen und Fehllesungen (R15) der
   geschlossenen Zeichnung müssen der Ausgangslage gleichen (R5/R15: nicht mehr) — sonst bleibt die Ausgangslage. */
pub fn close_gaps(ctx: &mut RouteCtx, o: &Params, lns: &Lns, mut lg: Log) -> (RT, Option<GapClose>) {
    let r5_of = |ctx: &RouteCtx, mk: &crate::routing_ortho::Marks| -> usize {
        let A = &mk.arcs; let mut n = 0usize;
        for i in 0..A.len() { for j in i + 1..A.len() { let (a, b) = (&A[i], &A[j]);
            if (a.y - b.y).abs() < 2.0 * MR && a.xa < b.xb - 0.25 && b.xa < a.xb - 0.25 { n += 1; } } }
        for a in A { let h = &ctx.segs[a.h]; let mut prot = vec![h.x1, h.x2];
            for dt in &mk.dots { if (dt.y - h.y1).abs() < 0.3 && dt.x > h.x1 - 0.3 && dt.x < h.x2 + 0.3 { prot.push(dt.x); } }
            if prot.iter().any(|&pp| pp > a.xa + 0.25 && pp < a.xb - 0.25) { n += 1; } }
        n };
    let r15_of = |ctx: &RouteCtx| -> usize { let segs: Vec<&Seg> = ctx.S.iter().map(|&s| &ctx.segs[s]).collect();
        crate::rules::false_readings(&segs, &ctx.G.r#box, &ctx.v_of, &ctx.real_v).len() };
    let key = |ctx: &RouteCtx| (ctx.marks.cross.len(), ctx.marks.dots.len(), ctx.marks.m2.len(), ctx.marks.arcs.len(), crate::pipeline::drawing_bends(&ctx.rt));
    let save: Vec<(usize, f64, f64)> = ctx.S.iter().map(|&s| (s, ctx.segs[s].x1, ctx.segs[s].x2)).collect();
    let (g0, rt0, mk0) = (ctx.G.clone(), ctx.rt.clone(), ctx.marks.clone());
    let (k0, v5, v15, w0) = (key(ctx), r5_of(ctx, &ctx.marks), r15_of(ctx), ctx.G.W);
    let mut inner: Vec<String> = Vec::new();
    let out = { let mut cb = |s: &str| inner.push(s.to_string()); compact_core(ctx, o, Some(&mut cb), Some(lns)) };
    if let Some(f) = lg.as_mut() { for l in &inner { f(l); } }
    let (k1, n5, n15, w1) = (key(ctx), r5_of(ctx, &ctx.marks), r15_of(ctx), ctx.G.W);
    if k1 != k0 || n5 > v5 || n15 > v15 {
        for &(s, x1, x2) in &save { ctx.segs[s].x1 = x1; ctx.segs[s].x2 = x2; ctx.un_cache(s); }
        ctx.G = g0; ctx.rt = rt0.clone(); ctx.marks = mk0;
        if let Some(f) = lg.as_mut() { f(&format!("  Lücken-Schluss verworfen: Marken/Knicke {:?} → {:?}, R5-Stellen {} → {}, Fehllesungen {} → {}", k0, k1, v5, n5, v15, n15)); }
        return (rt0, Some(GapClose { kept: false, wBefore: w0, wAfter: w0 }));
    }
    if let Some(f) = lg.as_mut() { f(&format!("  Lücken-Schluss: Breite {} → {} px", to_fixed(w0, 0), to_fixed(w1, 0))); }
    (out, Some(GapClose { kept: true, wBefore: w0, wAfter: w1 }))
}

fn compact_core(ctx: &mut RouteCtx, o: &Params, mut lg: Log, shrink: Option<&Lns>) -> RT {
    const EPS: f64 = 0.25; const XG: f64 = 0.01; let MINGAP: f64 = 2.0 * MR + 1.0;
    let shrink_on = shrink.is_some();
    let layer_y: Vec<f64> = ctx.Xc.layerY.clone();
    let G = ctx.G.clone();

    /* ── Elemente ── */
    let mut els: Vec<El> = Vec::new();                 // {kind, x, xl, xr, y1, y2, ...}
    let mut cols: Vec<usize> = Vec::new();             // Indizes in els
    {
        /* Erst x-Gruppen (Abstand < EPS), darin nach y sortiert und nur Ende an Ende verketten. */
        let mut V: Vec<usize> = ctx.S.iter().copied().filter(|&s| !ctx.segs[s].h && ctx.segs[s].dead != Some(true)).collect();
        V.sort_by(|&a, &b| fcmp(ctx.segs[a].x1, ctx.segs[b].x1));
        let mut i = 0;
        while i < V.len() {
            /* Gruppen-Toleranz XG statt EPS: Senkrechte 0,2 px nebeneinander sind verschiedene Linien */
            let mut j = i + 1; while j < V.len() && (ctx.segs[V[j]].x1 - ctx.segs[V[i]].x1).abs() < XG { j += 1; }
            let mut grp: Vec<usize> = V[i..j].to_vec(); grp.sort_by(|&a, &b| fcmp(ctx.segs[a].y1, ctx.segs[b].y1));
            let mut cur: Option<usize> = None;
            for &s in &grp { let sg = &ctx.segs[s];
                if let Some(c) = cur { if sg.y1 <= els[c].y2 + EPS { els[c].segs.push(s); els[c].y2 = js_max(els[c].y2, sg.y2); continue; } }
                els.push(El { kind: Kind::Col, x: sg.x1, xl: 0.0, xr: 0.0, y1: sg.y1, y2: sg.y2, segs: vec![s], n: 0, root: 0, off: 0.0 });
                cur = Some(els.len() - 1); cols.push(els.len() - 1);
            }
            i = j;
        }
    }
    let mut node_el: Vec<Option<usize>> = vec![None; G.r#box.len()];
    for (n, b) in G.r#box.iter().enumerate() { if let Some(b) = b {
        els.push(El { kind: Kind::Node, x: b.x, xl: -b.w / 2.0, xr: b.w / 2.0, y1: b.y - b.h / 2.0, y2: b.y + b.h / 2.0, segs: vec![], n, root: 0, off: 0.0 });
        node_el[n] = Some(els.len() - 1); } }
    let mut wall_el: Vec<usize> = Vec::new();
    for r in &G.rects {
        els.push(El { kind: Kind::Wall, x: r.x1, xl: 0.0, xr: 0.0, y1: r.y1, y2: r.y2, segs: vec![], n: 0, root: 0, off: 0.0 }); wall_el.push(els.len() - 1);
        els.push(El { kind: Kind::Wall, x: r.x2, xl: 0.0, xr: 0.0, y1: r.y1, y2: r.y2, segs: vec![], n: 0, root: 0, off: 0.0 }); wall_el.push(els.len() - 1);
    }

    /* ── Blöcke: Union-Find mit Offset (x_e = x_root + off_e) ── */
    let mut par: Vec<usize> = (0..els.len()).collect(); let mut off: Vec<f64> = vec![0.0; els.len()];
    fn find(par: &mut Vec<usize>, off: &mut Vec<f64>, i: usize) -> usize {
        if par[i] == i { return i; }
        let r = find(par, off, par[i]); off[i] += off[par[i]]; par[i] = r; r
    }
    let unite = |par: &mut Vec<usize>, off: &mut Vec<f64>, a: usize, b: usize, d: f64| {   // x_b - x_a = d
        let ra = find(par, off, a); let rb = find(par, off, b); if ra == rb { return; }
        par[rb] = ra; off[rb] = off[a] + d - off[b]; };
    /* Zeitgleich-Klasse (kontrahiert): alle Boxen eines Vertex sind ein Block */
    for mem in &ctx.verts { for i in 1..mem.len() {
        if let (Some(e0), Some(ei)) = (node_el[mem[0]], node_el[mem[i]]) { let d = G.r#box[mem[i]].as_ref().unwrap().x - G.r#box[mem[0]].as_ref().unwrap().x; unite(&mut par, &mut off, e0, ei, d); } } }
    /* Säule dockt an Knoten: Endpunkt auf Ober-/Unterkante innerhalb der Box */
    for &c in &cols {
        let segs = els[c].segs.clone(); let cx = els[c].x;
        for &s in &segs { for y_end in [ctx.segs[s].y1, ctx.segs[s].y2] {
            for (n, b) in G.r#box.iter().enumerate() { let b = match b { Some(b) => b, None => continue };
                if (cx - b.x).abs() < b.w / 2.0 + 0.5 && ((y_end - (b.y - b.h / 2.0)).abs() < 0.5 || (y_end - (b.y + b.h / 2.0)).abs() < 0.5) {
                    unite(&mut par, &mut off, node_el[n].unwrap(), c, cx - b.x); }
            }
        } }
    }
    for i in 0..els.len() { let r = find(&mut par, &mut off, i); els[i].root = r; els[i].off = off[i]; }

    /* ── Bedingungen: x_rootB − x_rootA ≥ d ── */
    let mut cons: Vec<Con> = Vec::new();               // {a, b, need(extra), extra:bool}
    /* Seit v3.10.0: verwandte Säulen (gleiches Ziel, verschiedene Kanten) dürfen nur dann eng bleiben, wenn im
       y-Überlapp an keiner von beiden ein Quer-Lauf endet, der nicht beide verbindet — sonst liest sich der
       Lauf in die Nachbarsäule (R15, Befunde H5000_1/H5000_2); solche Paare halten den Markerabstand wie fremde.
       Säulen derselben Kante bleiben ausgenommen. Lauf-Enden auf der Ausgangsgeometrie (Reihenfolge bleibt). */
    let ends0 = ctx.run_ends_index();
    /* Quer-Läufe je gerundeter Höhe (seit v4.9.0): eine verwandte Säule, die einen Lauf KREUZT, auf dem die andere
       ENDET (Anschluss), braucht Markerabstand — das Bögchen der Kreuzung läge sonst auf dem Anschluss (R5 „zu nah an
       Anschluss", Testfall: Stamm-Säule von 4 kreuzt den Balken von 20 zwei Pixel neben dem Bein 20→45) */
    let mut hs_by_y: std::collections::HashMap<i64, Vec<(f64, f64)>> = std::collections::HashMap::new();
    for &s in &ctx.S { let g = &ctx.segs[s]; if g.h && g.dead != Some(true) { hs_by_y.entry(js_round(g.y1) as i64).or_default().push((g.x1, g.x2)); } }
    let cross_vs_join = |ctx: &RouteCtx, p: usize, q: usize| -> bool {       // p kreuzt einen Lauf, auf dem q endet (oder umgekehrt)
        let (sp, sq) = (&ctx.segs[p], &ctx.segs[q]);
        for (a, b) in [(sp, sq), (sq, sp)] {                                // a kreuzt, b endet
            for ye in [b.y1, b.y2] {
                if ye <= a.y1 + 0.25 || ye >= a.y2 - 0.25 { continue; }     // a läuft bei ye nicht durch
                let k = js_round(ye) as i64;
                for kk in k - 1..=k + 1 { if let Some(l) = hs_by_y.get(&kk) { for &(x1, x2) in l {
                    if (ye - ye).abs() > 0.3 { continue; }
                    if b.x1 >= x1 - 0.25 && b.x1 <= x2 + 0.25 && a.x1 > x1 + 0.25 && a.x1 < x2 - 0.25 { return true; } } } }
            }
        }
        false
    };
    /* Verwandtschaft je ÜBERLAPPENDEM Segmentpaar, nicht je Element (v3.10.1, Befund H5000_4): ein Element kettet
       alle Ende-an-Ende-Senkrechten gleicher x-Lage — die Säule vom Quellknoten bis zum gemeinsamen Ankunfts-
       abschnitt am Ziel enthält unten auch Eigentümer, die oben fremd sind. Ein Paar ist unbedenklich, wenn es
       einen Eigentümer teilt oder (gleiches Ziel bzw. gleiche Quelle) kein Lauf-Ende im Paar-Überlapp hat. */
    let pair_ok = |ctx: &RouteCtx, p: usize, q: usize| -> bool {
        let (sp, sq) = (&ctx.segs[p], &ctx.segs[q]);
        if !RouteCtx::disjoint(&sp.own, &sq.own) { return true; }
        if !ctx.related(p, q) { return false; }
        if cross_vs_join(ctx, p, q) { return false; }
        let yl = js_max(sp.y1, sq.y1); let yh = js_min(sp.y2, sq.y2);
        !RouteCtx::run_end_between(&ends0, sp.x1, sq.x1, yl, yh, EPS) };
    /* Paare zählen auch, wenn sich ihre y-Bereiche nur bis zur Lesetoleranz berühren (Ende an Ende, v3.10.1,
       Befund Tune800): zwei fremde L-Ecken 0,5 px voneinander lesen sich als Knoten */
    let cols_ok = |ctx: &RouteCtx, A: &El, B: &El| -> bool {
        for &p in &A.segs { for &q in &B.segs { let (sp, sq) = (&ctx.segs[p], &ctx.segs[q]);
            if sp.y1 > sq.y2 + R15_TOL || sq.y1 > sp.y2 + R15_TOL { continue; }   // weder Überlapp noch Berührung
            if !pair_ok(ctx, p, q) { return false; } } }
        true };
    let req_gap = |ctx: &RouteCtx, P: &El, E: &El| -> f64 {
        if P.kind == Kind::Col && E.kind == Kind::Col && !cols_ok(ctx, P, E) { MINGAP } else { f64::NEG_INFINITY } };
    /* Lücken-Schluss: Normalmaß je Paar-Art (Trennabstände der x-Zuweisung, xcoords_bk `sep`) */
    let cap_of = |P: &El, E: &El| -> f64 { match (P.kind, E.kind) {
        (Kind::Node, Kind::Node) => GX,
        (Kind::Col, Kind::Col) => DW + GX,
        (Kind::Wall, Kind::Wall) => PADG + 10.0,
        (Kind::Wall, Kind::Node) | (Kind::Node, Kind::Wall) => PADG + 2.0,
        (Kind::Wall, Kind::Col) | (Kind::Col, Kind::Wall) => PADG + 2.0 + DW / 2.0,
        _ => GX + DW / 2.0 } };
    let add_con = |cons: &mut Vec<Con>, P: &El, E: &El, g: f64| {                 // E rechts von P, Abstand ≥ g
        if P.root == E.root { return; }
        let g0 = E.x + E.xl - (P.x + P.xr);              // heutiger Abstand
        if shrink_on {                                   // heutiger Abstand, höchstens das Normalmaß (≥ Markerabstand, wo gefordert)
            cons.push(Con { a: P.root, b: E.root, need: js_min(0.0, js_max(cap_of(P, E), g) - g0), extra: false }); return; }
        let extra = js_max(0.0, g - g0);
        cons.push(Con { a: P.root, b: E.root, need: extra, extra: extra > 0.0 }); };

    /* Sichtbarkeit: je Element die nächsten linken Nachbarn mit y-Überlapp,
       bis die y-Spanne abgedeckt ist; Kanal-Buckets (zwischen den Ebenen) statt Voll-Scan */
    let ch_of = |y: f64| -> usize { let (mut lo, mut hi) = (0usize, layer_y.len()); while lo < hi { let md = (lo + hi) >> 1; if layer_y[md] < y { lo = md + 1; } else { hi = md; } } lo };
    let NB = layer_y.len() + 1;
    let mut buckets: Vec<Vec<usize>> = vec![Vec::new(); NB];
    for (i, e) in els.iter().enumerate() { let k1 = ch_of(e.y1); let k2 = ch_of(e.y2); for k in k1..=k2 { buckets[k].push(i); } }
    for b in buckets.iter_mut() { b.sort_by(|&p, &q| fcmp(els[q].x + els[q].xr, els[p].x + els[p].xr)); }
    for ei in 0..els.len() {
        let E = &els[ei];
        let exl = E.x + E.xl; let k1 = ch_of(E.y1); let k2 = ch_of(E.y2);
        let mut seen: HashSet<usize> = HashSet::new(); let mut cand: Vec<usize> = Vec::new();
        for k in k1..=k2 { for &pi in &buckets[k] {
            if pi == ei || seen.contains(&pi) { continue; } seen.insert(pi);
            let P = &els[pi];
            if P.x + P.xr > exl + EPS { continue; }          // nicht links
            if P.y1 > E.y2 + R15_TOL || E.y1 > P.y2 + R15_TOL { continue; }   // weder y-Überlapp noch Berührung (bis Lesetoleranz, v3.10.1)
            cand.push(pi);
        } }
        cand.sort_by(|&p, &q| fcmp(els[q].x + els[q].xr, els[p].x + els[p].xr));
        let mut cov: Vec<[f64; 2]> = Vec::new();            // abgedeckte y-Intervalle (sortiert, disjunkt)
        let covered = |cov: &Vec<[f64; 2]>, a: f64, b: f64| cov.iter().any(|iv| iv[0] <= a + EPS && iv[1] >= b - EPS);
        let add_cov = |cov: &mut Vec<[f64; 2]>, a: f64, b: f64| { cov.push([a, b]); cov.sort_by(|p, q| fcmp(p[0], q[0]));
            let mut out: Vec<[f64; 2]> = vec![cov[0]]; for i in 1..cov.len() { let l = out.len() - 1;
                if cov[i][0] <= out[l][1] + EPS { out[l][1] = js_max(out[l][1], cov[i][1]); } else { out.push(cov[i]); } }
            *cov = out; };
        for &pi in &cand {
            let P = &els[pi];
            let a = js_max(E.y1, P.y1); let b = js_min(E.y2, P.y2);
            if !covered(&cov, a, b) { let g = req_gap(ctx, P, E); add_con(&mut cons, P, E, g); }
            add_cov(&mut cov, P.y1, P.y2);
            if covered(&cov, E.y1, E.y2) { break; }
        }
    }
    /* Quer-Läufe: Endpunkt-Säulen finden, Länge halten */
    /* cols liegt (bis auf XG) nach x aufsteigend: Präfix-Maximum/Suffix-Minimum von x grenzen den Bereich
       ein, in dem |x − e.x| < EPS möglich ist (Rand 2·EPS); darin wie zuvor der erste Treffer in cols-Folge
       (seit v3.5.1, Ergebnis unverändert). els[c].x ändert sich danach nicht mehr. */
    let (pmax, smin): (Vec<f64>, Vec<f64>) = {
        let xs: Vec<f64> = cols.iter().map(|&c| els[c].x).collect();
        let mut pm = Vec::with_capacity(xs.len()); let mut m = f64::NEG_INFINITY; for &x in &xs { if x > m { m = x; } pm.push(m); }
        let mut sm = vec![0.0; xs.len()]; let mut m = f64::INFINITY; for i in (0..xs.len()).rev() { if xs[i] < m { m = xs[i]; } sm[i] = m; }
        (pm, sm) };
    let col_at = |els: &Vec<El>, x: f64, y: f64| -> Option<usize> {
        let mut i = pmax.partition_point(|&p| p < x - 2.0 * EPS);
        while i < cols.len() && smin[i] < x + 2.0 * EPS {
            let c = cols[i]; let e = &els[c];
            if (e.x - x).abs() < EPS && y >= e.y1 - EPS && y <= e.y2 + EPS { return Some(c); }
            i += 1;
        }
        None };
    let mut runs: Vec<(usize, Option<usize>, Option<usize>)> = Vec::new();
    for &s in &ctx.S { let sg = &ctx.segs[s]; if !sg.h || sg.dead == Some(true) { continue; }
        let l = col_at(&els, sg.x1, sg.y1); let r = col_at(&els, sg.x2, sg.y1);
        runs.push((s, l, r));
        if let (Some(l), Some(r)) = (l, r) { if l != r { add_con(&mut cons, &els[l], &els[r], f64::NEG_INFINITY);
            /* Lücken-Schluss: kein Lauf wird länger */
            if shrink_on && els[l].root != els[r].root { cons.push(Con { a: els[r].root, b: els[l].root, need: 0.0, extra: false }); } } }
    }
    /* Rahmen: Breite halten (Lücken-Schluss: mindestens Mindestbreite bzw. ein Knoten mit Rand) */
    let mut i = 0; while i + 1 < wall_el.len() {
        match shrink {
            None => add_con(&mut cons, &els[wall_el[i]], &els[wall_el[i + 1]], f64::NEG_INFINITY),
            Some(lns) => { let (l, r) = (&els[wall_el[i]], &els[wall_el[i + 1]]);
                let mw = js_max(lns.eg[G.rects[i / 2].gi].minW.filter(|w| *w > 0.0).unwrap_or(0.0), NW + 2.0 * (PADG + 2.0));
                if l.root != r.root { cons.push(Con { a: l.root, b: r.root, need: js_min(0.0, mw - (r.x - l.x)), extra: false }); } }
        }
        i += 2; }

    /* Lücken-Schluss: die x-Reihenfolge ALLER Elemente bleibt (schwach) — auch ohne y-Überlapp wandert nichts an
       anderem vorbei (erste Fassung ohne: unverbundene Einzelknoten und Komponenten rutschten quer durch die Zeichnung
       an den linken Rand, 1698 Knotenpaare wechselten die Seite). Geschlossen werden damit nur Abschnitte, die über
       die ganze Höhe leer sind. */
    if shrink_on {
        let mut ord: Vec<usize> = (0..els.len()).collect();
        ord.sort_by(|&p, &q| fcmp(els[p].x, els[q].x).then(p.cmp(&q)));
        for w in ord.windows(2) { let (a, b) = (&els[w[0]], &els[w[1]]);
            if a.root != b.root { cons.push(Con { a: a.root, b: b.root, need: -(b.x - a.x), extra: false }); } }
    }

    /* ── Lösung: Relaxation (längster Pfad), Positivzyklen entschärfen ── */
    let mut delta: Vec<f64> = vec![0.0; els.len()];
    let mut by_a: JsMap<usize, Vec<usize>> = JsMap::new();
    for (ci, c) in cons.iter().enumerate() { by_a.entry_or_insert_with(c.a, Vec::new).push(ci); }
    /* Die erhaltenden Bedingungen (need 0) sind mit delta ≡ 0 erfüllbar;
       nur Zusatzbedingungen (Markerabstand) können Positivzyklen bilden.
       Wird eine Bedingung auffällig oft nachgezogen, gilt der Lauf als
       zyklisch: die meistgetroffene Zusatzbedingung entfällt, Neustart. */
    let mut dropped = 0usize;
    if shrink_on {
        /* kleinste Lage je Block: Start am linken Rand der Zeichnung, dann Bedingungen nachziehen (längster Pfad).
           delta ≡ 0 erfüllt alles — die Lösung liegt zwischen Start und 0; Abbruch-Schranke nur als Sicherung. */
        let mut slack: Vec<f64> = vec![f64::INFINITY; els.len()];
        for e in &els { slack[e.root] = js_min(slack[e.root], e.x + e.xl - G.minX); }
        for (i, d) in delta.iter_mut().enumerate() { *d = if slack[i].is_finite() { -js_max(0.0, slack[i]) } else { 0.0 }; }
        /* Durchläufe in x-Folge der Blöcke, abwechselnd vorwärts und rückwärts: fast alle Bedingungen zeigen nach
           rechts (ein Vorwärtslauf zieht sie durch), nur die Gegenbedingungen der Läufe nach links (Rückwärtslauf).
           Eine Warteschlange (erste Fassung) lief bei H3000_1 mit 9751 Elementen in die Abbruch-Schranke. */
        let mut left: Vec<f64> = vec![f64::INFINITY; els.len()];
        for e in &els { left[e.root] = js_min(left[e.root], e.x + e.xl); }
        let mut order: Vec<usize> = (0..els.len()).filter(|&i| els[i].root == i).collect();
        order.sort_by(|&p, &q| fcmp(left[p], left[q]).then(p.cmp(&q)));
        let mut ok = false; let mut sweeps = 0usize;
        while sweeps < 2000 {
            let mut changed = false;
            for k in 0..order.len() { let a = if sweeps % 2 == 0 { order[k] } else { order[order.len() - 1 - k] };
                if let Some(list) = by_a.get(&a) { for &ci in list { let c = &cons[ci];
                    let want = js_min(0.0, delta[c.a] + c.need);
                    if want > delta[c.b] + 1e-9 { delta[c.b] = want; changed = true; } } } }
            sweeps += 1;
            if !changed { ok = true; break; }
        }
        if let Some(f) = lg.as_mut() { f(&format!("  Lücken-Schluss: {} Durchläufe{}", sweeps, if ok { "" } else { " — nicht ausgeschwungen, keine Verschiebung" })); }
        if !ok { delta.iter_mut().for_each(|d| *d = 0.0); }
        for d in delta.iter_mut() { if d.abs() < 1e-6 { *d = 0.0; } }
    } else {
    loop {
        delta.iter_mut().for_each(|d| *d = 0.0);
        let mut q: VecDeque<usize> = VecDeque::new(); let mut in_q: HashSet<usize> = HashSet::new();
        for c in &cons { if in_q.insert(c.a) { q.push_back(c.a); } }
        let mut hits: JsMap<usize, usize> = JsMap::new(); let mut cyc = false;
        const LIMIT: usize = 60;
        while !q.is_empty() && !cyc {
            let a = q.pop_front().unwrap(); in_q.remove(&a);
            if let Some(list) = by_a.get(&a) { for &ci in list { let c = &cons[ci];
                let want = delta[c.a] + c.need;
                if want > delta[c.b] + 1e-9 {
                    let h = hits.get(&ci).copied().unwrap_or(0) + 1; hits.set(ci, h);
                    if h > LIMIT { cyc = true; break; }
                    delta[c.b] = want;
                    if !in_q.contains(&c.b) { in_q.insert(c.b); q.push_back(c.b); }
                }
            } }
        }
        if !cyc { break; }
        let mut worst: Option<usize> = None; let mut wh = 0usize;
        for (&ci, &h) in hits.iter() { if cons[ci].extra && h > wh { worst = Some(ci); wh = h; } }
        match worst { None => { delta.iter_mut().for_each(|d| *d = 0.0); break; }   // kein Zusatz beteiligt: nichts verschieben
                      Some(w) => { cons[w].need = 0.0; cons[w].extra = false; dropped += 1; } }
    }
    }
    let new_x = |els: &Vec<El>, delta: &Vec<f64>, e: usize| els[e].x + delta[els[e].root];

    /* ── Anwenden ── */
    /* Dummy-Positionen (Anzeige, RT.Xadj): Säule an der ALTEN Lage suchen */
    let mut dum_col: Vec<(usize, usize)> = Vec::new();
    for (i, lay) in ctx.ent_d_lay.iter().enumerate() { if let Some(lay) = lay { if let Some(c) = col_at(&els, ctx.rt.Xadj[i], layer_y[*lay]) { dum_col.push((i, c)); } } }
    let mut moved = 0usize; let mut max_shift = 0.0f64;
    let mut max_left = 0.0f64;
    for &c in &cols { let nx = new_x(&els, &delta, c); if (nx - els[c].x).abs() > 1e-6 { moved += 1; max_shift = js_max(max_shift, nx - els[c].x); max_left = js_max(max_left, els[c].x - nx); }
        for &s in &els[c].segs { ctx.segs[s].x1 = nx; ctx.segs[s].x2 = nx; ctx.un_cache(s); } }
    for &(s, l, r) in &runs {
        if let Some(l) = l { ctx.segs[s].x1 = new_x(&els, &delta, l); }
        if let Some(r) = r { ctx.segs[s].x2 = new_x(&els, &delta, r); }
        if l.is_none() && r.is_none() { /* frei hängend (vorbestehend): unverändert */ }
        else if l.is_none() { let sg = &mut ctx.segs[s]; sg.x1 = js_min(sg.x1, sg.x2); }
        else if r.is_none() { let sg = &mut ctx.segs[s]; sg.x2 = js_max(sg.x2, sg.x1); }
    }
    /* Geometrie und Stufe-8-Lagen als KOPIEN fortschreiben (G/Xc des Aufrufers bleiben unverändert). */
    let mut G2 = G.clone();
    let mut Xc2 = if shrink_on { ctx.rt.Xc.clone().unwrap_or_else(|| ctx.Xc.clone()) } else { ctx.Xc.clone() };
    let mut d_node: Vec<f64> = vec![0.0; G.r#box.len()];
    for (n, b) in G2.r#box.iter_mut().enumerate() { if let Some(b) = b { let nx = new_x(&els, &delta, node_el[n].unwrap()); d_node[n] = nx - b.x; b.x = nx; } }
    for (v, mem) in ctx.verts.iter().enumerate() { let ei = ctx.ent_of_v.get(v).copied();      // Block-Delta je Vertex (Klasse: gleich)
        if let Some(ei) = ei { if G.r#box[mem[0]].is_some() { Xc2.X[ei] += d_node[mem[0]]; } } }
    /* Verbinder aus den verschobenen Boxen neu (wie geometry.js) */
    G2.connectors = Vec::new();
    for mem in &ctx.verts { for i in 0..mem.len().saturating_sub(1) { if let (Some(a), Some(b)) = (&G2.r#box[mem[i]], &G2.r#box[mem[i + 1]]) {
        G2.connectors.push(Connector { x1: a.x + a.w / 2.0, x2: b.x - b.w / 2.0, y: a.y, zg: None, cls: None, xs: None, members: None }); } } }
    for c in &G.connectors { if c.zg != Some(true) { continue; }
        let bs: Vec<&Box> = c.members.as_ref().map(|m| m.iter().filter_map(|&n| G2.r#box[n].as_ref()).collect()).unwrap_or_default(); if bs.len() < 2 { continue; }
        let mut xs: Vec<f64> = bs.iter().map(|b| b.x).collect(); xs.sort_by(|a, b| fcmp(*a, *b));
        let mut c2 = c.clone(); c2.x1 = xs[0] - NW / 2.0; c2.x2 = xs[xs.len() - 1] + NW / 2.0; c2.y = bs[0].y; c2.xs = Some(xs);
        G2.connectors.push(c2); }
    let raw: Vec<RawPath> = ctx.rt.raw.iter().map(|p| { if p.pts.is_empty() { return p.clone(); }
        let mut pts = p.pts.clone(); let n = pts.len(); pts[0].x += d_node[p.na]; pts[n - 1].x += d_node[p.nb]; RawPath { na: p.na, nb: p.nb, pts } }).collect();
    for (i, r) in G2.rects.iter_mut().enumerate() { let l = wall_el[2 * i]; let rr = wall_el[2 * i + 1];
        r.x1 = new_x(&els, &delta, l); r.x2 = new_x(&els, &delta, rr);
        Xc2.gX[r.gi] = (r.x1 + r.x2) / 2.0; Xc2.gW[r.gi] = r.x2 - r.x1; }
    /* Gruppenphasen-Bänder hängen an den Wänden ihres Gruppenrahmens */
    G2.gpBands = G.gpBands.iter().map(|b| { let mut b2 = b.clone();
        if let Some(rc) = G2.rects.iter().find(|r| r.gi == b.gi) { b2.x1 = rc.x1 + GPIN; b2.x2 = rc.x2 - GPIN; } b2 }).collect();
    let mut xadj = ctx.rt.Xadj.clone();
    for &(i, c) in &dum_col { xadj[i] = new_x(&els, &delta, c); }
    /* Zeichnungsbreite: Boxen und Rahmen neu, Dummies/Lane-Hüllen wie bisher */
    let mut min_x = G.minX; let mut max_x = G.maxX + max_shift;
    for b in G2.r#box.iter().flatten() { min_x = js_min(min_x, b.x - b.w / 2.0); max_x = js_max(max_x, b.x + b.w / 2.0); }
    for r in &G2.rects { min_x = js_min(min_x, r.x1); max_x = js_max(max_x, r.x2); }
    if shrink_on {
        /* rechter Rand: äußerstes Element neu, der bisherige Überstand (Lane-Hüllen) bleibt */
        let (mut r0, mut r1) = (f64::NEG_INFINITY, f64::NEG_INFINITY);
        for (i, e) in els.iter().enumerate() { r0 = js_max(r0, e.x + e.xr); r1 = js_max(r1, new_x(&els, &delta, i) + e.xr); }
        if r0.is_finite() { max_x = r1 + js_max(0.0, G.maxX - r0); }
    }
    G2.minX = min_x; G2.maxX = max_x; G2.W = max_x - min_x;

    /* ── Marken neu, Rest-Engstellen zählen (Diagnose) ── */
    let mk = ctx.marks_now();
    let mut x_def: Vec<XDef> = Vec::new();
    /* Säulen derselben Kante bleiben ausgenommen; gleich-zielige nur, wenn verschmelzbar (convergeOK) */
    let cps_of = RouteCtx::cps_by_v(&mk.cross); let dots = &mk.dots; let ends = ctx.run_ends_index();   // Lauf-Enden auf der kompaktierten Geometrie
    /* je überlappendem Segmentpaar (v3.10.1): gleiche Kante, oder verwandt und verschmelzbar (convergeOK) */
    let diag_ok = |ctx: &RouteCtx, A: &El, B: &El| -> bool {
        for &p in &A.segs { for &q in &B.segs { let (sp, sq) = (&ctx.segs[p], &ctx.segs[q]);
            if sp.y1 > sq.y2 + R15_TOL || sq.y1 > sp.y2 + R15_TOL { continue; }
            if !RouteCtx::disjoint(&sp.own, &sq.own) { continue; }
            if !(ctx.related(p, q) && ctx.converge_ok(p, q, &cps_of, dots, &ends)) { return false; } } }
        true };
    /* Kandidaten statt aller Säulenpaare (seit v3.5.1, Ergebnis bitidentisch): nur Paare mit
       |Δx| < NW/4 (+1 px Rand) über ein nach neuem x sortiertes Fenster, dann in (i, j)-Folge wie zuvor */
    let nxs: Vec<f64> = cols.iter().map(|&c| new_x(&els, &delta, c)).collect();
    let mut by_x: Vec<usize> = (0..cols.len()).collect();
    by_x.sort_by(|&p, &q| fcmp(nxs[p], nxs[q]).then(p.cmp(&q)));
    let mut cpairs: Vec<(usize, usize)> = Vec::new();
    for a in 0..by_x.len() { let mut b = a + 1;
        while b < by_x.len() && nxs[by_x[b]] - nxs[by_x[a]] < NW / 4.0 + 1.0 {
            let (p, q) = (by_x[a], by_x[b]); cpairs.push(if p < q { (p, q) } else { (q, p) }); b += 1; } }
    cpairs.sort_unstable();
    for &(i, j) in &cpairs { {
        let (a, b) = (&els[cols[i]], &els[cols[j]]); let (xa, xb) = (new_x(&els, &delta, cols[i]), new_x(&els, &delta, cols[j]));
        let dx = (xa - xb).abs();
        if dx < 0.5 || dx >= NW / 4.0 { continue; }
        if a.y1 >= b.y2 - EPS || b.y1 >= a.y2 - EPS { continue; }
        if diag_ok(ctx, a, b) { continue; }
        x_def.push(XDef { x: (xa + xb) / 2.0, need: NW / 4.0 - dx, xa: js_min(xa, xb), xb: js_max(xa, xb),
                          y1: js_max(a.y1, b.y1), y2: js_min(a.y2, b.y2), ea: "?".into(), eb: "?".into() });
    } }
    let n_extra = cons.iter().filter(|c| c.extra).count();
    if shrink_on {
        if let Some(f) = lg.as_mut() { f(&format!("  Lücken-Schluss: {} Elemente, {} Bedingungen, {} Säulen gerückt, max {} px nach links, Rest-Engstellen {}",
            els.len(), cons.len(), moved, to_fixed(max_left, 1), x_def.len())); }
        let mut out = ctx.rt.clone();
        out.segs = ctx.rt_segs(); out.dots = mk.dots.clone(); out.crossPts = ctx.rt_cross(&mk); out.m2 = ctx.rt_m2(&mk); out.arcs = ctx.rt_arcs(&mk);
        out.raw = raw; out.Xadj = xadj; out.G = Some(G2.clone()); out.Xc = Some(Xc2);      // xDef/comp/rep bleiben die des Laufs
        ctx.G = G2; ctx.rt = out.clone(); ctx.marks = mk;
        return out;
    }
    if let Some(f) = lg.as_mut() { f(&format!("  Kompaktierung: {} Elemente, {} Bedingungen ({} Zusatz), {} Säulen gerückt, max {} px, {} entschärft, Rest-Engstellen {}",
        els.len(), cons.len(), n_extra, moved, to_fixed(max_shift, 1), dropped, x_def.len())); }
    let mut out = ctx.rt.clone();
    out.segs = ctx.rt_segs(); out.dots = mk.dots.clone(); out.crossPts = ctx.rt_cross(&mk); out.m2 = ctx.rt_m2(&mk); out.arcs = ctx.rt_arcs(&mk);
    out.xDef = x_def; out.raw = raw; out.Xadj = xadj; out.G = Some(G2.clone()); out.Xc = Some(Xc2);
    out.comp = Some(Comp { els: els.len(), cons: cons.len(), extra: n_extra, moved, maxShift: max_shift, dropped });
    /* Reparatur-Nachpass danach: Kontext auf der kompaktierten Geometrie und diesem RT fortsetzen
       (JS: `out.repair = sel => repairRouting({S, G:G2, …, RT:out}, sel)` nur bei o.repair — hier immer) */
    let _ = o;
    ctx.G = G2; ctx.rt = out.clone(); ctx.marks = mk;
    out
}
