//! Port von src/validate.js — Validierung + Zeitgleich-Kontraktion (validateAndContract), reachMark, uName.

use crate::jscoll::{JsMap, JsSet};
use crate::types::*;
use std::collections::VecDeque;

/* ── Stufe 1: Validierung + Zeitgleich-Kontraktion ─────────────────────
   Zeitgleich-Klassen (transitiv aus den Paaren) werden je nach o.zg
   behandelt:
   · 'contract' (Default): Klasse = ein Super-Knoten für alle weiteren
     Stufen, Geometrie legt die Boxen mit ZGAP direkt nebeneinander.
   · 'cell': jedes Mitglied bleibt eigener Vertex (verts = Einzelknoten);
     die kontrahierte Sicht liegt zusätzlich in C.ctr und trägt Hülle und
     y-Raster (raster.js schiebt je Klasse eine exklusive Zeile ein), ab
     der Ordnung läuft alles auf den Einzelknoten. Prüfungen, Meldungen und
     der Zyklus-Befund sind in beiden Modi identisch (ein Zyklus über eine
     Klasse hinweg ist auch für die Zeile unlösbar).
   · 'auto' (seit v4.2.0; die Fassung 4.1.0 kontrahierte stattdessen):
     Zeilen-Modus wie 'cellEach', aber Klassen, deren Mitglieder alle im
     selben Container liegen (dieselbe Gruppe oder alle gruppenlos), bekommen
     KEINE eigene Zeile — sie bleiben in der gewöhnlichen Ebene und laufen in
     der Ordnung als unsichtbarer Block (C.zgBlock, EgGroup.zgBlock), damit
     kein fremder Knoten zwischen den Mitgliedern steht; je Ebene höchstens
     eine solche Klasse (weitere bekommen eine Zusatzzeile, raster.rs). Nur
     gemischte Klassen (Mitglieder in verschiedenen Gruppen bzw. Gruppe +
     gruppenlos) bekommen je eine exklusive Zeile. Keine geteilten Zeilen.
   Beide Modi liefern zgClasses (Klassen mit ≥ 2 Mitgliedern, Original-
   Indizes) und zgOf (Klassenindex je Original-Knoten, −1 = keine). */
