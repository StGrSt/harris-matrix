//! Port von src/model.js — Modell aus .hma.json (buildModel) + Phasen-Hilfen (phaseAnc, phaseAncL, phaseSame).
//!
//! Eingabe ist das rohe Projekt-JSON (`serde_json::Value`); die JS-Zugriffe
//! (`x||[]`, `f.color||null`, `String(s.name)`, `+raw.minW`, Template-Literale) werden über die
//! Helfer am Dateiende mit JS-Semantik nachgebildet.

use crate::jscoll::{JsMap, JsSet};
use crate::jsmath::js_number_to_string;
use crate::types::*;
use serde_json::Value;

/* ── Modell aus .hma.json (unverändert aus zonenSolver.html) ──────────── */
pub fn build_model(project: &Value) -> Model {
    // PORT-RISK: `project.sus.map(...)` wirft in JS bei fehlendem `sus`; hier leere Liste.
    let sus = arr(project.get("sus"));
    let nodes: Vec<ModelNode> = sus.iter().map(|s| ModelNode { id: prim_or_null(s.get("id")), name: js_string(s.get("name")) }).collect();
    let n_nodes = nodes.len();
    // `new Map(nodes.map((n,i)=>[n.id,i]))` — doppelte ids: der letzte Index gewinnt (Map.set überschreibt)
    let mut idx: JsMap<JsPrim, usize> = JsMap::new();
    for (i, s) in sus.iter().enumerate() {
        // PORT-RISK: ids, die kein Primitiv sind (Objekt/Array), wären in JS Map-Schlüssel per Identität
        // und nie auffindbar — hier nicht eingetragen (gleiches Ergebnis: kein Treffer).
        if let Some(p) = to_prim(s.get("id")) { idx.set(p, i); }
    }
    let idx_get = |v: Option<&Value>| -> Option<usize> { to_prim(v).and_then(|p| idx.get(&p).copied()) };
    let mut seen: JsSet<(usize, usize)> = JsSet::new();
    let mut e_list: Vec<[usize; 2]> = Vec::new();
    for e in arr(project.get("edges")) {
        let a = idx_get(e.get("from"));
        let b = idx_get(e.get("to"));
        let (a, b) = match (a, b) { (Some(a), Some(b)) if a != b => (a, b), _ => continue };
        let k = (a, b);
        if seen.has(&k) { continue; }
        seen.add(k);
        e_list.push([a, b]);
    }
    let mut notes: Vec<String> = Vec::new();

    /* Perioden-Baum: top-level = nicht als subPeriod referenziert.
       Phasen dürfen selbst wieder `subPeriodIds` tragen (Subphasen, seit
       v2.6.0, beliebig tief): `phases` ist die flache Liste ALLER Phasen der
       Periode in Vorordnung (jung → alt, Mutter vor ihren Subphasen) mit
       `parent` (Index in `phases`, −1 = direkt unter der Periode) und `depth`
       (1 = Phase, 2 = Subphase, …). Ohne Subphasen wie bisher. */
    let per_raw = arr(project.get("periods"));
    let mut sub_p: JsSet<JsPrim> = JsSet::new();
    for p in per_raw { for id in arr(p.get("subPeriodIds")) { if let Some(x) = to_prim(Some(id)) { sub_p.add(x); } } }
    let mut per_by_id: JsMap<JsPrim, &Value> = JsMap::new();
    for p in per_raw { if let Some(x) = to_prim(p.get("id")) { per_by_id.set(x, p); } }
    fn add_phase(raw: &Value, parent: i64, depth: usize, phases: &mut Vec<ModelPhase>, path: &mut JsSet<JsPrim>,
                 notes: &mut Vec<String>, per_by_id: &JsMap<JsPrim, &Value>, idx: &JsMap<JsPrim, usize>) {
        for id in arr(raw.get("subPeriodIds")) {
            let Some(idp) = to_prim(Some(id)) else { continue };
            let Some(&f) = per_by_id.get(&idp) else { continue };
            if path.has(&idp) {
                notes.push(format!("Phase „{}\" enthält sich selbst (subPeriodIds) — ignoriert", js_string(f.get("name"))));
                continue;
            }
            let fi = phases.len();
            phases.push(ModelPhase {
                id: prim_or_null(f.get("id")), name: raw_name(f.get("name")), color: color_or_null(f.get("color")), parent, depth,
                members: arr(f.get("members")).iter().filter_map(|x| to_prim(Some(x)).and_then(|p| idx.get(&p).copied())).collect(),
                link: -1, rep: fi,                      // `f.link=-1; f.rep=fi` (model.js, nach dem Aufbau)
            });
            path.add(idp.clone());
            add_phase(f, fi as i64, depth + 1, phases, path, notes, per_by_id, idx);
            path.delete(&idp);
        }
    }
    let mut periods: Vec<ModelPeriod> = Vec::new();
    for p in per_raw {
        let pid = to_prim(p.get("id"));
        if let Some(x) = &pid { if sub_p.has(x) { continue; } }
        let mut phases: Vec<ModelPhase> = Vec::new();
        let mut path: JsSet<JsPrim> = JsSet::new();
        if let Some(x) = &pid { path.add(x.clone()); }
        add_phase(p, -1, 1, &mut phases, &mut path, &mut notes, &per_by_id, &idx);
        periods.push(ModelPeriod {
            id: prim_or_null(p.get("id")), name: raw_name(p.get("name")), color: color_or_null(p.get("color")),
            members: arr(p.get("members")).iter().filter_map(|x| idx_get(Some(x))).collect(),
            phases, linkClasses: Vec::new(),
        });
    }
    /* Einheit je Perioden-/Phasen-id: {p, f} (f = −1 für die Periode selbst) */
    let mut unit_of_id: JsMap<JsPrim, Unit> = JsMap::new();
    for (pi, p) in periods.iter().enumerate() {
        unit_of_id.set(p.id.clone(), Unit { p: pi, f: -1 });
        for (fi, f) in p.phases.iter().enumerate() {
            if !unit_of_id.has(&f.id) { unit_of_id.set(f.id.clone(), Unit { p: pi, f: fi as i64 }); }
        }
    }

    /* Verknüpfte Subphasen (seit v2.11.0): `project.linkedPhases` = Paare
       {a, b} von Phasen-ids derselben Periode und Tiefe, die in der Vorordnung
       benachbart sind — zwischen ihnen stehen nur Subphasen von a oder
       Vorfahren von b (also auch über die Grenze zweier Mutter-Phasen hinweg:
       C.2.3 = C.3.1). Paare werden zu Klassen vereinigt (A=B, B=C ⇒ Dreier-
       Klasse); eine Klasse ist EINE Zone im Raster und EIN Band in der
       Zeichnung (das Band übersteigt die Phasengrenze, die Phasen-Bänder
       bleiben). Ungültige Paare werden mit Hinweis verworfen. Je Phase:
       `link` = Index der Klasse in `periods[pi].linkClasses` (−1 keine),
       `rep` = erste Phase der Klasse (Vertreter). */
    {
        let mut pairs: Vec<(usize, usize, usize)> = Vec::new();
        for c in arr(project.get("linkedPhases")) {
            let ua = to_prim(c.get("a")).and_then(|p| unit_of_id.get(&p).cloned());
            let ub = to_prim(c.get("b")).and_then(|p| unit_of_id.get(&p).cloned());
            let nm = |idv: Option<&Value>| -> String {
                let u = to_prim(idv).and_then(|p| unit_of_id.get(&p));
                match u {
                    Some(u) => if u.f >= 0 { periods[u.p].phases[u.f as usize].name.clone() } else { periods[u.p].name.clone() },
                    None => js_string(idv),
                }
            };
            let (ua, ub) = match (ua, ub) {
                (Some(ua), Some(ub)) => (ua, ub),
                _ => { notes.push(format!("Verknüpfung {} = {}: Phase fehlt — ignoriert", nm(c.get("a")), nm(c.get("b")))); continue; }
            };
            if ua.f < 0 || ub.f < 0 { notes.push(format!("Verknüpfung {} = {}: nur Phasen/Subphasen, keine Perioden — ignoriert", nm(c.get("a")), nm(c.get("b")))); continue; }
            if ua.p != ub.p { notes.push(format!("Verknüpfung {} = {}: verschiedene Perioden — ignoriert", nm(c.get("a")), nm(c.get("b")))); continue; }
            let ph = &periods[ua.p].phases;
            if ph[ua.f as usize].depth != ph[ub.f as usize].depth { notes.push(format!("Verknüpfung {} = {}: verschiedene Tiefe — ignoriert", nm(c.get("a")), nm(c.get("b")))); continue; }
            if ua.f == ub.f { continue; }
            let lo = ua.f.min(ub.f);
            let hi = ua.f.max(ub.f);
            let mut ok = true;
            let mut x = lo + 1;
            while x < hi { if !phase_anc_ph(ph, lo, x) && !phase_anc_ph(ph, x, hi) { ok = false; break; } x += 1; }
            if !ok {
                let mut between: Option<i64> = None;
                let mut x = lo + 1;
                while x < hi { if !phase_anc_ph(ph, lo, x) && !phase_anc_ph(ph, x, hi) { between = Some(x); break; } x += 1; }
                // between ist hier immer gesetzt (dieselbe Bedingung wie die ok-Schleife)
                let bname = between.map(|x| ph[x as usize].name.clone()).unwrap_or_default();
                notes.push(format!("Verknüpfung {} = {}: nicht benachbart (zwischen beiden liegt „{}\") — ignoriert", nm(c.get("a")), nm(c.get("b")), bname));
                continue;
            }
            pairs.push((ua.p, lo as usize, hi as usize));
        }
        for (pi, p) in periods.iter_mut().enumerate() {
            let ph = &mut p.phases;
            let mut uf: Vec<usize> = (0..ph.len()).collect();
            // `find=x=>{ while(uf[x]!==x) x=uf[x]=uf[uf[x]]; return x; }` (Pfadhalbierung)
            fn find(uf: &mut [usize], mut x: usize) -> usize {
                while uf[x] != x { let g = uf[uf[x]]; uf[x] = g; x = g; }
                x
            }
            for &(qp, a, b) in pairs.iter() {
                if qp != pi { continue; }
                let ra = find(&mut uf, a);                   // `uf[find(a)]=find(b)` — links zuerst ausgewertet
                let rb = find(&mut uf, b);
                uf[ra] = rb;
            }
            let mut cls: JsMap<usize, Vec<usize>> = JsMap::new();
            for fi in 0..ph.len() {
                let r = find(&mut uf, fi);
                cls.entry_or_insert_with(r, Vec::new).push(fi);
            }
            for fis in cls.values() {
                if fis.len() < 2 { continue; }
                let mut fis = fis.clone();
                fis.sort_by(|x, y| x.cmp(y));
                let ci = p.linkClasses.len();
                for &fi in fis.iter() { ph[fi].link = ci as i64; ph[fi].rep = fis[0]; }
                p.linkClasses.push(fis);
            }
        }
    }

    /* Datierungsschranken je SU (seit v2.11.0): youngerThanPeriodId,
       youngerOrEqualPeriodId, olderThanPeriodId, olderOrEqualPeriodId — jeweils
       die id einer Periode, Phase oder Subphase. `bounds[v]` = {yt, ye, ot, oe}
       mit Einheiten {p, f} (null = keine). Das Raster beschränkt damit das
       Zonen-Fenster der SU (raster.js). Unbekannte ids werden mit Hinweis
       ignoriert. */
    let mut bounds: Vec<Option<Bounds>> = vec![None; n_nodes];
    for (v, s) in sus.iter().enumerate() {
        let mut rd = |key: &str| -> Option<Unit> {
            let idv = s.get(key);
            match idv { None | Some(Value::Null) => return None, Some(Value::String(t)) if t.is_empty() => return None, _ => {} }
            let u = to_prim(idv).and_then(|p| unit_of_id.get(&p).cloned());
            if u.is_none() {
                notes.push(format!("SU {}: Datierungsschranke {} verweist auf unbekannte Einheit {} — ignoriert", nodes[v].name, key, js_string(idv)));
                return None;
            }
            u
        };
        let b = Bounds { yt: rd("youngerThanPeriodId"), ye: rd("youngerOrEqualPeriodId"), ot: rd("olderThanPeriodId"), oe: rd("olderOrEqualPeriodId") };
        if b.yt.is_some() || b.ye.is_some() || b.ot.is_some() || b.oe.is_some() { bounds[v] = Some(b); }
    }

    /* Gruppen-Baum */
    let gr_raw = arr(project.get("groups"));
    let mut sub_g: JsSet<JsPrim> = JsSet::new();
    for g in gr_raw { for id in arr(g.get("subgroupIds")) { if let Some(x) = to_prim(Some(id)) { sub_g.add(x); } } }
    let mut gr_by_id: JsMap<JsPrim, &Value> = JsMap::new();
    for g in gr_raw { if let Some(x) = to_prim(g.get("id")) { gr_by_id.set(x, g); } }
    let mut groups: Vec<ModelGroup> = Vec::new();                 // flache Liste mit parent-Index
    fn add_group(raw: &Value, parent: i64, groups: &mut Vec<ModelGroup>, notes: &mut Vec<String>,
                 gr_by_id: &JsMap<JsPrim, &Value>, idx: &JsMap<JsPrim, usize>) {
        let gi = groups.len();
        let min_w = js_number(raw.get("minW"));
        groups.push(ModelGroup {
            id: prim_or_null(raw.get("id")), name: raw_name(raw.get("name")), color: color_or_null(raw.get("color")), parent,
            members: arr(raw.get("members")).iter().filter_map(|x| to_prim(Some(x)).and_then(|p| idx.get(&p).copied())).collect(),
            children: Vec::new(),
            minW: if min_w > 0.0 { min_w } else { 0.0 },        // Rahmen-Mindestbreite (px), z. B. Beschriftung
            gphases: Vec::new(),                                 // `g.gphases = []` (unten, vor den Gruppenphasen)
            zeitlos: None,
        });
        if parent >= 0 { groups[parent as usize].children.push(gi); }
        for cid in arr(raw.get("subgroupIds")) {
            let c = to_prim(Some(cid)).and_then(|p| gr_by_id.get(&p).copied());
            if let Some(c) = c { add_group(c, gi as i64, groups, notes, gr_by_id, idx); }
            else { notes.push(format!("Untergruppe {} von „{}\" fehlt", js_string(Some(cid)), js_string(raw.get("name")))); }
        }
    }
    for g in gr_raw {
        if let Some(x) = to_prim(g.get("id")) { if sub_g.has(&x) { continue; } }
        add_group(g, -1, &mut groups, &mut notes, &gr_by_id, &idx);
    }

    /* Zuordnungen je Knoten: Einheit (Periode/Phase) und innerste Gruppe */
    let mut unit: Vec<Option<Unit>> = vec![None; n_nodes];     // {p, f|-1}
    for (pi, p) in periods.iter().enumerate() {
        for &v in p.members.iter() {
            if unit[v].is_some() { notes.push(format!("SU {}: mehrfache Periodenzuordnung — erste gilt", nodes[v].name)); }
            else { unit[v] = Some(Unit { p: pi, f: -1 }); }
        }
        for (fi, f) in p.phases.iter().enumerate() {
            for &v in f.members.iter() {
                if unit[v].is_some() { notes.push(format!("SU {}: mehrfache Zuordnung — erste gilt", nodes[v].name)); }
                else { unit[v] = Some(Unit { p: pi, f: fi as i64 }); }
            }
        }
    }
    let mut grp_of: Vec<i64> = vec![-1; n_nodes];
    for gi in 0..groups.len() {
        for mi in 0..groups[gi].members.len() {
            let v = groups[gi].members[mi];
            if grp_of[v] >= 0 {
                /* zulässig nur, wenn geschachtelt — dann gilt die tiefere */
                let mut ok = false;
                let mut x = grp_of[v];
                while x >= 0 { if x as usize == gi { ok = true; break; } x = groups[x as usize].parent; }
                if ok { continue; }                                  // bestehende ist tiefer
                let mut x = gi as i64;
                while x >= 0 { if x == grp_of[v] { grp_of[v] = gi as i64; ok = true; break; } x = groups[x as usize].parent; }
                if !ok { notes.push(format!("SU {}: in zwei nicht geschachtelten Gruppen — „{}\" ignoriert", nodes[v].name, groups[gi].name)); }
            } else { grp_of[v] = gi as i64; }
        }
    }

    /* Zeitlosgruppen (seit v4.6.0): `project.zeitlos` = [{id, name, color?, minW?, members, periodId?}] — undatierte
       Knoten, die aus dem Lückenband in ein datiertes Band rücken (Raster: effektive Einheit = gewählte Periode) und als
       Gruppenrahmen mit weißem Hintergrund gezeichnet werden (`G.rects[].zeitlos`). Modell: eine Gruppe mit `zeitlos`,
       Kind des gemeinsamen innersten Containers ihrer Mitglieder. Zurückgewiesen mit Meldung: datierte Mitglieder
       (einzeln), Mitglieder in verschiedenen Gruppen (ganze Gruppe), unbekannte Periode (Engine wählt). */
    let p_idx: JsMap<JsPrim, usize> = { let mut mp = JsMap::new(); for (pi, p) in periods.iter().enumerate() { mp.set(p.id.clone(), pi); } mp };
    for z in arr(project.get("zeitlos")) {
        let zname = raw_name(z.get("name"));
        let mut mem: Vec<usize> = Vec::new();
        for x in arr(z.get("members")) {
            let Some(v) = to_prim(Some(x)).and_then(|pr| idx.get(&pr).copied()) else {
                notes.push(format!("Zeitlosgruppe „{}\": Mitglied {} fehlt — ignoriert", zname, js_string(Some(x)))); continue; };
            if unit[v].is_some() { notes.push(format!("Zeitlosgruppe „{}\": SU {} ist datiert — nicht aufgenommen", zname, nodes[v].name)); continue; }
            if !mem.contains(&v) { mem.push(v); }
        }
        if mem.is_empty() { notes.push(format!("Zeitlosgruppe „{}\": keine undatierten Mitglieder — ignoriert", zname)); continue; }
        let parent = grp_of[mem[0]];
        if mem.iter().any(|&v| grp_of[v] != parent) { notes.push(format!("Zeitlosgruppe „{}\": Mitglieder in verschiedenen Gruppen — ignoriert", zname)); continue; }
        let period = match z.get("periodId") { None | Some(Value::Null) => None, Some(pv) => match to_prim(Some(pv)).and_then(|pr| p_idx.get(&pr).copied()) {
            Some(pi) => Some(pi), None => { notes.push(format!("Zeitlosgruppe „{}\": Periode {} fehlt — Engine wählt", zname, js_string(Some(pv)))); None } } };
        let min_w = js_number(z.get("minW"));
        let gi = groups.len();
        groups.push(ModelGroup { id: prim_or_null(z.get("id")), name: zname, color: color_or_null(z.get("color")), parent, members: mem.clone(),
            children: Vec::new(), minW: if min_w > 0.0 { min_w } else { 0.0 }, gphases: Vec::new(), zeitlos: Some(Zeitlos { period, auto: false }) });
        if parent >= 0 { groups[parent as usize].children.push(gi); }
        for &v in &mem { grp_of[v] = gi as i64; }
    }

    let contemporary: Vec<[usize; 2]> = arr(project.get("contemporary")).iter()
        .filter_map(|c| match (idx_get(c.get("a")), idx_get(c.get("b"))) { (Some(a), Some(b)) if a != b => Some([a, b]), _ => None })
        .collect();

    /* Gruppenphasen (seit v2.5.0): Phasen, die nur innerhalb einer Gruppe
       existieren — `project.groupPhases` = {id, name, color, groupId, members},
       Listenreihenfolge je Gruppe = jung → alt. Mitglieder müssen in der
       Gruppe liegen (auch in einer ihrer Untergruppen); je SU höchstens eine
       Gruppenphase (erste gilt). `project.groupPhaseContemporary` = Paare
       {a, b} von Gruppenphasen-Ids — wird geprüft und durchgereicht, aber
       NICHT gezeichnet und wirkt nicht auf das Layout (hull.js). */
    let in_group = |v: usize, gi: usize, groups: &Vec<ModelGroup>| -> bool {
        let mut x = grp_of[v];
        while x >= 0 { if x as usize == gi { return true; } x = groups[x as usize].parent; }
        false
    };
    let mut gr_idx: JsMap<JsPrim, usize> = JsMap::new();
    for (gi, g) in groups.iter().enumerate() { gr_idx.set(g.id.clone(), gi); }
    let mut gphases: Vec<ModelGPhase> = Vec::new();
    let mut gp_of: Vec<i64> = vec![-1; n_nodes];
    for raw in arr(project.get("groupPhases")) {
        let gi = to_prim(raw.get("groupId")).and_then(|p| gr_idx.get(&p).copied());
        let Some(gi) = gi else {
            notes.push(format!("Gruppenphase „{}\": Gruppe {} fehlt — ignoriert", js_string(raw.get("name")), js_string(raw.get("groupId"))));
            continue;
        };
        let q = gphases.len();
        let mut members: Vec<usize> = Vec::new();
        for id in arr(raw.get("members")) {
            let Some(v) = idx_get(Some(id)) else { continue };
            if !in_group(v, gi, &groups) {
                notes.push(format!("Gruppenphase „{}\": SU {} liegt nicht in Gruppe „{}\" — ignoriert", js_string(raw.get("name")), nodes[v].name, groups[gi].name));
                continue;
            }
            if gp_of[v] >= 0 {
                if gp_of[v] as usize != q { notes.push(format!("SU {}: mehrfache Gruppenphasen-Zuordnung — erste gilt", nodes[v].name)); }
                continue;
            }
            gp_of[v] = q as i64;
            members.push(v);
        }
        groups[gi].gphases.push(q);
        gphases.push(ModelGPhase { id: prim_or_null(raw.get("id")), name: raw_name(raw.get("name")), color: color_or_null(raw.get("color")), g: gi, members });
    }
    let mut gp_idx: JsMap<JsPrim, usize> = JsMap::new();
    for (q, f) in gphases.iter().enumerate() { gp_idx.set(f.id.clone(), q); }
    let mut gp_contemporary: Vec<[usize; 2]> = Vec::new();
    for c in arr(project.get("groupPhaseContemporary")) {
        let a = to_prim(c.get("a")).and_then(|p| gp_idx.get(&p).copied());
        let b = to_prim(c.get("b")).and_then(|p| gp_idx.get(&p).copied());
        let (Some(a), Some(b)) = (a, b) else {
            notes.push(format!("Zeitgleich-Paar der Gruppenphasen {}={}: Gruppenphase fehlt — ignoriert", js_string(c.get("a")), js_string(c.get("b"))));
            continue;
        };
        if a != b { gp_contemporary.push([a, b]); }
    }

    /* Zusammenhangskomponenten (seit v4.5.0): Kanten und Gruppen verbinden (alle Mitglieder einer Gruppe und ihrer
       Untergruppen gehören zu einer Komponente), Zeitgleich-Paare nicht. Leer bei genau einer Komponente. */
    let comp_of = components(n_nodes, &e_list, &groups);

    Model { nodes, N: n_nodes, E: e_list, periods, groups, unit, grpOf: grp_of, contemporary, notes,
            gphases, gpOf: gp_of, gpContemporary: gp_contemporary, bounds, compOf: comp_of }
}

