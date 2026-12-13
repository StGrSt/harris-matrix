//! Port von src/hull.js — Hüllen-Regel (hullRule, hullExpand) und Gruppenphasen (groupPhaseRule).

use crate::jscoll::{JsMap, JsSet};
use crate::model::{phase_anc, phase_anc_l, phase_same};
use crate::types::*;
use crate::validate::{reach_mark, u_name};

/// `verts[v].map(x=>m.nodes[x].name).join('=')`
fn v_name(m: &Model, verts: &[Vec<usize>], v: usize) -> String {
    verts[v].iter().map(|&x| m.nodes[x].name.as_str()).collect::<Vec<_>>().join("=")
}

/* ── Stufe 2 (Etappe 1): Hüllen-Regel ─────────────────────────────────
   Pfad-Hülle einer Einheit = Mitglieder ∪ alle Klassen auf gerichteten
   Pfaden zwischen zwei Mitgliedern (= Vorwärts- ∩ Rückwärts-Erreichbarkeit
   der Mitgliedsmenge). Für Perioden zählen Phasen-Mitglieder mit, für
   Phasen die Mitglieder ihrer Subphasen (seit v2.6.0, beliebig tief).
   Zuordnung in die tiefste Einheit, deren Hülle die Klasse enthält; die
   Hülle einer Unter-Einheit verfeinert die Zuordnung zur Mutter (Periode →
   Phase → Subphase). Hüllen unvergleichbarer Einheiten
   auf derselben Klasse sind ein Datenfehler — Zertifikat mit Pfad-Zeugen. */
