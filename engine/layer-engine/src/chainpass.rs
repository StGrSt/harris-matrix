//! Port von src/chainpass.js (v3.1.1) — bitidentisch bis 3.14.1; seit 3.15.0 Bündel-Maß im
//! Trunk-Modell mit x (s. Kommentar an `measure`), Ergebnis weicht vom JS ab.
//!
//! Identitäts-Stellen: `keys` Set (nur size) → HashSet mit typisiertem Schlüssel;
//! `t===s` Segment-Identität → Segment-Indizes; `saved`/`rows` elementweiser Vergleich (Zahlen).

#![allow(non_snake_case)]

use crate::types::*;

/* ── Ketten-Nachlauf (Option chainPass, Etappe 4, seit v2.2.0) ────────────
   Befund (ZgGross, 1061→1080+): die Ordnung legt eine Rinnen-Kette rechts
   an einer Lane vorbei, obwohl sie gerade unter ihrer Quelle laufen könnte.
   Im Kreuzungsmaß der Ordnung (geschichteter Graph, jede Kante einzeln)
   ist das ein Gleichstand — die gerade Säule kreuzte beide Beine eines
   Fächers, die das Routing (m1) aber als EINEN Verteil-Trunk zeichnet.
   Greedy Insertion und Feinordnung bewegen bei Gleichstand nichts.

   Der Nachlauf bewertet Dummy-Ketten mit dem Bündel-Maß der Zeichnung:
   · Kreuzungen mit mehreren Beinen desselben Fächers im ersten Kanal unter
     der Quelle zählen einmal (Verteil-Trunk), ebenso mit mehreren Zuläufen
     desselben Ziels im letzten Kanal darüber (Sammel-Trunk); alles andere
     (mittlere Kanäle, Einzelkanten, Rahmenwände) je Kreuzung eins.
   · Je Kette drei Kandidaten: aktuelle Lage, gerade unter der Quelle,
     gerade über dem Ziel. „Gerade" = je Zeile der Platz auf oberster
     Ebene (Rinne), der dem Ziel-x am nächsten liegt — x aus den bereits
     berechneten Koordinaten (Brandes–Köpf); liegt das x in einem Block,
     der Platz daneben. Blöcke (Lanes, Rahmen) werden nie betreten oder
     umsortiert, die Zeile bleibt ihre Liste, Zeitgleich-Zeilen exklusiv.
   · Nur Ketten, die in allen Zeilen in der Rinne laufen (kein Eigentümer);
     adoptierte Ketten in Lane-Hüllen bleiben unangetastet.
   · Angenommen wird, was das Bündel-Maß senkt; bei Gleichstand ein gerader
     Kandidat, wenn das reine Kreuzungsmaß nicht steigt (nur in Runde 1).
     Bis Fixpunkt, höchstens 3 Runden.
   Danach werden die x-Koordinaten (Etappe 4) auf der neuen Ordnung neu
   gerechnet; Fin.cross wird für R12 mitgezogen. Ohne die Option läuft
   nichts — bestehende Modi bleiben bitidentisch.
   Seit 3.15.0: Bündel-Maß = Trunk-Modell mit x (Kommentar an `measure`), Kandidaten-x auf den
   Rinnen-Platz geklemmt, Wächter raw-Zuwachs ≤ Trunk-Gewinn. */

#[derive(Clone, Copy)]
struct Measure { raw: i64, bundle: usize }