/// Komponenten je Knoten (Union-Find über Kanten und Gruppen), nummeriert nach kleinstem Knotenindex; leer bei ≤ 1.
fn components(n: usize, e: &[[usize; 2]], groups: &[ModelGroup]) -> Vec<usize> {
    if n == 0 { return Vec::new(); }
    let mut par: Vec<usize> = (0..n).collect();
    fn find(par: &mut Vec<usize>, i: usize) -> usize {
        let mut r = i; while par[r] != r { r = par[r]; }
        let mut x = i; while par[x] != r { let nx = par[x]; par[x] = r; x = nx; }
        r
    }
    let unite = |par: &mut Vec<usize>, a: usize, b: usize| { let (ra, rb) = (find(par, a), find(par, b)); if ra != rb { par[ra.max(rb)] = ra.min(rb); } };
    for &[a, b] in e { unite(&mut par, a, b); }
    /* Gruppe: Mitglieder untereinander; Untergruppe mit Mutter über je ein Mitglied (Gruppen ohne Mitglieder
       über ihre Kinder: erstes Mitglied eines Nachfahren) */
    fn first_node(groups: &[ModelGroup], gi: usize) -> Option<usize> {
        if let Some(&m0) = groups[gi].members.first() { return Some(m0); }
        for &ch in &groups[gi].children { if let Some(x) = first_node(groups, ch) { return Some(x); } }
        None
    }
    for g in groups { for w in g.members.windows(2) { unite(&mut par, w[0], w[1]); } }
    for (gi, g) in groups.iter().enumerate() {
        if g.parent < 0 { continue; }
        if let (Some(a), Some(b)) = (first_node(groups, gi), first_node(groups, g.parent as usize)) { unite(&mut par, a, b); }
    }
    let mut id_of_root: Vec<i64> = vec![-1; n]; let mut k = 0usize;
    let mut comp = vec![0usize; n];
    for i in 0..n { let r = find(&mut par, i); if id_of_root[r] < 0 { id_of_root[r] = k as i64; k += 1; } comp[i] = id_of_root[r] as usize; }
    if k <= 1 { Vec::new() } else { comp }
}

