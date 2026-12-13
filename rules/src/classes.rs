//! Gleichsetzungs- und Zeitgleich-Klassen (Stufe 2, 2026-12-10) — Vorlagen in
//! `web/src/state/utils`: `sameAs.ts` (`canAddSameAsPair`,
//! `chronologicalReach`), `contemporary.ts` (`canAddContemporaryPair`),
//! `contemporaryEdges.ts` (`contemporaryEdgeConflict`,
//! `contemporaryBlockedCandidates`), `groupCascade.ts`
//! (`findEnclosedGroupCandidates`).
//!
//! Kanten-Konvention: `from` = jünger (oben), `to` = älter (unten).

use serde::{Deserialize, Serialize};

use crate::intern::{as_strs, Id, IdSet, Interner, OrdMap, OrdSet};
use crate::same_as::build_same_as_rep;
use crate::{bad_input, to_json};

/// Noch nicht besucht.
const UNSET: u32 = u32::MAX;
/// Startknoten einer Suche (`parent = null` in der Vorlage).
const ROOT: u32 = u32::MAX - 1;

// ─── gemeinsame Bausteine ───────────────────────────────────────────────────

/// `Map<ID, ID>` aus der flachen Liste `[su0, rep0, …]`, Einfüge-Reihenfolge wie übergeben.
pub(crate) fn rep_map<'a>(ids: &mut Interner<'a>, flat: &[&'a str]) -> OrdMap<u32> {
    let mut m = OrdMap::default();
    for p in flat.chunks_exact(2) {
        let k = ids.id(p[0]);
        let v = ids.id(p[1]);
        m.set(k, v);
    }
    m
}

/// `rep.get(x) ?? x`.
pub(crate) fn rep_of(rep: &OrdMap<u32>, x: u32) -> u32 {
    rep.get(x).copied().unwrap_or(x)
}

/// `sameAsClassMembers(rep)`: Mitglieder je Repräsentant in der Reihenfolge von `rep`.
pub(crate) fn class_members(rep: &OrdMap<u32>) -> OrdMap<Vec<u32>> {
    let mut out: OrdMap<Vec<u32>> = OrdMap::default();
    for &su in &rep.keys {
        let r = *rep.get(su).expect("Schlüssel mit Wert");
        if let Some(l) = out.get_mut(r) {
            l.push(su);
        } else {
            out.set(r, vec![su]);
        }
    }
    out
}

/// Menge von Paar-Schlüsseln der Form `${a}{trenner}${b}`. Die Vorlage bildet
/// den Schlüssel als TEXT — enthält eine Id selbst den Trenner, können zwei
/// verschiedene Paare denselben Schlüssel haben. Nur dann wird hier wirklich
/// Text verglichen, sonst das Nummern-Paar (gleiches Ergebnis, schneller).
pub(crate) struct PairKeys {
    sep: &'static str,
    text: Option<IdSet<String>>,
    nums: IdSet<(u32, u32)>,
}

impl PairKeys {
    pub(crate) fn new(sep: &'static str, ids: &Interner) -> Self {
        let ambiguous = ids.names().iter().any(|n| n.contains(sep));
        Self { sep, text: if ambiguous { Some(IdSet::default()) } else { None }, nums: IdSet::default() }
    }

    /// true, wenn der Schlüssel neu ist.
    pub(crate) fn add(&mut self, ids: &Interner, a: u32, b: u32) -> bool {
        match &mut self.text {
            Some(t) => t.insert(format!("{}{}{}", ids.name(a), self.sep, ids.name(b))),
            None => self.nums.insert((a, b)),
        }
    }
}

fn pairs_of<'c>(ids: &mut Interner<'c>, flat: &'c [Id<'c>], what: &str) -> Result<Vec<(u32, u32)>, String> {
    if flat.len() % 2 != 0 {
        return Err(bad_input(format!("{what}: ungerade Länge")));
    }
    Ok(flat.chunks_exact(2).map(|p| (ids.id(p[0].0.as_ref()), ids.id(p[1].0.as_ref()))).collect())
}

