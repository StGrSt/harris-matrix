//! Port von src/xcoordsBK.js (v3.1.1) — bitidentisch.
//!
//! Identitäts-/Reihenfolge-Stellen: `adj`/`indeg` Maps in Root-Reihenfolge (v aufsteigend)
//! → Queue aus der `indeg`-Iteration + `q.pop()` (LIFO) → Besuchsreihenfolge bestimmt `from` bei
//! Gleichstand; `for(const [r,x] of xr)` erstes Maximum in Einfügefolge; pred/cpar/comps Maps in
//! Root-Reihenfolge. Hier: Maps als Vektoren über Entities + Root-Liste in aufsteigender Folge
//! (= Einfügefolge, da alle Roots in einer Schleife v=0..NE eingefügt werden).

#![allow(non_snake_case)]

use crate::constants::*;
use crate::jscoll::JsMap;
use crate::jsmath::{js_max, js_min, js_number_to_string, js_round};
use crate::types::*;
use crate::xcoords::{apply_min_widths, layer_needs, layer_y, w_of, tighten_walls, frames_from_walls};
use std::collections::HashSet;

/* ── Stufe „X-Koordinaten": Brandes–Köpf ───────────────────────────────
   Horizontal Coordinate Assignment nach Brandes & Köpf (2001), portiert
   auf die Entity-Struktur: ausgerichtet werden Knoten-, Dummy- UND
   Rahmen-Rand-Ketten (bl/br laufen als innere Segmente mit — die Ränder
   bleiben dadurch senkrecht, die Rahmen-Geometrie folgt aus ihnen).
   Vier Läufe (oben/unten × links/rechts), Typ-1-Konflikte markiert,
   Blöcke kompaktiert, Ergebnis = Median der vier Zuweisungen. Die
   Reihenfolge je Ebene bleibt exakt erhalten (Kreuzungszahl unberührt);
   Trennabstände: GX zwischen Inhalten, PADG an Rahmen-Rändern. */

/// Ergebnis von `compact()` (xcoordsBK.js:145): Maps über Roots als Vektoren über Entities,
/// `roots` = Schlüsselfolge von `adj`/`indeg`/`xr` (Einfügefolge = v aufsteigend).
struct Compact {
    roots: Vec<usize>,
    /// `adj.get(r)`: Nachfolger (rw, sep) — nur für Roots belegt
    adj: Vec<Vec<(usize, f64)>>,
    xr: Vec<f64>,
    /// `from.get(r)` (undefined → None)
    from: Vec<Option<usize>>,
    W: f64,
    top: i64,
    acyclic: bool,
}

