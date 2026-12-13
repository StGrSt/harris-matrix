//! Späte Brücken-Adoption (seit v3.14.0, keine JS-Entsprechung): nach der Feinordnung wird ein Brücken-Knoten,
//! dessen Sichtkanten mehrheitlich in eine Lane führen, in seiner Zeile in diese Lane gesetzt, wenn die
//! Kreuzungen seiner eigenen Segmente (Kante×Kante, Kante×Wand) dadurch sinken. Rollen, Grobgraph, Sweeps und
//! Lane-Reihenfolge bleiben unangetastet — die Mehrheits-Adoption in der Zerlegung (decompose.rs, Stufe 2) kippte
//! über den Grobgraphen das globale Optimum (gemessen: an den adoptierten Kanten −30, anderswo +294 Kreuzungen).
//! Hier wirkt nur die Zeile des Knotens; alle anderen Zeilen und die Lane-Folge sind fix.

use crate::types::*;

/// Mehrheits-Lane eines Brücken-Vertex (Lane-Index in eg) nach Sichtkanten; None ohne strikte Mehrheit.
fn majority_lane(m: &Model, c: &C, lns: &Lns, v: usize) -> Option<usize> {
    let eg = &lns.eg;
    let lane_of_node = |n: usize| -> Option<usize> {
        let g = lns.grpOfE[n];
        if g < 0 { return None; }
        let g = top_in_comp(eg, g);                       // Lane, nicht der Komponenten-Container
        if eg[g as usize].lane { Some(g as usize) } else { None }
    };
    let mut cnt: Vec<(usize, u32)> = Vec::new();
    let mut total = 0u32;
    for &[a, b] in m.E.iter() {
        let (va, vb) = (c.graph.vOf[a], c.graph.vOf[b]);
        let other = if va == v && vb != v { b } else if vb == v && va != v { a } else { continue };
        if let Some(l) = lane_of_node(other) {
            total += 1;
            if let Some(t) = cnt.iter_mut().find(|t| t.0 == l) { t.1 += 1; } else { cnt.push((l, 1)); }
        }
    }
    let &(l, n) = cnt.iter().max_by_key(|t| t.1)?;
    if 2 * n > total { Some(l) } else { None }
}

/// Kreuzungen der Segmente von `ei`, wenn `ei` in seiner Zeile den Rang `p` hätte (Ränge der übrigen ohne `ei`).
fn cost_at(ent: &Ent, pos: &[f64], ei: usize, p: f64, segs_up: &[usize], segs_dn: &[usize],
           edge_by_gap: &[Vec<usize>], wall_by_gap: &[Vec<usize>]) -> i64 {
    let lay = ent.ents[ei].lay;
    let mut t = 0i64;
    for (mine, g, up) in [(segs_up, lay as i64 - 1, true), (segs_dn, lay as i64, false)] {
        if g < 0 || g as usize >= edge_by_gap.len() { continue; }
        for &s in mine {
            let other_end = if up { ent.segs[s].u } else { ent.segs[s].v };
            let q = pos[other_end];
            for list in [&edge_by_gap[g as usize], &wall_by_gap[g as usize]] {
                for &o in list {
                    let so = &ent.segs[o];
                    if so.u == ei || so.v == ei { continue; }
                    // a in Zeile lay, b in der Nachbarzeile
                    let (a, b) = if up { (pos[so.v], pos[so.u]) } else { (pos[so.u], pos[so.v]) };
                    if (p - a) * (q - b) < 0.0 { t += 1; }
                }
            }
        }
    }
    t
}

