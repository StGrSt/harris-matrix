//! Gruppenphasen — Chronologie-Prüfung (Stufe 2, 2026-12-10) — Vorlage
//! `web/src/state/utils/groupPhases.ts`: `findGroupPhaseConflict`,
//! `groupPhaseBlockedCandidates`.
//!
//! Der „liegt über"-Graph: Knoten sind die Zeit-Klassen der SUs und je
//! Gruppenphase ein Kopf- und ein Fuß-Knoten. Die Knoten sind in der Vorlage
//! ZEICHENKETTEN in einem gemeinsamen Namensraum (Kopf = `\0gp-head:` + Id des
//! Vertreters) — hier ebenso, damit auch eine SU-Id, die so aussieht, dasselbe
//! Ergebnis gibt.
//!
//! Das Modul liefert die Fakten; die Texte baut TypeScript (Namen sortieren,
//! übersetzen).

use serde::{Deserialize, Serialize};

use crate::chrono::{self, BuildIn};
use crate::classes::PairKeys;
use crate::intern::{Id, IdMap, IdSet, Interner, OrdMap, OrdSet};
use crate::periods::{compute_bounds, intrinsic_bounds, Pair, SusIn};
use crate::{bad_input, to_json};

const HEAD: &str = "\u{0}gp-head:";
const FOOT: &str = "\u{0}gp-foot:";

#[derive(Deserialize)]
pub(crate) struct WorldIn<'a> {
    /// Relationen flach.
    #[serde(borrow)]
    pub(crate) e: Vec<Id<'a>>,
    /// Gleichsetzungs- und Zeitgleich-Paare flach.
    #[serde(borrow)]
    pub(crate) s: Vec<Id<'a>>,
    #[serde(borrow)]
    pub(crate) z: Vec<Id<'a>>,
    /// Gruppenphasen: Id, Gruppe, Mitglieder — je Gruppe jung → alt.
    #[serde(borrow)]
    pub(crate) gi: Vec<Id<'a>>,
    #[serde(borrow)]
    pub(crate) gg: Vec<Id<'a>>,
    #[serde(borrow)]
    pub(crate) gm: Vec<Vec<Id<'a>>>,
    /// Zeitgleich gesetzte Gruppenphasen, flach.
    #[serde(borrow)]
    pub(crate) gc: Vec<Id<'a>>,
    // ── nur `findGroupPhaseConflict` ──
    #[serde(borrow, default)]
    pub(crate) sus: Option<SusIn<'a>>,
    /// Perioden-Baum (`buildPeriodChronology(periods, periods.map(p => p.id))`).
    #[serde(borrow, default)]
    pub(crate) t: Option<BuildIn<'a>>,
    /// Mitglieder je Periode, Reihenfolge wie `t.ids`.
    #[serde(borrow, default)]
    pub(crate) pm: Vec<Vec<Id<'a>>>,
    // ── nur `groupPhaseBlockedCandidates` ──
    #[serde(borrow, default)]
    pub(crate) anchor: Option<Id<'a>>,
    #[serde(default)]
    pub(crate) inc: bool,
    #[serde(borrow, default)]
    pub(crate) c: Vec<Id<'a>>,
}

/// `unionFind(pairs)` der Vorlage: die Wurzel der ersten Seite bleibt.
struct UnionFind {
    parent: Vec<u32>,
}

impl UnionFind {
    fn new(n: usize, pairs: &[(u32, u32)]) -> Self {
        let mut uf = Self { parent: (0..n as u32).collect() };
        for &(a, b) in pairs {
            let ra = uf.find(a);
            let rb = uf.find(b);
            if ra != rb {
                uf.parent[rb as usize] = ra;
            }
        }
        uf
    }

    fn find(&mut self, x: u32) -> u32 {
        let mut root = x;
        while self.parent[root as usize] != root {
            root = self.parent[root as usize];
        }
        let mut cur = x;
        while cur != root {
            let next = self.parent[cur as usize];
            self.parent[cur as usize] = root;
            cur = next;
        }
        root
    }
}

struct Graph {
    fwd: Vec<Vec<u32>>,
    /// Schlüssel von `fwd` in Einfüge-Reihenfolge.
    fwd_keys: Vec<u32>,
    back: Vec<Vec<u32>>,
}

