//! Relations-Graph: Zyklus-/Duplikat-/Redundanz-Prüfung einer Kante, kürzester
//! Vorwärts-Weg, transitive Redundanz — Vorlage
//! `web/src/state/utils/graphValidation.ts`.
//!
//! Kanten-Konvention: `from` = jünger (oben), `to` = älter (unten).


use serde::{Deserialize, Serialize};

use crate::intern::{as_strs, Id, IdMap, IdSet, Interner};
use crate::{bad_input, to_json};

/// Noch nicht besucht.
const UNSET: u32 = u32::MAX;
/// Startknoten einer Suche (`parent = null` in der Vorlage).
const ROOT: u32 = u32::MAX - 1;

/// Vorwärts-Adjazenz wie `buildForwardAdj`: Nachfolger je Knoten in der
/// Reihenfolge der Kanten, Mehrfach-Kanten bleiben mehrfach.
struct Graph<'a> {
    ids: Interner<'a>,
    adj: Vec<Vec<u32>>,
}

impl<'a> Graph<'a> {
    /// `edges` flach `[von0, nach0, von1, nach1, …]`; `extra` = Knoten, die
    /// eine Nummer brauchen, auch wenn keine Kante sie nennt.
    fn new(edges: &[&'a str], extra: &[&'a str]) -> Self {
        let mut ids = Interner::with_capacity(edges.len() + extra.len());
        let mut adj: Vec<Vec<u32>> = Vec::new();
        for pair in edges.chunks_exact(2) {
            let a = ids.id(pair[0]);
            let b = ids.id(pair[1]);
            if adj.len() < ids.len() {
                adj.resize_with(ids.len(), Vec::new);
            }
            adj[a as usize].push(b);
        }
        for s in extra {
            ids.id(s);
        }
        adj.resize_with(ids.len(), Vec::new);
        Self { ids, adj }
    }

    fn path_to_root(&self, parent: &[u32], end: u32) -> Vec<&'a str> {
        // `while (node !== null) { path.push(node); node = parent.get(node) ?? null; }`
        let mut path: Vec<&'a str> = Vec::new();
        let mut node = end;
        loop {
            path.push(self.ids.name(node));
            let p = parent[node as usize];
            if p == ROOT {
                break;
            }
            node = p;
        }
        path.reverse();
        path
    }

    /// `findForwardPath(edges, fromId, toId, excludeDirect)`.
    fn find_forward_path(&self, from: u32, to: u32, exclude_direct: bool) -> Option<Vec<&'a str>> {
        let mut parent = vec![UNSET; self.adj.len()];
        parent[from as usize] = ROOT;
        let mut queue: Vec<u32> = Vec::new();
        for &nbr in &self.adj[from as usize] {
            if exclude_direct && nbr == to {
                continue;
            }
            if parent[nbr as usize] == UNSET {
                parent[nbr as usize] = from;
                queue.push(nbr);
            }
        }
        let mut head = 0;
        while head < queue.len() {
            let cur = queue[head];
            head += 1;
            if cur == to {
                return Some(self.path_to_root(&parent, cur));
            }
            for &next in &self.adj[cur as usize] {
                if parent[next as usize] == UNSET {
                    parent[next as usize] = cur;
                    queue.push(next);
                }
            }
        }
        None
    }
}

fn check_even(list: &[Id], n: usize, what: &str) -> Result<(), String> {
    if list.len() % n != 0 {
        return Err(bad_input(format!("{what}: Länge nicht durch {n} teilbar")));
    }
    Ok(())
}

// ─── validateEdge ───────────────────────────────────────────────────────────

#[derive(Deserialize)]
struct ValidateIn<'a> {
    #[serde(borrow)]
    e: Vec<Id<'a>>,
    #[serde(borrow)]
    from: Id<'a>,
    #[serde(borrow)]
    to: Id<'a>,
}

/// Feld-Reihenfolge = Schlüssel-Reihenfolge der Objekte der Vorlage.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Validation<'a> {
    pub valid: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub redundant: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub redundancy_path: Option<Vec<&'a str>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cycle_path: Option<Vec<&'a str>>,
}

impl<'a> Validation<'a> {
    fn rejected(reason: &'static str, cycle_path: Option<Vec<&'a str>>) -> Self {
        Self { valid: false, redundant: None, redundancy_path: None, reason: Some(reason), cycle_path }
    }
}

pub fn validate_edge_json(input: &str) -> Result<String, String> {
    let inp: ValidateIn = serde_json::from_str(input).map_err(bad_input)?;
    check_even(&inp.e, 2, "Kanten")?;
    let edges = as_strs(&inp.e);
    to_json(&validate_edge(&edges, &inp.from.0, &inp.to.0))
}

