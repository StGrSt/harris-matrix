//! Perioden-Baum und Chronologie-Skala — Vorlage
//! `web/src/state/utils/periodTree.ts` (Stufe 1, 2026-12-10).
//!
//! Die Skala sind die BLÄTTER des Perioden-Baums in chronologischer
//! Reihenfolge („Slots", Index 0 = jüngster); jede Periode/Phase belegt darauf
//! ein Intervall `[lo, hi]`.

use serde::{Deserialize, Serialize};

use crate::intern::{Id, IdMap, IdSet, Interner};
use crate::{bad_input, to_json};

// ─── Chronologie als Eingabe der übrigen Operationen ────────────────────────

/// Eine fertige `PeriodChronology`, wie die Brücke sie überträgt
/// (`rulesPeriods.ts › encodeChrono`). Der Aufbau (`build`) liefert dieselben
/// Felder.
#[derive(Deserialize)]
pub struct ChronoIn<'a> {
    #[serde(borrow)]
    slots: Vec<Id<'a>>,
    /// `span`: Schlüssel, dazu flach `[lo0, hi0, lo1, hi1, …]`.
    #[serde(borrow)]
    sk: Vec<Id<'a>>,
    sv: Vec<i64>,
    /// `linkSpan` wie `span`.
    #[serde(borrow)]
    lk: Vec<Id<'a>>,
    lv: Vec<i64>,
    /// `parentOf` flach `[kind0, mutter0, …]`.
    #[serde(borrow)]
    po: Vec<Id<'a>>,
    /// `flat`: Id, Tiefe, Mutter, nicht datierend (0/1), Kinder.
    #[serde(borrow)]
    fi: Vec<Id<'a>>,
    fd: Vec<i64>,
    #[serde(borrow)]
    fp: Vec<Option<Id<'a>>>,
    fu: Vec<u8>,
    #[serde(borrow)]
    fc: Vec<Vec<Id<'a>>>,
    /// `undated`.
    #[serde(borrow)]
    un: Vec<Id<'a>>,
}

pub struct FlatNode<'c> {
    pub id: &'c str,
    pub depth: i64,
    pub parent: Option<&'c str>,
    pub undated: bool,
    pub children: Vec<&'c str>,
}

/// Nachschlage-Sicht auf eine `ChronoIn`. Über die Tabellen wird nie iteriert.
pub struct Chrono<'c> {
    pub slots: Vec<&'c str>,
    pub span: IdMap<&'c str, (i64, i64)>,
    pub link_span: IdMap<&'c str, (i64, i64)>,
    pub parent_of: IdMap<&'c str, &'c str>,
    pub flat: Vec<FlatNode<'c>>,
    pub undated: IdSet<&'c str>,
}

fn span_table<'c>(keys: &'c [Id<'c>], vals: &[i64], what: &str) -> Result<IdMap<&'c str, (i64, i64)>, String> {
    if vals.len() != keys.len() * 2 {
        return Err(bad_input(format!("{what}: Längen passen nicht")));
    }
    let mut m = IdMap::with_capacity_and_hasher(keys.len(), Default::default());
    for (i, k) in keys.iter().enumerate() {
        m.insert(k.0.as_ref(), (vals[2 * i], vals[2 * i + 1]));
    }
    Ok(m)
}

impl<'a> ChronoIn<'a> {
    pub fn view(&self) -> Result<Chrono<'_>, String> {
        let n = self.fi.len();
        if self.fd.len() != n || self.fp.len() != n || self.fu.len() != n || self.fc.len() != n {
            return Err(bad_input("Chronologie: Längen der Knotenliste passen nicht"));
        }
        if self.po.len() % 2 != 0 {
            return Err(bad_input("Chronologie: Eltern-Liste mit ungerader Länge"));
        }
        let mut parent_of = IdMap::with_capacity_and_hasher(self.po.len() / 2, Default::default());
        for p in self.po.chunks_exact(2) {
            parent_of.insert(p[0].0.as_ref(), p[1].0.as_ref());
        }
        let flat = (0..n)
            .map(|i| FlatNode {
                id: self.fi[i].0.as_ref(),
                depth: self.fd[i],
                parent: self.fp[i].as_ref().map(|p| p.0.as_ref()),
                undated: self.fu[i] != 0,
                children: self.fc[i].iter().map(|c| c.0.as_ref()).collect(),
            })
            .collect();
        Ok(Chrono {
            slots: self.slots.iter().map(|s| s.0.as_ref()).collect(),
            span: span_table(&self.sk, &self.sv, "Spannen")?,
            link_span: span_table(&self.lk, &self.lv, "Klassen-Spannen")?,
            parent_of,
            flat,
            undated: self.un.iter().map(|s| s.0.as_ref()).collect(),
        })
    }
}

