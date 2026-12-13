//! Port von src/decompose.js — Restgraph-Zerlegung (decompose, decomposeExpand) und Lanes (buildLanes).

use crate::jscoll::JsSet;
use crate::types::*;

/// `topOf(gi)`: oberste Gruppe über der Elternkette
fn top_of(m: &Model, gi: usize) -> usize {
    let mut x = gi;
    while m.groups[x].parent >= 0 { x = m.groups[x].parent as usize; }
    x
}

/* ── Stufe 4 (Etappe 3): Restgraph-Zerlegung ───────────────────────────
   Gruppen-Mitglied ist nur, wer in den Daten der Gruppe zugeordnet ist.
   Eine Gruppen-Kaskade (gruppenfreie Klassen auf Pfaden zwischen zwei
   Mitgliedern gehören in den Rahmen) gibt es seit v2.4.1 nicht mehr: ob ein
   solcher Knoten dazugehört, entscheidet der Nutzer in der App, nicht die
   Engine (die Hüllen-Regel gilt nur für Perioden/Phasen, s. hull.js).
   Gruppenfreie Klassen komponentenweise: Kanten zu genau einer Top-Gruppe
   → Satellit (Halo der Lane, außerhalb des Rahmens); zu ≥ 2 → Brücke
   (Rinne zwischen den Lanes); zu keiner → freie Komponente. Danach gibt
   es keinen „Restgraphen" mehr. */
