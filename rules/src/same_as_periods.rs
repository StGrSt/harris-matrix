//! Perioden über Zeit-Klassen hinweg (Stufe 2, 2026-12-10) — Vorlage
//! `web/src/state/utils/sameAsPeriods.ts`: `findSameAsPeriodConflicts`,
//! `impliedPeriodAssignments`.
//!
//! Das Modul liefert die FAKTEN (Art, Mitglieder, Zuweisungen, Schuldige,
//! Zeugen, Gruppen für die Beschriftung); die Texte (`message`, `label`) baut
//! weiter TypeScript — dort wird nach Namen sortiert (`localeCompare`) und
//! übersetzt.

use serde::{Deserialize, Serialize};

use crate::chrono::{Chrono, ChronoIn};
use crate::classes::{class_members, rep_map, rep_of, PairKeys};
use crate::intern::{Id, IdMap, Interner, OrdMap, OrdSet};
use crate::periods::{compute_bounds, intern_edges, intrinsic_bounds, Pair, SusIn};
use crate::same_as::build_same_as_rep;
use crate::{bad_input, to_json};

#[derive(Deserialize)]
struct SapIn<'a> {
    #[serde(borrow)]
    c: ChronoIn<'a>,
    #[serde(borrow)]
    sus: SusIn<'a>,
    #[serde(borrow)]
    e: Vec<Id<'a>>,
    /// Perioden: Id und Mitglieder, in Listen-Reihenfolge.
    #[serde(borrow)]
    pk: Vec<Id<'a>>,
    #[serde(borrow)]
    pm: Vec<Vec<Id<'a>>>,
    /// Gleichsetzungs-Paare flach.
    #[serde(borrow)]
    s: Vec<Id<'a>>,
    /// Zeitgleich-Paare flach (leer = keine).
    #[serde(borrow, default)]
    z: Vec<Id<'a>>,
}

/// Dieselbe Eingabe als Verweise — so ruft die Import-Validierung
/// (`import_validation.rs`) die Prüfung ohne Umweg über JSON.
pub(crate) struct SapRef<'c> {
    pub(crate) sus: &'c SusIn<'c>,
    pub(crate) e: &'c [Id<'c>],
    pub(crate) pk: &'c [Id<'c>],
    pub(crate) pm: &'c [Vec<Id<'c>>],
    pub(crate) s: &'c [Id<'c>],
    pub(crate) z: &'c [Id<'c>],
}

impl<'a> SapIn<'a> {
    fn as_ref(&self) -> SapRef<'_> {
        SapRef { sus: &self.sus, e: &self.e, pk: &self.pk, pm: &self.pm, s: &self.s, z: &self.z }
    }
}

type Span = (i64, i64);

fn overlap(a: Span, b: Span) -> bool {
    a.0 <= b.1 && b.0 <= a.1
}

/// `buildClassWorld` der Vorlage.
struct World<'c> {
    ids: Interner<'c>,
    pids: Interner<'c>,
    n: usize,
    /// SUs in Listen-Reihenfolge (mit Doppelten).
    su_nums: Vec<u32>,
    rep: OrdMap<u32>,
    classes: OrdMap<Vec<u32>>,
    same_as_rep: OrdMap<u32>,
    /// `suToPeriod` (Wert = Nummer der Periode).
    su_period: OrdMap<u32>,
    /// `repToPeriod`.
    rep_period: OrdMap<u32>,
    class_assign: OrdMap<Vec<(u32, u32)>>,
    disjoint: OrdSet,
    edges_c: Vec<(u32, u32)>,
    edges_raw: Vec<(u32, u32)>,
    intrinsic_c: OrdMap<Pair>,
    intrinsic_raw: OrdMap<Pair>,
    bounds_c: OrdMap<Pair>,
    /// Spanne je Perioden-Nummer.
    span: Vec<Span>,
    last: i64,
}

impl World<'_> {
    fn r(&self, id: u32) -> u32 {
        rep_of(&self.rep, id)
    }

    fn assigned(&self, map: &OrdMap<u32>, skip: Option<&OrdSet>) -> Vec<Option<Span>> {
        let mut v = vec![None; self.n];
        for &k in &map.keys {
            if skip.is_some_and(|s| s.has(k)) {
                continue;
            }
            v[k as usize] = Some(self.span[*map.get(k).expect("Schlüssel mit Wert") as usize]);
        }
        v
    }
}

