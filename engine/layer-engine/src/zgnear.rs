//! Klassennähe (seit v4.11.0, keine JS-Entsprechung): Mitglieder einer
//! Zeitgleich-Klasse (zg 'cell'/'cellEach'/'auto', eine Zeile) rücken nach der Feinordnung aufeinander zu, soweit
//! die Kreuzungszahl nicht steigt. Nebenkriterium der Ordnung: je Mitglied wird der Nachbar in Richtung der
//! Klassenmitte (Median der Positionen) getauscht, wenn der Tausch die Kreuzungen der beiden angrenzenden Rinnen
//! nicht erhöht (Port-Ränge wie Ordnung/Feinordnung), keine Rahmen- oder Lane-Wand überschritten wird (Container
//! bleiben, R4) und keine fremde Klasse verschränkt wird (R10). Bis zum Fixpunkt. Ein Mitglied im Rahmen seiner
//! Gruppe rückt so an den Rahmenrand, der den übrigen Mitgliedern zugewandt ist; über die Wand hinaus nicht.

#![allow(non_snake_case)]

use crate::types::*;

pub struct ZgNearStats { pub classes: usize, pub moves: usize }

pub fn zg_near(C: &C, Ras: &Ras, Ent: &Ent, Fin: &mut Fin) -> ZgNearStats {
    let ents = &Ent.ents; let segs = &Ent.segs; let L = Ras.L; let NE = Ent.NE;
    if C.zgMode != "cell" { return ZgNearStats { classes: 0, moves: 0 }; }
    let mut pos: Vec<i64> = vec![0; NE];
    for row in &Fin.order { for (i, &e) in row.iter().enumerate() { pos[e] = i as i64; } }
    let PK: i64 = if Ent.portK != 0 { Ent.portK as i64 } else { 1 };
    /* Segmente je Entität: nach unten (u = e) und nach oben (v = e) */
    let mut down: Vec<Vec<usize>> = vec![Vec::new(); NE]; let mut up: Vec<Vec<usize>> = vec![Vec::new(); NE];
    for (si, s) in segs.iter().enumerate() { if s.lay < 0 || s.lay as usize >= L { continue; } down[s.u].push(si); up[s.v].push(si); }
    let rU = |pos: &[i64], t: &EntSeg| -> i64 { pos[t.u] * PK + match t.e { Some(e) => Ent.portU[e] as i64, None => 0 } };
    let rV = |pos: &[i64], t: &EntSeg| -> i64 { pos[t.v] * PK + match t.e { Some(e) => Ent.portV[e] as i64, None => 0 } };
    /* Kreuzungsänderung, wenn e (links) und f (rechts, direkt benachbart) tauschen: nur Paare (Segment von e, Segment von f) */
    let delta = |pos: &[i64], e: usize, f: usize| -> i64 {
        let mut d = 0i64;
        for &a in &down[e] { for &b in &down[f] { let (va, vb) = (rV(pos, &segs[a]), rV(pos, &segs[b]));
            if va > vb { d -= 1; } else if va < vb { d += 1; } } }
        for &a in &up[e] { for &b in &up[f] { let (ua, ub) = (rU(pos, &segs[a]), rU(pos, &segs[b]));
            if ua > ub { d -= 1; } else if ua < ub { d += 1; } } }
        d
    };
    let zg_of_ent = |e: usize| -> i64 { if ents[e].kind == "v" { C.zgOf[C.graph.verts[ents[e].v.unwrap()][0]] } else { -1 } };
    let is_wall = |e: usize| ents[e].kind == "bl" || ents[e].kind == "br";
    /* R10: keine zwei Klassen verschränkt in der Zeile */
    let row_ok = |row: &[usize]| -> bool {
        let mut first: Vec<(i64, usize)> = Vec::new(); let mut last: Vec<(i64, usize)> = Vec::new();
        for (i, &e) in row.iter().enumerate() { let c = zg_of_ent(e); if c < 0 { continue; }
            if !first.iter().any(|x| x.0 == c) { first.push((c, i)); last.push((c, i)); } else { for x in last.iter_mut() { if x.0 == c { x.1 = i; } } } }
        for a in 0..first.len() { for b in a + 1..first.len() {
            let (fa, la) = (first[a].1, last[a].1); let (fb, lb) = (first[b].1, last[b].1);
            if fa < lb && fb < la { return false; } } }
        true
    };
    let mut moves = 0usize; let mut classes = 0usize;
    for cl in C.zgClasses.iter() {
        let mem: Vec<usize> = cl.iter().map(|&v| Ent.entOfV[v]).collect();
        if mem.len() < 2 { continue; }
        let k = ents[mem[0]].lay; if mem.iter().any(|&e| ents[e].lay != k) { continue; }
        classes += 1;
        loop {
            let mut any = false;
            let mut ps: Vec<i64> = mem.iter().map(|&e| pos[e]).collect(); ps.sort();
            let center = ps[ps.len() / 2];
            let mut order_m: Vec<usize> = mem.clone(); order_m.sort_by_key(|&e| (pos[e] - center).abs());
            for &e in order_m.iter().rev() {                      // weit entfernte zuerst
                let p = pos[e]; if p == center { continue; }
                let dir: i64 = if p < center { 1 } else { -1 };
                let q = p + dir; let row = &Fin.order[k];
                if q < 0 || q as usize >= row.len() { continue; }
                let f = row[q as usize];
                if is_wall(f) || zg_of_ent(f) == zg_of_ent(e) { continue; }
                let (l, r) = if dir > 0 { (e, f) } else { (f, e) };
                if delta(&pos, l, r) > 0 { continue; }
                let mut nrow = row.clone(); nrow.swap(p as usize, q as usize);
                if !row_ok(&nrow) { continue; }
                Fin.order[k] = nrow; pos[e] = q; pos[f] = p; moves += 1; any = true;
            }
            if !any { break; }
        }
    }
    if moves > 0 {
        /* Kreuzungszahl je Rinne neu (wie refine/chainpass) */
        let NG = std::cmp::max(1, L.saturating_sub(1));
        let mut cg = vec![0i64; NG]; let mut cross = 0i64;
        let mut by_gap: Vec<Vec<usize>> = vec![Vec::new(); NG];
        for (si, s) in segs.iter().enumerate() { if s.edge && s.lay >= 0 && (s.lay as usize) < NG { by_gap[s.lay as usize].push(si); } }
        for g in 0..NG { let l = &by_gap[g]; let mut t = 0i64;
            for i in 0..l.len() { for j in i + 1..l.len() { let (a, b) = (&segs[l[i]], &segs[l[j]]);
                if (rU(&pos, a) - rU(&pos, b)) * (rV(&pos, a) - rV(&pos, b)) < 0 { t += 1; } } }
            cg[g] = t; cross += t; }
        Fin.crossGap = cg; Fin.cross = cross;
        Fin.pos = pos.iter().map(|&p| p as i32).collect();
    }
    ZgNearStats { classes, moves }
}