/// Der eingelesene Stand: alle Knoten haben eine Nummer.
struct World<'c> {
    ids: Interner<'c>,
    n: usize,
    /// Relationen (Original-Ids).
    edges: Vec<(u32, u32)>,
    /// Zeit-Klasse je Nummer (nur für SU-Ids gefragt).
    time: Vec<u32>,
    /// Kopf-/Fuß-Knoten und Vertreter-Name je Gruppenphase (Listen-Stelle).
    head: Vec<u32>,
    foot: Vec<u32>,
    phase_rep: Vec<&'c str>,
    /// Mitglieder je Gruppenphase als Zeit-Klassen.
    members: Vec<Vec<u32>>,
    /// Stelle der vorigen Gruppenphase derselben Gruppe.
    prev: Vec<Option<usize>>,
}

fn pairs_of<'c>(ids: &mut Interner<'c>, flat: &'c [Id<'c>], what: &str) -> Result<Vec<(u32, u32)>, String> {
    if flat.len() % 2 != 0 {
        return Err(bad_input(format!("{what}: ungerade Länge")));
    }
    Ok(flat.chunks_exact(2).map(|p| (ids.id(p[0].0.as_ref()), ids.id(p[1].0.as_ref()))).collect())
}

/// Kopf- und Fuß-Namen je Gruppenphase — eigener Speicher, weil die Namen
/// zusammengesetzt sind (`HEAD + Vertreter`).
struct PhaseNames<'c> {
    rep: Vec<&'c str>,
    head: Vec<String>,
    foot: Vec<String>,
}

fn phase_names<'c>(inp: &'c WorldIn<'c>) -> Result<PhaseNames<'c>, String> {
    if inp.gg.len() != inp.gi.len() || inp.gm.len() != inp.gi.len() {
        return Err(bad_input("Gruppenphasen: Längen passen nicht"));
    }
    let mut ph = Interner::with_capacity(inp.gi.len() + inp.gc.len());
    let pairs = pairs_of(&mut ph, &inp.gc, "Gruppenphasen-Paare")?;
    let nums: Vec<u32> = inp.gi.iter().map(|p| ph.id(p.0.as_ref())).collect();
    let mut uf = UnionFind::new(ph.len(), &pairs);
    let rep: Vec<&str> = nums.iter().map(|&k| ph.name(uf.find(k))).collect();
    Ok(PhaseNames { head: rep.iter().map(|r| format!("{HEAD}{r}")).collect(), foot: rep.iter().map(|r| format!("{FOOT}{r}")).collect(), rep })
}

fn read_world<'c>(inp: &'c WorldIn<'c>, names: &'c PhaseNames<'c>, extra: &[&'c str]) -> Result<World<'c>, String> {
    let mut ids = Interner::with_capacity(inp.e.len() + inp.s.len() + inp.z.len() + 2 * inp.gi.len());
    let edges = pairs_of(&mut ids, &inp.e, "Kanten")?;
    let mut time_pairs = pairs_of(&mut ids, &inp.s, "Gleichsetzungen")?;
    time_pairs.extend(pairs_of(&mut ids, &inp.z, "Zeitgleichheiten")?);
    let raw_members: Vec<Vec<u32>> = inp.gm.iter().map(|m| m.iter().map(|x| ids.id(x.0.as_ref())).collect()).collect();
    let head: Vec<u32> = names.head.iter().map(|s| ids.id(s.as_str())).collect();
    let foot: Vec<u32> = names.foot.iter().map(|s| ids.id(s.as_str())).collect();
    if let Some(sus) = &inp.sus {
        for s in &sus.s {
            ids.id(s.0.as_ref());
        }
    }
    for m in inp.pm.iter().flatten() {
        ids.id(m.0.as_ref());
    }
    for s in extra {
        ids.id(s);
    }
    let n = ids.len();
    let mut uf = UnionFind::new(n, &time_pairs);
    let time: Vec<u32> = (0..n as u32).map(|k| uf.find(k)).collect();
    let members = raw_members.iter().map(|m| m.iter().map(|&x| time[x as usize]).collect()).collect();
    // `lastOfGroup`: die zuletzt gelesene Gruppenphase derselben Gruppe.
    let mut last_of_group: IdMap<&str, usize> = IdMap::default();
    let mut prev: Vec<Option<usize>> = Vec::with_capacity(inp.gi.len());
    for (i, g) in inp.gg.iter().enumerate() {
        prev.push(last_of_group.insert(g.0.as_ref(), i));
    }
    Ok(World { ids, n, edges, time, head, foot, phase_rep: names.rep.clone(), members, prev })
}