impl<'c> Chrono<'c> {
    /// `boundSlot(chrono, side, periodId, strict)` — `younger` = Seite
    /// „jünger/gleich". Verknüpfte Phase: Bezug ist der Block samt Verknüpfung.
    pub fn bound_slot(&self, younger: bool, period: Option<&str>, strict: bool) -> Option<i64> {
        let p = period?;
        let (lo, hi) = *self.link_span.get(p).or_else(|| self.span.get(p))?;
        Some(if younger {
            if strict { lo - 1 } else { hi }
        } else if strict {
            hi + 1
        } else {
            lo
        })
    }

    pub fn slot_count(&self) -> i64 {
        self.slots.len() as i64
    }
}

// ─── buildPeriodChronology ──────────────────────────────────────────────────

#[derive(Deserialize)]
pub(crate) struct BuildIn<'a> {
    /// Perioden in der Reihenfolge der Liste (doppelte Ids möglich).
    #[serde(borrow)]
    pub(crate) ids: Vec<Id<'a>>,
    /// `subPeriodIds ?? []` je Periode.
    #[serde(borrow)]
    pub(crate) sub: Vec<Vec<Id<'a>>>,
    /// Bit 1 = `undated === true`, Bit 2 = `linkedToNext === true`.
    pub(crate) fl: Vec<u8>,
    /// `allIds`.
    #[serde(borrow)]
    pub(crate) all: Vec<Id<'a>>,
}

#[derive(Serialize)]
pub(crate) struct BuildOut<'a> {
    slots: Vec<&'a str>,
    sk: Vec<&'a str>,
    sv: Vec<i64>,
    po: Vec<&'a str>,
    fi: Vec<&'a str>,
    fd: Vec<i64>,
    fp: Vec<Option<&'a str>>,
    fu: Vec<u8>,
    fc: Vec<Vec<&'a str>>,
    un: Vec<&'a str>,
    /// `linkNext` flach `[phase0, partner0, …]`.
    ln: Vec<&'a str>,
    /// Verknüpfungs-Klassen in der Reihenfolge, in der die Vorlage sie in
    /// `linkClassOf` einträgt; `ls` = ihre gemeinsame Spanne oder null.
    lc: Vec<Vec<&'a str>>,
    ls: Vec<Option<(i64, i64)>>,
}

/// Partner einer verknüpften Phase (`linkPartnerInFlat`): die nächste Phase
/// GLEICHER Tiefe derselben Periode in der Vorordnung; dazwischen nur
/// Subphasen von `id` oder Vorfahren des Partners.
fn link_partner(flat_id: &[u32], depth: &[i64], undated: &[bool], parent: &[Option<u32>], id: u32) -> Option<u32> {
    let i = flat_id.iter().position(|&x| x == id)?;
    let a_depth = depth[i];
    if a_depth < 1 || undated[i] {
        return None;
    }
    let mut j = i + 1;
    while j < flat_id.len() && depth[j] > a_depth {
        j += 1;
    }
    let mut between: Vec<u32> = Vec::new();
    while j < flat_id.len() {
        if depth[j] == 0 {
            return None;
        }
        if depth[j] == a_depth {
            if undated[j] {
                return None;
            }
            let mut anc: Vec<u32> = Vec::new();
            let mut c = parent[flat_id[j] as usize];
            while let Some(x) = c {
                if anc.contains(&x) {
                    break;
                }
                anc.push(x);
                c = parent[x as usize];
            }
            return if between.iter().all(|x| anc.contains(x)) { Some(flat_id[j]) } else { None };
        }
        if depth[j] > a_depth {
            return None;
        }
        between.push(flat_id[j]);
        j += 1;
    }
    None
}