/// `chainPass(C, Ras, Ent, Fin, Xc, o)` — chainpass.js:28-139 (`o` ungenutzt, wie im JS).
pub fn chain_pass(C: &C, Ras: &Ras, Ent: &Ent, Lns: &Lns, Fin: &Fin, Xc: &Xc, _o: &Params) -> Fin {
    let L = Ras.L; let ents = &Ent.ents; let NE = Ent.NE; let segs = &Ent.segs; let chains = &Ent.chains;
    let X = &Xc.X;
    let mut order: Vec<Vec<usize>> = Fin.order.iter().map(|r| r.clone()).collect();
    let mut pos = vec![0i64; NE];
    fn sync_row(order: &[Vec<usize>], pos: &mut [i64], k: usize) { for (i, &ei) in order[k].iter().enumerate() { pos[ei] = i as i64; } }
    /* Port-Ränge wie in Ordnung und Feinordnung (entities.js, seit v2.3.1):
       Segment-Enden zählen mit pos·portK + Port — sonst wäre die hier
       berichtete Kreuzungszahl (Fin.cross/crossGap, R12-Referenz) bei
       zg contract kleiner als die der Feinordnung, ohne dass sich etwas bewegt */
    let PK: i64 = if Ent.portK != 0 { Ent.portK as i64 } else { 1 };   // `Ent.portK||1`
    let pU = &Ent.portU; let pV = &Ent.portV;
    let rU = |pos: &[i64], t: &EntSeg| -> i64 { pos[t.u] * PK + match t.e { Some(e) => pU[e] as i64, None => 0 } };
    let rV = |pos: &[i64], t: &EntSeg| -> i64 { pos[t.v] * PK + match t.e { Some(e) => pV[e] as i64, None => 0 } };
    for k in 0..L { sync_row(&order, &mut pos, k); }
    let NG = std::cmp::max(1, L as i64 - 1) as usize;
    let mut segsByGap: Vec<Vec<usize>> = vec![Vec::new(); NG];
    let mut edgeSegsByGap: Vec<Vec<usize>> = vec![Vec::new(); NG];
    for (si, s) in segs.iter().enumerate() {
        if s.lay < 0 || s.lay >= NG as i64 { continue; }
        segsByGap[s.lay as usize].push(si); if s.edge { edgeSegsByGap[s.lay as usize].push(si); }
    }
    let mut segsOfEdge: Vec<Vec<usize>> = vec![Vec::new(); C.graph.vE.len()];
    for (si, s) in segs.iter().enumerate() { if s.edge { segsOfEdge[s.e.unwrap()].push(si); } }   // PORT: Kanten-Segmente tragen e
    let mut outdeg = vec![0i64; C.graph.V]; let mut indeg = vec![0i64; C.graph.V];
    for &[a, b] in &C.graph.vE { outdeg[a] += 1; indeg[b] += 1; }
    let isV = |ei: usize| ents[ei].kind == "v";

    /* Trunk-Modell (seit 3.15.0): das Bündel-Maß
       zählte Inversionen im Geradlinien-Modell der Ordnung — eine Kette, die in der Ordnung rechts
       von 77 steht, deren x die x-Stufe aber nicht gerade ziehen kann, springt im Kanal und kreuzt
       gezeichnet den Verteil-Trunk (Säule im Spann des Fächers) UND das Bein zwischen beiden x;
       das Maß sah 0, der gerade Kandidat (1 Trunk-Kreuzung) verlor. Jetzt wird mit x gemessen:
       je Kanal ein Verteil-Trunk (Quelle mit Ausgangsgrad ≥ 2: Spanne über Quell-x und alle
       Bein-x) bzw. Sammel-Trunk (Ziel mit Eingangsgrad ≥ 2: Spanne über Ziel-x und die Ankünfte —
       reine Quellen direkt an ihrem x, Fächer-Quellen auf der Zielspalte), gekreuzt, wenn die
       obere (Verteil) bzw. untere (Sammel) Ketten-Säule strikt in der Spanne liegt, plus jedes Bein
       strikt zwischen oberem und unterem Ketten-x (Querstück eines Sprungs); Einzelkanten und
       Rahmenwände als Inversion in x. Gerade Kandidaten haben in allen Zeilen das Ziel-x; die
       aktuelle Lage ihr BK-x, nach einem Zug das Kandidaten-x (`xo`). `raw` bleibt die reine
       Inversionszählung der Ordnung (Gleichstandsregel). */
    struct Trunk { at: usize, lo: f64, hi: f64, legs: Vec<f64> }
    const XEPS: f64 = 0.5;
    let mut fansByGap: Vec<Vec<Trunk>> = (0..NG).map(|_| Vec::new()).collect();
    let mut samsByGap: Vec<Vec<Trunk>> = (0..NG).map(|_| Vec::new()).collect();
    let mut singlesByGap: Vec<Vec<usize>> = vec![Vec::new(); NG];   // Einzelkanten (weder Fächer- noch Sammel-Bein) + Wände
    let isFanSrc = |e: usize| isV(e) && outdeg[ents[e].v.unwrap()] >= 2;
    let isSamTgt = |e: usize| isV(e) && indeg[ents[e].v.unwrap()] >= 2;
    for g in 0..NG {
        let mut fi: std::collections::HashMap<usize, usize> = std::collections::HashMap::new();
        let mut si_: std::collections::HashMap<usize, usize> = std::collections::HashMap::new();
        for &ti in &segsByGap[g] {
            let t = &segs[ti];
            if !t.edge { singlesByGap[g].push(ti); continue; }
            let fan = isFanSrc(t.u); let sam = isSamTgt(t.v);
            if fan { let i = match fi.get(&t.u) { Some(&i) => i, None => { fansByGap[g].push(Trunk { at: t.u, lo: X[t.u], hi: X[t.u], legs: vec![] }); let i = fansByGap[g].len() - 1; fi.insert(t.u, i); i } };
                let f = &mut fansByGap[g][i]; let x = X[t.v]; f.lo = f.lo.min(x); f.hi = f.hi.max(x); f.legs.push(x); }
            if sam { let i = match si_.get(&t.v) { Some(&i) => i, None => { samsByGap[g].push(Trunk { at: t.v, lo: X[t.v], hi: X[t.v], legs: vec![] }); let i = samsByGap[g].len() - 1; si_.insert(t.v, i); i } };
                let f = &mut samsByGap[g][i]; let x = if fan { X[t.v] } else { X[t.u] }; f.lo = f.lo.min(x); f.hi = f.hi.max(x); f.legs.push(x); }
            if !fan && !sam { singlesByGap[g].push(ti); }
        }
    }
    let between = |legs: &[f64], a: f64, b: f64| -> usize { let (lo, hi) = (a.min(b), b.max(a)); legs.iter().filter(|&&x| x > lo + XEPS && x < hi - XEPS).count() };
    /* Kreuzungen der Kette ei: raw = Inversionen der Ordnung (Port-Ränge), bundle = Trunk-Modell mit x */
    let measure = |pos: &[i64], xo: &[f64], ei: usize| -> Measure {
        let mut raw = 0i64; let mut n = 0usize;
        for &si in &segsOfEdge[ei] {
            let s = &segs[si]; let g = s.lay as usize;   // PORT: Kandidaten-Ketten haben Segmente mit 0 ≤ lay < NG
            let pu = rU(pos, s); let pv = rV(pos, s);
            for &ti in &segsByGap[g] {
                let t = &segs[ti];
                if ti == si || (t.edge && t.e == Some(ei)) { continue; }
                if (pu - rU(pos, t)) * (pv - rV(pos, t)) < 0 { raw += 1; }
            }
            let (xu, xv) = (xo[s.u], xo[s.v]);
            for f in &fansByGap[g] { if f.at == s.u { continue; }                 // eigener Fächer (Quelle der Kette)
                if xu > f.lo + XEPS && xu < f.hi - XEPS { n += 1; } n += between(&f.legs, xu, xv); }
            for f in &samsByGap[g] { if f.at == s.v { continue; }                 // eigener Sammel-Trunk (Ziel der Kette)
                if xv > f.lo + XEPS && xv < f.hi - XEPS { n += 1; } n += between(&f.legs, xu, xv); }
            for &ti in &singlesByGap[g] { let t = &segs[ti];
                if ti == si || (t.edge && t.e == Some(ei)) { continue; }
                if (xu - xo[t.u]) * (xv - xo[t.v]) < 0.0 { n += 1; } }
        }
        Measure { raw, bundle: n }
    };

    /* Kandidaten-Zeile: Dummy d aus Zeile k entfernen und am Rinnen-Platz
       einsetzen, der x am nächsten liegt (Blöcke unbetreten) */
    let placeRow = |order: &[Vec<usize>], k: usize, d: usize, x: f64| -> Option<Vec<usize>> {
        let mut row: Vec<usize> = order[k].iter().copied().filter(|&e| e != d).collect();
        let mut depth: i64 = 0; let mut best: i64 = -1; let mut bestD = f64::INFINITY;
        let consider = |depth: i64, best: &mut i64, bestD: &mut f64, i: usize, lo: f64, hi: f64| {   // Slot i = vor row[i]
            if depth != 0 { return; }
            let dist = if x < lo { lo - x } else if x > hi { x - hi } else { 0.0 };
            if dist < *bestD - 1e-9 { *bestD = dist; *best = i as i64; }
        };
        for i in 0..=row.len() {
            let lo = if i > 0 { X[row[i - 1]] } else { f64::NEG_INFINITY };
            let hi = if i < row.len() { X[row[i]] } else { f64::INFINITY };
            consider(depth, &mut best, &mut bestD, i, lo, hi);
            if i < row.len() { let kd = &ents[row[i]].kind;
                if kd == "bl" { depth += 1; } else if kd == "br" { depth -= 1; } }
        }
        if best < 0 { return None; }
        row.insert(best as usize, d);
        Some(row)
    };
    let rinne = |ch: &Vec<usize>| ch.len() > 0 && ch.iter().all(|&d| { let o = ents[d].owner; o < 0 || Lns.eg[o as usize].comp });   // Komponenten-Container = Rinne

    let mut moved = 0usize; let mut rounds = 0usize; let mut bundleBefore = 0usize; let mut bundleAfter = 0usize;
    let mut cand: Vec<usize> = Vec::new();
    for (ei, ch) in chains.iter().enumerate() { if rinne(ch) { cand.push(ei); } }
    let mut xo: Vec<f64> = X.clone();                 // x je Entität fürs Trunk-Modell; bewegte Ketten: Kandidaten-x
    for &ei in &cand { bundleBefore += measure(&pos, &xo, ei).bundle; }
    for round in 0..3 {
        let mut any = false; rounds = round + 1;
        for &ei in &cand {
            let ch = &chains[ei];
            let [a, b] = C.graph.vE[ei];
            let cur = measure(&pos, &xo, ei);
            let saved: Vec<Vec<usize>> = ch.iter().map(|&d| order[ents[d].lay].clone()).collect();
            let savedX: Vec<f64> = ch.iter().map(|&d| xo[d]).collect();
            let mut bestRows: Option<Vec<Vec<usize>>> = None; let mut best = cur; let mut bestX: Vec<f64> = Vec::new();
            for x in [X[Ent.entOfV[a]], X[Ent.entOfV[b]]] {
                let rows: Vec<Option<Vec<usize>>> = ch.iter().map(|&d| placeRow(&order, ents[d].lay, d, x)).collect();
                if rows.iter().any(|r| r.is_none()) { continue; }
                let rows: Vec<Vec<usize>> = rows.into_iter().map(|r| r.unwrap()).collect();
                if rows.iter().enumerate().all(|(i, r)| r.iter().enumerate().all(|(j, &e)| saved[i].get(j) == Some(&e))) { continue; }   // = aktuelle Lage
                for (i, r) in rows.iter().enumerate() { let k = ents[ch[i]].lay; order[k] = r.clone(); sync_row(&order, &mut pos, k); }
                /* Kandidaten-x je Zeile: das Ziel-x, aber auf den tatsächlichen Rinnen-Platz geklemmt —
                   liegt das Ziel-x in einem Block, setzt placeRow den Dummy daneben, und das Maß muss
                   dort messen, nicht am Wunsch-x (sonst zählt es zu wenig: GenT1_1000 SA +1 442 Kreuzungen) */
                let xs: Vec<f64> = rows.iter().enumerate().map(|(i, r)| {
                    let idx = r.iter().position(|&e| e == ch[i]).unwrap();
                    /* Schranken nur aus Knoten/Wänden: Dummy-x sind nach der Ketten-Glättung (v3.12.0)
                       nicht ordnungstreu (GenT1_1000: Dummy bei 45 721 neben einem Knoten bei 10 580) —
                       BK setzt den Dummy aber zwischen seine Ordnungs-Nachbarn */
                    let lo = (0..idx).rev().map(|j| r[j]).find(|&e| ents[e].kind != "d").map_or(f64::NEG_INFINITY, |e| X[e]);
                    let hi = (idx + 1..r.len()).map(|j| r[j]).find(|&e| ents[e].kind != "d").map_or(f64::INFINITY, |e| X[e]);
                    if x > lo && x < hi { x } else if lo.is_finite() && hi.is_finite() && hi - lo < 2.0 * XEPS + 2.0 { (lo + hi) / 2.0 }
                    else if x <= lo { lo + XEPS + 1.0 } else { hi - XEPS - 1.0 } }).collect();
                for (i, &d) in ch.iter().enumerate() { xo[d] = xs[i]; }
                let mm = measure(&pos, &xo, ei);
                /* besser: Bündel-Maß sinkt; Gleichstand nur in Runde 1 und nur, wenn
                   noch kein Kandidat steht und das reine Maß nicht steigt */
                /* Wächter (3.15.0): das Trunk-Modell ist eine Näherung — steigt das reine Kreuzungsmaß der
                   Ordnung stärker, als das Trunk-Maß sinkt, traut der Nachlauf dem Zug nicht (GenT1_1000 SA:
                   Züge mit raw +500 gegen Trunk −1; Testfall: raw +1 gegen Trunk −1 → erlaubt) */
                let guarded = (mm.raw - cur.raw) <= (cur.bundle as i64 - mm.bundle as i64);
                let better = (mm.bundle < best.bundle && guarded)
                    || (round == 0 && bestRows.is_none() && mm.bundle == cur.bundle && mm.raw <= cur.raw);
                if better { bestRows = Some(rows); best = mm; bestX = xs; }
                for (i, r) in saved.iter().enumerate() { let k = ents[ch[i]].lay; order[k] = r.clone(); sync_row(&order, &mut pos, k); }
                for (i, &d) in ch.iter().enumerate() { xo[d] = savedX[i]; }
            }
            if let Some(bestRows) = bestRows {
                for (i, r) in bestRows.iter().enumerate() { let k = ents[ch[i]].lay; order[k] = r.clone(); sync_row(&order, &mut pos, k); }
                for (i, &d) in ch.iter().enumerate() { xo[d] = bestX[i]; }
                moved += 1; if best.bundle < cur.bundle { any = true; }
            }
        }
        if !any { break; }
    }
    for &ei in &cand { bundleAfter += measure(&pos, &xo, ei).bundle; }

    /* Kreuzungszahl je Rinne und gesamt wie in refine.js (reine Kanten-Zählung, Port-Ränge) */
    let mut crossGap = vec![0i64; NG];
    let mut cross = 0i64;
    for g in 0..L.saturating_sub(1) { let l = &edgeSegsByGap[g]; let mut t = 0i64;
        for i in 0..l.len() { for j in i + 1..l.len() {
            let (si, sj) = (&segs[l[i]], &segs[l[j]]);
            if (rU(&pos, si) - rU(&pos, sj)) * (rV(&pos, si) - rV(&pos, sj)) < 0 { t += 1; }
        } }
        crossGap[g] = t; cross += t; }
    Fin { order, pos: pos.iter().map(|&p| p as i32).collect(), cross, crossGap, moves: Fin.moves,
          chain: Some(ChainStats { chains: cand.len(), moved, rounds, bundleBefore, bundleAfter }), dummy: Fin.dummy.clone() }
}
