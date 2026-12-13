//! Projektprüfung ohne Layout-Lauf (`validate_project`).
//!
//! Vertrag: Liefert die Prüfung `ok`, dann liefern `run_pipeline`/`api::run`
//! mit demselben Projekt weder `error` noch `fatal`. Geprüft wird alles, was die Engine selbst vor
//! Etappe 1 prüft (Modellaufbau: `build_model`-Hinweise; Kontraktion: `validate_and_contract`-Probleme,
//! Zyklus) — zusätzlich Schema, Id-Eindeutigkeit und Verweise, die die Engine stillschweigend verwirft.
//! Keine Bereinigung, keine Reparatur: jeder Befund trägt einen stabilen `code` und die betroffenen Ids.
//! Laufzeit linear in Knoten + Kanten (+ Mitgliedslisten); deterministisch; keine Zufallszahlen.
use crate::model::{build_model, phase_anc_ph};
use crate::types::{JsPrim, Model, Params};
use crate::validate::validate_and_contract;
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

/// Schwere eines Befunds: `Fatal` = `run` liefert Fatal/Error (oder die Engine stürzt ab);
/// `Dropped` = die Engine verwirft das Element (Kante, Paar, Mitglied, Zuweisung, Verknüpfung) und
/// rechnet ohne es; `Note` = reiner Hinweis, nichts verworfen.
#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Severity { Fatal, Dropped, Note }

/// Ein Befund. `code` ist stabil, `ids` = betroffene Ids (SU-, Perioden-, Gruppen-,
/// Gruppenphasen-ids als Strings; Zahlen-ids in JS-Schreibweise).
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Problem {
    pub code: &'static str,
    pub severity: Severity,
    pub message: String,
    pub ids: Vec<String>,
}
/// Ergebnis der Projektprüfung. `ok` = keine Befunde; `runnable` = kein Befund mit `Severity::Fatal`
/// (⇒ `run` liefert weder Error noch Fatal).
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Validation {
    pub ok: bool,
    pub runnable: bool,
    pub problems: Vec<Problem>,
}

/// Schwere je Code — leitet sich aus dem Verhalten der Engine (model.js/validate.js) ab.
pub fn severity_of(code: &str) -> Severity {
    match code {
        /* Engine-Abbruch: ungültiges Schema (Deserialisierung/Modellaufbau), Zyklus, Gruppen-Zyklus
           (Modellaufbau rekursiert endlos, wenn der Zyklus von einer Wurzel erreichbar ist) */
        "project_not_object" | "sus_missing" | "field_type" | "id_missing" | "id_type"
        | "cycle" | "cycle_via_contemporary" | "group_cycle" => Severity::Fatal,
        /* reine Hinweise */
        "name_missing" | "engine_note" => Severity::Note,
        /* alles andere: Element wird verworfen, Lauf geht weiter */
        _ => Severity::Dropped,
    }
}

fn id_str(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(crate::jsmath::js_number_to_string(n.as_f64().unwrap_or(f64::NAN))),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}
fn prim_str(p: &JsPrim) -> String {
    match p { JsPrim::Str(s) => s.clone(), JsPrim::Num(n) => crate::jsmath::js_number_to_string(*n),
              JsPrim::Bool(b) => b.to_string(), JsPrim::Null => "null".into() }
}

struct Ctx { problems: Vec<Problem> }
impl Ctx {
    fn add(&mut self, code: &'static str, message: String, ids: Vec<String>) {
        self.problems.push(Problem { code, severity: severity_of(code), message, ids });
    }
}