fn even(flat: &[Id], what: &str) -> Result<(), String> {
    if flat.len() % 2 != 0 {
        return Err(bad_input(format!("{what}: ungerade Länge")));
    }
    Ok(())
}

fn adjacency(n: usize, edges: &[(u32, u32)], forward: bool) -> Vec<Vec<u32>> {
    let mut adj: Vec<Vec<u32>> = vec![Vec::new(); n];
    for &(from, to) in edges {
        if forward {
            adj[from as usize].push(to);
        } else {
            adj[to as usize].push(from);
        }
    }
    adj
}

/// `while (n !== null) { path.push(n); n = parent.get(n) ?? null; }`, umgedreht.
fn path_up<'a>(ids: &Interner<'a>, parent: &[u32], end: u32) -> Vec<&'a str> {
    let mut path: Vec<&'a str> = Vec::new();
    let mut node = end;
    loop {
        path.push(ids.name(node));
        let p = parent[node as usize];
        if p == ROOT {
            break;
        }
        node = p;
    }
    path.reverse();
    path
}

// ─── canAddSameAsPair ───────────────────────────────────────────────────────

/// Feld-Reihenfolge = Schlüssel-Reihenfolge der Vorlage.
#[derive(Serialize)]
pub(crate) struct PairVerdict<'a> {
    pub(crate) valid: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) reason: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) path: Option<Vec<&'a str>>,
}

impl<'a> PairVerdict<'a> {
    fn ok() -> Self {
        Self { valid: true, reason: None, path: None }
    }

    fn no(reason: &'static str, path: Option<Vec<&'a str>>) -> Self {
        Self { valid: false, reason: Some(reason), path }
    }
}

/// `findPathBetweenClasses`: gerichteter Weg zwischen den Klassen von a und b,
/// erst vorwärts, dann rückwärts; jede Klasse zählt als ein Knoten.
fn find_path_between_classes<'a>(
    ids: &Interner<'a>,
    edges: &[(u32, u32)],
    rep: &OrdMap<u32>,
    members: &OrdMap<Vec<u32>>,
    a: u32,
    b: u32,
) -> Option<Vec<&'a str>> {
    let n = ids.len();
    let target = rep_of(rep, b);
    let start_rep = rep_of(rep, a);
    for forward in [true, false] {
        let adj = adjacency(n, edges, forward);
        let mut parent = vec![UNSET; n];
        let mut queue: Vec<u32> = Vec::new();
        if let Some(list) = members.get(start_rep) {
            for &su in list {
                parent[su as usize] = ROOT;
                queue.push(su);
            }
        }
        if parent[a as usize] == UNSET {
            parent[a as usize] = ROOT;
            queue.push(a);
        }
        let mut head = 0;
        while head < queue.len() {
            let cur = queue[head];
            head += 1;
            if rep_of(rep, cur) == target && parent[cur as usize] != ROOT {
                return Some(path_up(ids, &parent, cur));
            }
            for &next in &adj[cur as usize] {
                if parent[next as usize] != UNSET {
                    continue;
                }
                parent[next as usize] = cur;
                queue.push(next);
                // Klassen-Sprung: mit einem Mitglied sind alle Mitglieder erreicht.
                if let Some(list) = rep.get(next).and_then(|&r| members.get(r)) {
                    for &su in list {
                        if parent[su as usize] == UNSET {
                            parent[su as usize] = next;
                            queue.push(su);
                        }
                    }
                }
            }
        }
    }
    None
}