/// `xcoordsBK(m, C, Ras, Ent, Ord, Lns, o)` — xcoordsBK.js:10-347. `Ord` = Etappe-3-Stand (`Fin`);
/// `log` = `o.log` (Splitting-/BK-Lauf-Meldungen, nicht Teil der Bitidentität).
pub fn xcoords_bk(m: &Model, C: &C, Ras: &Ras, Ent: &Ent, Ord: &Fin, Lns: &Lns, o: &Params,
                  mut log: Option<&mut dyn FnMut(&str)>) -> Xc {
    let L = Ras.L; let ents = &Ent.ents; let NE = Ent.NE; let eg = &Lns.eg;
    let order = &Ord.order;
    let mut pos = vec![0i64; NE];
    for r in order { for (i, &ei) in r.iter().enumerate() { pos[ei] = i as i64; } }
    let wOf = |ei: usize| -> f64 { w_of(C, ents, ei) };
    let isBorder = |ei: usize| -> bool { let k = &ents[ei].kind; k == "bl" || k == "br" };
    /* Rand an Rand (geschachtelte oder benachbarte Rahmen) braucht mehr
       Abstand als Rand an Inhalt, sonst kleben die Rahmenlinien aneinander */
    let sep = |a: usize, b: usize| -> f64 {
        let ba = isBorder(a); let bb = isBorder(b);
        (wOf(a) + wOf(b)) / 2.0 + (if ba && bb { PADG + 10.0 } else if ba || bb { PADG + 2.0 } else { GX })
    };

    /* Nachbarn zwischen benachbarten Ebenen (Kanten-Segmente + Rand-Ketten) */
    let mut up: Vec<Vec<usize>> = vec![Vec::new(); NE]; let mut down: Vec<Vec<usize>> = vec![Vec::new(); NE];
    for s in &Ent.segs { up[s.v].push(s.u); down[s.u].push(s.v); }
    for v in 0..NE { up[v].sort_by(|&a, &b| pos[a].cmp(&pos[b])); down[v].sort_by(|&a, &b| pos[a].cmp(&pos[b])); }

    /* innere Segmente: Dummy→Dummy und Rand→Rand (gleiche Seite) */
    let isInner = |u: usize, v: usize| -> bool {
        let a = &ents[u].kind; let b = &ents[v].kind;
        (a == "d" && b == "d") || ((a == "bl" || a == "br") && a == b)
    };
    let mut innerUp = vec![-1i64; NE];
    for v in 0..NE { for &u in &up[v] { if isInner(u, v) { innerUp[v] = u as i64; } } }

    /* Typ-1-Konflikte: nicht-innere Segmente, die innere kreuzen.
       Rand-Vorrang (Typ 2): Rand-Segmente werden NIE markiert — die Ränder
       müssen senkrecht bleiben (Rahmen-Geometrie = min/max über die Kette,
       Regel 4). Kreuzt eine Dummy-Kette einen Rand, wird stattdessen das
       Dummy-Segment markiert und die Dummy-Kette knickt. Rand-Ketten
       untereinander kreuzen sich in einer gültigen Ordnung nicht. */
    let mut marked: HashSet<(usize, usize)> = HashSet::new();   // mkey(u,v) = u+'·'+v, u = obere Seite (nur has/add)
    let isBSeg = |u: usize, v: usize| -> bool { isBorder(u) && isBorder(v) };
    for k in 0..L { if k + 1 >= L { break; }
        let row1 = &order[k + 1];
        let mut k0: i64 = 0; let mut l = 0usize;
        for l1 in 0..row1.len() {
            let v = row1[l1];
            let iu = innerUp[v];
            if l1 == row1.len() - 1 || iu >= 0 {
                let k1: i64 = if iu >= 0 { pos[iu as usize] } else { order[k].len() as i64 - 1 };
                while l <= l1 {
                    let w = row1[l];
                    for &u in &up[w] {
                        if (pos[u] < k0 || pos[u] > k1) && !isBSeg(u, w) { marked.insert((u, w)); }
                    }
                    l += 1;
                }
                k0 = k1;
            }
        }
        /* alles markieren, was ein Rand-Segment kreuzt (auch andere innere) */
        let mut bseg: Vec<(usize, usize)> = Vec::new(); let mut oseg: Vec<(usize, usize)> = Vec::new();
        for &w in row1 { for &u in &up[w] { if isBSeg(u, w) { bseg.push((u, w)); } else { oseg.push((u, w)); } } }
        for &(ub, wb) in &bseg { for &(u2, w2) in &oseg {
            if (pos[u2] - pos[ub]) * (pos[w2] - pos[wb]) < 0 { marked.insert((u2, w2)); }
        } }
    }

    /* Ein Lauf: vertUp = Ausrichtung an oberen Nachbarn (Ebenen abwärts),
       hLeft = Durchlauf von links. Rückgabe: x je Entität. */
    let pass = |vertUp: bool, hLeft: bool, log: &mut Option<&mut dyn FnMut(&str)>| -> Vec<f64> {
        let mut root: Vec<usize> = (0..NE).collect(); let mut align: Vec<usize> = (0..NE).collect();
        let ks: Vec<usize> = if vertUp { (0..L).collect() } else { (0..L).rev().collect() };
        for &k in &ks {
            let row = &order[k];
            let mut r: i64 = if hLeft { -1 } else { i64::MAX };   // -1 / Infinity
            let idxs: Vec<usize> = if hLeft { (0..row.len()).collect() } else { (0..row.len()).rev().collect() };
            for &i in &idxs {
                let v = row[i];
                if align[v] != v { continue; }
                let nbs = if vertUp { &up[v] } else { &down[v] };
                if nbs.is_empty() { continue; }
                let d = nbs.len();
                let med = [(d - 1) / 2, d / 2];   // [floor((d−1)/2), ceil((d−1)/2)]
                let mis: [usize; 2] = if hLeft { med } else { [med[1], med[0]] };
                for &mi in &mis {
                    if align[v] != v { break; }
                    let u = nbs[mi];
                    let key = if vertUp { (u, v) } else { (v, u) };
                    if marked.contains(&key) { continue; }
                    if if hLeft { r < pos[u] } else { r > pos[u] } {
                        align[u] = v; root[v] = root[u]; align[v] = root[v]; r = pos[u];
                    }
                }
            }
        }
        /* Kompaktierung: Ausrichtungen kreuzen sich nicht, die Blöcke bilden
           unter „links-von" (Nachbarpaare je Ebene) also einen DAG; x =
           längster Pfad darin = linksbündige Lösung. Ersetzt die sink/shift-
           Klassen aus dem Paper — deren Verschiebungen akkumulieren nicht
           über Klassenketten (bekanntes Erratum) und lieferten infeasible
           Läufe. hLeft=false läuft gespiegelt und negiert am Ende. */
        let compact = |root: &[usize]| -> Compact {
            let mut roots: Vec<usize> = Vec::new();
            let mut adj: Vec<Vec<(usize, f64)>> = vec![Vec::new(); NE];
            let mut indeg: Vec<i64> = vec![0; NE];
            for v in 0..NE { if root[v] == v { roots.push(v); } }
            for row in order {
                let seq: Vec<usize> = if hLeft { row.clone() } else { row.iter().rev().copied().collect() };
                for i in 0..seq.len() { if i + 1 >= seq.len() { break; }
                    let rp = root[seq[i]]; let rw = root[seq[i + 1]];
                    if rp == rw { continue; }
                    adj[rp].push((rw, sep(seq[i], seq[i + 1])));
                    indeg[rw] += 1;
                }
            }
            let mut xr: Vec<f64> = vec![0.0; NE]; let mut from: Vec<Option<usize>> = vec![None; NE];
            let mut q: Vec<usize> = Vec::new();
            for &r in &roots { if indeg[r] == 0 { q.push(r); } }   // `for(const [r,d] of indeg)` in Root-Folge
            let mut done = 0usize;
            while let Some(r) = q.pop() {   // LIFO
                done += 1;
                for j in 0..adj[r].len() {
                    let (w, s) = adj[r][j];
                    if xr[w] < xr[r] + s { xr[w] = xr[r] + s; from[w] = Some(r); }
                    indeg[w] -= 1;
                    if indeg[w] == 0 { q.push(w); }
                }
            }
            if done < roots.len() {                 // Zyklus (kreuzende Blöcke) —
                for _it in 0..roots.len() {         // sollte nicht auftreten; Rest
                    let mut ch = false;             // per Fixpunkt relaxieren
                    for row in order {
                        let seq: Vec<usize> = if hLeft { row.clone() } else { row.iter().rev().copied().collect() };
                        for i in 0..seq.len() { if i + 1 >= seq.len() { break; }
                            let rp = root[seq[i]]; let rw = root[seq[i + 1]];
                            if rp == rw { continue; }
                            let s = sep(seq[i], seq[i + 1]);
                            if xr[rw] < xr[rp] + s - 1e-9 {
                                xr[rw] = xr[rp] + s; from[rw] = Some(rp); ch = true; }
                        }
                    }
                    if !ch { break; }
                }
            }
            let mut W = f64::NEG_INFINITY; let mut top: i64 = -1;
            for &r in &roots { if xr[r] > W { W = xr[r]; top = r as i64; } }   // erstes Maximum in Einfügefolge
            let acyclic = done == roots.len();
            Compact { roots, adj, xr, from, W, top, acyclic }
        };

        /* Haltlose Rand-Blöcke nachziehen: der längste Pfad setzt jeden Block
           ohne Vorgänger an den Rand der Laufrichtung. Steht ein Block in ALLEN
           seinen Ebenen am Zeilenende (Brücke mit Dummy-Kette, nichts rechts
           davon), hält ihn im rechtsgepackten Lauf nur der Zeichnungsrand; der
           Median mit den linksgepackten Läufen landet dann mitten im Leeren
           (Tune800: 1280 bei 5805 statt neben seinem Nachbarn bei 3936). Der
           Rand ist aber kein Nachbar. Deshalb: Komponenten straff gekoppelter
           Blöcke (Abstand exakt sep), in die keine Bedingung von außen
           hineinführt, rücken als Ganzes so weit zu ihren Nachfolgern, bis sie
           an einem anliegen; dann verschmelzen sie mit dessen Komponente und
           der Test wiederholt sich. Komponenten mit irgendeinem echten
           Vorgänger (auch mit Luft) bleiben, wo der längste Pfad sie gesetzt
           hat — Standardfall unverändert. Bedingungen und Breite bleiben
           gewahrt (Verschub höchstens bis zum Anliegen); W/top/from des
           kritischen Pfads ändern sich nicht, darum einmal je Lauf nach dem
           Splitting statt in jeder Kompaktierung. */
        let pull_loose = |res: &mut Compact| -> usize {
            let roots = res.roots.clone();
            let adj = &res.adj;
            let xr = &mut res.xr;
            let mut pred: Vec<Vec<(usize, f64)>> = vec![Vec::new(); NE];
            for &r in &roots { for &(w, s) in &adj[r] { pred[w].push((r, s)); } }
            let mut cpar: Vec<usize> = (0..NE).collect();   // cpar.set(r,r) für alle Roots
            fn cfind(cpar: &mut [usize], mut r: usize) -> usize {
                while cpar[r] != r { cpar[r] = cpar[cpar[r]]; r = cpar[r]; } r
            }
            fn cunion(cpar: &mut [usize], a: usize, b: usize) {
                let a = cfind(cpar, a); let b = cfind(cpar, b); if a != b { cpar[a] = b; }
            }
            let tight = |xr: &[f64], r: usize, w: usize, s: f64| -> bool { (xr[w] - (xr[r] + s)).abs() < 1e-9 };
            for &r in &roots { for &(w, s) in &adj[r] { if tight(xr, r, w, s) { cunion(&mut cpar, r, w); } } }
            let mut nMoved = 0usize;
            let mut moved = true; let mut guard = 0usize;
            while moved && guard < roots.len() {
                moved = false;
                let mut comps: JsMap<usize, Vec<usize>> = JsMap::new();
                for &r in &roots { let c = cfind(&mut cpar, r); comps.entry_or_insert_with(c, Vec::new).push(r); }
                for (&c, mem) in comps.iter() {
                    /* nur Komponenten ohne Vorgänger von außen — und ohne Senke: ein
                       Block ohne jeden Nachfolger steht am fernen Zeilenende, ihn
                       mitzuziehen verbreiterte die Zeichnung (max > W) */
                    let mut src = true;
                    for &r in mem {
                        if adj[r].is_empty() { src = false; break; }
                        for &(p, _) in &pred[r] { if cfind(&mut cpar, p) != c { src = false; break; } }
                        if !src { break; }
                    }
                    if !src { continue; }
                    let mut slack = f64::INFINITY;
                    for &r in mem { for &(w, s) in &adj[r] { if cfind(&mut cpar, w) != c { slack = js_min(slack, xr[w] - s - xr[r]); } } }
                    if !(slack > 1e-9) || slack == f64::INFINITY { continue; }
                    for &r in mem { xr[r] += slack; }
                    for &r in mem { for &(w, s) in &adj[r] { if tight(xr, r, w, s) { cunion(&mut cpar, r, w); } } }
                    moved = true; nMoved += mem.len();
                }
                guard += 1;
            }
            nMoved
        };

        /* Kritische-Ketten-Splitting: die Breite ist der längste Pfad im
           Block-DAG — er verkettet Constraints quer über die Ebenen, weil
           lange starre Säulen (v.a. Dummy-Ketten) in vielen Ebenen zugleich
           Nachbarn haben. Deshalb iterativ: kritischen Pfad zurückverfolgen,
           darauf den längsten Nicht-Wand-Block in der Mitte teilen (die Kette
           darf dort knicken; die Korridor-Glättung des Routings richtet sie
           lokal wieder aus), neu kompaktieren. Breite sinkt monoton; Wand-
           Ketten werden nie geteilt (Regel 4: Ränder bleiben senkrecht). */
        /* untere Schranke: die breiteste Einzelzeile — liegt die Kompaktierung
           nahe daran, ist die Breite echt (Zeileninhalt) und Splitting nur
           Knick ohne Gewinn */
        let mut rowLB = 0.0f64;
        for row in order { let mut s = 0.0f64;
            for i in 0..row.len() { if i + 1 >= row.len() { break; } s += sep(row[i], row[i + 1]); }
            rowLB = js_max(rowLB, s); }
        /* Splitting-Schleife mit schneller Kompaktierung (seit v3.6.1, Ergebnis identisch): Nachbarpaare
           und Abstände je Lauf einmal vorberechnet, Block-DAG als CSR in wiederverwendeten Puffern —
           gleiche Kantenfolge, gleiche LIFO-Folge, gleiche Gleitkomma-Operationen wie compact. Nur bei
           einem Zyklus (sollte nicht auftreten) rechnet compact selbst. Mitgliederlisten werden beim
           Teilen nachgeführt statt je Runde neu angelegt. Nach der Schleife einmal compact (für
           pull_loose und die Ausgabe) — derselbe Stand wie die letzte Kompaktierung der Schleife. */
        let pairs: Vec<(usize, usize, f64)> = {
            let mut v = Vec::new();
            for row in order { let n = row.len();
                for i in 0..n { if i + 1 >= n { break; }
                    let (a, b) = if hLeft { (row[i], row[i + 1]) } else { (row[n - 1 - i], row[n - 2 - i]) };
                    v.push((a, b, sep(a, b))); } }
            v };
        struct Fc { from: Vec<Option<usize>>, W: f64, top: i64 }
        let mut deg = vec![0usize; NE + 1]; let mut indeg = vec![0i64; NE]; let mut fill = vec![0usize; NE];
        let mut tgt: Vec<(usize, f64)> = vec![(0, 0.0); pairs.len()];
        let mut compact_fast = |root: &[usize]| -> Option<Fc> {
            for x in deg.iter_mut() { *x = 0; } for x in indeg.iter_mut() { *x = 0; }
            for &(a, b, _) in &pairs { let (rp, rw) = (root[a], root[b]); if rp == rw { continue; } deg[rp + 1] += 1; indeg[rw] += 1; }
            for v in 0..NE { deg[v + 1] += deg[v]; }
            for v in 0..NE { fill[v] = deg[v]; }
            for &(a, b, sp) in &pairs { let (rp, rw) = (root[a], root[b]); if rp == rw { continue; } tgt[fill[rp]] = (rw, sp); fill[rp] += 1; }
            let mut xr: Vec<f64> = vec![0.0; NE]; let mut from: Vec<Option<usize>> = vec![None; NE];
            let mut q: Vec<usize> = Vec::new(); let mut nroots = 0usize;
            for v in 0..NE { if root[v] == v { nroots += 1; if indeg[v] == 0 { q.push(v); } } }
            let mut done = 0usize;
            while let Some(r) = q.pop() {
                done += 1;
                for j in deg[r]..deg[r + 1] {
                    let (w, sp) = tgt[j];
                    if xr[w] < xr[r] + sp { xr[w] = xr[r] + sp; from[w] = Some(r); }
                    indeg[w] -= 1;
                    if indeg[w] == 0 { q.push(w); }
                }
            }
            if done < nroots { return None; }
            let mut W = f64::NEG_INFINITY; let mut top: i64 = -1;
            for v in 0..NE { if root[v] == v && xr[v] > W { W = xr[v]; top = v as i64; } }
            Some(Fc { from, W, top })
        };
        let mut res = compact(&root);
        let W0 = res.W;
        let mut cur = Fc { from: res.from.clone(), W: res.W, top: res.top };
        let mut members: Vec<Vec<usize>> = vec![Vec::new(); NE];
        for v in 0..NE { members[root[v]].push(v); }
        let mut it = 0usize; let mut idle = 0usize; let mut looped = false;
        while it < 400 && idle < 40 && cur.W > rowLB * 1.05 {
            let mut chain: Vec<usize> = Vec::new(); let mut seen: HashSet<usize> = HashSet::new();
            let mut r: Option<usize> = if cur.top >= 0 { Some(cur.top as usize) } else { None };
            while let Some(rr) = r { if seen.contains(&rr) { break; }
                seen.insert(rr); chain.push(rr); r = cur.from[rr]; }
            /* Schnitt nur an Dummy-Stellen: die Glättung richtet nur Dummy-Ketten
               wieder aus — ein Schnitt zwischen zwei Knoten bliebe als sichtbarer
               Versatz stehen (Einzelkind unter Einzeleltern muss senkrecht
               stehen). Reine Knoten-Blöcke werden darum nie geteilt (wie Wände);
               geschnitten wird an der mittennächsten Stelle mit Dummy-Nachbar. */
            let mut best: i64 = -1; let mut bestLen = 1usize; let mut bestCut: i64 = -1; let mut bestMem: Option<Vec<usize>> = None;  // längster Pfad-Block —
            for &r in &chain {                                  // EIN Split je Runde
                if isBorder(r) { continue; }                    // (Wände: nie teilen)
                let len = members[r].len();                     // hält die Knickzahl klein
                if len <= bestLen { continue; }
                let mut srt = members[r].clone();
                srt.sort_by(|&a, &b| if vertUp { ents[a].lay.cmp(&ents[b].lay) } else { ents[b].lay.cmp(&ents[a].lay) });
                let mut c: i64 = -1; let mut bd = f64::INFINITY;
                for i in 1..srt.len() {
                    if ents[srt[i - 1]].kind != "d" && ents[srt[i]].kind != "d" { continue; }
                    let d = ((i as f64) - (srt.len() as f64) / 2.0).abs();
                    if d < bd { bd = d; c = i as i64; }
                }
                if c < 0 { continue; }                          // reiner Knoten-Block
                bestLen = len; best = r as i64; bestCut = c; bestMem = Some(srt);
            }
            if best < 0 { break; }                              // nur Wände/Einzelne/Knoten-Blöcke — Breite echt nötig
            let mem = bestMem.unwrap(); let cut = bestCut as usize;
            align[mem[cut - 1]] = mem[0];                       // oberer Teil schließt den Zyklus
            let newRoot = mem[cut];
            for i in cut..mem.len() { root[mem[i]] = newRoot; }
            align[mem[mem.len() - 1]] = newRoot;                // unterer Teil wird eigener Block
            let br = best as usize;
            members[br].retain(|&v| root[v] == br);
            let mut nm: Vec<usize> = mem[cut..].to_vec(); nm.sort_unstable(); members[newRoot] = nm;
            looped = true;
            let res2 = match compact_fast(&root) {
                Some(f) => f,
                None => { let c = compact(&root); Fc { from: c.from, W: c.W, top: c.top } }
            };
            idle = if res2.W < cur.W - 1e-6 { 0 } else { idle + 1 };
            cur = res2;
            it += 1;
        }
        if looped { res = compact(&root); }
        if let Some(l) = log.as_deref_mut() {
            l(&format!("    Splitting: {} Runden, Breite {} → {} (Zeilen-Schranke {})", it,
                js_number_to_string(js_round(W0)), js_number_to_string(js_round(res.W)), js_number_to_string(js_round(rowLB))));
        }
        let nLoose = if res.acyclic { pull_loose(&mut res) } else { 0 };
        if nLoose != 0 { if let Some(l) = log.as_deref_mut() { l(&format!("    haltlose Rand-Blöcke nachgezogen: {}", nLoose)); } }
        let mut out = vec![0.0f64; NE];
        for v in 0..NE { out[v] = if hLeft { res.xr[root[v]] } else { -res.xr[root[v]] }; }
        out
    };

    let mut runs: Vec<Vec<f64>> = Vec::new();
    for (i, &(vu, hl)) in [(true, true), (true, false), (false, true), (false, false)].iter().enumerate() {
        let r = pass(vu, hl, &mut log);
        if let Some(l) = log.as_deref_mut() {
            l(&format!("  BK-Lauf {}/4 ({}/{}) fertig", i + 1, if vu { "oben" } else { "unten" }, if hl { "links" } else { "rechts" }));
        }
        runs.push(r);
    }
    /* Ausrichtung der vier Läufe am schmalsten, dann Median je Entität */
    let span = |xs: &[f64]| -> [f64; 2] {
        let mut lo = f64::INFINITY; let mut hi = f64::NEG_INFINITY;
        for v in 0..NE { lo = js_min(lo, xs[v] - wOf(v) / 2.0); hi = js_max(hi, xs[v] + wOf(v) / 2.0); }
        [lo, hi]
    };
    let spans: Vec<[f64; 2]> = runs.iter().map(|xs| span(xs)).collect();
    let mut sm = 0usize;
    for i in 1..4 { if spans[i][1] - spans[i][0] < spans[sm][1] - spans[sm][0] { sm = i; } }
    for (i, xs) in runs.iter_mut().enumerate() {
        let d = if i % 2 == 0 { spans[sm][0] - spans[i][0] }      // links ausgerichtete
                else { spans[sm][1] - spans[i][1] };               // rechts ausgerichtete
        for v in 0..NE { xs[v] += d; }
    }
    let mut X = vec![0.0f64; NE];
    for v in 0..NE {
        let mut vals = [runs[0][v], runs[1][v], runs[2][v], runs[3][v]];
        vals.sort_by(|a, b| a.partial_cmp(b).unwrap());   // PORT-RISK: `(a,b)=>a-b`; NaN nur bei leerem Graphen (W=-Infinity)
        X[v] = (vals[1] + vals[2]) / 2.0;
    }
    let mut mn = f64::INFINITY;
    for v in 0..NE { mn = js_min(mn, X[v] - wOf(v) / 2.0); }
    for v in 0..NE { X[v] += PAD - mn; }

    /* Wände nachziehen (gemeinsame Funktion seit v4.5.1, Verfahren unverändert) */
    tighten_walls(C, Ent, Ord, &mut X);

    /* Rahmen-Mindestbreite (groups[].minW, geometry.js): Wände und alles
       rechts davon nachrücken — nach dem Wände-Nachziehen, damit die
       Schranke nicht wieder unterschritten wird */
    apply_min_widths(Ent, Lns, &mut X);

    /* Rahmen-Geometrie aus den Rand-Ketten */
    let mut gX = vec![0.0f64; eg.len()]; let mut gW = vec![0.0f64; eg.len()];
    frames_from_walls(Ent, &X, &mut gX, &mut gW);

    /* Y je Ebene: wie in Stufe 8 klassisch — Extra-Abstand an Zellgrenzen,
       adaptiv mehr Raum bei vielen Kreuzungen (Markerabstand); mindestens
       die Beschriftungs-Reserven der Rahmen und Bänder (layerNeeds) */
    let need = layer_needs(m, Ras, Ent, Lns, o);
    let layerY = layer_y(Ras, &Ord.crossGap, &need);
    Xc { X, gX, gW, layerY }
}