/// `validateEdge(edges, from, to)`: Reihenfolge self-loop → duplicate →
/// would-create-cycle → redundant.
pub fn validate_edge<'a>(edges: &[&'a str], from: &'a str, to: &'a str) -> Validation<'a> {
    if from == to {
        return Validation::rejected("self-loop", None);
    }
    if edges.chunks_exact(2).any(|p| p[0] == from && p[1] == to) {
        return Validation::rejected("duplicate", None);
    }
    let g = Graph::new(edges, &[from, to]);
    let from_i = g.ids.get(from).expect("from hat eine Nummer");
    let to_i = g.ids.get(to).expect("to hat eine Nummer");

    // Breitensuche ab `to` entlang der Vorwärts-Kanten: wird `from` erreicht,
    // schlösse from→to einen Kreis.
    let mut parent = vec![UNSET; g.adj.len()];
    parent[to_i as usize] = ROOT;
    let mut queue: Vec<u32> = vec![to_i];
    let mut head = 0;
    while head < queue.len() {
        let cur = queue[head];
        head += 1;
        if cur == from_i {
            let path = g.path_to_root(&parent, cur);
            let mut cycle: Vec<&'a str> = Vec::with_capacity(path.len() + 1);
            cycle.push(from);
            cycle.extend(path);
            return Validation::rejected("would-create-cycle", Some(cycle));
        }
        for &next in &g.adj[cur as usize] {
            if parent[next as usize] == UNSET {
                parent[next as usize] = cur;
                queue.push(next);
            }
        }
    }

    match g.find_forward_path(from_i, to_i, false) {
        Some(path) => Validation { valid: true, redundant: Some(true), redundancy_path: Some(path), reason: None, cycle_path: None },
        None => Validation { valid: true, redundant: None, redundancy_path: None, reason: None, cycle_path: None },
    }
}

// ─── findForwardPath ────────────────────────────────────────────────────────

#[derive(Deserialize)]
struct PathIn<'a> {
    #[serde(borrow)]
    e: Vec<Id<'a>>,
    #[serde(borrow)]
    from: Id<'a>,
    #[serde(borrow)]
    to: Id<'a>,
    /// `excludeDirect`
    x: bool,
}

pub fn find_forward_path_json(input: &str) -> Result<String, String> {
    let inp: PathIn = serde_json::from_str(input).map_err(bad_input)?;
    check_even(&inp.e, 2, "Kanten")?;
    let edges = as_strs(&inp.e);
    to_json(&find_forward_path(&edges, &inp.from.0, &inp.to.0, inp.x))
}

/// Kürzester Vorwärts-Weg `from → … → to`; `exclude_direct` überspringt den
/// direkten Schritt from→to.
pub fn find_forward_path<'a>(edges: &[&'a str], from: &'a str, to: &'a str, exclude_direct: bool) -> Option<Vec<&'a str>> {
    let g = Graph::new(edges, &[from, to]);
    let from_i = g.ids.get(from).expect("from hat eine Nummer");
    let to_i = g.ids.get(to).expect("to hat eine Nummer");
    g.find_forward_path(from_i, to_i, exclude_direct)
}

// ─── transitive Redundanz ───────────────────────────────────────────────────

#[derive(Deserialize)]
struct RedundantIn<'a> {
    /// Kanten flach `[id0, von0, nach0, id1, …]`.
    #[serde(borrow)]
    e: Vec<Id<'a>>,
    /// Gleichsetzungs-Repräsentanten flach `[su0, rep0, …]`. Vorhanden =
    /// `computeRedundantEdgeIdsAcrossSameAs` mit nicht leerer Map (Kanten auf
    /// Klassen umgelegt, Kanten innerhalb einer Klasse zählen als redundant).
    #[serde(borrow, default)]
    rep: Option<Vec<Id<'a>>>,
}

pub fn redundant_edge_ids_json(input: &str) -> Result<String, String> {
    let inp: RedundantIn = serde_json::from_str(input).map_err(bad_input)?;
    check_even(&inp.e, 3, "Kanten")?;
    let rep: Option<IdMap<&str, &str>> = match &inp.rep {
        None => None,
        Some(flat) => {
            check_even(flat, 2, "Repräsentanten")?;
            Some(flat.chunks_exact(2).map(|p| (p[0].0.as_ref(), p[1].0.as_ref())).collect())
        }
    };
    let mut edges: Vec<(&str, &str, &str)> = Vec::with_capacity(inp.e.len() / 3);
    for t in inp.e.chunks_exact(3) {
        edges.push((t[0].0.as_ref(), rep_of_ref(&rep, t[1].0.as_ref()), rep_of_ref(&rep, t[2].0.as_ref())));
    }
    to_json(&transitive_redundancy(&edges, rep.is_some()))
}