impl World<'_> {
    /// `buildGraph(world, withPhases)`.
    fn graph(&self, with_phases: bool) -> Graph {
        let mut g = Graph { fwd: vec![Vec::new(); self.n], fwd_keys: Vec::new(), back: vec![Vec::new(); self.n] };
        let mut keys = PairKeys::new("\u{1}", &self.ids);
        let mut link = |g: &mut Graph, a: u32, b: u32| {
            if a == b || !keys.add(&self.ids, a, b) {
                return;
            }
            if g.fwd[a as usize].is_empty() {
                g.fwd_keys.push(a);
            }
            g.fwd[a as usize].push(b);
            g.back[b as usize].push(a);
        };
        // Eine Kante INNERHALB einer Zeit-Klasse fällt als Selbst-Kante heraus.
        for &(from, to) in &self.edges {
            link(&mut g, self.time[from as usize], self.time[to as usize]);
        }
        if with_phases {
            for i in 0..self.head.len() {
                let (head, foot) = (self.head[i], self.foot[i]);
                link(&mut g, head, foot);
                for &m in &self.members[i] {
                    link(&mut g, head, m);
                    link(&mut g, m, foot);
                }
                if let Some(p) = self.prev[i] {
                    link(&mut g, self.foot[p], head);
                }
            }
        }
        g
    }

    fn is_su(&self, node: u32) -> bool {
        let name = self.ids.name(node);
        !name.starts_with(HEAD) && !name.starts_with(FOOT)
    }
}

/// `findCycle(fwd)`: ein Zyklus als Knotenfolge (erster = letzter Knoten).
fn find_cycle(g: &Graph) -> Option<Vec<u32>> {
    let mut state = vec![0u8; g.fwd.len()]; // 1 = auf dem Stapel, 2 = erledigt
    for &root in &g.fwd_keys {
        if state[root as usize] != 0 {
            continue;
        }
        let mut path: Vec<u32> = vec![root];
        let mut iter: Vec<usize> = vec![0];
        state[root as usize] = 1;
        while let Some(&cur) = path.last() {
            let out = &g.fwd[cur as usize];
            let i = *iter.last().expect("gleich lang wie path");
            if i >= out.len() {
                state[cur as usize] = 2;
                path.pop();
                iter.pop();
                continue;
            }
            *iter.last_mut().expect("gleich lang wie path") = i + 1;
            let next = out[i];
            match state[next as usize] {
                1 => {
                    let at = path.iter().position(|&p| p == next).expect("auf dem Stapel");
                    let mut cycle = path[at..].to_vec();
                    cycle.push(next);
                    return Some(cycle);
                }
                0 => {
                    state[next as usize] = 1;
                    path.push(next);
                    iter.push(0);
                }
                _ => {}
            }
        }
    }
    None
}

/// `reachFrom(adj, start)`.
fn reach_from(adj: &[Vec<u32>], start: u32) -> Vec<bool> {
    let mut seen = vec![false; adj.len()];
    seen[start as usize] = true;
    let mut stack = vec![start];
    while let Some(cur) = stack.pop() {
        for &next in &adj[cur as usize] {
            if !seen[next as usize] {
                seen[next as usize] = true;
                stack.push(next);
            }
        }
    }
    seen
}

/// Wie die Vorlage einen Knoten benennt: Art und die Stellen der Namen.
#[derive(Serialize)]
struct Label<'a> {
    /// 0 = SU-Knoten (Stellen in `sus`), 1 = Kopf, 2 = Fuß (Stellen in `groupPhases`).
    t: u8,
    i: Vec<usize>,
    /// Der Knoten selbst — Name eines SU-Knotens ohne SU.
    s: &'a str,
}

#[derive(Serialize)]
struct ConflictOut<'a> {
    /// 0 = Reihenfolge (Kreis), 1 = Perioden.
    k: u8,
    sus: Vec<&'a str>,
    /// Stellen der Relationen auf dem Kreis.
    ei: Vec<usize>,
    /// Stellen der beteiligten Gruppenphasen.
    ph: Vec<usize>,
    /// Kreis: jeder Knoten der Folge; Perioden: die ersten fünf Genannten.
    lab: Vec<Label<'a>>,
    /// Perioden: Zahl der Genannten.
    n: usize,
}