pub fn build_period_chronology_json(input: &str) -> Result<String, String> {
    let inp: BuildIn = serde_json::from_str(input).map_err(bad_input)?;
    to_json(&build(&inp)?)
}

impl<'a> BuildOut<'a> {
    /// `chrono.linkNext.has(id)`.
    pub(crate) fn has_link_next(&self, id: &str) -> bool {
        self.ln.chunks_exact(2).any(|p| p[0] == id)
    }

    /// `periodLinkCandidate(chrono, id)` auf der gebauten Chronologie.
    pub(crate) fn link_candidate(&self, id: &str) -> Option<&'a str> {
        let mut ids = Interner::with_capacity(self.fi.len() + 1);
        let flat_id: Vec<u32> = self.fi.iter().map(|n| ids.id(n)).collect();
        let pairs: Vec<(u32, u32)> = self.po.chunks_exact(2).map(|p| (ids.id(p[0]), ids.id(p[1]))).collect();
        let id = ids.get(id)?;
        let undated: Vec<bool> = self.fu.iter().map(|&u| u != 0).collect();
        let mut parent: Vec<Option<u32>> = vec![None; ids.len()];
        for (c, p) in pairs {
            parent[c as usize] = Some(p);
        }
        link_partner(&flat_id, &self.fd, &undated, &parent, id).map(|u| ids.name(u))
    }

    /// Die gebaute Chronologie als Nachschlage-Sicht (wie `decodeChrono` der Brücke).
    pub(crate) fn chrono(&self) -> Chrono<'a> {
        let mut span = IdMap::with_capacity_and_hasher(self.sk.len(), Default::default());
        for (i, k) in self.sk.iter().enumerate() {
            span.insert(*k, (self.sv[2 * i], self.sv[2 * i + 1]));
        }
        let mut link_span = IdMap::default();
        for (cls, s) in self.lc.iter().zip(&self.ls) {
            if let Some(s) = s {
                for id in cls {
                    link_span.insert(*id, *s);
                }
            }
        }
        let mut parent_of = IdMap::with_capacity_and_hasher(self.po.len() / 2, Default::default());
        for p in self.po.chunks_exact(2) {
            parent_of.insert(p[0], p[1]);
        }
        let flat = (0..self.fi.len())
            .map(|i| FlatNode { id: self.fi[i], depth: self.fd[i], parent: self.fp[i], undated: self.fu[i] != 0, children: self.fc[i].clone() })
            .collect();
        Chrono { slots: self.slots.clone(), span, link_span, parent_of, flat, undated: self.un.iter().copied().collect() }
    }
}