/* Phase a ist echte Vorfahrin der Phase f (ph = Phasenliste einer Periode) —
   JS `phaseAnc(null, ph, a, f)` */
pub fn phase_anc_ph(ph: &[ModelPhase], a: i64, f: i64) -> bool {
    let mut x = if f >= 0 { ph[f as usize].parent } else { -1 };
    while x >= 0 { if x == a { return true; } x = ph[x as usize].parent; }
    false
}
/* Phase a ist echte Vorfahrin der Phase f — JS `phaseAnc(m, pi, a, f)` */
pub fn phase_anc(m: &Model, pi: usize, a: i64, f: i64) -> bool {
    phase_anc_ph(&m.periods[pi].phases, a, f)
}
/* wie phaseAnc, aber a gilt auch als Vorfahrin, wenn sie Vorfahrin einer mit
   f verknüpften Phase ist (verknüpfte Subphasen = ein Band über alle Mütter) */
pub fn phase_anc_l(m: &Model, pi: usize, a: i64, f: i64) -> bool {
    if f < 0 { return false; }
    let ph = &m.periods[pi].phases;
    if a == f || phase_anc(m, pi, a, f) { return true; }
    let l = ph[f as usize].link;
    if l < 0 { return false; }
    m.periods[pi].linkClasses[l as usize].iter().any(|&g| g as i64 == a || phase_anc(m, pi, a, g as i64))
}
/* Phasen derselben Verknüpfungsklasse (oder dieselbe Phase) */
pub fn phase_same(m: &Model, pi: usize, a: i64, b: i64) -> bool {
    if a == b { return true; }
    if a < 0 || b < 0 { return false; }
    let ph = &m.periods[pi].phases;
    ph[a as usize].link >= 0 && ph[a as usize].link == ph[b as usize].link
}