fn build_world<'c>(inp: &SapRef<'c>, chrono: &Chrono<'c>) -> Result<Option<World<'c>>, String> {
    inp.sus.check()?;
    if inp.pk.len() != inp.pm.len() {
        return Err(bad_input("Perioden: Längen passen nicht"));
    }
    if inp.s.len() % 2 != 0 || inp.z.len() % 2 != 0 {
        return Err(bad_input("Paare: ungerade Länge"));
    }
    if (inp.s.is_empty() && inp.z.is_empty()) || chrono.slots.is_empty() {
        return Ok(None);
    }
    let mut ids = Interner::with_capacity(inp.sus.s.len() + inp.e.len());
    let su_strs: Vec<&str> = inp.sus.s.iter().map(|s| s.0.as_ref()).collect();
    let su_nums: Vec<u32> = su_strs.iter().map(|s| ids.id(s)).collect();
    // `valid`: beide Seiten sind SUs und verschieden.
    let valid_pairs = |flat: &'c [Id<'c>]| -> Vec<&'c str> {
        let mut out: Vec<&str> = Vec::new();
        for p in flat.chunks_exact(2) {
            let (a, b) = (p[0].0.as_ref(), p[1].0.as_ref());
            if a != b && ids.get(a).is_some() && ids.get(b).is_some() {
                out.push(a);
                out.push(b);
            }
        }
        out
    };
    let same_pairs = valid_pairs(inp.s);
    let zg_pairs = valid_pairs(inp.z);
    if same_pairs.is_empty() && zg_pairs.is_empty() {
        return Ok(None);
    }
    let mut pairs = same_pairs.clone();
    pairs.extend_from_slice(&zg_pairs);
    let rep_flat = build_same_as_rep(&pairs, Some(&su_strs));
    let rep = rep_map(&mut ids, &rep_flat);
    let classes = class_members(&rep);
    let same_flat = build_same_as_rep(&same_pairs, Some(&su_strs));
    let same_as_rep = rep_map(&mut ids, &same_flat);

    // Zuweisung je SU: erste Periode; nicht datierende haben keine Spanne.
    let mut pids = Interner::with_capacity(inp.pk.len());
    let mut span: Vec<Span> = Vec::new();
    let mut su_period: OrdMap<u32> = OrdMap::default();
    for (pid, members) in inp.pk.iter().zip(inp.pm) {
        let Some(&sp) = chrono.span.get(pid.0.as_ref()) else { continue };
        let p = pids.id(pid.0.as_ref());
        if p as usize == span.len() {
            span.push(sp);
        }
        for m in members {
            let su = ids.id(m.0.as_ref());
            if !su_period.has(su) {
                su_period.set(su, p);
            }
        }
    }
    let edges_raw = intern_edges(&mut ids, inp.e)?;
    let intrinsic_raw = intrinsic_bounds(&mut ids, chrono, inp.sus);
    let n = ids.len();
    let r = |id: u32| rep_of(&rep, id);

    // Zusammengefasster Graph: Selbst-Kanten raus, `von→nach` nur einmal.
    let mut keys = PairKeys::new("→", &ids);
    let mut edges_c: Vec<(u32, u32)> = Vec::new();
    for &(from, to) in &edges_raw {
        let (a, b) = (r(from), r(to));
        if a != b && keys.add(&ids, a, b) {
            edges_c.push((a, b));
        }
    }

    // Datierung je Einheit: die engste, solange sich alle Mitglieds-Datierungen überschneiden.
    let mut class_assign: OrdMap<Vec<(u32, u32)>> = OrdMap::default();
    for &rp in &classes.keys {
        let members = classes.get(rp).expect("Schlüssel mit Wert");
        class_assign.set(rp, members.iter().filter_map(|&m| su_period.get(m).map(|&p| (m, p))).collect());
    }
    let mut disjoint = OrdSet::default();
    let mut rep_period: OrdMap<u32> = OrdMap::default();
    for &id in &su_period.keys {
        let rp = r(id);
        if !classes.has(rp) {
            rep_period.set(rp, *su_period.get(id).expect("Schlüssel mit Wert"));
        }
    }
    for &rp in &class_assign.keys {
        let list = class_assign.get(rp).expect("Schlüssel mit Wert");
        if list.is_empty() {
            continue;
        }
        let all_overlap = (0..list.len()).all(|i| (i + 1..list.len()).all(|j| overlap(span[list[i].1 as usize], span[list[j].1 as usize])));
        if !all_overlap {
            disjoint.add(rp);
            continue;
        }
        // Stabile Sortierung nach Breite, erstes Element = erstes mit kleinster Breite.
        let width = |x: &(u32, u32)| span[x.1 as usize].1 - span[x.1 as usize].0;
        let mut narrowest = list[0];
        for x in &list[1..] {
            if width(x) < width(&narrowest) {
                narrowest = *x;
            }
        }
        rep_period.set(rp, narrowest.1);
    }

    // Intrinsische Schranken: je Einheit der Schnitt.
    let mut intrinsic_c: OrdMap<Pair> = OrdMap::default();
    for &id in &intrinsic_raw.keys {
        let (b_min, b_max) = *intrinsic_raw.get(id).expect("Schlüssel mit Wert");
        let rp = r(id);
        let (c_min, c_max) = intrinsic_c.get(rp).copied().unwrap_or((None, None));
        let min = match (b_min, c_min) {
            (None, c) => c,
            (Some(b), None) => Some(b),
            (Some(b), Some(c)) => Some(b.max(c)),
        };
        let max = match (b_max, c_max) {
            (None, c) => c,
            (Some(b), None) => Some(b),
            (Some(b), Some(c)) => Some(b.min(c)),
        };
        intrinsic_c.set(rp, (min, max));
    }

    let last = chrono.slot_count() - 1;
    let mut w = World {
        ids,
        pids,
        n,
        su_nums,
        rep,
        classes,
        same_as_rep,
        su_period,
        rep_period,
        class_assign,
        disjoint,
        edges_c,
        edges_raw,
        intrinsic_c,
        intrinsic_raw,
        bounds_c: OrdMap::default(),
        span,
        last,
    };
    let assigned_c = w.assigned(&w.rep_period, None);
    w.bounds_c = compute_bounds(n, &w.edges_c, &assigned_c, Some(&w.intrinsic_c));
    Ok(Some(w))
}