/// `canAddSameAsPair(pairs, edges, a, b)` — Paare und Kanten flach.
pub(crate) fn can_add_same_as_pair<'a>(pairs: &[&'a str], edges: &[&'a str], a: &'a str, b: &'a str) -> PairVerdict<'a> {
    if a == b {
        return PairVerdict::no("self", None);
    }
    let flat = build_same_as_rep(pairs, None);
    let mut ids = Interner::with_capacity(flat.len() / 2 + edges.len() + 2);
    let rep = rep_map(&mut ids, &flat);
    let an = ids.id(a);
    let bn = ids.id(b);
    if rep_of(&rep, an) == rep_of(&rep, bn) {
        return PairVerdict::no("duplicate", None);
    }
    let e: Vec<(u32, u32)> = edges.chunks_exact(2).map(|p| (ids.id(p[0]), ids.id(p[1]))).collect();
    let members = class_members(&rep);
    match find_path_between_classes(&ids, &e, &rep, &members, an, bn) {
        Some(path) => PairVerdict::no("chronological-path", Some(path)),
        None => PairVerdict::ok(),
    }
}

#[derive(Deserialize)]
struct SameAsPairIn<'a> {
    /// Paare flach `[a0, b0, …]`.
    #[serde(borrow)]
    p: Vec<Id<'a>>,
    #[serde(borrow)]
    e: Vec<Id<'a>>,
    #[serde(borrow)]
    a: Id<'a>,
    #[serde(borrow)]
    b: Id<'a>,
}

pub fn can_add_same_as_pair_json(input: &str) -> Result<String, String> {
    let inp: SameAsPairIn = serde_json::from_str(input).map_err(bad_input)?;
    even(&inp.p, "Paare")?;
    even(&inp.e, "Kanten")?;
    to_json(&can_add_same_as_pair(&as_strs(&inp.p), &as_strs(&inp.e), inp.a.0.as_ref(), inp.b.0.as_ref()))
}

// ─── chronologicalReach ─────────────────────────────────────────────────────

#[derive(Deserialize)]
struct ReachIn<'a> {
    #[serde(borrow)]
    e: Vec<Id<'a>>,
    /// `rep` flach `[su0, rep0, …]`.
    #[serde(borrow)]
    rep: Vec<Id<'a>>,
    #[serde(borrow)]
    a: Id<'a>,
}

/// Die beiden `parent`-Maps der Vorlage (vorwärts, rückwärts), je flach
/// `[knoten, vorgänger | null, …]` in Einfüge-Reihenfolge.
#[derive(Serialize)]
struct ReachOut<'a> {
    f: Vec<Option<&'a str>>,
    b: Vec<Option<&'a str>>,
}

pub fn chronological_reach_json(input: &str) -> Result<String, String> {
    let inp: ReachIn = serde_json::from_str(input).map_err(bad_input)?;
    even(&inp.rep, "Klassen")?;
    let mut ids = Interner::with_capacity(inp.e.len() + inp.rep.len() + 1);
    let rep = rep_map(&mut ids, &as_strs(&inp.rep));
    let a = ids.id(inp.a.0.as_ref());
    let edges = pairs_of(&mut ids, &inp.e, "Kanten")?;
    let n = ids.len();
    let members = class_members(&rep);
    let start: Vec<u32> = match rep.get(a) {
        Some(&r) => members.get(r).cloned().unwrap_or_else(|| vec![a]),
        None => vec![a],
    };
    let mut maps: Vec<Vec<Option<&str>>> = Vec::with_capacity(2);
    for forward in [true, false] {
        let adj = adjacency(n, &edges, forward);
        let mut parent = vec![UNSET; n];
        let mut order: Vec<u32> = Vec::new();
        let mut queue: Vec<u32> = Vec::new();
        for &su in &start {
            if parent[su as usize] == UNSET {
                order.push(su);
            }
            parent[su as usize] = ROOT;
            queue.push(su);
        }
        if parent[a as usize] == UNSET {
            parent[a as usize] = ROOT;
            order.push(a);
            queue.push(a);
        }
        let mut head = 0;
        while head < queue.len() {
            let cur = queue[head];
            head += 1;
            for &next in &adj[cur as usize] {
                if parent[next as usize] != UNSET {
                    continue;
                }
                parent[next as usize] = cur;
                order.push(next);
                queue.push(next);
                let Some(&r) = rep.get(next) else { continue };
                if let Some(list) = members.get(r) {
                    for &su in list {
                        if parent[su as usize] == UNSET {
                            parent[su as usize] = next;
                            order.push(su);
                            queue.push(su);
                        }
                    }
                }
            }
        }
        let mut flat: Vec<Option<&str>> = Vec::with_capacity(order.len() * 2);
        for &k in &order {
            flat.push(Some(ids.name(k)));
            let p = parent[k as usize];
            flat.push(if p == ROOT { None } else { Some(ids.name(p)) });
        }
        maps.push(flat);
    }
    let b = maps.pop().expect("zwei Richtungen");
    let f = maps.pop().expect("zwei Richtungen");
    to_json(&ReachOut { f, b })
}