/// `buildPeriodChronology(periods, allIds)`.
pub(crate) fn build<'a>(inp: &'a BuildIn<'a>) -> Result<BuildOut<'a>, String> {
    let n = inp.ids.len();
    if inp.sub.len() != n || inp.fl.len() != n {
        return Err(bad_input("Perioden: Längen passen nicht"));
    }

    // `byId = new Map(periods.map(p => [p.id, p]))`: Nummer nach erstem
    // Auftreten, Datensatz = LETZTER Eintrag mit dieser Id.
    let mut ids = Interner::with_capacity(n);
    let mut rec: Vec<usize> = Vec::with_capacity(n);
    let mut entry: Vec<u32> = Vec::with_capacity(n);
    for (i, id) in inp.ids.iter().enumerate() {
        let u = ids.id(id.0.as_ref());
        if (u as usize) == rec.len() {
            rec.push(i);
        } else {
            rec[u as usize] = i;
        }
        entry.push(u);
    }
    let count = ids.len();
    let subs = |u: u32| &inp.sub[rec[u as usize]];

    // Reihenfolge: erst wie in allIds, dann Nachzügler.
    let mut order: Vec<u32> = Vec::with_capacity(count);
    let mut seen = vec![false; count];
    for id in &inp.all {
        if let Some(u) = ids.get(id.0.as_ref()) {
            if !seen[u as usize] {
                seen[u as usize] = true;
                order.push(u);
            }
        }
    }
    for &u in &entry {
        if !seen[u as usize] {
            seen[u as usize] = true;
            order.push(u);
        }
    }
    let mut rank = vec![0usize; count];
    for (i, &u) in order.iter().enumerate() {
        rank[u as usize] = i;
    }

    // Eltern-Zuordnung: erster Treffer gewinnt.
    let mut parent: Vec<Option<u32>> = vec![None; count];
    let mut parent_keys: Vec<u32> = Vec::new();
    for &u in &order {
        for c in subs(u) {
            let Some(cu) = ids.get(c.0.as_ref()) else { continue };
            if cu == u {
                continue;
            }
            if parent[cu as usize].is_none() {
                parent[cu as usize] = Some(u);
                parent_keys.push(cu);
            }
        }
    }
    // Zyklen kappen — in der Einfüge-Reihenfolge, mit den bis dahin schon
    // gelöschten Einträgen.
    let mut stamp = vec![0u32; count];
    for (round, &child) in parent_keys.iter().enumerate() {
        let mark = round as u32 + 1;
        stamp[child as usize] = mark;
        let mut cur = parent[child as usize];
        while let Some(c) = cur {
            if stamp[c as usize] == mark {
                parent[child as usize] = None;
                break;
            }
            stamp[c as usize] = mark;
            cur = parent[c as usize];
        }
    }
    parent_keys.retain(|&c| parent[c as usize].is_some());

    let children_of = |u: u32| -> Vec<u32> {
        let mut v: Vec<u32> = subs(u)
            .iter()
            .filter_map(|c| ids.get(c.0.as_ref()))
            .filter(|&c| parent[c as usize] == Some(u))
            .collect();
        v.sort_by_key(|&c| rank[c as usize]);
        v
    };

    // Baum ablaufen (Vorordnung). `Leave` setzt die Spanne eines Knotens mit
    // Phasen, nachdem alle Phasen ihre Slots haben.
    enum Step {
        Enter(u32, i64, bool),
        Leave(u32, i64),
    }
    let mut slots: Vec<u32> = Vec::new();
    let mut span: Vec<Option<(i64, i64)>> = vec![None; count];
    let mut span_keys: Vec<u32> = Vec::new();
    let mut flat_id: Vec<u32> = Vec::new();
    let mut flat_depth: Vec<i64> = Vec::new();
    let mut flat_undated: Vec<bool> = Vec::new();
    let mut flat_children: Vec<Vec<u32>> = Vec::new();
    let mut undated = vec![false; count];
    let mut undated_keys: Vec<u32> = Vec::new();
    let mut set_span = |u: u32, v: (i64, i64), span: &mut Vec<Option<(i64, i64)>>| {
        if span[u as usize].is_none() {
            span_keys.push(u);
        }
        span[u as usize] = Some(v);
    };
    let mut stack: Vec<Step> = Vec::new();
    for &r in order.iter().rev() {
        if parent[r as usize].is_none() {
            stack.push(Step::Enter(r, 0, false));
        }
    }
    while let Some(step) = stack.pop() {
        match step {
            Step::Leave(u, lo) => set_span(u, (lo, slots.len() as i64 - 1), &mut span),
            Step::Enter(u, depth, inherited) => {
                let children = children_of(u);
                let un = inherited || inp.fl[rec[u as usize]] & 1 != 0;
                flat_id.push(u);
                flat_depth.push(depth);
                flat_undated.push(un);
                if un {
                    if !undated[u as usize] {
                        undated[u as usize] = true;
                        undated_keys.push(u);
                    }
                    for &c in children.iter().rev() {
                        stack.push(Step::Enter(c, depth + 1, true));
                    }
                } else if children.is_empty() {
                    let i = slots.len() as i64;
                    slots.push(u);
                    set_span(u, (i, i), &mut span);
                } else {
                    stack.push(Step::Leave(u, slots.len() as i64));
                    for &c in children.iter().rev() {
                        stack.push(Step::Enter(c, depth + 1, false));
                    }
                }
                flat_children.push(children);
            }
        }
    }

    // Verknüpfte Subphasen: Partner, dann Klassen.
    let mut link_next: Vec<Option<u32>> = vec![None; count];
    let mut link_keys: Vec<u32> = Vec::new();
    for &u in &flat_id {
        if inp.fl[rec[u as usize]] & 2 == 0 {
            continue;
        }
        // `if (b) linkNext.set(…)`: eine leere Id zählt in der Vorlage als „kein Partner".
        if let Some(b) = link_partner(&flat_id, &flat_depth, &flat_undated, &parent, u) {
            if !ids.name(b).is_empty() {
                if link_next[u as usize].is_none() {
                    link_keys.push(u);
                }
                link_next[u as usize] = Some(b);
            }
        }
    }
    let mut classes: Vec<Vec<u32>> = Vec::new();
    let mut class_span: Vec<Option<(i64, i64)>> = Vec::new();
    if !link_keys.is_empty() {
        let mut linked_from = vec![false; count];
        for &k in &link_keys {
            if let Some(b) = link_next[k as usize] {
                linked_from[b as usize] = true;
            }
        }
        for &u in &flat_id {
            if link_next[u as usize].is_none() || linked_from[u as usize] {
                continue; // kein Kettenanfang
            }
            let mut cls: Vec<u32> = vec![u];
            let mut cur = link_next[u as usize];
            while let Some(c) = cur {
                if cls.contains(&c) {
                    break;
                }
                cls.push(c);
                cur = link_next[c as usize];
            }
            let mut lo = i64::MAX;
            let mut hi = i64::MIN;
            for &id in &cls {
                if let Some((l, h)) = span[id as usize] {
                    lo = lo.min(l);
                    hi = hi.max(h);
                }
            }
            class_span.push(if lo <= hi { Some((lo, hi)) } else { None });
            classes.push(cls);
        }
    }

    let name = |u: u32| ids.name(u);
    let mut sv: Vec<i64> = Vec::with_capacity(span_keys.len() * 2);
    for &k in &span_keys {
        let (lo, hi) = span[k as usize].expect("Spanne gesetzt");
        sv.push(lo);
        sv.push(hi);
    }
    let mut po: Vec<&str> = Vec::with_capacity(parent_keys.len() * 2);
    for &c in &parent_keys {
        po.push(name(c));
        po.push(name(parent[c as usize].expect("Mutter gesetzt")));
    }
    let mut ln: Vec<&str> = Vec::with_capacity(link_keys.len() * 2);
    for &k in &link_keys {
        ln.push(name(k));
        ln.push(name(link_next[k as usize].expect("Partner gesetzt")));
    }
    Ok(BuildOut {
        slots: slots.iter().map(|&u| name(u)).collect(),
        sk: span_keys.iter().map(|&u| name(u)).collect(),
        sv,
        po,
        fi: flat_id.iter().map(|&u| name(u)).collect(),
        fd: flat_depth,
        fp: flat_id.iter().map(|&u| parent[u as usize].map(name)).collect(),
        fu: flat_undated.iter().map(|&b| b as u8).collect(),
        fc: flat_children.iter().map(|c| c.iter().map(|&u| name(u)).collect()).collect(),
        un: undated_keys.iter().map(|&u| name(u)).collect(),
        ln,
        lc: classes.iter().map(|c| c.iter().map(|&u| name(u)).collect()).collect(),
        ls: class_span,
    })
}

