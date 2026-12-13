//! Port von src/entities.js — Stufe 5: Entities, Border-Dummies (aus zonenSolver.html, auf eg)
//! + Gruppen-Grobgraph `laneMLA`. Literal transkribiert.

use crate::jscoll::{JsMap, JsSet};
use crate::jsmath::js_round;
use crate::types::*;

/// `buildEntities(m, C, Ras, Lns, o)` — entities.js:2-113
pub fn build_entities(m: &Model, c: &C, ras: &Ras, lns: &Lns, o: &Params) -> Ent {
    let rank = &ras.rank;
    let eg = &lns.eg;
    let grp_of_e = &lns.grpOfE;
    let g = &c.graph;
    let ng = eg.len();

    let mut g_all: Vec<JsSet<usize>> = (0..ng).map(|_| JsSet::new()).collect();
    for gi in 0..ng {
        for &n in &eg[gi].members {
            let mut x = gi as i64;
            while x >= 0 {
                g_all[x as usize].add(g.vOf[n]);
                x = eg[x as usize].parent;
            }
        }
    }
    let g_span: Vec<Option<[usize; 2]>> = (0..ng)
        .map(|gi| {
            let mut a = usize::MAX;
            let mut b = 0usize; // Math.min/Math.max über Ganzzahlen (Ebenen) — exakt
            let mut any = false;
            for &v in g_all[gi].iter() {
                a = a.min(rank[v]);
                b = b.max(rank[v]);
                any = true;
            }
            if any { Some([a, b]) } else { None }
        })
        .collect();
    let v_grp: Vec<i64> = g.verts.iter().map(|mem| grp_of_e[mem[0]]).collect();

    /* Sichtkanten je Klassen-Kante (Kontraktion: eine Klassen-Kante bündelt
       alle Sichtkanten zwischen den Mitgliedern zweier Klassen). Daraus:
       · Ports: mittlerer Mitgliedsindex der Quellen (portU) bzw. Ziele (portV)
         je Klassen-Kante, verdoppelt als Ganzzahl (0 … 2n−2) auf der Skala
         portK = 2·maxKlasse−1. Die Ordnung zählt Ränge pos·portK + Port —
         zwei Ketten aus derselben Klasse, die gegen die Box-Reihenfolge ihrer
         Mitglieder geführt werden, zählen so als Kreuzung (im Bild sichtbar,
         am Super-Knoten allein nicht: Befund 250zg 1035→1046 × 1019→1029).
       · Auftrennung: ≥2 Quellen UND ≥2 Ziele → das Routing trennt die Dummy-
         Säule nach Sichtziel in n parallele Säulen (Abstand RT_TS); die
         Dummies tragen split = n, damit x-Zuweisung, Geometrie-Spanne und
         Routing-Korridor die Breite DW + (n−1)·RT_TS reservieren. Einzel-
         knoten-Klassen: Port 0, split 1 (unverändert). */
    let n_e = g.vE.len();
    let mut port_u = vec![0i32; n_e];
    let mut port_v = vec![0i32; n_e];
    let mut split_n = vec![1i32; n_e];
    let port_k: i32;
    {
        let mut e_idx: JsMap<(usize, usize), usize> = JsMap::new();
        for (i, &[a, b]) in g.vE.iter().enumerate() {
            e_idx.set((a, b), i);
        }
        let mut srcs: Vec<JsSet<usize>> = (0..n_e).map(|_| JsSet::new()).collect();
        let mut tgts: Vec<JsSet<usize>> = (0..n_e).map(|_| JsSet::new()).collect();
        for &[x, y] in &m.E {
            let a = g.vOf[x];
            let b = g.vOf[y];
            if a == b { continue; }
            let ei = match e_idx.get(&(a, b)) { Some(&ei) => ei, None => continue };
            srcs[ei].add(x);
            tgts[ei].add(y);
        }
        // Summe ganzer Indizes → reihenfolgeunabhängig; `Math.round(2*s/size)` per js_round
        let mean2 = |v: usize, set: &JsSet<usize>| -> i32 {
            if g.verts[v].len() < 2 || set.is_empty() { return 0; }
            let mut s: i64 = 0;
            for &n in set.iter() {
                // indexOf: n ist Mitglied der Klasse v (vOf[n] = v) → stets gefunden; sonst −1 wie JS
                s += g.verts[v].iter().position(|&x| x == n).map_or(-1, |i| i as i64);
            }
            js_round(2.0 * s as f64 / set.len() as f64) as i32
        };
        for (ei, &[a, b]) in g.vE.iter().enumerate() {
            port_u[ei] = mean2(a, &srcs[ei]);
            port_v[ei] = mean2(b, &tgts[ei]);
            if srcs[ei].len() >= 2 && tgts[ei].len() >= 2 { split_n[ei] = tgts[ei].len() as i32; }
        }
        let mut max_n = 1usize;
        for v in 0..g.V { max_n = max_n.max(g.verts[v].len()); }
        port_k = (2 * max_n - 1) as i32;
    }

    let mut ents: Vec<Entity> = Vec::new(); // {kind v|d|bl|br, lay, owner, v, g, e, split}
    let mut ent_of_v = vec![0usize; g.V];
    for v in 0..g.V {
        ent_of_v[v] = ents.len();
        ents.push(Entity { kind: "v".into(), lay: rank[v], owner: v_grp[v], v: Some(v), e: None, split: None, g: None });
    }
    let path_of = |g0: i64| -> Vec<usize> {
        let mut p = Vec::new();
        let mut x = g0;
        while x >= 0 { p.insert(0, x as usize); x = eg[x as usize].parent; }
        p
    };
    let common_g = |a: i64, b: i64| -> i64 {
        if a < 0 || b < 0 { return -1; }
        let pa = path_of(a);
        let pb = path_of(b);
        let mut cg: i64 = -1;
        let mut i = 0;
        while i < pa.len().min(pb.len()) && pa[i] == pb[i] { cg = pa[i] as i64; i += 1; }
        cg
    };
    let mut chains: Vec<Vec<usize>> = Vec::new();
    let mut segs: Vec<EntSeg> = Vec::new(); // segs: {u,v,lay(oben),edge:bool}
    /* Ghost-Adoption: Regel 4 gilt nur für echte Rahmen — die unsichtbare
       Lane-Hülle des gruppierten Endpunkts darf Dummies aufnehmen (Kante
       gruppenlos→gruppiert, sonst Umweg um die ganze Hülle). Nur auf Layern
       im Hüllen-Span; bei zwei verschiedenen Lanes (Brücke) keine Adoption.
       Ghosts im Rahmen (Option ghostInGroup, seit v2.9.0): ein Dummy bleibt
       im Rahmen der TIEFSTEN Gruppe eines Endknotens, deren Ebenenbereich
       seine Ebene enthält (Quellseite vor Zielseite, Aufstieg zur Mutter,
       zuletzt die Lane-Hülle). Die Kante verlässt den Rahmen damit unten
       bzw. betritt ihn oben durch die Rahmenkante, statt im ersten Kanal
       seitlich zur Wand zu laufen und außen am Rahmen entlangzuführen —
       die Ursache für Umwege und Zickzack entlang wechselnder Wände. Ohne
       Option gilt allein die gemeinsame Gruppe bzw. die Lane-Adoption.
       Seit v4.0.1: beide Seiten werden ausgewertet, es gilt der TIEFERE
       Container (Lane < Gruppe < Untergruppe), bei Gleichstand die Quellseite.
       Vorher hatte die Quellseite Vorrang — ein Satellit (effektive Gruppe =
       Lane-Hülle, deren Spanne fast alles enthält) hielt die Dummies seiner
       Kante in der Hülle, aber AUSSERHALB des Rahmens der Zielgruppe; die
       Kante trat seitlich in den Rahmen ein und lief waagerecht zum Ziel.
       Ebenso Muttergruppe → Untergruppe. */
    let own_at = |g0: i64, k: usize| -> i64 {
        let mut t = g0;
        while t >= 0 {
            if let Some(sp) = g_span[t as usize] { if sp[0] <= k && k <= sp[1] { return t; } }
            t = eg[t as usize].parent;
        }
        -1
    };
    let depth_of = |g0: i64| -> usize { let mut d = 0usize; let mut t = g0; while t >= 0 { t = eg[t as usize].parent; if t >= 0 { d += 1; } } d };
    let in_grp = o.ghostInGroup;
    /* Komponenten-Container (seit v4.5.0) zählen hier wie die Rinne: Hüllen-Adoption und Ghost-Regeln sehen nur echte
       Gruppen und Lanes; was ohne Besitzer bliebe, gehört am Ende der Komponente (Dummy bleibt in ihrem Container) */
    let gutter = |g0: i64| g0 < 0 || eg[g0 as usize].comp;
    let comp_root = |g0: i64| -> i64 { let mut t = g0; while t >= 0 && eg[t as usize].parent >= 0 { t = eg[t as usize].parent; }
        if t >= 0 && eg[t as usize].comp { t } else { -1 } };
    for (ei, &[a, b]) in g.vE.iter().enumerate() {
        let own0 = common_g(v_grp[a], v_grp[b]);
        let own = if gutter(own0) { -1 } else { own0 };
        let comp = comp_root(v_grp[a]);
        let mut hull: i64 = -1;
        if own < 0 && gutter(v_grp[a]) != gutter(v_grp[b]) {
            let t = top_in_comp(eg, if !gutter(v_grp[a]) { v_grp[a] } else { v_grp[b] });   // Lane, nicht der Komponenten-Container
            if eg[t as usize].lane { hull = t; }
        }
        let mut prev = ent_of_v[a];
        let mut ch: Vec<usize> = Vec::new();
        let mut k = rank[a] + 1;
        while k < rank[b] {
            let d = ents.len();
            let mut ow = if hull >= 0 && g_span[hull as usize].map_or(false, |sp| sp[0] <= k && k <= sp[1]) { hull } else { own };
            if in_grp {
                let wa = if !gutter(v_grp[a]) { own_at(v_grp[a], k) } else { -1 };
                let wb = if !gutter(v_grp[b]) { own_at(v_grp[b], k) } else { -1 };
                let (wa, wb) = (if gutter(wa) { -1 } else { wa }, if gutter(wb) { -1 } else { wb });
                let w = if wa >= 0 && wb >= 0 { if depth_of(wb) > depth_of(wa) { wb } else { wa } } else if wa >= 0 { wa } else { wb };
                if w >= 0 { ow = w; }
            }
            if ow < 0 { ow = comp; }
            ents.push(Entity { kind: "d".into(), lay: k, owner: ow, v: None, e: Some(ei), split: Some(split_n[ei]), g: None });
            segs.push(EntSeg { u: prev, v: d, lay: k as i64 - 1, edge: true, e: Some(ei) });
            ch.push(d);
            prev = d;
            k += 1;
        }
        segs.push(EntSeg { u: prev, v: ent_of_v[b], lay: rank[b] as i64 - 1, edge: true, e: Some(ei) });
        chains.push(ch);
    }
    let mut g_border: Vec<Option<GBorder>> = (0..ng).map(|_| None).collect();
    for gi in 0..ng {
        let [a, b] = match g_span[gi] { Some(sp) => sp, None => continue };
        let mut bl = Vec::new();
        let mut br = Vec::new();
        for k in a..=b {
            bl.push(ents.len());
            ents.push(Entity { kind: "bl".into(), lay: k, owner: eg[gi].parent, v: None, e: None, split: None, g: Some(gi) });
            br.push(ents.len());
            ents.push(Entity { kind: "br".into(), lay: k, owner: eg[gi].parent, v: None, e: None, split: None, g: Some(gi) });
        }
        for i in 0..bl.len().saturating_sub(1) {
            segs.push(EntSeg { u: bl[i], v: bl[i + 1], lay: (a + i) as i64, edge: false, e: None });
            segs.push(EntSeg { u: br[i], v: br[i + 1], lay: (a + i) as i64, edge: false, e: None });
        }
        g_border[gi] = Some(GBorder { bl, br, a, b });
    }
    let ne = ents.len();
    let mut pred: Vec<Vec<usize>> = (0..ne).map(|_| Vec::new()).collect();
    let mut succ: Vec<Vec<usize>> = (0..ne).map(|_| Vec::new()).collect();
    for s in &segs {
        succ[s.u].push(s.v);
        pred[s.v].push(s.u);
    }
    Ent {
        ents, NE: ne, entOfV: ent_of_v, segs, pred, succ, gAll: g_all, gSpan: g_span, gBorder: g_border,
        vGrp: v_grp, chains, portU: port_u, portV: port_v, portK: port_k, splitN: split_n,
    }
}