pub fn decompose(m: &Model, c: &Ctr) -> D {
    let v_count = c.V;
    let v_e = &c.vE;
    let verts = &c.verts;
    /* Gruppe je Klasse: bei Kontraktion sind alle Mitglieder gleich gruppiert;
       gemischte Klassen (nur zg 'cell', kontrahierte Sicht) zählen mit dem
       ersten gruppierten Mitglied — die Entfaltung setzt die Rollen je Mitglied */
    let v_grp_x: Vec<i64> = verts.iter().map(|mem| mem.iter().map(|&n| m.grpOf[n]).find(|&g| g >= 0).unwrap_or(-1)).collect();

    let mut kind: Vec<String> = vec!["free".to_string(); v_count];   // member|sat|bridge|free
    let g_eff: Vec<i64> = v_grp_x.clone();                        // Klasse → Gruppe
    let notes: Vec<String> = Vec::new();
    for v in 0..v_count { if v_grp_x[v] >= 0 { kind[v] = "member".to_string(); } }

    /* Komponenten der verbleibenden freien Klassen */
    let mut und: Vec<Vec<usize>> = vec![Vec::new(); v_count];
    for &[a, b] in v_e.iter() { und[a].push(b); und[b].push(a); }
    let mut comp: Vec<i64> = vec![-1; v_count];
    let mut comps: Vec<DComp> = Vec::new();
    for v in 0..v_count {
        if g_eff[v] >= 0 || comp[v] >= 0 { continue; }
        let id = comps.len();
        let mut st = vec![v];
        comp[v] = id as i64;
        let mut mem = vec![v];
        let mut adj_g: JsSet<usize> = JsSet::new();
        while let Some(x) = st.pop() {
            for &w in und[x].iter() {
                if g_eff[w] >= 0 { adj_g.add(top_of(m, g_eff[w] as usize)); continue; }
                if comp[w] < 0 { comp[w] = id as i64; mem.push(w); st.push(w); }
            }
        }
        comps.push(DComp { mem, adjG: adj_g.iter().copied().collect() });
    }
    let mut sat_of: Vec<i64> = vec![-1; v_count];
    for cp in comps.iter() {
        if cp.adjG.is_empty() { for &v in cp.mem.iter() { kind[v] = "free".to_string(); } continue; }
        if cp.adjG.len() == 1 { for &v in cp.mem.iter() { kind[v] = "sat".to_string(); sat_of[v] = cp.adjG[0] as i64; } continue; }
        /* Komponente berührt mehrere Gruppen — knotenweise nach direkten Kanten:
           genau eine Gruppe → Satellit, sonst (≥2 oder Bindegewebe) → Brücke */
        for &v in cp.mem.iter() {
            let mut tg: JsSet<usize> = JsSet::new();
            for &w in und[v].iter() { if g_eff[w] >= 0 { tg.add(top_of(m, g_eff[w] as usize)); } }
            if tg.len() == 1 { kind[v] = "sat".to_string(); sat_of[v] = *tg.first().unwrap() as i64; }
            else { kind[v] = "bridge".to_string(); }
        }
    }
    /* Brücken-Adoption. Stufe 1 (Einstimmigkeit, wie bis v3.12.0): Brücken, deren Nicht-Brücken-Nachbarn
       alle an einer Lane hängen, werden Satellit dieser Lane (Fixpunkt, Runde bewertet den Stand der
       Vorrunde). Ketten zwischen zwei Lanes bleiben draußen: die Endglieder adoptieren zu ihren Lanes, das
       Mittelglied sieht danach beide und bleibt Brücke.
       Stufe 2 (seit v3.13.0, Mehrheit, nur Zeitgleich-Klassen mit ≥ 2 Mitgliedern — zg 'cell'): unter den
       verbliebenen Brücken-Klassen wird die mit der klarsten Mehrheit Satellit der Lane, zu der mehr als die
       Hälfte der Sichtkanten ihrer Mitglieder führt (Kanten zu Mitgliedern der Lane-Gruppe oder zu deren
       Satelliten; Kanten zu Brücken zählen nicht; die Klasse bleibt in einem Container). Danach wieder
       Stufe 1, bis nichts mehr adoptiert. Einzelknoten bleiben bei der Einstimmigkeit: die Mehrheit für alle
       Brücken (gemessen, Abnahme-Matrix „variante_alle-bruecken") verbreiterte einzelne Datensätze um 30–47 %
       (Subphasen250zg, GruppenphasenTune800) bei Kreuzungen −7 % gesamt; der eigentliche Fehler ist die
       Entscheidung je Klasse, die ein Mitglied mit einer einzigen Lane-Kante aus seiner Lane aussperrt. Nur eine Brücke je Mehrheitsschritt, auf vollständigem Stand: eine Rundenweise
       Mehrheit entschiede auf halbem Wissen (Beispiel: eine Klasse sah in Runde 3 zwei Kanten
       zu Lane 19 und eine zu Lane 17, die übrigen drei Lane-17-Nachbarn waren noch Brücken). Begründung
       der Mehrheit: als Brücke kreuzt jede Lane-Kante eine Wand, als Satellit der Lane L kreuzen nur die
       Kanten zu fremden Lanes zwei Wände — L mit strikter Mehrheit ist günstiger; 1 : 1 bleibt Brücke.
       Bis v3.12.0 blieb eine Klasse mit vier Kanten zu Lane A und zwei zu Lane B Brücke; ihr Mitglied mit
       der einzigen Kante zu A lag außerhalb der Wand, die Kante lief 400 px waagerecht. */
    let mut w_e: Vec<Vec<(usize, u32)>> = vec![Vec::new(); v_count];   // Nachbar-Vertex → Zahl der Sichtkanten
    for &[a, b] in m.E.iter() {
        let (va, vb) = (c.vOf[a], c.vOf[b]);
        if va == vb { continue; }
        for (x, y) in [(va, vb), (vb, va)] {
            if let Some(t) = w_e[x].iter_mut().find(|t| t.0 == y) { t.1 += 1; } else { w_e[x].push((y, 1)); }
        }
    }
    loop {
        loop {   // Stufe 1
            let mut adopt: Vec<(usize, i64)> = Vec::new();
            for v in 0..v_count {
                if kind[v] != "bridge" { continue; }
                let mut tg: JsSet<i64> = JsSet::new();
                for &w in und[v].iter() {
                    if g_eff[w] >= 0 { tg.add(top_of(m, g_eff[w] as usize) as i64); }
                    else if kind[w] == "sat" { tg.add(sat_of[w]); }
                }
                if tg.len() == 1 { adopt.push((v, *tg.first().unwrap())); }
            }
            if adopt.is_empty() { break; }
            for &(v, g) in adopt.iter() { kind[v] = "sat".to_string(); sat_of[v] = g; }
        }
        /* Stufe 2: klarste Mehrheit (größter Anteil, dann meiste Kanten, dann kleinster Index) */
        let mut best: Option<(usize, i64, u32, u32)> = None;   // (v, lane, n, total)
        for v in 0..v_count {
            if kind[v] != "bridge" || c.verts[v].len() < 2 { continue; }   // nur Zeitgleich-Klassen (s. o.)
            let mut cnt: Vec<(i64, u32)> = Vec::new(); let mut total = 0u32;
            for &(w, n) in w_e[v].iter() {
                let l = if g_eff[w] >= 0 { top_of(m, g_eff[w] as usize) as i64 } else if kind[w] == "sat" { sat_of[w] } else { continue };
                total += n;
                if let Some(t) = cnt.iter_mut().find(|t| t.0 == l) { t.1 += n; } else { cnt.push((l, n)); }
            }
            let Some(&(l, n)) = cnt.iter().max_by_key(|t| t.1) else { continue };
            if 2 * n <= total { continue; }
            let better = match best { None => true, Some((_, _, bn, bt)) => {
                let (lhs, rhs) = ((n as u64) * (bt as u64), (bn as u64) * (total as u64));
                lhs > rhs || (lhs == rhs && n > bn) } };
            if better { best = Some((v, l, n, total)); }
        }
        match best { Some((v, l, _, _)) => { kind[v] = "sat".to_string(); sat_of[v] = l; } None => break }
    }
    let n_sat = kind.iter().filter(|k| k.as_str() == "sat").count();
    let n_brg = kind.iter().filter(|k| k.as_str() == "bridge").count();
    let n_free = kind.iter().filter(|k| k.as_str() == "free").count();
    D { kind, gEff: g_eff, satOf: sat_of, comps, notes, stats: DecStats { nHull: 0, nSat: n_sat, nBrg: n_brg, nFree: n_free } }
}