// ─── canAddContemporaryPair ─────────────────────────────────────────────────

#[derive(Deserialize)]
struct ContemporaryIn<'a> {
    /// Zeitgleich-Paare flach.
    #[serde(borrow)]
    c: Vec<Id<'a>>,
    /// Gleichsetzungs-Paare flach.
    #[serde(borrow)]
    s: Vec<Id<'a>>,
    #[serde(borrow)]
    e: Vec<Id<'a>>,
    /// Perioden: Id und Mitglieder, in Listen-Reihenfolge.
    #[serde(borrow)]
    pk: Vec<Id<'a>>,
    #[serde(borrow)]
    pm: Vec<Vec<Id<'a>>>,
    #[serde(borrow)]
    a: Id<'a>,
    #[serde(borrow)]
    b: Id<'a>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Propagate<'a> {
    pub(crate) period_id: &'a str,
    pub(crate) su_ids: Vec<&'a str>,
}

/// Feld-Reihenfolge = Schlüssel-Reihenfolge der Vorlage.
#[derive(Serialize)]
pub(crate) struct ContemporaryVerdict<'a> {
    pub(crate) valid: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) propagate: Option<Propagate<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) reason: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) path: Option<Vec<&'a str>>,
}

/// `contemporaryClassOf(pairs, suId)`: die Klasse der SU (mit ihr selbst), ohne Partner `[suId]`.
pub(crate) fn class_of<'a>(pairs: &[&'a str], su: &'a str) -> Vec<&'a str> {
    let flat = build_same_as_rep(pairs, None);
    let Some(r) = flat.chunks_exact(2).find(|p| p[0] == su).map(|p| p[1]) else {
        return vec![su];
    };
    flat.chunks_exact(2).filter(|p| p[1] == r).map(|p| p[0]).collect()
}