struct Witness {
    su: u32,
    node: u32,
    pid: u32,
    below: bool,
}

struct Conflict {
    /// 0 = kein erlaubter Zeitraum, 1 = Datierungen überschneiden sich nicht,
    /// 2 = Zuweisung außerhalb der Relationen der Klasse, 3 = einzelne SU.
    kind: u8,
    /// Vertreter der Klasse (bei 3 die SU selbst).
    node: u32,
    members: Vec<u32>,
    assignments: Vec<(u32, u32)>,
    culprits: Vec<u32>,
    witnesses: Vec<Witness>,
    /// Bei Art 0: Anzahl der Zeugen „über" am Anfang der Liste.
    n_above: usize,
}

/// `findSameAsPeriodConflicts` ohne Texte.
fn find_conflicts(w: &World) -> Vec<Conflict> {
    let n = w.n;
    let assigned_raw = w.assigned(&w.su_period, None);
    let bounds_raw = compute_bounds(n, &w.edges_raw, &assigned_raw, Some(&w.intrinsic_raw));
    let allowed_of = |b: Option<&Pair>| -> Span {
        let (y, o) = b.copied().unwrap_or((None, None));
        (y.unwrap_or(0), o.unwrap_or(w.last))
    };
    let fits = |pid: u32, allowed: Span| overlap(w.span[pid as usize], allowed);

    let mut succ: Vec<Vec<u32>> = vec![Vec::new(); n];
    let mut pred: Vec<Vec<u32>> = vec![Vec::new(); n];
    for &(from, to) in &w.edges_c {
        succ[from as usize].push(to);
        pred[to as usize].push(from);
    }
    let carrier_of = |rp: u32| -> Option<u32> {
        match w.classes.get(rp) {
            None => w.su_period.has(rp).then_some(rp),
            Some(members) => {
                let pid = w.rep_period.get(rp).copied();
                members.iter().copied().find(|&m| w.su_period.get(m).copied() == pid)
            }
        }
    };
    // Nächste datierte Einheiten in einer Richtung; `clash` filtert (None = alle).
    let nearest_dated = |rp: u32, adj: &[Vec<u32>], below: bool, clash: Option<&dyn Fn(Span) -> bool>| -> Vec<Witness> {
        let mut out: Vec<Witness> = Vec::new();
        let mut visited = vec![false; n];
        visited[rp as usize] = true;
        let mut count = 1usize;
        let mut queue: Vec<u32> = vec![rp];
        let mut head = 0;
        while head < queue.len() && count < 2000 && out.len() < 6 {
            let u = queue[head];
            head += 1;
            for &x in &adj[u as usize] {
                if visited[x as usize] {
                    continue;
                }
                visited[x as usize] = true;
                count += 1;
                let Some(&xp) = w.rep_period.get(x) else {
                    queue.push(x);
                    continue;
                };
                let hit = match clash {
                    None => true,
                    Some(c) => c(w.span[xp as usize]),
                };
                if hit {
                    out.push(Witness { su: carrier_of(x).unwrap_or(x), node: x, pid: xp, below });
                } else {
                    // Die Schranke kann von einer datierten Einheit HINTER anderen datierten stammen.
                    queue.push(x);
                }
            }
        }
        out
    };
    let witnesses_for = |rp: u32, pid: u32| -> Vec<Witness> {
        let span = w.span[pid as usize];
        let mut out = nearest_dated(rp, &pred, false, Some(&|ws: Span| ws.0 > span.1));
        out.extend(nearest_dated(rp, &succ, true, Some(&|ws: Span| ws.1 < span.0)));
        out
    };

    let mut out: Vec<Conflict> = Vec::new();
    // 1) Klassen.
    for &rp in &w.classes.keys {
        let members = w.classes.get(rp).expect("Schlüssel mit Wert");
        let list: &[(u32, u32)] = w.class_assign.get(rp).map(Vec::as_slice).unwrap_or(&[]);
        let bc = w.bounds_c.get(rp);
        if let Some(&(Some(y), Some(o))) = bc {
            if y > o {
                let mut witnesses = nearest_dated(rp, &pred, false, None);
                let n_above = witnesses.len();
                witnesses.extend(nearest_dated(rp, &succ, true, None));
                out.push(Conflict {
                    kind: 0,
                    node: rp,
                    members: members.clone(),
                    assignments: list.to_vec(),
                    culprits: list.iter().map(|x| x.0).collect(),
                    witnesses,
                    n_above,
                });
                continue;
            }
        }
        if list.is_empty() {
            continue;
        }
        let allowed = allowed_of(bc);
        if w.disjoint.has(rp) {
            let bad: Vec<u32> = list.iter().filter(|x| !fits(x.1, allowed)).map(|x| x.0).collect();
            let culprits: Vec<u32> = if !bad.is_empty() && bad.len() < list.len() { bad } else { list.iter().map(|x| x.0).collect() };
            let mut witnesses: Vec<Witness> = Vec::new();
            for &c in &culprits {
                witnesses.extend(witnesses_for(rp, *w.su_period.get(c).expect("Schuldige sind datiert")));
            }
            out.push(Conflict { kind: 1, node: rp, members: members.clone(), assignments: list.to_vec(), culprits, witnesses, n_above: 0 });
            continue;
        }
        let bad: Vec<(u32, u32)> = list.iter().copied().filter(|x| !fits(x.1, allowed)).collect();
        if bad.is_empty() {
            continue;
        }
        // Zeugen ohne Doppelte (`${suId}|${relation}`).
        let mut seen_above = OrdSet::default();
        let mut seen_below = OrdSet::default();
        let mut witnesses: Vec<Witness> = Vec::new();
        for x in &bad {
            for wt in witnesses_for(rp, x.1) {
                let fresh = if wt.below { seen_below.add(wt.su) } else { seen_above.add(wt.su) };
                if fresh {
                    witnesses.push(wt);
                }
            }
        }
        out.push(Conflict {
            kind: 2,
            node: rp,
            members: members.clone(),
            assignments: list.to_vec(),
            culprits: bad.iter().map(|x| x.0).collect(),
            witnesses,
            n_above: 0,
        });
    }

    // 2) Einzelne SUs, deren Zuweisung erst ÜBER eine Klasse hinweg widersprüchlich wird.
    let mut flagged = OrdSet::default();
    let mut explained = OrdSet::default();
    for c in &out {
        flagged.add(w.r(c.members[0]));
        for wt in &c.witnesses {
            explained.add(wt.su);
        }
    }
    let assigned_c2 = w.assigned(&w.rep_period, Some(&flagged));
    let bounds_c2 = compute_bounds(n, &w.edges_c, &assigned_c2, Some(&w.intrinsic_c));
    for &id in &w.su_period.keys {
        let pid = *w.su_period.get(id).expect("Schlüssel mit Wert");
        if w.classes.has(w.r(id)) || explained.has(id) {
            continue;
        }
        if !fits(pid, allowed_of(bounds_raw.get(id))) {
            continue; // Altfehler, nicht unseres
        }
        if fits(pid, allowed_of(bounds_c2.get(id))) {
            continue;
        }
        out.push(Conflict {
            kind: 3,
            node: id,
            members: vec![id],
            assignments: vec![(id, pid)],
            culprits: vec![id],
            witnesses: witnesses_for(id, pid),
            n_above: 0,
        });
    }
    out
}