/* Zeitgleich-Zeilen ('cell'): Zerlegung auf der kontrahierten Sicht gerechnet
   und auf die Einzelknoten entfaltet — die Mitglieder einer Klasse bekommen
   dieselbe Rolle (Kaskade/Satellit/Brücke) und dieselbe Lane wie ihr
   Super-Knoten. Auf Einzelknoten gerechnet würde die Nachbarschaft jedes
   Mitglieds einzeln bewertet und die Klasse konnte auf zwei Lanes verteilt
   werden (Befund 250zg: 1021 Satellit Lane 8, 1009 Lane 5 → Brücken-Umweg
   der Kante 1004→1021). Rollen: Satellit/Brücke/frei.
   Gemischte Klassen (Mitglieder in verschiedenen Gruppen, nur 'cell'):
   gruppierte Mitglieder bleiben Mitglied ihrer eigenen Gruppe, gruppenlose
   werden Satellit der Lane des ersten gruppierten Mitglieds — so verliert
   kein Knoten seinen Rahmen und die Klasse spannt über die Lanes. */
pub fn decompose_expand(m: &Model, d: &D, ctr: &Ctr, gr: &Ctr) -> D {
    /* Ziel ist C.graph (`gr`): bei 'cell'/'cellEach' die Einzelknoten; bei 'auto' bleibt eine Klasse in einem
       Container ein Vertex — alle Mitglieder gleich gruppiert, die Rolle der Klasse gilt unverändert */
    let n = gr.V;
    let mut kind: Vec<String> = Vec::with_capacity(n);
    let mut g_eff: Vec<i64> = Vec::with_capacity(n);
    let mut sat_of: Vec<i64> = Vec::with_capacity(n);
    for nn in 0..n {
        let n0 = gr.verts[nn][0];
        let v = ctr.vOf[n0];
        let g = m.grpOf[n0];
        kind.push(d.kind[v].clone());
        g_eff.push(d.gEff[v]);
        sat_of.push(d.satOf[v]);
        if ctr.verts[v].len() < 2 || gr.verts[nn].len() > 1 { continue; }
        if g >= 0 { if g_eff[nn] != g { kind[nn] = "member".to_string(); g_eff[nn] = g; sat_of[nn] = -1; } }
        else if d.kind[v] == "member" { kind[nn] = "sat".to_string(); g_eff[nn] = -1; sat_of[nn] = top_of(m, d.gEff[v] as usize) as i64; }
    }
    let comps: Vec<DComp> = d.comps.iter().map(|cp| { let mut mem: Vec<usize> = Vec::new();
        for &v in &cp.mem { for &x in &ctr.verts[v] { let v2 = gr.vOf[x]; if !mem.contains(&v2) { mem.push(v2); } } }
        DComp { mem, adjG: cp.adjG.clone() } }).collect();
    let cnt = |k: &str| kind.iter().filter(|x| x.as_str() == k).count();
    let stats = DecStats { nHull: 0, nSat: cnt("sat"), nBrg: cnt("bridge"), nFree: cnt("free") };
    D { kind, gEff: g_eff, satOf: sat_of, comps, notes: d.notes.clone(), stats }
}

/* Lanes: je Top-Gruppe ein unsichtbarer Container mit Gruppe + Satelliten.
   Ergebnis: erweiterter Gruppen-Baum eg + effektive innerste Gruppe je
   Original-Knoten (Satelliten → Lane, nie die Gruppe selbst). */