/* Gruppen-Grobgraph: Lane-Reihenfolge per Barycenter-MLA-Heuristik.
   Grobknoten = Top-Container (Lanes) + einzelne freie/Brücken-Klassen;
   Kantengewicht = Zahl der Verbindungen. Liefert die Startordnung. */
/// `laneMLA(C, eg, vGrp)` — entities.js:118-147. `posOfTop` (Funktion gi → Position) wird als
/// Vec je eg-Index geführt (−1: kein Top-Container).
pub fn lane_mla(c: &C, eg: &[EgGroup], v_grp: &[i64]) -> LaneMla {
    let g = &c.graph;
    /* Tops: Container ohne Mutter oder direkt unter einem Komponenten-Container (seit v4.5.0); der Komponenten-
       Container selbst ist Top für seine containerlosen Knoten. Komponenten-Rang je Top: Index des Komponenten-
       Containers in eg (= gewünschte Folge), sonst 0 — Primärschlüssel der Sortierung unten. */
    let mut top_idx: JsMap<usize, usize> = JsMap::new();
    let mut tops: Vec<usize> = Vec::new();                       // eg-Index je Top (Einfügefolge = top_idx-Wert)
    let mut comp_rank_top: Vec<usize> = Vec::new();
    for (gi, grp) in eg.iter().enumerate() {
        let p = grp.parent;
        if p < 0 || eg[p as usize].comp { let n = top_idx.len(); top_idx.set(gi, n); tops.push(gi);
            comp_rank_top.push(if grp.comp { gi } else if p >= 0 { p as usize } else { 0 }); }
    }
    let mut n_id = top_idx.len();
    let mut c_of = vec![0usize; g.V];
    let mut comp_rank: Vec<usize> = comp_rank_top.clone();
    for v in 0..g.V {
        let gg = v_grp[v];
        let t = if gg >= 0 { top_in_comp(eg, gg) } else { -1 };
        if t >= 0 && !eg[t as usize].comp {
            c_of[v] = *top_idx.get(&(t as usize)).expect("laneMLA: Top-Container ohne topIdx");
        } else {
            /* ohne Container — oder direkt im Komponenten-Container: eigener Grobknoten (wie bisher in der Rinne),
               Komponenten-Rang = Index des Komponenten-Containers */
            c_of[v] = n_id;
            n_id += 1; comp_rank.push(if t >= 0 { t as usize } else { 0 });
        }
    }
    // wE: Map mit Schlüssel `x·y` (x<y) → Einfügefolge = Reihenfolge der ersten Nennung in vE
    let mut w_e: JsMap<(usize, usize), i64> = JsMap::new();
    for &[a, b] in &g.vE {
        let x = c_of[a];
        let y = c_of[b];
        if x == y { continue; }
        let k = if x < y { (x, y) } else { (y, x) };
        *w_e.entry_or_insert_with(k, || 0) += 1;
    }
    let mut adj: Vec<Vec<(usize, i64)>> = (0..n_id).map(|_| Vec::new()).collect();
    for (&(x, y), &w) in w_e.iter() {
        adj[x].push((y, w));
        adj[y].push((x, w));
    }
    /* Iteration je Komponenten-Gruppe mit lokalen Positionen (seit v4.5.0): ohne Komponenten-Container eine Gruppe
       mit allen Grobknoten — bitidentisch zum bisherigen Lauf; mit Komponenten stören weder die Grobknoten fremder
       Komponenten noch die Komponenten-Container (sie sind kein Grobknoten der Iteration) die Baryzentren. Die
       Gruppen folgen aufsteigend nach Komponenten-Rang (= gewünschte Folge). */
    let n_top = top_idx.len();
    let is_comp_node = |cc: usize| cc < n_top && eg[tops[cc]].comp;
    let mut ranks: Vec<usize> = comp_rank.iter().copied().collect(); ranks.sort_unstable(); ranks.dedup();
    let mut p = vec![0usize; n_id];
    let mut off = 0usize;
    for &rk in &ranks {
        let mem: Vec<usize> = (0..n_id).filter(|&cc| comp_rank[cc] == rk && !is_comp_node(cc)).collect();
        let m = mem.len();
        let mut loc = vec![usize::MAX; n_id];
        for (i, &cc) in mem.iter().enumerate() { loc[cc] = i; }
        let adj_l: Vec<Vec<(usize, i64)>> = mem.iter().map(|&cc| adj[cc].iter().filter(|(o, _)| loc[*o] != usize::MAX).map(|&(o, w)| (loc[o], w)).collect()).collect();
        let mut pos: Vec<usize> = (0..m).collect();
        for _it in 0..30 {
            let mut pl = vec![0usize; m];
            for (i, &cc) in pos.iter().enumerate() { pl[cc] = i; }
            let mut scored: Vec<(usize, f64)> = pos
                .iter()
                .map(|&cc| {
                    let mut s: i64 = 0;
                    let mut w_sum: i64 = 0;
                    for &(o, w) in &adj_l[cc] { s += pl[o] as i64 * w; w_sum += w; } // ganzzahlige Summen → exakt
                    (cc, if w_sum != 0 { s as f64 / w_sum as f64 } else { pl[cc] as f64 })
                })
                .collect();
            // sort stabil (Gleichstand = bisherige pos-Reihenfolge!)
            scored.sort_by(|a, b| a.1.partial_cmp(&b.1).expect("laneMLA: NaN-Schlüssel"));
            let np: Vec<usize> = scored.iter().map(|x| x.0).collect();
            let same = np == pos;
            pos = np;
            if same { break; }
        }
        for (i, &li) in pos.iter().enumerate() { p[mem[li]] = off + i; }
        for cc in 0..n_id { if comp_rank[cc] == rk && is_comp_node(cc) { p[cc] = off; } }   // Container: Lage seiner Gruppe
        off += m;
    }
    let pos_of_v: Vec<usize> = c_of.iter().map(|&cc| p[cc]).collect();
    let pos_of_top: Vec<i64> = (0..eg.len()).map(|gi| top_idx.get(&gi).map_or(-1, |&t| p[t] as i64)).collect();
    LaneMla { posOfV: pos_of_v, posOfTop: pos_of_top }
}