/* ── JS-Zugriffs-Helfer auf dem rohen Projekt-JSON ─────────────────────── */

/// `x||[]` — nur ein Array liefert Elemente. PORT-RISK: ein wahres Nicht-Array (z. B. String) würde in JS
/// beim `.forEach/.map` werfen; hier leer.
fn arr(v: Option<&Value>) -> &[Value] {
    match v { Some(Value::Array(a)) => a.as_slice(), _ => &[] }
}
/// JS-Wahrheitswert (`x||…`).
fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => { let x = n.as_f64().unwrap_or(f64::NAN); x != 0.0 && !x.is_nan() }
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}
/// `String(x)` bzw. `${x}` — undefined → "undefined", null → "null", Zahl per js_number_to_string.
/// PORT-RISK: Arrays/Objekte nur näherungsweise (`a,b` / `[object Object]`).
fn js_string(v: Option<&Value>) -> String {
    match v {
        None => "undefined".to_string(),
        Some(Value::Null) => "null".to_string(),
        Some(Value::Bool(b)) => if *b { "true".to_string() } else { "false".to_string() },
        Some(Value::Number(n)) => js_number_to_string(n.as_f64().unwrap_or(f64::NAN)),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(a)) => a.iter().map(|x| match x { Value::Null => String::new(), x => js_string(Some(x)) }).collect::<Vec<_>>().join(","),
        Some(Value::Object(_)) => "[object Object]".to_string(),
    }
}
/// Primitiv als Map-Schlüssel (SameValueZero): String/Zahl/Bool/null; undefined und Nicht-Primitive → None
/// (= in JS kein Treffer in `IDX`/`perById`/…).
fn to_prim(v: Option<&Value>) -> Option<JsPrim> {
    match v {
        None => None,
        Some(Value::Null) => Some(JsPrim::Null),
        Some(Value::Bool(b)) => Some(JsPrim::Bool(*b)),
        Some(Value::Number(n)) => Some(JsPrim::Num(n.as_f64().unwrap_or(f64::NAN))),
        Some(Value::String(s)) => Some(JsPrim::Str(s.clone())),
        Some(_) => None,
    }
}
/// id-Feld roh durchreichen. PORT-RISK: fehlende id wäre in JS `undefined` (Feld fehlt im Dump), ein
/// Objekt bliebe ein Objekt — beides hier `null`.
fn prim_or_null(v: Option<&Value>) -> JsPrim { to_prim(v).unwrap_or(JsPrim::Null) }
/// `x.color||null` — falsch (undefined, null, '', 0, false) → null. PORT-RISK: wahre Nicht-Strings
/// (Zahl) würden in JS unverändert durchgereicht, hier als String.
fn color_or_null(v: Option<&Value>) -> Option<String> {
    if truthy(v) { Some(js_string(v)) } else { None }
}
/// Name roh (`p.name`, `g.name`, `f.name`). PORT-RISK: in JS bleibt ein
/// nicht-String-Wert erhalten (Zahl bleibt Zahl, undefined fehlt im Dump); hier `String(x)`.
fn raw_name(v: Option<&Value>) -> String { js_string(v) }
/// `+x` (ToNumber). PORT-RISK: String-Parsen nur für gewöhnliche Dezimalschreibweisen JS-gleich
/// (kein `0x…`, `Infinity`; Rust akzeptiert zusätzlich `inf`/`nan`).
fn js_number(v: Option<&Value>) -> f64 {
    match v {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(Value::Bool(b)) => if *b { 1.0 } else { 0.0 },
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(s)) => { let t = s.trim(); if t.is_empty() { 0.0 } else { t.parse::<f64>().unwrap_or(f64::NAN) } }
        Some(Value::Array(a)) => if a.is_empty() { 0.0 } else if a.len() == 1 { js_number(Some(&a[0])) } else { f64::NAN },
        Some(Value::Object(_)) => f64::NAN,
    }
}