#[derive(Serialize)]
struct ConflictOut<'a> {
    k: u8,
    /// Vertreter der Klasse.
    r: &'a str,
    m: Vec<&'a str>,
    /// Zuweisungen flach `[su0, periode0, …]`.
    a: Vec<&'a str>,
    c: Vec<&'a str>,
    /// Zeugen: SU, Knoten (für die Beschriftung), Periode, Richtung (0 = über, 1 = unter).
    ws: Vec<&'a str>,
    wn: Vec<&'a str>,
    wp: Vec<&'a str>,
    wr: Vec<u8>,
    na: usize,
}

#[derive(Serialize)]
struct ConflictsOut<'a> {
    c: Vec<ConflictOut<'a>>,
    /// Beschriftungs-Gruppen der Klassen-Knoten: Knoten, dazu je Gleichsetzungs-Gruppe die Mitglieder.
    lk: Vec<&'a str>,
    lg: Vec<Vec<Vec<&'a str>>>,
}

/// Die Konflikte eines Stands samt der Welt, aus der sie stammen.
pub(crate) struct Found<'c> {
    w: World<'c>,
    list: Vec<Conflict>,
}

/// `findSameAsPeriodConflicts` ohne Texte; None = keine Zeit-Klassen bzw. keine Skala (Vorlage: `[]`).
pub(crate) fn find<'c>(inp: &SapRef<'c>, chrono: &Chrono<'c>) -> Result<Option<Found<'c>>, String> {
    let Some(w) = build_world(inp, chrono)? else { return Ok(None) };
    let list = find_conflicts(&w);
    Ok(Some(Found { w, list }))
}