pub fn hull_rule(m: &Model, c: &Ctr, gp: Option<&GP>) -> H {
    let v_count = c.V;
    let v_e = &c.vE;
    let verts = &c.verts;
    /* Gruppenphasen (GP, s. groupPhaseRule): die Pfade laufen zusätzlich über
       die Zwangskanten der Phasenfolge — wer dadurch zwischen zwei Mitgliedern
       einer Periode/Phase zu liegen kommt, wird wie über Kanten implizites
       Band-Mitglied. Die virtuellen Vertices (≥ V) tragen nur Pfade. */
    let va = v_count + gp.map(|g| g.nv).unwrap_or(0);
    let mut out: Vec<Vec<usize>> = vec![Vec::new(); va];
    let mut in_: Vec<Vec<usize>> = vec![Vec::new(); va];
    for &[a, b] in v_e.iter() { out[a].push(b); in_[b].push(a); }
    if let Some(gp) = gp { for &[a, b] in gp.xE.iter() { out[a].push(b); in_[b].push(a); } }
    let v_unit: Vec<Option<Unit>> = verts.iter().map(|mem| m.unit[mem[0]].clone()).collect();   // Klassen sind einheitlich

    let mut units: Vec<HullUnit> = Vec::new();                 // {p,f,depth,name,mem[]}
    for (pi, p) in m.periods.iter().enumerate() {
        let mut all: Vec<usize> = Vec::new();
        for v in 0..v_count { if let Some(u) = &v_unit[v] { if u.p == pi { all.push(v); } } }
        if !all.is_empty() { units.push(HullUnit { p: pi, f: -1, fs: None, depth: 0, name: format!("Periode {}", p.name), mem: all, hull: Vec::new() }); }
        for (fi, f) in p.phases.iter().enumerate() {           // Subphasen-Mitglieder zählen zur Mutter-Phase
            /* verknüpfte Phasen: EINE Einheit je Klasse (Vertreter = erste Phase),
               Mitglieder = Vereinigung — Knoten auf Pfaden zwischen Mitgliedern
               verschiedener Klassen-Phasen werden implizite Mitglieder (Fall A) */
            if f.link >= 0 && f.rep != fi { continue; }
            let fs: Vec<usize> = if f.link >= 0 { p.linkClasses[f.link as usize].clone() } else { vec![fi] };
            let mut pm: Vec<usize> = Vec::new();
            for v in 0..v_count {
                if let Some(u) = &v_unit[v] {
                    if u.p == pi && fs.iter().any(|&g| u.f == g as i64 || phase_anc(m, pi, g as i64, u.f)) { pm.push(v); }
                }
            }
            if !pm.is_empty() {
                let name = format!("Phase {}", fs.iter().map(|&g| p.phases[g].name.as_str()).collect::<Vec<_>>().join(" = "));
                units.push(HullUnit { p: pi, f: fi as i64, fs: Some(fs), depth: f.depth, name, mem: pm, hull: Vec::new() });
            }
        }
    }
    for u in units.iter_mut() {
        let d = reach_mark(va, &u.mem, &out);
        let a = reach_mark(va, &u.mem, &in_);
        u.hull = vec![0u8; v_count];
        for v in 0..v_count { u.hull[v] = if d[v] != 0 && a[v] != 0 { 1 } else { 0 }; }
    }

    let witness = |u: &HullUnit, v: usize| -> (i64, i64) {   // Mitglied ⇝ v und v ⇝ Mitglied
        let mut mem_set = vec![false; v_count];
        for &x in u.mem.iter() { mem_set[x] = true; }
        let find = |adj: &Vec<Vec<usize>>| -> i64 {
            let mut st = vec![v];
            let mut vis = vec![false; va];
            vis[v] = true;
            while let Some(x) = st.pop() {
                if x != v && x < v_count && mem_set[x] { return x as i64; }
                for &w in adj[x].iter() { if !vis[w] { vis[w] = true; st.push(w); } }
            }
            -1
        };
        (find(&in_), find(&out))
    };
    /* vergleichbar = gleiche Periode und ineinander geschachtelt (Phase ↔
       Subphase) oder verknüpft; a = Einheit (fs), b = Basis */
    let comparable = |a: &HullUnit, b: &Unit| -> bool {
        a.p == b.p && (a.f < 0 || b.f < 0 || fs_or_f(a).iter().any(|&g| phase_same(m, a.p, g as i64, b.f)
            || phase_anc_l(m, a.p, g as i64, b.f) || phase_anc_l(m, a.p, b.f, g as i64)))
    };

    let mut eff: Vec<Option<Unit>> = vec![None; v_count];
    let mut implicit: Vec<bool> = vec![false; v_count];
    let mut flex: Vec<Option<Vec<usize>>> = vec![None; v_count];   // verknüpfte Klasse: zulässige Klassen-Phasen
    let mut conflicts: Vec<String> = Vec::new();
    let mut conf_set: JsSet<usize> = JsSet::new();
    for v in 0..v_count {
        let in_u: Vec<usize> = (0..units.len()).filter(|&i| units[i].hull[v] != 0).collect();
        let ex = v_unit[v].as_ref();
        let mut base: Option<Unit> = None;
        if let Some(ex) = ex { base = Some(Unit { p: ex.p, f: ex.f }); }
        else if !in_u.is_empty() {
            let mut sorted = in_u.clone();
            // Komparator `b.depth-a.depth || a.p-b.p || a.f-b.f` (total, ganzzahlig); stabiler Sort wie V8
            sorted.sort_by(|&a, &b| {
                let (ua, ub) = (&units[a], &units[b]);
                ub.depth.cmp(&ua.depth).then(ua.p.cmp(&ub.p)).then(ua.f.cmp(&ub.f))
            });
            let deepest = &units[sorted[0]];
            base = Some(Unit { p: deepest.p, f: deepest.f });
        }
        let Some(mut base) = base else { continue };
        loop {                                                    // Verfeinerung Periode → Phase → Subphase …
            let ph = in_u.iter().copied().find(|&i| { let u = &units[i];
                u.p == base.p && u.f >= 0 && u.f != base.f
                    && fs_or_f(u).iter().any(|&g| m.periods[u.p].phases[g].parent == base.f) });
            let Some(ph) = ph else { break };
            let ph = &units[ph];
            /* verknüpfte Klasse: die Klassen-Phase unter der eigenen (phasenerhaltend) */
            let f = fs_or_f(ph).iter().copied().find(|&g| m.periods[ph.p].phases[g].parent == base.f);
            // `find` liefert hier immer einen Wert (dieselbe Bedingung wie `some` oben)
            base = Unit { p: ph.p, f: f.map(|g| g as i64).unwrap_or(-1) };
        }
        /* verknüpfte Phasen (phasenerhaltend, seit v2.12.1): jedes Mitglied
           behält seine Phase. Ein Knoten, den nur die Klassen-Hülle erfasst
           (ohne eigene Phase in der Klasse), kommt in eine der Klassen-Phasen
           unter seiner Einheit — welche, entscheidet das Raster (flex) */
        if base.f >= 0 {
            let ph = &m.periods[base.p].phases;
            let l = ph[base.f as usize].link;
            if l >= 0 {
                let fs = &m.periods[base.p].linkClasses[l as usize];
                let cand: Vec<usize> = match ex {
                    Some(ex) if ex.p == base.p && ex.f >= 0 =>
                        fs.iter().copied().filter(|&g| g as i64 == ex.f || phase_anc(m, base.p, ex.f, g as i64) || phase_anc(m, base.p, g as i64, ex.f)).collect(),
                    _ => fs.clone(),
                };
                if !cand.is_empty() && !cand.contains(&(base.f as usize)) { base = Unit { p: base.p, f: cand[0] as i64 }; }
                let ex_in_fs = match ex { Some(ex) => ex.p == base.p && ex.f >= 0 && fs.contains(&(ex.f as usize)), None => false };
                if cand.len() > 1 && !ex_in_fs { flex[v] = Some(cand.clone()); }
            }
        }
        implicit[v] = match ex { None => true, Some(ex) => ex.p != base.p || ex.f != base.f };
        for &ui in in_u.iter() {
            let u = &units[ui];
            if comparable(u, &base) { continue; }
            let (wa, wd) = witness(u, v);
            conf_set.add(v);
            conflicts.push(format!("Hüllen-Konflikt: {} ({}{}) liegt auf dem Pfad {} ⇝ {} ⇝ {} innerhalb {} — unvergleichbare Einheiten",
                v_name(m, verts, v), u_name(m, Some(&base)), if implicit[v] { ", implizit" } else { "" },
                if wa >= 0 { v_name(m, verts, wa as usize) } else { "?".to_string() }, v_name(m, verts, v),
                if wd >= 0 { v_name(m, verts, wd as usize) } else { "?".to_string() }, u.name));
        }
        eff[v] = Some(base);
    }
    let mut n_implicit = 0usize;
    for v in 0..v_count { if eff[v].is_some() && implicit[v] { n_implicit += 1; } }
    H { units, eff, implicit, flex, conflicts, confSet: conf_set, nImplicit: n_implicit }
}