pub fn build_lanes(m: &Model, c: &C, d: &D, gp: Option<&GP>, o: &Params) -> Lns {
    /* gph: Gruppe trägt mindestens ein Gruppenphasen-Band (eine Schachtel-
       Ebene mehr für die Beschriftungs-Reserven, geometry.js) */
    let mut gph: JsSet<usize> = JsSet::new();
    if let Some(gp) = gp { for f in gp.phases.iter() { if !f.mem.is_empty() { gph.add(f.g); } } }
    let mut eg: Vec<EgGroup> = m.groups.iter().enumerate().map(|(gi, g)| EgGroup {
        name: g.name.clone(), color: g.color.clone(), parent: g.parent,
        children: g.children.clone(), members: g.members.clone(), lane: false, src: gi as i64,
        minW: Some(g.minW),                                       // `g.minW||0` — minW ist immer eine Zahl (0 bleibt 0)
        gph: Some(gph.has(&gi)), zgBlock: false, comp: false,
    }).collect();
    let mut lane_of: Vec<i64> = vec![-1; m.groups.len()];
    for (gi, g) in m.groups.iter().enumerate() {
        if g.parent >= 0 { continue; }
        let li = eg.len();
        eg.push(EgGroup { name: format!("Lane {}", g.name), color: None, parent: -1, children: vec![gi],
                          members: Vec::new(), lane: true, src: -1, minW: None, gph: None, zgBlock: false, comp: false });
        eg[gi].parent = li as i64;
        lane_of[gi] = li as i64;
    }
    for v in 0..c.graph.V {
        if d.kind[v] == "sat" {
            let li = lane_of[d.satOf[v] as usize] as usize;
            for &n in c.graph.verts[v].iter() { eg[li].members.push(n); }
        }
    }
    let mut grp_of_e: Vec<i64> = m.grpOf.clone();
    for v in 0..c.graph.V {
        if d.kind[v] == "sat" { for &n in c.graph.verts[v].iter() { grp_of_e[n] = lane_of[d.satOf[v] as usize]; } }
    }
    /* Komponenten-Container (Option comps, seit v4.5.0): je Zusammenhangskomponente (Model.compOf, nur bei ≥ 2)
       ein unsichtbarer Top-Container — Kinder: die Lanes ihrer Top-Gruppen, Mitglieder: ihre Knoten ohne Container
       (freie Klassen, Brücken). Reihenfolge: compOrder (Knotennamen), dann kleinster Knotenindex. */
    if o.comps && !m.compOf.is_empty() {
        let nc = m.compOf.iter().copied().max().map_or(0, |x| x + 1);
        let mut rank: Vec<usize> = vec![usize::MAX; nc]; let mut k = 0usize;
        for name in &o.compOrder {
            if let Some(ni) = m.nodes.iter().position(|nd| nd.name == *name) {
                let ci = m.compOf[ni]; if rank[ci] == usize::MAX { rank[ci] = k; k += 1; } } }
        let mut order: Vec<usize> = (0..nc).collect();
        order.sort_by_key(|&ci| (rank[ci], ci));
        let mut comp_eg: Vec<usize> = vec![0; nc];
        for &ci in &order {
            comp_eg[ci] = eg.len();
            eg.push(EgGroup { name: format!("Komponente {}", ci + 1), color: None, parent: -1, children: Vec::new(), members: Vec::new(),
                              lane: false, src: -1, minW: None, gph: None, zgBlock: false, comp: true });
        }
        for (gi, g) in m.groups.iter().enumerate() {
            if g.parent >= 0 { continue; }
            let li = lane_of[gi] as usize;
            let n0 = g.members.first().copied().or_else(|| { let mut st = g.children.clone(); let mut f = None;
                while let Some(ch) = st.pop() { if let Some(&x) = m.groups[ch].members.first() { f = Some(x); break; } st.extend(m.groups[ch].children.iter().copied()); } f });
            if let Some(n0) = n0 { let ce = comp_eg[m.compOf[n0]]; eg[li].parent = ce as i64; eg[ce].children.push(li); }
        }
        for n in 0..m.N { if grp_of_e[n] < 0 { let ce = comp_eg[m.compOf[n]]; grp_of_e[n] = ce as i64; eg[ce].members.push(n); } }
    }
    /* Zeitgleich-Blöcke (zg 'auto', seit v4.2.0): jede Block-Klasse wird ein unsichtbarer Container in ihrem
       Container (Gruppe, Lane bei Satelliten, sonst die Rinne). Die Ordnung hält die Mitglieder damit zusammen
       (kein fremder Knoten dazwischen), Zeichnung und Reserven ignorieren ihn (EgGroup::hidden). Alle Mitglieder
       haben dieselbe Gruppe und dieselbe Rolle (Zerlegung auf der kontrahierten Sicht), also denselben Container. */
    for (ci, cl) in c.zgClasses.iter().enumerate() {
        if !c.zg_is_block(ci) { continue; }
        let parent = grp_of_e[cl[0]];
        let bi = eg.len();
        eg.push(EgGroup { name: format!("Zeitgleich {}", cl.iter().map(|&n| m.nodes[n].name.clone()).collect::<Vec<_>>().join("=")),
                          color: None, parent, children: Vec::new(), members: cl.clone(), lane: false, src: -1, minW: None, gph: None, zgBlock: true, comp: false });
        if parent >= 0 { eg[parent as usize].children.push(bi); }
        for &n in cl.iter() { grp_of_e[n] = bi as i64; }
    }
    Lns { eg, laneOf: lane_of, grpOfE: grp_of_e }
}