/// Liste `key` eines Objekts: fehlend/null → leer; kein Array → Befund `field_type`.
fn arr<'a>(c: &mut Ctx, obj: &'a Value, key: &str, path: &str) -> Vec<&'a Value> {
    match obj.get(key) {
        None | Some(Value::Null) => vec![],
        Some(Value::Array(a)) => a.iter().collect(),
        Some(_) => { c.add("field_type", format!("{path}.{key} muss ein Array sein"), vec![]); vec![] }
    }
}
fn opt_str_list(c: &mut Ctx, obj: &Value, key: &str, path: &str) -> Vec<String> {
    let mut out = Vec::new();
    for v in arr(c, obj, key, path) {
        match id_str(v) { Some(s) => out.push(s), None => c.add("field_type", format!("{path}.{key}: Eintrag ist keine Id (String oder Zahl)"), vec![]) }
    }
    out
}
fn req_id(c: &mut Ctx, obj: &Value, path: &str) -> Option<String> {
    match obj.get("id") {
        None | Some(Value::Null) => { c.add("id_missing", format!("{path}: id fehlt"), vec![]); None }
        Some(v) => match id_str(v) { Some(s) => Some(s), None => { c.add("id_type", format!("{path}.id muss String oder Zahl sein"), vec![]); None } },
    }
}
fn check_name(c: &mut Ctx, obj: &Value, path: &str, id: &Option<String>) {
    match obj.get("name") {
        None | Some(Value::Null) => c.add("name_missing", format!("{path}: name fehlt"), id.iter().cloned().collect()),
        Some(Value::String(_)) | Some(Value::Number(_)) => {}
        Some(_) => c.add("field_type", format!("{path}.name muss String oder Zahl sein"), id.iter().cloned().collect()),
    }
}
fn check_color(c: &mut Ctx, obj: &Value, path: &str, id: &Option<String>) {
    if let Some(v) = obj.get("color") { if !(v.is_null() || v.is_string()) {
        c.add("field_type", format!("{path}.color muss String oder null sein"), id.iter().cloned().collect()); } }
}

/// Zyklen: SCCs (Tarjan, iterativ) mit > 1 Knoten; Selbstkanten separat gemeldet.
fn sccs(n: usize, adj: &[Vec<usize>]) -> Vec<Vec<usize>> {
    let mut index = vec![usize::MAX; n]; let mut low = vec![0usize; n]; let mut on = vec![false; n];
    let mut stack = Vec::new(); let mut out = Vec::new(); let mut idx = 0usize;
    for root in 0..n {
        if index[root] != usize::MAX { continue; }
        let mut call: Vec<(usize, usize)> = vec![(root, 0)];
        index[root] = idx; low[root] = idx; idx += 1; stack.push(root); on[root] = true;
        while let Some(&mut (v, ref mut i)) = call.last_mut() {
            if *i < adj[v].len() {
                let w = adj[v][*i]; *i += 1;
                if index[w] == usize::MAX {
                    index[w] = idx; low[w] = idx; idx += 1; stack.push(w); on[w] = true; call.push((w, 0));
                } else if on[w] { low[v] = low[v].min(index[w]); }
            } else {
                call.pop();
                if let Some(&(u, _)) = call.last() { low[u] = low[u].min(low[v]); }
                if low[v] == index[v] {
                    let mut comp = Vec::new();
                    loop { let w = stack.pop().unwrap(); on[w] = false; comp.push(w); if w == v { break; } }
                    if comp.len() > 1 { comp.sort(); out.push(comp); }
                }
            }
        }
    }
    out.sort();
    out
}