/// `periodOfMembers(members, periods)`: erste Periode mit einem der Mitglieder.
pub(crate) fn period_of_members<'a>(members: &[&str], pk: &[&'a str], pm: &[Vec<&'a str>]) -> Option<&'a str> {
    let set: IdSet<&str> = members.iter().copied().collect();
    pk.iter().zip(pm).find(|(_, m)| m.iter().any(|x| set.contains(x))).map(|(id, _)| *id)
}

/// `canAddContemporaryPair(contemporary, sameAs, edges, periods, a, b)` — Paare
/// und Kanten flach, Perioden als Id-Liste `pk` mit Mitgliedern `pm`.
pub(crate) fn can_add_contemporary_pair<'a>(
    contemporary: &[&'a str],
    same_as: &[&'a str],
    edges: &[&'a str],
    pk: &[&'a str],
    pm: &[Vec<&'a str>],
    a: &'a str,
    b: &'a str,
) -> ContemporaryVerdict<'a> {
    let no = |reason: &'static str, path: Option<Vec<&'a str>>| ContemporaryVerdict { valid: false, propagate: None, reason: Some(reason), path };
    if a == b {
        return no("self", None);
    }
    if contemporary.chunks_exact(2).any(|p| (p[0] == a && p[1] == b) || (p[0] == b && p[1] == a)) {
        return no("duplicate", None);
    }
    let same_rep = build_same_as_rep(same_as, None);
    let rep_str = |x: &str| same_rep.chunks_exact(2).find(|p| p[0] == x).map(|p| p[1]);
    if rep_str(a).unwrap_or(a) == rep_str(b).unwrap_or(b) {
        return no("same-class", None);
    }
    // Zeit-Klassen: Gleichsetzung und Zeitgleichheit zusammen.
    let mut combined = same_as.to_vec();
    combined.extend_from_slice(contemporary);
    let check = can_add_same_as_pair(&combined, edges, a, b);
    if !check.valid {
        if check.reason == Some("duplicate") {
            return no("duplicate", None);
        }
        return no("chronological-path", check.path);
    }

    let class_a = class_of(contemporary, a);
    let class_b = class_of(contemporary, b);
    let period_a = period_of_members(&class_a, pk, pm);
    let period_b = period_of_members(&class_b, pk, pm);
    if let (Some(pa), Some(pb)) = (period_a, period_b) {
        if pa != pb {
            return no("period-conflict", None);
        }
    }
    if let Some(period_id) = period_a.or(period_b) {
        // `periods.find(p => p.id === periodId)?.members ?? []` — der ERSTE Eintrag mit dieser Id.
        let assigned: IdSet<&str> = match pk.iter().position(|p| *p == period_id) {
            Some(i) => pm[i].iter().copied().collect(),
            None => IdSet::default(),
        };
        let su_ids: Vec<&str> = class_a.iter().chain(class_b.iter()).copied().filter(|id| !assigned.contains(id)).collect();
        if !su_ids.is_empty() {
            return ContemporaryVerdict { valid: true, propagate: Some(Propagate { period_id, su_ids }), reason: None, path: None };
        }
    }
    ContemporaryVerdict { valid: true, propagate: None, reason: None, path: None }
}

pub fn can_add_contemporary_pair_json(input: &str) -> Result<String, String> {
    let inp: ContemporaryIn = serde_json::from_str(input).map_err(bad_input)?;
    even(&inp.c, "Zeitgleich-Paare")?;
    even(&inp.s, "Gleichsetzungs-Paare")?;
    even(&inp.e, "Kanten")?;
    if inp.pk.len() != inp.pm.len() {
        return Err(bad_input("Perioden: Längen passen nicht"));
    }
    let pm: Vec<Vec<&str>> = inp.pm.iter().map(|m| as_strs(m)).collect();
    to_json(&can_add_contemporary_pair(
        &as_strs(&inp.c),
        &as_strs(&inp.s),
        &as_strs(&inp.e),
        &as_strs(&inp.pk),
        &pm,
        inp.a.0.as_ref(),
        inp.b.0.as_ref(),
    ))
}

// ─── contemporaryEdgeConflict ───────────────────────────────────────────────

#[derive(Deserialize)]
struct EdgeConflictIn<'a> {
    /// `timeRep` flach.
    #[serde(borrow)]
    rep: Vec<Id<'a>>,
    /// `timeEdges` flach.
    #[serde(borrow)]
    e: Vec<Id<'a>>,
    /// `contemporaryPairs` flach `[a0, b0, …]`.
    #[serde(borrow)]
    p: Vec<Id<'a>>,
    #[serde(borrow)]
    from: Id<'a>,
    #[serde(borrow)]
    to: Id<'a>,
    /// Zusätzlich geplante Relationen (Original-Ids), flach.
    #[serde(borrow, default)]
    x: Vec<Id<'a>>,
}

#[derive(Serialize)]
struct EdgeConflictOut<'a> {
    path: Vec<&'a str>,
    classes: Vec<Vec<&'a str>>,
    /// Stellen der beteiligten Paare in `contemporaryPairs` (die Brücke liest daraus die Paar-Ids).
    pairs: Vec<usize>,
}

pub fn contemporary_edge_conflict_json(input: &str) -> Result<String, String> {
    let inp: EdgeConflictIn = serde_json::from_str(input).map_err(bad_input)?;
    even(&inp.rep, "Klassen")?;
    let mut ids = Interner::with_capacity(inp.rep.len() + inp.e.len() + inp.p.len() + inp.x.len() + 2);
    let rep = rep_map(&mut ids, &as_strs(&inp.rep));
    let time_edges = pairs_of(&mut ids, &inp.e, "Kanten")?;
    let extra = pairs_of(&mut ids, &inp.x, "geplante Kanten")?;
    let pairs = pairs_of(&mut ids, &inp.p, "Paare")?;
    let from = ids.id(inp.from.0.as_ref());
    let to = ids.id(inp.to.0.as_ref());
    let n = ids.len();
    let r = |x: u32| rep_of(&rep, x);
    let f = r(from);
    let t = r(to);

    let path: Vec<u32> = if f == t {
        vec![f]
    } else {
        // `forwardAdj`: Selbst-Kanten fallen weg; die geplanten Relationen über die Vertreter.
        let mut adj: Vec<Vec<u32>> = vec![Vec::new(); n];
        for &(a, b) in &time_edges {
            if a != b {
                adj[a as usize].push(b);
            }
        }
        for &(a, b) in &extra {
            let (a, b) = (r(a), r(b));
            if a != b {
                adj[a as usize].push(b);
            }
        }
        // `shortestPath(adj, t, f)`.
        let mut parent = vec![UNSET; n];
        parent[t as usize] = ROOT;
        let mut queue: Vec<u32> = vec![t];
        let mut head = 0;
        let mut found = false;
        while head < queue.len() {
            let cur = queue[head];
            head += 1;
            if cur == f {
                found = true;
                break;
            }
            for &next in &adj[cur as usize] {
                if parent[next as usize] == UNSET {
                    parent[next as usize] = cur;
                    queue.push(next);
                }
            }
        }
        if !found {
            return Ok("null".to_string());
        }
        // Weg t ⇝ f; Ergebnis `[f, ...back.slice(0, -1)]`.
        let mut back: Vec<u32> = Vec::new();
        let mut node = f;
        loop {
            back.push(node);
            let p = parent[node as usize];
            if p == ROOT {
                break;
            }
            node = p;
        }
        back.reverse();
        back.pop();
        let mut path = Vec::with_capacity(back.len() + 1);
        path.push(f);
        path.extend(back);
        path
    };

    let mut on_path = vec![false; n];
    for &p in &path {
        on_path[p as usize] = true;
    }
    let hit: Vec<usize> = (0..pairs.len()).filter(|&i| on_path[r(pairs[i].0) as usize]).collect();
    if hit.is_empty() {
        return Ok("null".to_string());
    }
    let mut by_rep: OrdMap<OrdSet> = OrdMap::default();
    for &i in &hit {
        let (a, b) = pairs[i];
        let key = r(a);
        if !by_rep.has(key) {
            by_rep.set(key, OrdSet::default());
        }
        let set = by_rep.get_mut(key).expect("eben gesetzt");
        set.add(a);
        set.add(b);
    }
    to_json(&EdgeConflictOut {
        path: path.iter().map(|&p| ids.name(p)).collect(),
        classes: by_rep.keys.iter().map(|&k| by_rep.get(k).expect("Schlüssel mit Wert").keys.iter().map(|&s| ids.name(s)).collect()).collect(),
        pairs: hit,
    })
}

// ─── contemporaryBlockedCandidates ──────────────────────────────────────────

#[derive(Deserialize)]
struct BlockedIn<'a> {
    #[serde(borrow)]
    rep: Vec<Id<'a>>,
    #[serde(borrow)]
    e: Vec<Id<'a>>,
    #[serde(borrow)]
    anchor: Id<'a>,
    /// true = `incoming` (Kandidat läge über dem Anker), false = `outgoing`.
    inc: bool,
    #[serde(borrow)]
    c: Vec<Id<'a>>,
}

pub fn contemporary_blocked_candidates_json(input: &str) -> Result<String, String> {
    let inp: BlockedIn = serde_json::from_str(input).map_err(bad_input)?;
    even(&inp.rep, "Klassen")?;
    let mut ids = Interner::with_capacity(inp.rep.len() + inp.e.len() + inp.c.len() + 1);
    let rep = rep_map(&mut ids, &as_strs(&inp.rep));
    let edges = pairs_of(&mut ids, &inp.e, "Kanten")?;
    let anchor = ids.id(inp.anchor.0.as_ref());
    let candidates: Vec<u32> = inp.c.iter().map(|c| ids.id(c.0.as_ref())).collect();
    let n = ids.len();
    let mut adj: Vec<Vec<u32>> = vec![Vec::new(); n];
    for &(from, to) in &edges {
        if from == to {
            continue;
        }
        let (x, y) = if inp.inc { (from, to) } else { (to, from) };
        adj[x as usize].push(y);
    }
    let a = rep_of(&rep, anchor);
    let mut seen = vec![false; n];
    seen[a as usize] = true;
    let mut queue: Vec<u32> = vec![a];
    let mut head = 0;
    while head < queue.len() {
        let cur = queue[head];
        head += 1;
        for &next in &adj[cur as usize] {
            if !seen[next as usize] {
                seen[next as usize] = true;
                queue.push(next);
            }
        }
    }
    let mut out = OrdSet::default();
    for &c in &candidates {
        if seen[rep_of(&rep, c) as usize] {
            out.add(c);
        }
    }
    to_json(&out.keys.iter().map(|&c| ids.name(c)).collect::<Vec<&str>>())
}

// ─── findEnclosedGroupCandidates ────────────────────────────────────────────

#[derive(Deserialize)]
struct EnclosedIn<'a> {
    /// Mitglieder in der Reihenfolge der Aufzählung.
    #[serde(borrow)]
    m: Vec<Id<'a>>,
    #[serde(borrow)]
    e: Vec<Id<'a>>,
    /// Blockierte SUs.
    #[serde(borrow)]
    b: Vec<Id<'a>>,
}