/// `u.fs||[u.f]` — bei Perioden-Einheiten (`f=-1`) wäre `[u.f]` = `[-1]`; die Aufrufer prüfen vorher `f>=0`
/// bzw. die Vergleiche mit −1 schlagen fehl. Hier: Periode → leere Liste (gleiches Ergebnis).
fn fs_or_f(u: &HullUnit) -> Vec<usize> {
    match &u.fs { Some(fs) => fs.clone(), None => if u.f >= 0 { vec![u.f as usize] } else { Vec::new() } }
}

/* Zeitgleich-Zeilen ('cell'): Hülle wird auf der kontrahierten Sicht
   gerechnet (identisch zu 'contract') und auf die Einzelknoten entfaltet —
   alle Mitglieder einer Klasse tragen dieselbe effektive Einheit. */
pub fn hull_expand(h: &H, ctr: &Ctr, g: &Ctr) -> H {
    /* Ziel ist C.graph: bei 'cell'/'cellEach' die Einzelknoten, bei 'auto' bleiben Klassen in einem
       Container ein Vertex (Vertreter = erstes Mitglied, alle Mitglieder tragen dieselbe Einheit) */
    let n = g.V;
    let mut eff: Vec<Option<Unit>> = Vec::with_capacity(n);
    let mut implicit: Vec<bool> = Vec::with_capacity(n);
    let mut flex: Vec<Option<Vec<usize>>> = Vec::with_capacity(n);
    let mut conf_set: JsSet<usize> = JsSet::new();
    for nn in 0..n {
        let v = ctr.vOf[g.verts[nn][0]];
        eff.push(h.eff[v].clone());
        implicit.push(h.implicit[v]);
        flex.push(h.flex[v].clone());
        if h.confSet.has(&v) { conf_set.add(nn); }
    }
    H { units: h.units.clone(), eff, implicit, flex, conflicts: h.conflicts.clone(), confSet: conf_set, nImplicit: h.nImplicit }
}

/* ── Gruppenphasen (seit v2.5.0, Etappe 0) ─────────────────────────────
   Eine Gruppenphase gehört zu genau einer Gruppe und wird als waagerechtes
   Band über die Innenbreite des Gruppenrahmens gezeichnet; Untergruppen-
   Rahmen überlagern das Band (wie Gruppenrahmen ein Perioden-Band). Die
   Phasen einer Gruppe sind jung → alt geordnet (Listenreihenfolge) und
   liegen in getrennten Zeilenbereichen untereinander; die Zeilen eines
   Bands sind innerhalb der Gruppe exklusiv.

   Umsetzung als Zwangskanten (nie gezeichnet). Für Prüfung und Hülle je
   Phase q zwei virtuelle Vertices Kopf T = V+2q und Fuß B = V+2q+1 mit
   T → Mitglied → B, dazu B(i) → T(i+1) für die Phasenfolge der Gruppe
   (xE, nur Erreichbarkeit). Für das y-Raster dieselben Bedingungen als
   Kanten zwischen echten Vertices (rE): unterste Mitglieder der oberen
   Einheit → oberste der unteren — virtuelle Vertices würden in der
   Layerung je Phasengrenze zwei Ebenen kosten.
   1 Mitglieder: eine Zuordnung, die der Chronologie widerspricht (Zyklus
     aus Stratigrafie und Phasenfolge), wird mit Pfad-Zeugen verworfen.
   2 Implizite Mitglieder: Gruppenmitglieder ohne Phase, die zwischen Kopf
     und Fuß einer Phase zu liegen kommen (T ⇝ v ⇝ B), gehören dazu.
   3 Zeitgleich gesetzte Gruppenphasen: nur Prüfung (Kopf und Fuß der
     Klasse probeweise verschmolzen; ein Zyklus = Widerspruch zur
     Chronologie → Paar verworfen, das zuerst genannte bleibt). Keine
     Darstellung, keine Wirkung auf das Layout (contemporary.drawn=false).
   4 Übrige Gruppenmitglieder bekommen eine Lücke zwischen den Bändern
     (B(j−1) → v → T(j)): Fenster [lo,hi] aus der Erreichbarkeit, darin der
     Platz, der zur eigenen Periode passt und der Longest-Path-Lage am
     nächsten liegt. Phasen einer Untergruppe wandern als Ganzes.
   C = kontrahierte Sicht (bei zg 'cell': C.ctr). */