/// Beschriftung: SUs je Zeit-Klasse, Gruppenphasen je Vertreter.
fn label_of<'c>(w: &World<'c>, sus: &SusIn, node: u32) -> Label<'c> {
    let name = w.ids.name(node);
    let kind = if name.starts_with(HEAD) {
        1
    } else if name.starts_with(FOOT) {
        2
    } else {
        0
    };
    let i: Vec<usize> = if kind == 0 {
        (0..sus.s.len()).filter(|&i| w.ids.get(sus.s[i].0.as_ref()).is_some_and(|k| w.time[k as usize] == node)).collect()
    } else {
        let key = &name[HEAD.len()..];
        (0..w.phase_rep.len()).filter(|&i| w.phase_rep[i] == key).collect()
    };
    Label { t: kind, i, s: name }
}

pub fn find_group_phase_conflict_json(input: &str) -> Result<String, String> {
    let inp: WorldIn = serde_json::from_str(input).map_err(bad_input)?;
    Ok(conflict(&inp, true)?.unwrap_or_else(|| "null".to_string()))
}

/// `!!findGroupPhaseConflict(world)` — für die Import-Validierung, ohne die Fakten für den Text.
pub(crate) fn has_conflict(inp: &WorldIn) -> Result<bool, String> {
    Ok(conflict(inp, false)?.is_some())
}

/// `findGroupPhaseConflict`: None = kein Widerspruch, sonst die Fakten als JSON
/// (leer, wenn `with_facts` aus ist).
fn conflict(inp: &WorldIn, with_facts: bool) -> Result<Option<String>, String> {
    if inp.gi.is_empty() {
        return Ok(None);
    }
    let sus = inp.sus.as_ref().ok_or_else(|| bad_input("SUs fehlen"))?;
    sus.check()?;
    let names = phase_names(&inp)?;
    let mut w = read_world(&inp, &names, &[])?;


    let graph = w.graph(true);
    let cycle = find_cycle(&graph);
    let baseline = w.graph(false);
    if let Some(cycle) = cycle {
        // Bestünde der Zyklus auch ohne Gruppenphasen, ist er nicht unserer.
        if find_cycle(&baseline).is_some() {
            return Ok(None);
        }
        let nodes = &cycle[..cycle.len() - 1]; // letzter = erster
        let phase_reps: IdSet<&str> = nodes.iter().filter(|&&k| !w.is_su(k)).map(|&k| &w.ids.name(k)[HEAD.len()..]).collect();
        let mut ei: Vec<usize> = Vec::new();
        for i in 0..nodes.len() {
            let (u, v) = (nodes[i], nodes[(i + 1) % nodes.len()]);
            if !w.is_su(u) || !w.is_su(v) {
                continue;
            }
            for (k, &(from, to)) in w.edges.iter().enumerate() {
                if w.time[from as usize] == u && w.time[to as usize] == v {
                    ei.push(k);
                }
            }
        }
        if !with_facts {
            return Ok(Some(String::new()));
        }
        return to_json(&ConflictOut {
            k: 0,
            sus: nodes.iter().filter(|&&k| w.is_su(k)).map(|&k| w.ids.name(k)).collect(),
            ei,
            ph: (0..w.phase_rep.len()).filter(|&i| phase_reps.contains(w.phase_rep[i])).collect(),
            lab: cycle.iter().map(|&k| label_of(&w, sus, k)).collect(),
            n: 0,
        })
        .map(Some);
    }

    let Some(tree) = inp.t.as_ref().filter(|t| !t.ids.is_empty()) else {
        return Ok(None);
    };
    if inp.pm.len() != tree.ids.len() {
        return Err(bad_input("Perioden: Längen passen nicht"));
    }
    let built = chrono::build(tree)?;
    let chrono = built.chrono();
    // `periodInputs`: Zuweisung und intrinsische Schranken auf die Knoten umgelegt.
    let mut assigned: Vec<Option<&str>> = vec![None; w.n];
    for (pid, members) in tree.ids.iter().zip(&inp.pm) {
        for m in members {
            let node = w.time[w.ids.get(m.0.as_ref()).expect("Mitglieder haben eine Nummer") as usize] as usize;
            if assigned[node].is_none() {
                assigned[node] = Some(pid.0.as_ref());
            }
        }
    }
    let raw = intrinsic_bounds(&mut w.ids, &chrono, sus);
    let mut intrinsic: OrdMap<Pair> = OrdMap::default();
    for &id in &raw.keys {
        let (b_min, b_max) = *raw.get(id).expect("Schlüssel mit Wert");
        let node = w.time[id as usize];
        let (c_min, c_max) = intrinsic.get(node).copied().unwrap_or((None, None));
        let min = match (c_min, b_min) {
            (None, b) => b,
            (Some(c), None) => Some(c),
            (Some(c), Some(b)) => Some(c.max(b)),
        };
        let max = match (c_max, b_max) {
            (None, b) => b,
            (Some(c), None) => Some(c),
            (Some(c), Some(b)) => Some(c.min(b)),
        };
        intrinsic.set(node, (min, max));
    }
    let spans: Vec<Option<(i64, i64)>> = assigned.iter().map(|p| p.and_then(|p| chrono.span.get(p).copied())).collect();
    // `periodConflictNodes`.
    let conflict_nodes = |g: &Graph| -> OrdSet {
        let mut edges: Vec<(u32, u32)> = Vec::new();
        for &from in &g.fwd_keys {
            for &to in &g.fwd[from as usize] {
                edges.push((from, to));
            }
        }
        let mut out = OrdSet::default();
        let bounds = compute_bounds(w.n, &edges, &spans, Some(&intrinsic));
        for &k in &bounds.keys {
            let (y, o) = *bounds.get(k).expect("Schlüssel mit Wert");
            if let Some((lo, hi)) = spans[k as usize] {
                if y.is_some_and(|y| hi < y) {
                    out.add(k);
                }
                if o.is_some_and(|o| lo > o) {
                    out.add(k);
                }
            }
            if let (Some(y), Some(o)) = (y, o) {
                if y > o {
                    out.add(k);
                }
            }
        }
        out
    };
    let with_phases = conflict_nodes(&graph);
    if with_phases.keys.is_empty() {
        return Ok(None);
    }
    let without = conflict_nodes(&baseline);
    let all: Vec<u32> = with_phases.keys.iter().copied().filter(|&k| !without.has(k)).collect();
    if all.is_empty() {
        return Ok(None);
    }
    // Genannt werden die SUs; Kopf-/Fuß-Knoten nur, wenn keine SU betroffen ist.
    let sus_only: Vec<u32> = all.iter().copied().filter(|&k| w.is_su(k)).collect();
    let fresh: &[u32] = if sus_only.is_empty() { &all } else { &sus_only };
    let mut sus_set = vec![false; w.n];
    for &k in &sus_only {
        sus_set[k as usize] = true;
    }
    if !with_facts {
        return Ok(Some(String::new()));
    }
    to_json(&ConflictOut {
        k: 1,
        sus: sus_only.iter().map(|&k| w.ids.name(k)).collect(),
        ei: Vec::new(),
        ph: (0..w.members.len()).filter(|&i| w.members[i].iter().any(|&m| sus_set[m as usize])).collect(),
        lab: fresh.iter().take(5).map(|&k| label_of(&w, sus, k)).collect(),
        n: fresh.len(),
    })
    .map(Some)
}