/// Projektprüfung ohne Layout. Eingabe: Projekt-JSON (Wurzel oder Export-Objekt mit Feld `project`).
pub fn validate_project(project: &Value) -> Validation {
    let mut c = Ctx { problems: Vec::new() };
    let project = project.get("project").unwrap_or(project);
    let obj = match project.as_object() {
        Some(_) => project,
        None => { c.add("project_not_object", "Projekt ist kein JSON-Objekt".into(), vec![]);
                  return Validation { ok: false, runnable: false, problems: c.problems }; }
    };
    /* ── SUs ─────────────────────────────────────────────────────────── */
    let sus = match obj.get("sus") {
        Some(Value::Array(a)) => a.iter().collect::<Vec<_>>(),
        Some(_) => { c.add("field_type", "sus muss ein Array sein".into(), vec![]); return Validation { ok: false, runnable: false, problems: c.problems }; }
        None => { c.add("sus_missing", "sus fehlt".into(), vec![]); return Validation { ok: false, runnable: false, problems: c.problems }; }
    };
    let mut su_idx: HashMap<String, usize> = HashMap::new();
    let mut su_ids: Vec<Option<String>> = Vec::new();
    let mut dup: HashSet<String> = HashSet::new();
    for (i, s) in sus.iter().enumerate() {
        let path = format!("sus[{i}]");
        if !s.is_object() { c.add("field_type", format!("{path} muss ein Objekt sein"), vec![]); su_ids.push(None); continue; }
        let id = req_id(&mut c, s, &path);
        check_name(&mut c, s, &path, &id);
        for k in ["youngerThanPeriodId", "youngerOrEqualPeriodId", "olderThanPeriodId", "olderOrEqualPeriodId"] {
            if let Some(v) = s.get(k) { if !(v.is_null() || id_str(v).is_some()) {
                c.add("field_type", format!("{path}.{k} muss eine Id oder null sein"), id.iter().cloned().collect()); } }
        }
        if let Some(idv) = &id {
            if su_idx.contains_key(idv) { if dup.insert(idv.clone()) { c.add("su_id_duplicate", format!("SU-id „{idv}“ mehrfach"), vec![idv.clone()]); } }
            else { su_idx.insert(idv.clone(), i); }
        }
        su_ids.push(id);
    }
    let n = sus.len();
    let name_of = |i: usize| -> String { sus[i].get("name").and_then(id_str).unwrap_or_else(|| format!("#{i}")) };
    let sid = |i: usize| -> String { su_ids[i].clone().unwrap_or_else(|| format!("#{i}")) };
    /* ── Kanten ──────────────────────────────────────────────────────── */
    let mut adj = vec![Vec::new(); n];
    let mut seen_e: HashSet<(usize, usize)> = HashSet::new();
    for (i, e) in arr(&mut c, obj, "edges", "project").into_iter().enumerate() {
        let path = format!("edges[{i}]");
        if !e.is_object() { c.add("field_type", format!("{path} muss ein Objekt sein"), vec![]); continue; }
        let f = e.get("from").and_then(id_str); let t = e.get("to").and_then(id_str);
        let (f, t) = match (f, t) {
            (Some(f), Some(t)) => (f, t),
            _ => { c.add("edge_fields", format!("{path}: from/to fehlen oder sind keine Ids"), vec![]); continue; }
        };
        let (a, b) = (su_idx.get(&f).copied(), su_idx.get(&t).copied());
        if a.is_none() || b.is_none() {
            let mut ids = Vec::new(); if a.is_none() { ids.push(f.clone()); } if b.is_none() { ids.push(t.clone()); }
            c.add("edge_unknown_su", format!("Kante {f}→{t}: unbekannte SU"), ids); continue;
        }
        let (a, b) = (a.unwrap(), b.unwrap());
        if a == b { c.add("edge_self", format!("Kante {f}→{t}: Selbstkante"), vec![f.clone()]); continue; }
        if !seen_e.insert((a, b)) { c.add("edge_duplicate", format!("Kante {f}→{t} doppelt"), vec![f.clone(), t.clone()]); continue; }
        adj[a].push(b);
    }
    for comp in sccs(n, &adj) {
        let ids: Vec<String> = comp.iter().map(|&i| sid(i)).collect();
        let names: Vec<String> = comp.iter().map(|&i| name_of(i)).collect();
        c.add("cycle", format!("Zyklus in der Stratigrafie: {}", names.join(" → ")), ids);
    }
    /* ── Perioden / Phasen ───────────────────────────────────────────── */
    let periods = arr(&mut c, obj, "periods", "project");
    let mut per_idx: HashMap<String, usize> = HashMap::new(); let mut per_ids: Vec<Option<String>> = Vec::new();
    let mut dupp = HashSet::new();
    for (i, p) in periods.iter().enumerate() {
        let path = format!("periods[{i}]");
        if !p.is_object() { c.add("field_type", format!("{path} muss ein Objekt sein"), vec![]); per_ids.push(None); continue; }
        let id = req_id(&mut c, p, &path); check_name(&mut c, p, &path, &id); check_color(&mut c, p, &path, &id);
        if let Some(idv) = &id {
            if per_idx.contains_key(idv) { if dupp.insert(idv.clone()) { c.add("period_id_duplicate", format!("Perioden-id „{idv}“ mehrfach"), vec![idv.clone()]); } }
            else { per_idx.insert(idv.clone(), i); }
        }
        per_ids.push(id);
    }
    let mut parent_of: HashMap<usize, Vec<String>> = HashMap::new();   // Kind → Eltern-ids
    let mut su_period: HashMap<usize, Vec<String>> = HashMap::new();   // SU → Perioden/Phasen-ids
    let mut children: Vec<Vec<usize>> = vec![Vec::new(); periods.len()];
    for (i, p) in periods.iter().enumerate() {
        if !p.is_object() { continue; }
        let path = format!("periods[{i}]"); let pid = per_ids[i].clone().unwrap_or_default();
        for m in opt_str_list(&mut c, p, "members", &path) {
            match su_idx.get(&m) { Some(&v) => su_period.entry(v).or_default().push(pid.clone()),
                None => c.add("period_member_unknown", format!("Periode „{pid}“: Mitglied {m} unbekannt"), vec![pid.clone(), m]) }
        }
        for ch in opt_str_list(&mut c, p, "subPeriodIds", &path) {
            match per_idx.get(&ch) {
                Some(&ci) => { parent_of.entry(ci).or_default().push(pid.clone()); children[i].push(ci); }
                None => c.add("period_child_unknown", format!("Periode „{pid}“: subPeriodId {ch} unbekannt"), vec![pid.clone(), ch]),
            }
        }
    }
    for (ci, ps) in &parent_of { if ps.len() > 1 {
        let cid = per_ids[*ci].clone().unwrap_or_default();
        let mut ids = vec![cid.clone()]; ids.extend(ps.iter().cloned());
        c.add("period_child_multiple_parents", format!("Phase „{cid}“ hat mehrere Mütter"), ids); } }
    for comp in sccs(periods.len(), &children) {
        c.add("period_cycle", "Zyklus in subPeriodIds".into(), comp.iter().map(|&i| per_ids[i].clone().unwrap_or_default()).collect());
    }
    for i in 0..periods.len() { if children[i].contains(&i) {
        let id = per_ids[i].clone().unwrap_or_default(); c.add("period_cycle", format!("Phase „{id}“ enthält sich selbst"), vec![id]); } }
    for (v, ps) in &su_period { if ps.len() > 1 {
        let mut ids = vec![sid(*v)]; ids.extend(ps.iter().cloned());
        c.add("period_member_multiple", format!("SU {}: mehrfache Perioden-/Phasenzuordnung", name_of(*v)), ids); } }
    /* ── Gruppen ─────────────────────────────────────────────────────── */
    let groups = arr(&mut c, obj, "groups", "project");
    let mut grp_idx: HashMap<String, usize> = HashMap::new(); let mut grp_ids: Vec<Option<String>> = Vec::new();
    let mut dupg = HashSet::new();
    for (i, g) in groups.iter().enumerate() {
        let path = format!("groups[{i}]");
        if !g.is_object() { c.add("field_type", format!("{path} muss ein Objekt sein"), vec![]); grp_ids.push(None); continue; }
        let id = req_id(&mut c, g, &path); check_name(&mut c, g, &path, &id); check_color(&mut c, g, &path, &id);
        if let Some(w) = g.get("minW") { if !(w.is_null() || w.is_number()) {
            c.add("field_type", format!("{path}.minW muss eine Zahl sein"), id.iter().cloned().collect()); } }
        if let Some(idv) = &id {
            if grp_idx.contains_key(idv) { if dupg.insert(idv.clone()) { c.add("group_id_duplicate", format!("Gruppen-id „{idv}“ mehrfach"), vec![idv.clone()]); } }
            else { grp_idx.insert(idv.clone(), i); }
        }
        grp_ids.push(id);
    }
    let mut gparent: HashMap<usize, Vec<String>> = HashMap::new();
    let mut gchildren: Vec<Vec<usize>> = vec![Vec::new(); groups.len()];
    let mut su_groups: HashMap<usize, Vec<usize>> = HashMap::new();
    for (i, g) in groups.iter().enumerate() {
        if !g.is_object() { continue; }
        let path = format!("groups[{i}]"); let gid = grp_ids[i].clone().unwrap_or_default();
        for m in opt_str_list(&mut c, g, "members", &path) {
            match su_idx.get(&m) { Some(&v) => su_groups.entry(v).or_default().push(i),
                None => c.add("group_member_unknown", format!("Gruppe „{gid}“: Mitglied {m} unbekannt"), vec![gid.clone(), m]) }
        }
        for ch in opt_str_list(&mut c, g, "subgroupIds", &path) {
            match grp_idx.get(&ch) {
                Some(&ci) => { gparent.entry(ci).or_default().push(gid.clone()); gchildren[i].push(ci); }
                None => c.add("group_child_unknown", format!("Gruppe „{gid}“: subgroupId {ch} unbekannt"), vec![gid.clone(), ch]),
            }
        }
    }
    for (ci, ps) in &gparent { if ps.len() > 1 {
        let cid = grp_ids[*ci].clone().unwrap_or_default();
        let mut ids = vec![cid.clone()]; ids.extend(ps.iter().cloned());
        c.add("group_child_multiple_parents", format!("Gruppe „{cid}“ hat mehrere Muttergruppen"), ids); } }
    for comp in sccs(groups.len(), &gchildren) {
        c.add("group_cycle", "Zyklus in subgroupIds".into(), comp.iter().map(|&i| grp_ids[i].clone().unwrap_or_default()).collect());
    }
    for i in 0..groups.len() { if gchildren[i].contains(&i) {
        let id = grp_ids[i].clone().unwrap_or_default(); c.add("group_cycle", format!("Gruppe „{id}“ enthält sich selbst"), vec![id]); } }
    /* SU in zwei Gruppen: erlaubt nur, wenn geschachtelt (eine ist Vorfahr der anderen) */
    let is_anc = |a: usize, b: usize| -> bool {   // a Vorfahr von b (über gchildren)
        let mut stack = vec![a]; let mut seen = HashSet::new();
        while let Some(x) = stack.pop() { if x == b && x != a { return true; } if !seen.insert(x) { continue; }
            for &ch in &gchildren[x] { if ch == b { return true; } stack.push(ch); } }
        false
    };
    for (v, gs) in &su_groups { if gs.len() > 1 {
        let mut bad = false;
        for x in 0..gs.len() { for y in x + 1..gs.len() { if !(is_anc(gs[x], gs[y]) || is_anc(gs[y], gs[x])) { bad = true; } } }
        if bad { let mut ids = vec![sid(*v)]; ids.extend(gs.iter().map(|&g| grp_ids[g].clone().unwrap_or_default()));
                 c.add("group_member_not_nested", format!("SU {}: in nicht geschachtelten Gruppen", name_of(*v)), ids); } } }
    /* ── Zeitlosgruppen (seit v4.6.0): undatierte Mitglieder, gemeinsamer Container, periodId ─────────── */
    for (i, z) in arr(&mut c, obj, "zeitlos", "project").iter().enumerate() {
        let path = format!("zeitlos[{i}]");
        if !z.is_object() { c.add("field_type", format!("{path} muss ein Objekt sein"), vec![]); continue; }
        let id = req_id(&mut c, z, &path); check_name(&mut c, z, &path, &id); check_color(&mut c, z, &path, &id);
        let zid = id.clone().unwrap_or_default();
        let mut inner_groups: Vec<Option<usize>> = Vec::new();
        for m in opt_str_list(&mut c, z, "members", &path) {
            match su_idx.get(&m) {
                None => c.add("zeitlos_member_unknown", format!("Zeitlosgruppe „{zid}“: Mitglied {m} unbekannt"), vec![zid.clone(), m]),
                Some(&v) => {
                    if su_period.contains_key(&v) {
                        c.add("zeitlos_member_dated", format!("Zeitlosgruppe „{zid}“: SU {} ist datiert — nicht aufgenommen", name_of(v)), vec![zid.clone(), sid(v)]); continue; }
                    let gs = su_groups.get(&v).cloned().unwrap_or_default();            // innerste Gruppe der SU
                    inner_groups.push(gs.iter().copied().find(|&g| !gs.iter().any(|&h| h != g && is_anc(g, h))));
                }
            }
        }
        if inner_groups.is_empty() { c.add("zeitlos_empty", format!("Zeitlosgruppe „{zid}“: keine undatierten Mitglieder — ignoriert"), vec![zid.clone()]); }
        else if inner_groups.iter().any(|g| *g != inner_groups[0]) {
            c.add("zeitlos_mixed_groups", format!("Zeitlosgruppe „{zid}“: Mitglieder in verschiedenen Gruppen — ignoriert"), vec![zid.clone()]); }
        if let Some(pv) = z.get("periodId") { if !pv.is_null() {
            let known = id_str(pv).map_or(false, |p| per_idx.contains_key(&p));
            if !known { c.add("zeitlos_period_unknown", format!("Zeitlosgruppe „{zid}“: Periode {} fehlt — Engine wählt", id_str(pv).unwrap_or_default()), vec![zid.clone()]); } } }
    }
    /* ── Zeitgleich-Paare (SUs) ──────────────────────────────────────── */
    let mut pairs: Vec<(usize, usize)> = Vec::new();
    for (i, q) in arr(&mut c, obj, "contemporary", "project").into_iter().enumerate() {
        let (a, b) = (q.get("a").and_then(id_str), q.get("b").and_then(id_str));
        let (a, b) = match (a, b) { (Some(a), Some(b)) => (a, b), _ => { c.add("contemporary_fields", format!("contemporary[{i}]: a/b fehlen"), vec![]); continue; } };
        let (ia, ib) = (su_idx.get(&a).copied(), su_idx.get(&b).copied());
        if ia.is_none() || ib.is_none() {
            let mut ids = Vec::new(); if ia.is_none() { ids.push(a.clone()); } if ib.is_none() { ids.push(b.clone()); }
            c.add("contemporary_unknown_su", format!("Zeitgleich {a}={b}: unbekannte SU"), ids); continue;
        }
        if ia == ib { c.add("contemporary_self", format!("Zeitgleich {a}={a}: SU mit sich selbst"), vec![a]); continue; }
        pairs.push((ia.unwrap(), ib.unwrap()));
    }
    /* ── Gruppenphasen ───────────────────────────────────────────────── */
    let gphases = arr(&mut c, obj, "groupPhases", "project");
    let mut gp_idx: HashMap<String, usize> = HashMap::new(); let mut dupgp = HashSet::new();
    let mut su_gp: HashMap<usize, Vec<String>> = HashMap::new();
    for (i, q) in gphases.iter().enumerate() {
        let path = format!("groupPhases[{i}]");
        if !q.is_object() { c.add("field_type", format!("{path} muss ein Objekt sein"), vec![]); continue; }
        let id = req_id(&mut c, q, &path); check_name(&mut c, q, &path, &id); check_color(&mut c, q, &path, &id);
        let qid = id.clone().unwrap_or_default();
        if let Some(idv) = &id {
            if gp_idx.contains_key(idv) { if dupgp.insert(idv.clone()) { c.add("groupphase_id_duplicate", format!("Gruppenphasen-id „{idv}“ mehrfach"), vec![idv.clone()]); } }
            else { gp_idx.insert(idv.clone(), i); }
        }
        let gid = q.get("groupId").and_then(id_str);
        let gi = match &gid { Some(g) => grp_idx.get(g).copied(), None => None };
        if gi.is_none() {
            c.add("groupphase_group_unknown", format!("Gruppenphase „{qid}“: Gruppe {} fehlt", gid.clone().unwrap_or_else(|| "(ohne groupId)".into())),
                  { let mut v = vec![qid.clone()]; if let Some(g) = gid.clone() { v.push(g); } v });
        }
        for m in opt_str_list(&mut c, q, "members", &path) {
            match su_idx.get(&m) {
                None => c.add("groupphase_member_unknown", format!("Gruppenphase „{qid}“: Mitglied {m} unbekannt"), vec![qid.clone(), m]),
                Some(&v) => {
                    if let Some(g) = gi {
                        let inside = su_groups.get(&v).map(|gs| gs.iter().any(|&x| x == g || is_anc(g, x))).unwrap_or(false);
                        if !inside { c.add("groupphase_member_not_in_group", format!("Gruppenphase „{qid}“: SU {} liegt nicht in der Gruppe", name_of(v)), vec![qid.clone(), sid(v)]); }
                    }
                    su_gp.entry(v).or_default().push(qid.clone());
                }
            }
        }
    }
    for (v, qs) in &su_gp { if qs.len() > 1 {
        let mut ids = vec![sid(*v)]; ids.extend(qs.iter().cloned());
        c.add("groupphase_member_multiple", format!("SU {}: mehrfache Gruppenphasen-Zuordnung", name_of(*v)), ids); } }
    for (i, q) in arr(&mut c, obj, "groupPhaseContemporary", "project").into_iter().enumerate() {
        let (a, b) = (q.get("a").and_then(id_str), q.get("b").and_then(id_str));
        let (a, b) = match (a, b) { (Some(a), Some(b)) => (a, b), _ => { c.add("gpcontemporary_fields", format!("groupPhaseContemporary[{i}]: a/b fehlen"), vec![]); continue; } };
        let mut ids = Vec::new(); if !gp_idx.contains_key(&a) { ids.push(a.clone()); } if !gp_idx.contains_key(&b) { ids.push(b.clone()); }
        if !ids.is_empty() { c.add("gpcontemporary_unknown", format!("Zeitgleich Gruppenphasen {a}={b}: Gruppenphase fehlt"), ids); }
    }
    /* ── Datierungsschranken ─────────────────────────────────────────── */
    for (i, s) in sus.iter().enumerate() {
        for k in ["youngerThanPeriodId", "youngerOrEqualPeriodId", "olderThanPeriodId", "olderOrEqualPeriodId"] {
            if let Some(idv) = s.get(k).and_then(id_str) { if !per_idx.contains_key(&idv) {
                c.add("bound_unknown_unit", format!("SU {}: {k} verweist auf unbekannte Einheit {idv}", name_of(i)), vec![sid(i), idv]); } }
        }
    }
    /* ── Verknüpfte Subphasen (Semantik wie model.js) ────────────────── */
    let linked = arr(&mut c, obj, "linkedPhases", "project");
    let schema_ok = c.problems.iter().all(|p| !matches!(p.code, "project_not_object" | "sus_missing" | "field_type" | "id_missing" | "id_type"));
    if schema_ok {
        let m: Model = build_model(project);
        /* Einheit je id (wie unitOfId in model.js): (Periode, Phase|-1) */
        let mut unit: HashMap<String, (usize, i64)> = HashMap::new();
        for (pi, p) in m.periods.iter().enumerate() {
            unit.entry(prim_str(&p.id)).or_insert((pi, -1));
            for (fi, f) in p.phases.iter().enumerate() { unit.entry(prim_str(&f.id)).or_insert((pi, fi as i64)); }
        }
        for (i, q) in linked.iter().enumerate() {
            let (a, b) = (q.get("a").and_then(id_str), q.get("b").and_then(id_str));
            let (a, b) = match (a, b) { (Some(a), Some(b)) => (a, b), _ => { c.add("linkedphase_fields", format!("linkedPhases[{i}]: a/b fehlen"), vec![]); continue; } };
            let (ua, ub) = (unit.get(&a).copied(), unit.get(&b).copied());
            let (ua, ub) = match (ua, ub) { (Some(x), Some(y)) => (x, y), _ => {
                let mut ids = Vec::new(); if unit.get(&a).is_none() { ids.push(a.clone()); } if unit.get(&b).is_none() { ids.push(b.clone()); }
                c.add("linkedphase_unknown", format!("Verknüpfung {a} = {b}: Phase fehlt"), ids); continue; } };
            if ua.1 < 0 || ub.1 < 0 { c.add("linkedphase_not_phase", format!("Verknüpfung {a} = {b}: nur Phasen/Subphasen, keine Perioden"), vec![a, b]); continue; }
            if ua.0 != ub.0 { c.add("linkedphase_different_period", format!("Verknüpfung {a} = {b}: verschiedene Perioden"), vec![a, b]); continue; }
            let ph = &m.periods[ua.0].phases;
            if ph[ua.1 as usize].depth != ph[ub.1 as usize].depth { c.add("linkedphase_different_depth", format!("Verknüpfung {a} = {b}: verschiedene Tiefe"), vec![a, b]); continue; }
            if ua.1 == ub.1 { continue; }
            let (lo, hi) = (ua.1.min(ub.1), ua.1.max(ub.1));
            let mut between: Option<i64> = None;
            for x in lo + 1..hi { if !phase_anc_ph(ph, lo, x) && !phase_anc_ph(ph, x, hi) { between = Some(x); break; } }
            if let Some(x) = between {
                c.add("linkedphase_not_adjacent", format!("Verknüpfung {a} = {b}: nicht benachbart (dazwischen „{}“)", ph[x as usize].name), vec![a, b, prim_str(&ph[x as usize].id)]);
            }
        }
        /* Zeitgleich-Paare: Regeln aus validate.js (Einheit, Gruppe, Gruppenphase, Erreichbarkeit) */
        let reach = |from: usize, to: usize| -> bool {
            let mut st = vec![from]; let mut seen = vec![false; n];
            while let Some(x) = st.pop() { if x == to { return true; } if seen[x] { continue; } seen[x] = true; for &y in &adj[x] { st.push(y); } }
            false
        };
        let ukey = |v: usize| m.unit[v].as_ref().map(|u| (u.p, u.f));
        for &(a, b) in &pairs {
            let ids = vec![sid(a), sid(b)]; let nm = format!("{}={}", name_of(a), name_of(b));
            if ukey(a) != ukey(b) { c.add("contemporary_unit_mismatch", format!("Zeitgleich {nm}: verschiedene Perioden/Phasen"), ids); continue; }
            if m.grpOf[a] != m.grpOf[b] { c.add("contemporary_group_mismatch", format!("Zeitgleich {nm}: verschiedene Gruppen"), ids); continue; }
            if m.gpOf[a] >= 0 && m.gpOf[b] >= 0 && m.gpOf[a] != m.gpOf[b] {
                c.add("contemporary_groupphase_mismatch", format!("Zeitgleich {nm}: verschiedene Gruppenphasen derselben Gruppe"), ids); continue; }
            if reach(a, b) || reach(b, a) { c.add("contemporary_chronological", format!("Zeitgleich {nm}: stratigrafisch verbunden"), ids); }
        }
        /* Engine-Sicht: Kontraktion (zg 'contract' ist die strengste Form) — Kanten innerhalb einer
           Klasse, Zyklus durch Kontraktion */
        let cc = validate_and_contract(&m, &Params::default());
        for msg in &cc.problems {
            if msg.starts_with("Kante ") { c.add("edge_in_contemporary_class", msg.clone(), vec![]); }
        }
        if !cc.graph.acyclic && !c.problems.iter().any(|p| p.code == "cycle") {
            let mut cadj = vec![Vec::new(); cc.graph.V];
            for e in &cc.graph.vE { cadj[e[0]].push(e[1]); }
            for comp in sccs(cc.graph.V, &cadj) {
                let ids: Vec<String> = comp.iter().flat_map(|&v| cc.graph.verts[v].iter().map(|&u| sid(u))).collect();
                c.add("cycle_via_contemporary", "Zyklus durch Zeitgleich-Klassen (kontrahierter Graph)".into(), ids);
            }
            if !c.problems.iter().any(|p| p.code == "cycle_via_contemporary") {
                c.add("cycle_via_contemporary", "Zyklus durch Zeitgleich-Klassen (kontrahierter Graph)".into(), vec![]);
            }
        }
        /* Hinweise des Modellaufbaus, die oben nicht schon mit Code erfasst sind (Sicherheitsnetz) */
        for note in &m.notes {
            let covered = note.starts_with("Verknüpfung ") || note.starts_with("Untergruppe ") || note.contains("mehrfache ")
                || note.contains("nicht geschachtelten") || note.starts_with("Gruppenphase ") || note.starts_with("Zeitgleich-Paar der Gruppenphasen")
                || note.contains("Datierungsschranke") || note.contains("enthält sich selbst");
            if !covered { c.add("engine_note", note.clone(), vec![]); }
        }
    }
    let ok = c.problems.is_empty();
    let runnable = !c.problems.iter().any(|p| p.severity == Severity::Fatal);
    Validation { ok, runnable, problems: c.problems }
}