// ─── periodLinkCandidate ────────────────────────────────────────────────────

#[derive(Deserialize)]
struct CandidateIn<'a> {
    #[serde(borrow)]
    c: ChronoIn<'a>,
    #[serde(borrow)]
    id: Id<'a>,
}

/// `periodLinkCandidate(chrono, id)` → Id des möglichen Partners oder null.
pub fn period_link_candidate_json(input: &str) -> Result<String, String> {
    let inp: CandidateIn = serde_json::from_str(input).map_err(bad_input)?;
    let chrono = inp.c.view()?;
    let mut ids = Interner::with_capacity(chrono.flat.len() + 1);
    let flat_id: Vec<u32> = chrono.flat.iter().map(|n| ids.id(n.id)).collect();
    let depth: Vec<i64> = chrono.flat.iter().map(|n| n.depth).collect();
    let undated: Vec<bool> = chrono.flat.iter().map(|n| n.undated).collect();
    let pairs: Vec<(u32, u32)> = inp.c.po.chunks_exact(2).map(|p| (ids.id(p[0].0.as_ref()), ids.id(p[1].0.as_ref()))).collect();
    let Some(id) = ids.get(inp.id.0.as_ref()) else {
        return to_json(&None::<&str>);
    };
    let mut parent: Vec<Option<u32>> = vec![None; ids.len()];
    for (c, p) in pairs {
        parent[c as usize] = Some(p);
    }
    to_json(&link_partner(&flat_id, &depth, &undated, &parent, id).map(|u| ids.name(u)))
}