pub fn group_phase_blocked_candidates_json(input: &str) -> Result<String, String> {
    let inp: WorldIn = serde_json::from_str(input).map_err(bad_input)?;
    if inp.gi.is_empty() {
        return Ok("[]".to_string());
    }
    let anchor = inp.anchor.as_ref().ok_or_else(|| bad_input("Anker fehlt"))?.0.as_ref();
    let names = phase_names(&inp)?;
    let mut extra: Vec<&str> = Vec::with_capacity(inp.c.len() + 1);
    extra.push(anchor);
    extra.extend(inp.c.iter().map(|c| c.0.as_ref()));
    let w = read_world(&inp, &names, &extra)?;
    let node_of = |s: &str| w.time[w.ids.get(s).expect("Anker und Kandidaten haben eine Nummer") as usize];
    let a = node_of(anchor);
    let pick = |g: &Graph| reach_from(if inp.inc { &g.fwd } else { &g.back }, a);
    let blocked = pick(&w.graph(true));
    let blocked_anyway = pick(&w.graph(false));
    let mut out: Vec<&str> = Vec::new();
    let mut seen: IdSet<&str> = IdSet::default();
    for c in &inp.c {
        let c = c.0.as_ref();
        let n = node_of(c);
        if n != a && blocked[n as usize] && !blocked_anyway[n as usize] && seen.insert(c) {
            out.push(c);
        }
    }
    to_json(&out)
}