impl<'c> Found<'c> {
    pub(crate) fn len(&self) -> usize {
        self.list.len()
    }

    /// `kind === 'disjoint'`.
    pub(crate) fn is_disjoint(&self, i: usize) -> bool {
        self.list[i].kind == 1
    }

    pub(crate) fn culprits(&self, i: usize) -> Vec<&'c str> {
        self.list[i].culprits.iter().map(|&m| self.w.ids.name(m)).collect()
    }

    /// `assignments`: (SU, Periode).
    pub(crate) fn assignments(&self, i: usize) -> Vec<(&'c str, &'c str)> {
        self.list[i].assignments.iter().map(|&(su, pid)| (self.w.ids.name(su), self.w.pids.name(pid))).collect()
    }

    /// `witnesses`: (SU, Periode, „unter").
    pub(crate) fn witnesses(&self, i: usize) -> Vec<(&'c str, &'c str, bool)> {
        self.list[i].witnesses.iter().map(|x| (self.w.ids.name(x.su), self.w.pids.name(x.pid), x.below)).collect()
    }

    /// `conflictKey` der Vorlage (`sameAsPeriods.ts`) als TEXT — `sort()` ohne
    /// Vergleichsfunktion ordnet nach UTF-16-Einheiten.
    pub(crate) fn key(&self, i: usize) -> String {
        let c = &self.list[i];
        let mut members: Vec<&str> = c.members.iter().map(|&m| self.w.ids.name(m)).collect();
        members.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
        let mut assigned: Vec<String> = c.assignments.iter().map(|&(su, pid)| format!("{}:{}", self.w.ids.name(su), self.w.pids.name(pid))).collect();
        assigned.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
        format!("{}|{}|{}", if c.kind == 1 { "disjoint" } else { "relation" }, members.join(","), assigned.join(","))
    }

    /// Übertragungsform (wie Operation 24); `only` = nur dieser eine Konflikt.
    pub(crate) fn wire_json(&self, only: Option<usize>) -> Result<String, String> {
        let w = &self.w;
        let picked: Vec<&Conflict> = match only {
            Some(i) => vec![&self.list[i]],
            None => self.list.iter().collect(),
        };
        let name = |k: u32| w.ids.name(k);
        let pname = |p: u32| w.pids.name(p);

        // Beschriftung: je Klassen-Knoten die Mitglieder nach Gleichsetzungs-Gruppe.
        let mut labelled = OrdSet::default();
        for c in &picked {
            if c.kind != 3 {
                labelled.add(c.node);
            }
            for wt in &c.witnesses {
                if w.classes.has(wt.node) {
                    labelled.add(wt.node);
                }
            }
        }
        let mut lg: Vec<Vec<Vec<&str>>> = Vec::with_capacity(labelled.keys.len());
        for &node in &labelled.keys {
            let mut groups: OrdMap<Vec<&str>> = OrdMap::default();
            for &m in w.classes.get(node).expect("Klassen-Knoten") {
                let k = rep_of(&w.same_as_rep, m);
                if let Some(l) = groups.get_mut(k) {
                    l.push(name(m));
                } else {
                    groups.set(k, vec![name(m)]);
                }
            }
            lg.push(groups.keys.iter().map(|&k| groups.get(k).expect("Schlüssel mit Wert").clone()).collect());
        }

        let c = picked
            .iter()
            .map(|c| {
                let mut a: Vec<&str> = Vec::with_capacity(c.assignments.len() * 2);
                for &(su, pid) in &c.assignments {
                    a.push(name(su));
                    a.push(pname(pid));
                }
                ConflictOut {
                    k: c.kind,
                    r: name(c.node),
                    m: c.members.iter().map(|&m| name(m)).collect(),
                    a,
                    c: c.culprits.iter().map(|&m| name(m)).collect(),
                    ws: c.witnesses.iter().map(|x| name(x.su)).collect(),
                    wn: c.witnesses.iter().map(|x| name(x.node)).collect(),
                    wp: c.witnesses.iter().map(|x| pname(x.pid)).collect(),
                    wr: c.witnesses.iter().map(|x| x.below as u8).collect(),
                    na: c.n_above,
                }
            })
            .collect();
        to_json(&ConflictsOut { c, lk: labelled.keys.iter().map(|&k| name(k)).collect(), lg })
    }
}