fn rep_of_ref<'a>(rep: &Option<IdMap<&'a str, &'a str>>, id: &'a str) -> &'a str {
    match rep {
        Some(m) => m.get(id).copied().unwrap_or(id),
        None => id,
    }
}

/// `transitiveRedundancy(edges, selfLoopRedundant)`: Ids aller Kanten, deren
/// Endpunkte auch über einen anderen Vorwärts-Weg verbunden sind. Rückgabe in
/// der Einfüge-Reihenfolge des Ergebnis-Sets der Vorlage.
pub fn transitive_redundancy<'a>(edges: &[(&'a str, &'a str, &'a str)], self_loop_redundant: bool) -> Vec<&'a str> {
    let mut redundant: Vec<&'a str> = Vec::new();
    let mut in_result: IdSet<&'a str> = IdSet::default();
    let mut add = |id: &'a str, redundant: &mut Vec<&'a str>| {
        if in_result.insert(id) {
            redundant.push(id);
        }
    };

    let mut index = Interner::with_capacity(edges.len());
    let mut succ: Vec<Vec<u32>> = Vec::new();
    let mut indeg: Vec<u32> = Vec::new();
    for &(id, from, to) in edges {
        if from == to {
            if self_loop_redundant {
                add(id, &mut redundant);
            }
            continue;
        }
        let a = index.id(from);
        let b = index.id(to);
        let need = a.max(b) as usize + 1;
        if succ.len() < need {
            succ.resize_with(need, Vec::new);
            indeg.resize(need, 0);
        }
        if !succ[a as usize].contains(&b) {
            succ[a as usize].push(b);
            indeg[b as usize] += 1;
        }
    }
    let n = succ.len();

    // Kahn: Reihenfolge jung → alt; was übrig bleibt, hängt in einem Zyklus.
    let mut topo: Vec<u32> = Vec::with_capacity(n);
    let mut deg = indeg.clone();
    for (i, d) in deg.iter().enumerate() {
        if *d == 0 {
            topo.push(i as u32);
        }
    }
    let mut qi = 0;
    while qi < topo.len() {
        let u = topo[qi] as usize;
        qi += 1;
        for &w in &succ[u] {
            deg[w as usize] -= 1;
            if deg[w as usize] == 0 {
                topo.push(w);
            }
        }
    }
    let mut in_topo = vec![false; n];
    for &u in &topo {
        in_topo[u as usize] = true;
    }

    // Erreichbarkeits-Bitmengen von unten (alt) nach oben (jung).
    let words = (n + 31) >> 5;
    let mut reach: Vec<Option<Vec<u32>>> = vec![None; n];
    let mut union: Vec<Option<Vec<u32>>> = vec![None; n];
    for &u in topo.iter().rev() {
        let u = u as usize;
        let mut un = vec![0u32; words];
        for &w in &succ[u] {
            if let Some(rw) = &reach[w as usize] {
                for k in 0..words {
                    un[k] |= rw[k];
                }
            }
        }
        let mut r = un.clone();
        for &w in &succ[u] {
            r[(w >> 5) as usize] |= 1u32 << (w & 31);
        }
        reach[u] = Some(r);
        union[u] = Some(un);
    }

    // Rückfall für Zyklus-Knoten: Suche ohne die direkte Kante.
    let reachable_indirectly = |from: u32, target: u32| -> bool {
        let mut visited = vec![false; n];
        let mut stack: Vec<u32> = Vec::new();
        for &w in &succ[from as usize] {
            if w != target {
                stack.push(w);
            }
        }
        while let Some(cur) = stack.pop() {
            if cur == target {
                return true;
            }
            if visited[cur as usize] {
                continue;
            }
            visited[cur as usize] = true;
            for &w in &succ[cur as usize] {
                if !visited[w as usize] {
                    stack.push(w);
                }
            }
        }
        false
    };

    for &(id, from, to) in edges {
        if from == to {
            continue;
        }
        let a = index.get(from).expect("Knoten hat eine Nummer");
        let b = index.get(to).expect("Knoten hat eine Nummer");
        let hit = match (&union[a as usize], in_topo[a as usize]) {
            (Some(un), true) => (un[(b >> 5) as usize] & (1u32 << (b & 31))) != 0,
            _ => reachable_indirectly(a, b),
        };
        if hit {
            add(id, &mut redundant);
        }
    }
    redundant
}