pub fn find_enclosed_group_candidates_json(input: &str) -> Result<String, String> {
    let inp: EnclosedIn = serde_json::from_str(input).map_err(bad_input)?;
    let mut ids = Interner::with_capacity(inp.m.len() + inp.e.len() + inp.b.len());
    let mut members = OrdSet::default();
    for m in &inp.m {
        members.add(ids.id(m.0.as_ref()));
    }
    if members.keys.len() < 2 {
        return Ok("[]".to_string());
    }
    let edges = pairs_of(&mut ids, &inp.e, "Kanten")?;
    let blocked_ids: Vec<u32> = inp.b.iter().map(|b| ids.id(b.0.as_ref())).collect();
    let n = ids.len();
    let mut blocked = vec![false; n];
    for &b in &blocked_ids {
        blocked[b as usize] = true;
    }
    // `reach`: Tiefensuche mit Stapel, Start = alle Mitglieder; das Ergebnis
    // behält die Reihenfolge, in der die Knoten gefunden werden.
    let reach = |forward: bool| -> (Vec<u32>, Vec<bool>) {
        let adj = adjacency(n, &edges, forward);
        let mut seen = vec![false; n];
        let mut order: Vec<u32> = members.keys.clone();
        for &m in &members.keys {
            seen[m as usize] = true;
        }
        let mut stack: Vec<u32> = members.keys.clone();
        while let Some(cur) = stack.pop() {
            for &next in &adj[cur as usize] {
                if !seen[next as usize] {
                    seen[next as usize] = true;
                    order.push(next);
                    stack.push(next);
                }
            }
        }
        (order, seen)
    };
    let (below, _) = reach(true);
    let (_, above) = reach(false);
    let out: Vec<&str> = below
        .iter()
        .copied()
        .filter(|&k| above[k as usize] && !members.has(k) && !blocked[k as usize])
        .map(|k| ids.name(k))
        .collect();
    to_json(&out)
}