pub fn find_same_as_period_conflicts_json(input: &str) -> Result<String, String> {
    let inp: SapIn = serde_json::from_str(input).map_err(bad_input)?;
    let chrono = inp.c.view()?;
    match find(&inp.as_ref(), &chrono)? {
        Some(found) => found.wire_json(None),
        None => to_json(&ConflictsOut { c: Vec::new(), lk: Vec::new(), lg: Vec::new() }),
    }
}

/// `impliedPeriodAssignments`: SU, Periode, Weg (0 = Klasse, 1 = Schranken).
#[derive(Serialize)]
struct ImpliedOut<'a> {
    s: Vec<&'a str>,
    p: Vec<&'a str>,
    v: Vec<u8>,
}

pub fn implied_period_assignments_json(input: &str) -> Result<String, String> {
    let inp: SapIn = serde_json::from_str(input).map_err(bad_input)?;
    let chrono = inp.c.view()?;
    let mut out = ImpliedOut { s: Vec::new(), p: Vec::new(), v: Vec::new() };
    let Some(w) = build_world(&inp.as_ref(), &chrono)? else {
        return to_json(&out);
    };
    let mut flagged = OrdSet::default();
    for c in find_conflicts(&w) {
        flagged.add(w.r(c.members[0]));
    }
    // Erste Periode/Phase je Spanne (höherer Knoten vor seiner einzigen Phase).
    let mut by_span: IdMap<Span, &str> = IdMap::default();
    for node in &chrono.flat {
        if let Some(&sp) = chrono.span.get(node.id) {
            by_span.entry(sp).or_insert(node.id);
        }
    }
    for &su in &w.su_nums {
        if w.su_period.has(su) {
            continue;
        }
        let rp = w.r(su);
        if flagged.has(rp) || w.disjoint.has(rp) {
            continue;
        }
        if w.classes.has(rp) {
            if let Some(&pid) = w.rep_period.get(rp) {
                out.s.push(w.ids.name(su));
                out.p.push(w.pids.name(pid));
                out.v.push(0);
                continue;
            }
        }
        let Some(&(Some(y), Some(o))) = w.bounds_c.get(rp) else { continue };
        if y > o {
            continue;
        }
        // `if (pid)`: eine leere Id zählt in der Vorlage als „keine".
        if let Some(&pid) = by_span.get(&(y, o)) {
            if !pid.is_empty() {
                out.s.push(w.ids.name(su));
                out.p.push(pid);
                out.v.push(1);
            }
        }
    }
    to_json(&out)
}