/// Rückgabe: Zahl der versetzten Knoten. Ändert `fin.order/pos/cross/crossGap`, `ent.ents[].owner`, `ent.vGrp`.
pub fn adopt_bridges(m: &Model, c: &C, ras: &Ras, ent: &mut Ent, lns: &Lns, d: &D, fin: &mut Fin) -> usize {
    let l = ras.L;
    let gaps = std::cmp::max(1, l as i64 - 1) as usize;
    let mut edge_by_gap: Vec<Vec<usize>> = (0..gaps).map(|_| Vec::new()).collect();
    let mut wall_by_gap: Vec<Vec<usize>> = (0..gaps).map(|_| Vec::new()).collect();
    for (si, s) in ent.segs.iter().enumerate() {
        if s.lay < 0 || (s.lay as usize) >= gaps { continue; }
        if s.edge { edge_by_gap[s.lay as usize].push(si); } else { wall_by_gap[s.lay as usize].push(si); }
    }
    let mut pos: Vec<f64> = vec![0.0; ent.NE];
    for row in &fin.order { for (i, &e) in row.iter().enumerate() { pos[e] = i as f64; } }
    let mut moved = 0usize;
    let mut touched: Vec<usize> = Vec::new();
    for v in 0..c.graph.V {
        if d.kind[v] != "bridge" || c.graph.verts[v].len() != 1 { continue; }
        let n = c.graph.verts[v][0];
        if n < c.zgOf.len() && c.zgOf[n] >= 0 { continue; }                       // Zeitgleich-Klasse: Zeile ist gruppiert
        let ei = ent.entOfV[v];
        let ow = ent.ents[ei].owner;
        if ent.ents[ei].kind != "v" || !(ow < 0 || lns.eg[ow as usize].comp) { continue; }   // Komponenten-Container = Rinne
        let Some(lane) = majority_lane(m, c, lns, v) else { continue };
        let Some(b) = ent.gBorder[lane].as_ref() else { continue };
        let lay = ent.ents[ei].lay;
        if lay < b.a || lay > b.b { continue; }                                     // Lane hat hier keine Wände
        let (bl, br) = (b.bl[lay - b.a], b.br[lay - b.a]);
        let row = fin.order[lay].clone();
        let (Some(ibl), Some(ibr)) = (row.iter().position(|&e| e == bl), row.iter().position(|&e| e == br)) else { continue };
        if ibl >= ibr { continue; }
        let cur = row.iter().position(|&e| e == ei).expect("Entity nicht in Zeile");
        /* Ränge ohne ei */
        for (i, &e) in row.iter().enumerate() { pos[e] = if i > cur { (i - 1) as f64 } else { i as f64 }; }
        let segs_up: Vec<usize> = ent.segs.iter().enumerate().filter(|(_, s)| s.edge && s.v == ei).map(|(i, _)| i).collect();
        let segs_dn: Vec<usize> = ent.segs.iter().enumerate().filter(|(_, s)| s.edge && s.u == ei).map(|(i, _)| i).collect();
        let cost_cur = cost_at(ent, &pos, ei, cur as f64 - 0.5, &segs_up, &segs_dn, &edge_by_gap, &wall_by_gap);
        /* Kandidaten: Lücken zwischen bl und br auf Tiefe 0 (nicht in Kind-Containern) */
        let mut best: Option<(i64, usize)> = None;
        let mut depth = 0i32;
        for i in ibl + 1..=ibr {
            let prev = row[i - 1];
            if prev != bl {
                let k = ent.ents[prev].kind.as_str();
                if k == "bl" { depth += 1; } else if k == "br" { depth -= 1; }
            }
            if depth != 0 || prev == ei { continue; }
            if i == cur || i == cur + 1 { continue; }
            // Einfügen vor row[i]: Rang = Zahl der Entities davor (ohne ei)
            let rank = if i > cur { (i - 1) as f64 } else { i as f64 };
            let cst = cost_at(ent, &pos, ei, rank - 0.5, &segs_up, &segs_dn, &edge_by_gap, &wall_by_gap);
            if best.map_or(true, |(bc, _)| cst < bc) { best = Some((cst, i)); }
        }
        let accept = match best { Some((bc, _)) => bc < cost_cur, None => false };
        if !accept { for (i, &e) in row.iter().enumerate() { pos[e] = i as f64; } continue; }
        let ins = best.unwrap().1;
        let mut nr: Vec<usize> = row.iter().copied().filter(|&e| e != ei).collect();
        let at = if ins > cur { ins - 1 } else { ins };
        nr.insert(at, ei);
        for (i, &e) in nr.iter().enumerate() { pos[e] = i as f64; }
        fin.order[lay] = nr;
        ent.ents[ei].owner = lane as i64;
        ent.vGrp[v] = lane as i64;
        moved += 1;
        touched.push(lay);
    }
    if moved > 0 {
        /* Fin.pos und Kreuzungszahlen nachführen (wie refine::done: Ränge pos·portK + Port) */
        for row in &fin.order { for (i, &e) in row.iter().enumerate() { fin.pos[e] = i as i32; } }
        let pk: i64 = if ent.portK != 0 { ent.portK as i64 } else { 1 };
        let r_u = |s: &EntSeg| fin.pos[s.u] as i64 * pk + s.e.map_or(0, |e| ent.portU[e] as i64);
        let r_v = |s: &EntSeg| fin.pos[s.v] as i64 * pk + s.e.map_or(0, |e| ent.portV[e] as i64);
        touched.sort_unstable(); touched.dedup();
        let mut gs: Vec<usize> = Vec::new();
        for &k in &touched { if k >= 1 { gs.push(k - 1); } if k < gaps { gs.push(k); } }
        gs.sort_unstable(); gs.dedup();
        let mut new_gap: Vec<(usize, i64)> = Vec::new();
        for g in gs {
            let list = &edge_by_gap[g];
            let mut t = 0i64;
            for i in 0..list.len() {
                let (ui, vi) = (r_u(&ent.segs[list[i]]), r_v(&ent.segs[list[i]]));
                for j in i + 1..list.len() {
                    if (ui - r_u(&ent.segs[list[j]])) * (vi - r_v(&ent.segs[list[j]])) < 0 { t += 1; }
                }
            }
            new_gap.push((g, t));
        }
        for (g, t) in new_gap { if g < fin.crossGap.len() { fin.crossGap[g] = t; } }
        fin.cross = fin.crossGap.iter().sum();
    }
    moved
}
