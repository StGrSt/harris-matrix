//! Zeitlosgruppen (seit v4.6.0, keine JS-Entsprechung): undatierte Knoten, die aus dem Lückenband zwischen zwei
//! Perioden in ein datiertes Band rücken und dort als Rahmen mit weißem Hintergrund gezeichnet werden (die Band-Lage
//! macht keine Datierungsaussage). Modell: eine Gruppe mit `ModelGroup.zeitlos` (model.rs: Eingabe `project.zeitlos`;
//! hier: Automatik `zeitlosAuto`), Raster: effektive Einheit = gewählte Periode (`period_candidates`), Geometrie:
//! `G.rects[].zeitlos`. Alles Weitere (Lane, Ordnung, Wände, R4/R11) läuft wie bei einer Gruppe.

#![allow(non_snake_case)]

use crate::jscoll::JsSet;
use crate::types::*;

fn in_zeitlos(m: &Model, v: usize) -> bool { let g = m.grpOf[v]; g >= 0 && m.groups[g as usize].zeitlos.is_some() }

/// Option `zeitlosAuto`: alle nach der Hülle undatierten Knoten (`h.eff` None, ohne eigene Einheit), die in keiner
/// Zeitlosgruppe liegen, werden Zeitlosgruppen — je Zusammenhangskomponente (Kanten des Modells, Zeitgleich-Klassen des
/// Rechengraphen) innerhalb desselben Containers eine; Komponenten ohne Kante zu einem datierten Vertex bleiben im
/// Lückenband (keine Periode wählbar). Mitglieder sortiert nach Knotenindex, Namen „Zeitlos n". Liefert die Zahl der
/// neuen Gruppen.
pub fn auto_groups(m: &mut Model, h: &H, c: &Ctr) -> usize {
    let n = m.N;
    let mut cand = vec![false; n];
    for v in 0..c.V {
        if h.eff[v].is_some() { continue; }
        for &x in &c.verts[v] { if m.unit[x].is_none() && !in_zeitlos(m, x) { cand[x] = true; } }
    }
    let mut adj: Vec<Vec<usize>> = vec![Vec::new(); n];
    let mut dated_nb = vec![false; n];                              // Kante zu einem datierten Vertex
    for &[a, b] in &m.E {
        if cand[a] && cand[b] { if m.grpOf[a] == m.grpOf[b] { adj[a].push(b); adj[b].push(a); } continue; }
        if cand[a] && h.eff[c.vOf[b]].is_some() { dated_nb[a] = true; }
        if cand[b] && h.eff[c.vOf[a]].is_some() { dated_nb[b] = true; }
    }
    for v in 0..c.V { let vs = &c.verts[v]; for w in vs.windows(2) {
        if cand[w[0]] && cand[w[1]] && m.grpOf[w[0]] == m.grpOf[w[1]] { adj[w[0]].push(w[1]); adj[w[1]].push(w[0]); } } }
    let mut seen = vec![false; n]; let mut made = 0usize;
    for s in 0..n {
        if !cand[s] || seen[s] { continue; }
        let mut mem = vec![s]; seen[s] = true; let mut st = vec![s];
        while let Some(x) = st.pop() { for &y in &adj[x] { if !seen[y] { seen[y] = true; mem.push(y); st.push(y); } } }
        if !mem.iter().any(|&v| dated_nb[v]) { continue; }
        mem.sort_unstable();
        let parent = m.grpOf[s];
        let gi = m.groups.len(); made += 1;
        m.groups.push(ModelGroup { id: JsPrim::Null, name: format!("Zeitlos {}", made), color: None, parent, members: mem.clone(),
                                   children: Vec::new(), minW: 0.0, gphases: Vec::new(), zeitlos: Some(Zeitlos { period: None, auto: true }) });
        if parent >= 0 { m.groups[parent as usize].children.push(gi); }
        for &v in &mem { m.grpOf[v] = gi as i64; }
    }
    made
}

/// Kandidaten-Perioden einer Zeitlosgruppe `gi`: Vorgabe `period`, sonst Perioden datierter Nachbar-Vertices (`eff`
/// nach der Hülle) nach Zahl der Kanten absteigend, bei Gleichstand die jüngere (kleinerer Index). Leer = keine Wahl.
pub fn period_candidates(m: &Model, c: &Ctr, eff: &[Option<Unit>], gi: usize) -> Vec<usize> {
    let g = &m.groups[gi];
    if let Some(z) = &g.zeitlos { if let Some(p) = z.period { return vec![p]; } }
    let mut mem_v: JsSet<usize> = JsSet::new(); for &n in &g.members { mem_v.add(c.vOf[n]); }
    let mut cnt: Vec<usize> = vec![0; m.periods.len()];
    for &[a, b] in &c.vE { for (x, y) in [(a, b), (b, a)] {
        if mem_v.has(&x) && !mem_v.has(&y) { if let Some(u) = &eff[y] { cnt[u.p] += 1; } } } }
    let mut ps: Vec<usize> = (0..m.periods.len()).filter(|&p| cnt[p] > 0).collect();
    ps.sort_by(|&a, &b| cnt[b].cmp(&cnt[a]).then(a.cmp(&b)));
    ps
}