pub fn validate_and_contract(m: &Model, o: &Params) -> C {
    let cell = o.zg == "cell" || o.zg == "cellEach" || o.zg == "auto";   // Zeilen-Modi (Raster: geteilt | je Klasse | nur gemischte)
    let auto = o.zg == "auto";
    let mut problems: Vec<String> = Vec::new();
    let notes: Vec<String> = Vec::new();
    let n = m.N;
    let e_list = &m.E;
    let mut out: Vec<Vec<usize>> = vec![Vec::new(); n];
    for &[a, b] in e_list.iter() { out[a].push(b); }
    let reach = |s: usize, t: usize| -> bool {              // gerichtete Erreichbarkeit
        let mut st = vec![s];
        let mut vis = vec![false; n];
        vis[s] = true;
        while let Some(v) = st.pop() {
            if v == t { return true; }
            for &w in out[v].iter() { if !vis[w] { vis[w] = true; st.push(w); } }
        }
        false
    };
    let mut uf: Vec<usize> = (0..n).collect();
    // `find = v=>uf[v]===v?v:(uf[v]=find(uf[v]))` — volle Pfadkompression (rekursiv), hier iterativ gleichwertig
    fn find(uf: &mut [usize], v: usize) -> usize {
        let mut r = v;
        while uf[r] != r { r = uf[r]; }
        let mut x = v;
        while uf[x] != r { let nx = uf[x]; uf[x] = r; x = nx; }
        r
    }
    // uKey: `m.unit[v] ? p+'/'+(f>=0?f:-1) : '·'` — verknüpfte Phasen: phasenerhaltend, je Phase eine Einheit
    let u_key = |v: usize| -> Option<(usize, i64)> { m.unit[v].as_ref().map(|u| (u.p, if u.f >= 0 { u.f } else { -1 })) };
    for &[a, b] in m.contemporary.iter() {
        let na = &m.nodes[a].name;
        let nb = &m.nodes[b].name;
        if u_key(a) != u_key(b) { problems.push(format!("Zeitgleich {}={}: verschiedene Perioden/Phasen — Paar verworfen", na, nb)); continue; }
        /* Gruppen: nur bei Kontraktion ein Hindernis (ein Super-Knoten kann nur
           in einem Rahmen liegen); in der Zeile bleibt jedes Mitglied in seiner
           Gruppe, die Klasse spannt dann über Lanes hinweg */
        if !cell && m.grpOf[a] != m.grpOf[b] { problems.push(format!("Zeitgleich {}={}: verschiedene Gruppen — Paar verworfen", na, nb)); continue; }
        /* Gruppenphasen derselben Gruppe liegen untereinander — ein Paar über
           zwei davon kann nicht auf gleicher Höhe stehen */
        if m.gpOf[a] >= 0 && m.gpOf[b] >= 0 && m.gpOf[a] != m.gpOf[b]
            && m.gphases[m.gpOf[a] as usize].g == m.gphases[m.gpOf[b] as usize].g {
            problems.push(format!("Zeitgleich {}={}: verschiedene Gruppenphasen derselben Gruppe — Paar verworfen", na, nb)); continue; }
        if reach(a, b) || reach(b, a) { problems.push(format!("Zeitgleich {}={}: stratigrafisch verbunden — Paar verworfen", na, nb)); continue; }
        let ra = find(&mut uf, a);                                // `uf[find(a)] = find(b)` — links zuerst
        let rb = find(&mut uf, b);
        uf[ra] = rb;
    }
    let mut cls: JsMap<usize, Vec<usize>> = JsMap::new();
    for v in 0..n {
        let r = find(&mut uf, v);
        cls.entry_or_insert_with(r, Vec::new).push(v);
    }
    let zg_classes: Vec<Vec<usize>> = cls.values().filter(|c| c.len() > 1).cloned().collect();
    let mut zg_of: Vec<i64> = vec![-1; n];
    for (i, c) in zg_classes.iter().enumerate() { for &x in c.iter() { zg_of[x] = i as i64; } }

    /* Graph über gegebene Vertex-Zerlegung: Kanten dedupliziert, Kanten
       innerhalb einer Klasse gemeldet und ignoriert, topologische Ordnung */
    let build = |verts: Vec<Vec<usize>>, v_of: Vec<usize>, report: bool, problems: &mut Vec<String>| -> Ctr {
        let nv = verts.len();
        let mut v_e: Vec<[usize; 2]> = Vec::new();
        let mut s_e: JsSet<(usize, usize)> = JsSet::new();
        for &[a, b] in e_list.iter() {
            let x = v_of[a];
            let y = v_of[b];
            if zg_of[a] >= 0 && zg_of[a] == zg_of[b] {
                if report { problems.push(format!("Kante {}→{} innerhalb einer Zeitgleich-Klasse — ignoriert", m.nodes[a].name, m.nodes[b].name)); }
                continue;
            }
            let k = (x, y);
            if !s_e.has(&k) { s_e.add(k); v_e.push([x, y]); }
        }
        let mut in2: Vec<usize> = vec![0; nv];
        let mut out2: Vec<Vec<usize>> = vec![Vec::new(); nv];
        for &[a, b] in v_e.iter() { out2[a].push(b); in2[b] += 1; }
        let mut q: VecDeque<usize> = VecDeque::new();
        let mut topo: Vec<usize> = Vec::new();
        let mut indeg = in2.clone();
        for v in 0..nv { if indeg[v] == 0 { q.push_back(v); } }
        while let Some(v) = q.pop_front() {                   // `q.shift()` — FIFO
            topo.push(v);
            for &w in out2[v].iter() { indeg[w] -= 1; if indeg[w] == 0 { q.push_back(w); } }
        }
        let acyclic = topo.len() == nv;
        Ctr { verts, vOf: v_of, V: nv, vE: v_e, topo, acyclic }
    };
    let c_verts: Vec<Vec<usize>> = cls.values().cloned().collect();
    let mut c_v_of: Vec<usize> = vec![0; n];                   // `new Array(N)` — jedes v wird belegt
    for (vi, mem) in c_verts.iter().enumerate() { for &v in mem.iter() { c_v_of[v] = vi; } }
    let ctr = build(c_verts, c_v_of, true, &mut problems);
    let acyclic = ctr.acyclic;
    if !acyclic { problems.push("Zyklus in der Stratigrafie — Layout nicht möglich".to_string()); }
    let zg_mode = if cell { "cell" } else { "contract" }.to_string();
    if !cell {
        // `Object.assign(ctr, common)`
        return C { graph: ctr, problems, notes, zgMode: zg_mode, zgClasses: zg_classes, zgOf: zg_of, ctr: None, zgBlock: Vec::new() };
    }
    /* 'auto': Block-Klassen = alle Mitglieder im selben Container (gleiche Gruppe oder alle gruppenlos) */
    let comp_of = |x: usize| -> usize { m.compOf.get(x).copied().unwrap_or(0) };   // leer = eine Komponente
    let zg_block: Vec<bool> = zg_classes.iter().map(|cl| auto && cl.iter().all(|&x| m.grpOf[x] == m.grpOf[cl[0]] && comp_of(x) == comp_of(cl[0]))).collect();
    let s_verts: Vec<Vec<usize>> = (0..n).map(|v| vec![v]).collect();
    let mut single = build(s_verts, (0..n).collect(), false, &mut problems);
    // `Object.assign(single, common, {ctr})` — common.acyclic (= ctr.acyclic) überschreibt single.acyclic
    single.acyclic = acyclic;
    C { graph: single, problems, notes, zgMode: zg_mode, zgClasses: zg_classes, zgOf: zg_of, ctr: Some(ctr), zgBlock: zg_block }
}

impl C {
    /// Block-Klasse (zg 'auto'): alle Mitglieder im selben Container, keine eigene Zeile, Block in der Ordnung
    pub fn zg_is_block(&self, ci: usize) -> bool { self.zgBlock.get(ci).copied().unwrap_or(false) }
}

/* Multi-Source-Erreichbarkeit als Markierung */
pub fn reach_mark(v_count: usize, seeds: &[usize], adj: &[Vec<usize>]) -> Vec<u8> {
    let mut s = vec![0u8; v_count];
    let mut st: Vec<usize> = Vec::new();
    for &v in seeds { if s[v] == 0 { s[v] = 1; st.push(v); } }
    while let Some(v) = st.pop() {
        for &w in adj[v].iter() { if s[w] == 0 { s[w] = 1; st.push(w); } }
    }
    s
}

pub fn u_name(m: &Model, u: Option<&Unit>) -> String {
    match u {
        Some(u) => if u.f >= 0 { format!("Phase {}", m.periods[u.p].phases[u.f as usize].name) }
                   else { format!("Periode {}", m.periods[u.p].name) },
        None => "ohne Zuordnung".to_string(),
    }
}