// ─── canAddSubPeriod ────────────────────────────────────────────────────────

#[derive(Deserialize)]
struct AddSubIn<'a> {
    #[serde(borrow)]
    ids: Vec<Id<'a>>,
    #[serde(borrow)]
    sub: Vec<Vec<Id<'a>>>,
    #[serde(borrow)]
    parent: Id<'a>,
    #[serde(borrow)]
    child: Id<'a>,
}

#[derive(Serialize)]
struct AddSubOut {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<&'static str>,
}

/// `canAddSubPeriod(periods, parentId, childId)`.
pub fn can_add_sub_period_json(input: &str) -> Result<String, String> {
    let inp: AddSubIn = serde_json::from_str(input).map_err(bad_input)?;
    if inp.sub.len() != inp.ids.len() {
        return Err(bad_input("Perioden: Längen passen nicht"));
    }
    let no = |reason: &'static str| to_json(&AddSubOut { ok: false, reason: Some(reason) });
    let parent_id = inp.parent.0.as_ref();
    let child_id = inp.child.0.as_ref();
    if parent_id == child_id {
        return no("self");
    }
    // `byId`: letzter Eintrag je Id.
    let mut by_id: IdMap<&str, usize> = IdMap::with_capacity_and_hasher(inp.ids.len(), Default::default());
    for (i, id) in inp.ids.iter().enumerate() {
        by_id.insert(id.0.as_ref(), i);
    }
    let (Some(&pi), Some(&ci)) = (by_id.get(parent_id), by_id.get(child_id)) else {
        return no("unknown");
    };
    let has = |i: usize, id: &str| inp.sub[i].iter().any(|c| c.0.as_ref() == id);
    if has(pi, child_id) {
        return no("already-child");
    }
    for (i, id) in inp.ids.iter().enumerate() {
        if id.0.as_ref() != parent_id && has(i, child_id) {
            return no("has-parent");
        }
    }
    // Zyklus: ist parent ein Nachfahr von child?
    let mut stack: Vec<&str> = inp.sub[ci].iter().map(|c| c.0.as_ref()).collect();
    let mut seen: IdSet<&str> = IdSet::default();
    while let Some(cur) = stack.pop() {
        if cur == parent_id {
            return no("cycle");
        }
        if !seen.insert(cur) {
            continue;
        }
        if let Some(&i) = by_id.get(cur) {
            stack.extend(inp.sub[i].iter().map(|c| c.0.as_ref()));
        }
    }
    to_json(&AddSubOut { ok: true, reason: None })
}