/// Einheit aus `unitsOf` (`{p, f, x}` — erster markierter Vertex je Einheit)
#[derive(Clone, Copy)]
struct UnitX { p: usize, f: i64, x: usize }

/// Lücken-Einheit (`{top, bot, q, ref, name}`); `q<0` = einzelner Vertex (frisches Objekt je v)
#[derive(Clone)]
struct GapUnit { top: usize, bot: usize, q: i64, r#ref: f64, name: String }

struct Gap { gi: usize, u: GapUnit, j: usize }

/// Zwangskanten-Graph: OUT/IN (Länge VA) + xE; `addE` hält alle drei synchron
struct XGraph { out: Vec<Vec<usize>>, in_: Vec<Vec<usize>>, x_e: Vec<[usize; 2]> }
impl XGraph {
    fn add_e(&mut self, a: usize, b: usize) { self.out[a].push(b); self.in_[b].push(a); self.x_e.push([a, b]); }
}

/// `layLongestPath(C, IN)` aus layering.js — lokale Kopie (Bezugslage, parameterfrei).
/// Werte sind ganzzahlig; f64, weil sie anschließend gemittelt werden.
fn lay_longest_path(c: &Ctr, in_: &[Vec<usize>]) -> Vec<f64> {
    let mut r = vec![0.0f64; c.V];
    for &v in c.topo.iter() { for &u in in_[v].iter() { r[v] = r[v].max(r[u] + 1.0); } }
    r
}

pub fn group_phase_rule(m: &Model, c: &Ctr) -> GP {
    let v_count = c.V;
    let v_e = &c.vE;
    let verts = &c.verts;
    let p_list = &m.gphases;
    let n_p = p_list.len();
    let mut res = GP { nv: 0, xE: Vec::new(), rE: Vec::new(), virt: Vec::new(), phases: Vec::new(), problems: Vec::new(), nImplicit: 0,
                       contemporary: GpContemporary { drawn: false, pairs: Vec::new(), classes: Vec::new(), rejected: Vec::new() } };
    if n_p == 0 { return res; }
    let va = v_count + 2 * n_p;
    let t = |q: usize| v_count + 2 * q;
    let b = |q: usize| v_count + 2 * q + 1;
    let mut g = XGraph { out: vec![Vec::new(); va], in_: vec![Vec::new(); va], x_e: Vec::new() };
    for &[a, bb] in v_e.iter() { g.out[a].push(bb); g.in_[bb].push(a); }
    let in_group = |n: usize, gi: usize| -> bool {
        let mut x = m.grpOf[n];
        while x >= 0 { if x as usize == gi { return true; } x = m.groups[x as usize].parent; }
        false
    };
    let v_in_g = |v: usize, gi: usize| -> bool { verts[v].iter().any(|&n| in_group(n, gi)) };
    for (q, f) in p_list.iter().enumerate() {
        res.virt.push(format!("Gruppenphase „{}\" (Kopf)", f.name));
        res.virt.push(format!("Gruppenphase „{}\" (Fuß)", f.name));
        g.add_e(t(q), b(q));
    }
    let mut g_list: Vec<usize> = Vec::new();                   // Gruppen mit Phasen
    for (gi, gr) in m.groups.iter().enumerate() {
        if !gr.gphases.is_empty() {
            g_list.push(gi);
            let mut i = 0;
            while i + 1 < gr.gphases.len() { g.add_e(b(gr.gphases[i]), t(gr.gphases[i + 1])); i += 1; }
        }
    }
    let phase_of_virt = |x: usize| (x - v_count) >> 1;

    /* 1 Mitglieder — Erreichbarkeit von/zu Kopf und Fuß ändert sich durch
       die eigenen Mitgliedskanten nicht, ein Lauf je Phase genügt */
    let mut mem_v: Vec<JsSet<usize>> = (0..n_p).map(|_| JsSet::new()).collect();
    let mut impl_v: Vec<JsSet<usize>> = (0..n_p).map(|_| JsSet::new()).collect();
    // pathTo: erster Treffer per Tiefensuche, Pfad s … Treffer
    let path_to = |s: usize, adj: &Vec<Vec<usize>>, hit: &dyn Fn(usize) -> bool| -> Option<Vec<usize>> {
        let mut par: Vec<Option<i64>> = vec![None; va];
        par[s] = Some(-1);
        let mut st = vec![s];
        while let Some(x) = st.pop() {
            if x != s && hit(x) {
                let mut p: Vec<usize> = Vec::new();
                let mut y = x as i64;
                while y >= 0 { p.insert(0, y as usize); y = par[y as usize].unwrap_or(-1); }
                return Some(p);
            }
            for &w in adj[x].iter() { if par[w].is_none() { par[w] = Some(x as i64); st.push(w); } }
        }
        None
    };
    /* Perioden-Verträglichkeit einer Zwangskante a → b: alles, was dadurch
       über etwas anderes zu liegen kommt (Vorfahren von a ↔ Nachfahren von b),
       darf keiner älteren Periode/Phase zugeordnet sein als dieses (explizite
       Zuordnungen) — sonst entstünden Hüllen- und Zeitkonflikte im Raster.
       unitsOf: verschiedene Einheiten der markierten echten Vertices. */
    let u_of = |v: usize| -> Option<Unit> { if v < v_count { m.unit[verts[v][0]].clone() } else { None } };
    let u_cmp = |a: &UnitX, bb: &UnitX| -> i64 {
        if a.p != bb.p { a.p as i64 - bb.p as i64 }
        else if a.f >= 0 && bb.f >= 0 && !phase_anc(m, a.p, a.f, bb.f) && !phase_anc(m, a.p, bb.f, a.f) { a.f - bb.f }
        else { 0 }
    };
    let u_nm = |u: &UnitX| -> String {
        if u.f >= 0 { format!("Phase {}", m.periods[u.p].phases[u.f as usize].name) } else { format!("Periode {}", m.periods[u.p].name) }
    };
    let units_of = |mark: &[u8]| -> Vec<UnitX> {
        let mut mp: JsMap<(usize, i64), UnitX> = JsMap::new();
        for x in 0..v_count {
            if mark[x] == 0 { continue; }
            if let Some(u) = u_of(x) {
                let key = (u.p, u.f);
                if !mp.has(&key) { mp.set(key, UnitX { p: u.p, f: u.f, x }); }
            }
        }
        mp.values().copied().collect()
    };
    let clash = |ua: &[UnitX], ub: &[UnitX]| -> Option<(UnitX, UnitX)> {
        for a in ua { for bb in ub { if u_cmp(a, bb) > 0 { return Some((*a, *bb)); } } }
        None
    };
    let up_u = |g: &XGraph, a: usize| -> Vec<UnitX> { units_of(&reach_mark(va, &[a], &g.in_)) };
    let dn_u = |g: &XGraph, bb: usize| -> Vec<UnitX> { units_of(&reach_mark(va, &[bb], &g.out)) };
    for (q, f) in p_list.iter().enumerate() {
        let anc = reach_mark(va, &[t(q)], &g.in_);
        let desc = reach_mark(va, &[b(q)], &g.out);
        let ua_t = units_of(&anc);
        let ud_b = units_of(&desc);                              // über dem Kopf / unter dem Fuß
        let mut seen = vec![false; v_count];
        for &n in f.members.iter() {
            let v = c.vOf[n];
            if seen[v] { continue; }
            seen[v] = true;
            if anc[v] == 0 && desc[v] == 0 {
                let cl = clash(&ua_t, &dn_u(&g, v)).or_else(|| clash(&up_u(&g, v), &ud_b));
                if let Some((c0, c1)) = cl {
                    res.problems.push(format!("Gruppenphase „{}\": SU {} widerspricht der Chronologie — nach der Phasenfolge läge {} ({}) über {} ({}) — Zuordnung verworfen",
                        f.name, v_name(m, verts, v), v_name(m, verts, c0.x), u_nm(&c0), v_name(m, verts, c1.x), u_nm(&c1)));
                    continue;
                }
            }
            if anc[v] != 0 || desc[v] != 0 {
                /* Zeuge: letzter echter Vertex vor dem ersten virtuellen des Pfads */
                let hit = |x: usize| x >= v_count;
                let p = if anc[v] != 0 { path_to(v, &g.out, &hit) } else { path_to(v, &g.in_, &hit) };
                let w = match &p { Some(p) if p.len() >= 2 => p[p.len() - 2], _ => v };
                let r = match &p { Some(p) => phase_of_virt(p[p.len() - 1]), None => q };
                res.problems.push(format!("Gruppenphase „{}\": SU {} widerspricht der Chronologie — {}, die Phasenfolge verlangt es umgekehrt — Zuordnung verworfen",
                    f.name, v_name(m, verts, v),
                    if w == v { format!("gehört zugleich zur Gruppenphase „{}\"", p_list[r].name) }
                    else { format!("liegt stratigrafisch {} {} (Gruppenphase „{}\")", if anc[v] != 0 { "über" } else { "unter" }, v_name(m, verts, w), p_list[r].name) }));
                continue;
            }
            mem_v[q].add(v);
            g.add_e(t(q), v);
            g.add_e(v, b(q));
        }
    }

    /* 2 implizite Mitglieder */
    for (q, f) in p_list.iter().enumerate() {
        let d = reach_mark(va, &[t(q)], &g.out);
        let a = reach_mark(va, &[b(q)], &g.in_);
        let sib = &m.groups[f.g].gphases;
        for v in 0..v_count {
            if d[v] == 0 || a[v] == 0 || mem_v[q].has(&v) || !v_in_g(v, f.g) { continue; }
            if sib.iter().any(|&r| r != q && mem_v[r].has(&v)) { continue; }
            mem_v[q].add(v);
            impl_v[q].add(v);
        }
    }

    /* 3 Zeitgleich-Paare: nur Prüfung gegen die Chronologie */
    {
        let mut uf: Vec<usize> = (0..n_p).collect();
        fn find(u: &[usize], mut q: usize) -> usize { while u[q] != q { q = u[q]; } q }
        let acyclic = |u: &[usize], g: &XGraph| -> bool {
            let rep = |x: usize| -> usize {
                if x < v_count { x } else if (x - v_count) & 1 == 1 { b(find(u, (x - v_count) >> 1)) } else { t(find(u, (x - v_count) >> 1)) }
            };
            let mut indeg: Vec<i32> = vec![0; va];
            let mut adj: Vec<Vec<usize>> = vec![Vec::new(); va];
            let mut edge = |a: usize, bb: usize| { let a = rep(a); let bb = rep(bb); if a != bb { adj[a].push(bb); indeg[bb] += 1; } };
            for &[a, bb] in v_e.iter() { edge(a, bb); }
            for &[a, bb] in g.x_e.iter() { edge(a, bb); }
            let mut st: Vec<usize> = Vec::new();
            let mut n = 0usize;
            let mut tot = 0usize;
            for x in 0..va { if rep(x) == x { tot += 1; if indeg[x] == 0 { st.push(x); } } }
            while let Some(x) = st.pop() { n += 1; for &w in adj[x].iter() { indeg[w] -= 1; if indeg[w] == 0 { st.push(w); } } }
            n == tot
        };
        for &[a, bb] in m.gpContemporary.iter() {
            let pair = GpPair { a: p_list[a].id.clone(), b: p_list[bb].id.clone() };
            if find(&uf, a) == find(&uf, bb) { continue; }       // Duplikat oder folgt schon aus angenommenen Paaren
            let mut u2 = uf.clone();
            let ra = find(&u2, a);
            let rb = find(&u2, bb);
            u2[ra] = rb;
            if !acyclic(&u2, &g) {
                let why = if p_list[a].g == p_list[bb].g { "Gruppenphasen derselben Gruppe liegen nacheinander" }
                          else { "widerspricht der Chronologie (Phasenfolge und Stratigrafie)" };
                res.contemporary.rejected.push(GpRejected { reason: why.to_string(), a: pair.a.clone(), b: pair.b.clone() });
                res.problems.push(format!("Zeitgleich Gruppenphase „{}\" = „{}\": {} — Paar verworfen", p_list[a].name, p_list[bb].name, why));
                continue;
            }
            uf = u2;
            res.contemporary.pairs.push(pair);
        }
        let mut cls: JsMap<usize, Vec<JsPrim>> = JsMap::new();
        for (q, f) in p_list.iter().enumerate() { let r = find(&uf, q); cls.entry_or_insert_with(r, Vec::new).push(f.id.clone()); }
        res.contemporary.classes = cls.values().filter(|cc| cc.len() > 1).cloned().collect();
        if !res.contemporary.pairs.is_empty() {
            res.problems.push(format!("Hinweis: {} Zeitgleich-Setzung(en) von Gruppenphasen werden nicht gezeichnet und wirken nicht auf das Layout", res.contemporary.pairs.len()));
        }
    }

    /* 4 Lücken für die übrigen Gruppenmitglieder */
    let mut in_r: Vec<Vec<usize>> = vec![Vec::new(); v_count];
    let mut out_r: Vec<Vec<usize>> = vec![Vec::new(); v_count];
    for &[a, bb] in v_e.iter() { in_r[bb].push(a); out_r[a].push(bb); }
    let r_ref = lay_longest_path(c, &in_r);                   // parameterfreie Bezugslage
    let is_desc = |gq: usize, anc: usize| -> bool {
        let mut x = m.groups[gq].parent;
        while x >= 0 { if x as usize == anc { return true; } x = m.groups[x as usize].parent; }
        false
    };
    let mut gaps: Vec<Gap> = Vec::new();
    for &gi in g_list.iter() {
        let q_list: Vec<usize> = m.groups[gi].gphases.clone();
        let k = q_list.len();
        let in_q = |mem_v: &Vec<JsSet<usize>>, v: usize| -> bool { q_list.iter().any(|&q| mem_v[q].has(&v)) };
        let ref_q: Vec<f64> = q_list.iter().map(|&q| {
            let mut s = 0.0f64; let mut cnt = 0usize;
            for &v in mem_v[q].iter() { s += r_ref[v]; cnt += 1; }
            if cnt != 0 { s / (cnt as f64) } else { f64::NAN }
        }).collect();
        /* Einheiten: einzelne Vertices; Phasen von Untergruppen als Ganzes,
           sofern keines ihrer Mitglieder selbst in einer Phase dieser Gruppe liegt */
        let mut pus: Vec<GapUnit> = Vec::new();                 // Phasen-Einheiten (EIN Objekt je q)
        let mut unit_of_v: Vec<Option<usize>> = vec![None; v_count];
        for (q, f) in p_list.iter().enumerate() {
            if !is_desc(f.g, gi) || mem_v[q].is_empty() { continue; }
            if mem_v[q].iter().any(|&v| in_q(&mem_v, v)) { continue; }
            let mut s = 0.0f64;
            for &v in mem_v[q].iter() { s += r_ref[v]; }
            let ui = pus.len();
            pus.push(GapUnit { top: t(q), bot: b(q), q: q as i64, r#ref: s / (mem_v[q].len() as f64), name: format!("Gruppenphase „{}\"", f.name) });
            for &v in mem_v[q].iter() { if unit_of_v[v].is_none() { unit_of_v[v] = Some(ui); } }
        }
        let mut done: JsSet<usize> = JsSet::new();                // Objekt-Identität der Phasen-Einheiten → Index in pus
        for &v in c.topo.iter() {
            if !v_in_g(v, gi) || in_q(&mem_v, v) { continue; }
            let u: GapUnit = match unit_of_v[v] {
                Some(ui) => { if done.has(&ui) { continue; } done.add(ui); pus[ui].clone() }
                None => GapUnit { top: v, bot: v, q: -1, r#ref: r_ref[v], name: format!("SU {}", v_name(m, verts, v)) },
            };
            let bw = reach_mark(va, &[u.top], &g.in_);
            let fw = reach_mark(va, &[u.bot], &g.out);
            let mut lo: i64 = 0;
            let mut hi: i64 = k as i64;
            for i in 0..k { if bw[t(q_list[i])] != 0 { lo = i as i64 + 1; } }
            for i in (0..k).rev() { if fw[b(q_list[i])] != 0 { hi = i as i64; } }
            if lo > hi {
                /* durch eine frühere Aufnahme zwischen Kopf und Fuß einer Phase
                   geraten (T ⇝ v ⇝ B): implizites Mitglied wie in Schritt 2 */
                let q = q_list[hi as usize];
                if u.q < 0 && lo == hi + 1 && bw[t(q)] != 0 && fw[b(q)] != 0 { mem_v[q].add(v); impl_v[q].add(v); }
                else {
                    res.problems.push(format!("{} (Gruppe „{}\", ohne Gruppenphase dieser Gruppe): liegt zwischen Mitgliedern der Gruppenphase „{}\" — nicht zeichenbar",
                        u.name, m.groups[gi].name, p_list[q].name));
                }
                continue;
            }
            /* Lücke j passt, wenn beide Zwangskanten perioden-verträglich sind */
            let u_up = units_of(&bw);
            let u_dn = units_of(&fw);
            let fits = |g: &XGraph, j: usize| -> bool {
                (j == 0 || clash(&up_u(g, b(q_list[j - 1])), &u_dn).is_none()) && (j == k || clash(&u_up, &dn_u(g, t(q_list[j]))).is_none())
            };
            let mut jref: i64 = 0;
            for &r in ref_q.iter() { if r < u.r#ref { jref += 1; } }
            let mut best: i64 = -1;
            let mut j = lo;
            while j <= hi {
                if fits(&g, j as usize) && (best < 0 || (j - jref).abs() < (best - jref).abs()) { best = j; }
                j += 1;
            }
            if best < 0 && u.q < 0 {
                /* keine Lücke passt zur Periode: die SU liegt zeitlich innerhalb
                   einer Phase (deren Band reicht über die Periode der SU hinweg) —
                   implizites Mitglied dieser Phase, wenn das perioden-verträglich
                   und zyklenfrei geht */
                let mut ad: i64 = -1;
                let mut i: i64 = std::cmp::max(0, lo - 1);
                while i <= std::cmp::min(k as i64 - 1, hi) && ad < 0 {
                    let qi = q_list[i as usize];
                    if fw[t(qi)] == 0 && bw[b(qi)] == 0 && clash(&up_u(&g, t(qi)), &u_dn).is_none() && clash(&u_up, &dn_u(&g, b(qi))).is_none() { ad = i; }
                    i += 1;
                }
                if ad >= 0 {
                    let qa = q_list[ad as usize];
                    mem_v[qa].add(v);
                    impl_v[qa].add(v);
                    g.add_e(t(qa), v);
                    g.add_e(v, b(qa));
                    continue;
                }
            }
            if best < 0 {
                /* weder Lücke noch Phase: ohne Zwangskante lassen — die SU kann
                   auf Höhe eines Bands stehen (R4), statt Perioden zu verletzen */
                res.problems.push(format!("{} (Gruppe „{}\", ohne Gruppenphase dieser Gruppe): kein Platz zwischen oder in den Gruppenphasen, der zur Perioden-Zuordnung passt — nicht zeichenbar",
                    u.name, m.groups[gi].name));
                continue;
            }
            let best = best as usize;
            if best > 0 { g.add_e(b(q_list[best - 1]), u.top); }
            if best < k { g.add_e(u.bot, t(q_list[best])); }
            gaps.push(Gap { gi, u, j: best });
        }
    }
    /* Raster-Kanten (erst jetzt — die Mitgliedschaften stehen fest):
       Phasenfolge direkt (deckt leere Lücken), Lücken-Einheiten zwischen
       ihren Nachbar-Phasen; Phasen ohne Mitglieder zählen nicht */
    /* oberste/unterste Mitglieder einer Phase (ohne Vorgänger/Nachfolger in
       der Phase) — jedes Mitglied erreicht ein unterstes und wird von einem
       obersten erreicht, die Kanten zwischen diesen genügen.
       (JS: topsC/botsC lazy gecacht; memV ist ab hier unverändert, daher hier vorab berechnet) */
    let tops: Vec<Vec<usize>> = (0..n_p).map(|q| mem_v[q].iter().copied().filter(|&v| !in_r[v].iter().any(|u| mem_v[q].has(u))).collect()).collect();
    let bots: Vec<Vec<usize>> = (0..n_p).map(|q| mem_v[q].iter().copied().filter(|&v| !out_r[v].iter().any(|w| mem_v[q].has(w))).collect()).collect();
    let mut r_seen: JsSet<usize> = JsSet::new();
    let mut link = |r_e: &mut Vec<[usize; 2]>, as_: &[usize], bs: &[usize]| {
        for &a in as_ { for &bb in bs {
            let key = a * v_count + bb;
            if a == bb || r_seen.has(&key) { continue; }
            r_seen.add(key);
            r_e.push([a, bb]);
        } }
    };
    for &gi in g_list.iter() {
        let qn: Vec<usize> = m.groups[gi].gphases.iter().copied().filter(|&q| !mem_v[q].is_empty()).collect();
        let mut i = 0;
        while i + 1 < qn.len() { link(&mut res.rE, &bots[qn[i]], &tops[qn[i + 1]]); i += 1; }
    }
    for gap in gaps.iter() {
        let q_list = &m.groups[gap.gi].gphases;
        let k = q_list.len();
        let u = &gap.u;
        let j = gap.j;
        let ut: Vec<usize> = if u.q >= 0 { tops[u.q as usize].clone() } else { vec![u.top] };
        let ub: Vec<usize> = if u.q >= 0 { bots[u.q as usize].clone() } else { vec![u.bot] };
        for i in (0..j).rev() { if !mem_v[q_list[i]].is_empty() { link(&mut res.rE, &bots[q_list[i]], &ut); break; } }
        for i in j..k { if !mem_v[q_list[i]].is_empty() { link(&mut res.rE, &ub, &tops[q_list[i]]); break; } }
    }

    res.nv = 2 * n_p;
    for (q, f) in p_list.iter().enumerate() {
        let mut mem: Vec<usize> = Vec::new();
        let mut impl_: Vec<usize> = Vec::new();
        for &v in mem_v[q].iter() {
            for &n in verts[v].iter() {
                if !in_group(n, f.g) { continue; }
                mem.push(n);
                if m.gpOf[n] != q as i64 { impl_.push(n); }
            }
        }
        res.nImplicit += impl_.len();
        res.phases.push(GpPhase { id: f.id.clone(), name: f.name.clone(), color: f.color.clone(), g: f.g,
                                  ord: m.groups[f.g].gphases.iter().position(|&x| x == q).unwrap_or(0), mem, r#impl: impl_ });
    }
    res.xE = g.x_e;                                             // JS: `res.xE` ist dasselbe Array, das `addE` füllt
    res
}
