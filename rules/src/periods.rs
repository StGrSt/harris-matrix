//! Perioden-Regeln: Schranken, Zuweisen/Lösen/Umordnen, Kaskade, implizite
//! Schranken, verknüpfte Subphasen, Relation gegen Datierung (Stufe 1,
//! 2026-12-10) — Vorlagen in `web/src/state/utils`: `periodValidation.ts`,
//! `implicitBounds.ts`, `periodLinks.ts`, `relationPeriods.ts`.
//!
//! Kanten-Konvention: `from` = jünger (oben), `to` = älter (unten).
//! Slot-Skala: 0 = jüngster Slot, höher = älter.

use serde::{Deserialize, Serialize};

use crate::chrono::{Chrono, ChronoIn};
use crate::intern::{Id, IdMap, IdSet, Interner, OrdMap, OrdSet};
use crate::{bad_input, to_json};

/// `Infinity` der Vorlage bei Minimum-Bildung (Slots sind kleine ganze Zahlen).
pub(crate) const INF: i64 = i64::MAX;

/// Schranken einer SU: (`younger` bzw. `min`, `older` bzw. `max`).
pub(crate) type Pair = (Option<i64>, Option<i64>);

// ─── gemeinsame Eingabe-Teile ───────────────────────────────────────────────

/// SUs mit ihren Schranken-Attributen.
#[derive(Deserialize)]
pub(crate) struct SusIn<'a> {
    #[serde(borrow)]
    pub(crate) s: Vec<Id<'a>>,
    /// `youngerOrEqualPeriodId` je SU (null = keine).
    #[serde(borrow)]
    pub(crate) y: Vec<Option<Id<'a>>>,
    /// `olderOrEqualPeriodId` je SU.
    #[serde(borrow)]
    pub(crate) o: Vec<Option<Id<'a>>>,
    /// Bit 1 = `youngerBoundStrict`, Bit 2 = `olderBoundStrict`.
    pub(crate) f: Vec<u8>,
}

impl<'a> SusIn<'a> {
    pub(crate) fn check(&self) -> Result<(), String> {
        let n = self.s.len();
        if self.y.len() != n || self.o.len() != n || self.f.len() != n {
            return Err(bad_input("SUs: Längen passen nicht"));
        }
        Ok(())
    }
}

pub(crate) fn opt<'c>(id: &'c Option<Id<'c>>) -> Option<&'c str> {
    id.as_ref().map(|s| s.0.as_ref())
}

pub(crate) fn intern_edges<'c>(ids: &mut Interner<'c>, flat: &'c [Id<'c>]) -> Result<Vec<(u32, u32)>, String> {
    if flat.len() % 2 != 0 {
        return Err(bad_input("Kanten: ungerade Länge"));
    }
    Ok(flat.chunks_exact(2).map(|p| (ids.id(p[0].0.as_ref()), ids.id(p[1].0.as_ref()))).collect())
}

/// `suToPeriod` flach `[su0, periode0, …]` → (SU-Nummer, Perioden-Id).
fn intern_assignments<'c>(ids: &mut Interner<'c>, flat: &'c [Id<'c>]) -> Result<Vec<(u32, &'c str)>, String> {
    if flat.len() % 2 != 0 {
        return Err(bad_input("Zuweisungen: ungerade Länge"));
    }
    Ok(flat.chunks_exact(2).map(|p| (ids.id(p[0].0.as_ref()), p[1].0.as_ref())).collect())
}

fn period_of<'c>(n: usize, pairs: &[(u32, &'c str)]) -> Vec<Option<&'c str>> {
    let mut v = vec![None; n];
    for &(su, p) in pairs {
        v[su as usize] = Some(p);
    }
    v
}

fn span_of(period: &[Option<&str>], chrono: &Chrono) -> Vec<Option<(i64, i64)>> {
    period.iter().map(|p| p.and_then(|p| chrono.span.get(p).copied())).collect()
}

/// `intrinsicPeriodBounds(sus, chrono)`: SU → (min, max); nur SUs mit mindestens einer Schranke.
pub(crate) fn intrinsic_bounds<'c>(ids: &mut Interner<'c>, chrono: &Chrono, sus: &'c SusIn<'c>) -> OrdMap<Pair> {
    let mut out: OrdMap<Pair> = OrdMap::default();
    for i in 0..sus.s.len() {
        let max = chrono.bound_slot(true, opt(&sus.y[i]), sus.f[i] & 1 != 0);
        let min = chrono.bound_slot(false, opt(&sus.o[i]), sus.f[i] & 2 != 0);
        if min.is_none() && max.is_none() {
            continue;
        }
        out.set(ids.id(sus.s[i].0.as_ref()), (min, max));
    }
    out
}

/// `computePeriodBounds`: Schranken aller an Kanten beteiligten SUs über die
/// topologische Ordnung, danach die intrinsischen Schranken auf die SU selbst.
/// `n` = Anzahl vergebener Nummern, `assigned` = Spanne der Zuweisung je SU.
pub(crate) fn compute_bounds(n: usize, edges: &[(u32, u32)], assigned: &[Option<(i64, i64)>], intrinsic: Option<&OrdMap<Pair>>) -> OrdMap<Pair> {
    let mut nodes = OrdSet::default();
    let mut succs: Vec<Vec<u32>> = vec![Vec::new(); n];
    let mut preds: Vec<Vec<u32>> = vec![Vec::new(); n];
    for &(from, to) in edges {
        nodes.add(from);
        nodes.add(to);
        succs[from as usize].push(to);
        preds[to as usize].push(from);
    }

    // Kahn (jüngste zuerst); Knoten in Zyklen bleiben außen vor.
    let mut in_deg: Vec<usize> = preds.iter().map(Vec::len).collect();
    let mut topo: Vec<u32> = nodes.keys.iter().copied().filter(|&k| in_deg[k as usize] == 0).collect();
    let mut head = 0;
    while head < topo.len() {
        let u = topo[head];
        head += 1;
        for &w in &succs[u as usize] {
            in_deg[w as usize] -= 1;
            if in_deg[w as usize] == 0 {
                topo.push(w);
            }
        }
    }

    let own = |u: u32| intrinsic.and_then(|m| m.get(u)).copied().unwrap_or((None, None));
    // Abwärts: `lo` der Zuweisung und „älter/gleich" wandern zu den Nachfahren.
    let mut younger: Vec<Option<i64>> = vec![None; n];
    for &u in &topo {
        let i = u as usize;
        let c = younger[i].unwrap_or(-1).max(assigned[i].map(|s| s.0).unwrap_or(-1)).max(own(u).0.unwrap_or(-1));
        if c < 0 {
            continue;
        }
        for &w in &succs[i] {
            if younger[w as usize].is_none_or(|cur| c > cur) {
                younger[w as usize] = Some(c);
            }
        }
    }
    // Aufwärts: `hi` der Zuweisung und „jünger/gleich" wandern zu den Vorfahren.
    let mut older: Vec<Option<i64>> = vec![None; n];
    for &w in topo.iter().rev() {
        let i = w as usize;
        let c = older[i].unwrap_or(INF).min(assigned[i].map(|s| s.1).unwrap_or(INF)).min(own(w).1.unwrap_or(INF));
        if c == INF {
            continue;
        }
        for &u in &preds[i] {
            if older[u as usize].is_none_or(|cur| c < cur) {
                older[u as usize] = Some(c);
            }
        }
    }

    let mut out: OrdMap<Pair> = OrdMap::default();
    for &k in &nodes.keys {
        out.set(k, (younger[k as usize], older[k as usize]));
    }
    if let Some(intr) = intrinsic {
        for &id in &intr.keys {
            let (min, max) = *intr.get(id).expect("Schlüssel mit Wert");
            let cur = out.get(id).copied().unwrap_or((None, None));
            out.set(
                id,
                (
                    match min {
                        Some(m) => Some(cur.0.unwrap_or(-1).max(m)),
                        None => cur.0,
                    },
                    match max {
                        Some(m) => Some(cur.1.unwrap_or(INF).min(m)),
                        None => cur.1,
                    },
                ),
            );
        }
    }
    out
}

#[derive(Serialize)]
struct BoundsOut<'a> {
    k: Vec<&'a str>,
    /// je Schlüssel zwei Werte (null = keine Schranke).
    v: Vec<Option<i64>>,
}

fn bounds_out<'a>(ids: &Interner<'a>, map: &OrdMap<Pair>) -> BoundsOut<'a> {
    let mut v = Vec::with_capacity(map.keys.len() * 2);
    for &k in &map.keys {
        let (a, b) = *map.get(k).expect("Schlüssel mit Wert");
        v.push(a);
        v.push(b);
    }
    BoundsOut { k: map.keys.iter().map(|&k| ids.name(k)).collect(), v }
}

/// Ergebnis der Prüfungen — Feld-Reihenfolge = Schlüssel-Reihenfolge der Vorlage.
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct Verdict<'a> {
    valid: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    su_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    period_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    younger_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    older_id: Option<&'a str>,
}

fn valid() -> Result<String, String> {
    to_json(&Verdict { valid: true, ..Default::default() })
}

fn invalid(reason: &'static str) -> Result<String, String> {
    to_json(&Verdict { valid: false, reason: Some(reason), ..Default::default() })
}

// ─── intrinsicPeriodBounds ──────────────────────────────────────────────────

#[derive(Deserialize)]
struct IntrinsicIn<'a> {
    #[serde(borrow)]
    c: ChronoIn<'a>,
    #[serde(borrow)]
    sus: SusIn<'a>,
}

pub fn intrinsic_period_bounds_json(input: &str) -> Result<String, String> {
    let inp: IntrinsicIn = serde_json::from_str(input).map_err(bad_input)?;
    inp.sus.check()?;
    let chrono = inp.c.view()?;
    let mut ids = Interner::with_capacity(inp.sus.s.len());
    let map = intrinsic_bounds(&mut ids, &chrono, &inp.sus);
    to_json(&bounds_out(&ids, &map))
}

// ─── computePeriodBounds · canAssign · canRemove · Kaskade · Verstöße ───────

#[derive(Deserialize)]
struct BoundsIn<'a> {
    #[serde(borrow)]
    c: ChronoIn<'a>,
    /// `suToPeriod` flach.
    #[serde(borrow)]
    sp: Vec<Id<'a>>,
    /// Kanten flach.
    #[serde(borrow)]
    e: Vec<Id<'a>>,
    /// Intrinsische Schranken: Schlüssel + je zwei Werte (min, max); fehlt = nicht übergeben.
    #[serde(borrow, default)]
    ik: Option<Vec<Id<'a>>>,
    #[serde(default)]
    iv: Vec<Option<i64>>,
    #[serde(borrow, default)]
    su: Option<Id<'a>>,
    /// Ziel-Periode.
    #[serde(borrow, default)]
    p: Option<Id<'a>>,
    #[serde(borrow, default)]
    sus: Option<SusIn<'a>>,
}

fn given_intrinsic<'c>(ids: &mut Interner<'c>, keys: &'c Option<Vec<Id<'c>>>, vals: &[Option<i64>]) -> Result<Option<OrdMap<Pair>>, String> {
    let Some(keys) = keys else { return Ok(None) };
    if vals.len() != keys.len() * 2 {
        return Err(bad_input("Schranken: Längen passen nicht"));
    }
    let mut map: OrdMap<Pair> = OrdMap::default();
    for (i, k) in keys.iter().enumerate() {
        map.set(ids.id(k.0.as_ref()), (vals[2 * i], vals[2 * i + 1]));
    }
    Ok(Some(map))
}

fn need<'c>(id: &'c Option<Id<'c>>, what: &str) -> Result<&'c str, String> {
    opt(id).ok_or_else(|| bad_input(format!("{what} fehlt")))
}

pub fn compute_period_bounds_json(input: &str) -> Result<String, String> {
    let inp: BoundsIn = serde_json::from_str(input).map_err(bad_input)?;
    let chrono = inp.c.view()?;
    let mut ids = Interner::with_capacity(inp.e.len() + inp.sp.len() / 2);
    let edges = intern_edges(&mut ids, &inp.e)?;
    let assignments = intern_assignments(&mut ids, &inp.sp)?;
    let intrinsic = given_intrinsic(&mut ids, &inp.ik, &inp.iv)?;
    let n = ids.len();
    let assigned = span_of(&period_of(n, &assignments), &chrono);
    let out = compute_bounds(n, &edges, &assigned, intrinsic.as_ref());
    to_json(&bounds_out(&ids, &out))
}

/// `canAssignSuToPeriod`.
pub fn can_assign_json(input: &str) -> Result<String, String> {
    let inp: BoundsIn = serde_json::from_str(input).map_err(bad_input)?;
    let chrono = inp.c.view()?;
    let target = need(&inp.p, "Ziel-Periode")?;
    let su_id = need(&inp.su, "SU")?;
    // Nicht datierend: keine Chronologie, also keine Schranke.
    if chrono.undated.contains(target) {
        return valid();
    }
    let Some(&(t_lo, t_hi)) = chrono.span.get(target) else {
        return invalid("unknown-period");
    };
    let mut ids = Interner::with_capacity(inp.e.len() + inp.sp.len() / 2 + 1);
    let edges = intern_edges(&mut ids, &inp.e)?;
    let assignments = intern_assignments(&mut ids, &inp.sp)?;
    let intrinsic = given_intrinsic(&mut ids, &inp.ik, &inp.iv)?;
    let su = ids.id(su_id);
    let n = ids.len();
    let assigned = span_of(&period_of(n, &assignments), &chrono);
    let bounds = compute_bounds(n, &edges, &assigned, intrinsic.as_ref());
    let b = bounds.get(su).copied().unwrap_or((None, None));
    let min_idx = b.0.unwrap_or(0);
    let max_idx = b.1.unwrap_or(chrono.slot_count() - 1);
    if t_hi < min_idx {
        return invalid("younger-su-has-older-period");
    }
    if t_lo > max_idx {
        return invalid("older-su-has-younger-period");
    }
    valid()
}

/// Jüngere bzw. ältere Nachbarn je Knoten in Kanten-Reihenfolge (`buildAdj`).
fn adjacency(n: usize, edges: &[(u32, u32)]) -> (Vec<Vec<u32>>, Vec<Vec<u32>>) {
    let mut younger_of: Vec<Vec<u32>> = vec![Vec::new(); n];
    let mut older_of: Vec<Vec<u32>> = vec![Vec::new(); n];
    for &(from, to) in edges {
        older_of[from as usize].push(to);
        younger_of[to as usize].push(from);
    }
    (younger_of, older_of)
}

/// `reachable(start, adj)`: Breitensuche, Ergebnis in Besuchs-Reihenfolge;
/// `start` selbst nur, wenn ein Kreis zu ihm zurückführt.
fn reachable(n: usize, start: u32, adj: &[Vec<u32>]) -> Vec<u32> {
    let mut visited = vec![false; n];
    let mut order: Vec<u32> = Vec::new();
    let mut queue: Vec<u32> = vec![start];
    let mut head = 0;
    while head < queue.len() {
        let cur = queue[head];
        head += 1;
        for &next in &adj[cur as usize] {
            if !visited[next as usize] {
                visited[next as usize] = true;
                order.push(next);
                queue.push(next);
            }
        }
    }
    order
}

/// `canRemoveSuFromPeriod`.
pub fn can_remove_json(input: &str) -> Result<String, String> {
    let inp: BoundsIn = serde_json::from_str(input).map_err(bad_input)?;
    let chrono = inp.c.view()?;
    let su_id = need(&inp.su, "SU")?;
    if chrono.slots.is_empty() {
        return valid();
    }
    let mut ids = Interner::with_capacity(inp.e.len() + inp.sp.len() / 2 + 1);
    let edges = intern_edges(&mut ids, &inp.e)?;
    let assignments = intern_assignments(&mut ids, &inp.sp)?;
    let su = ids.id(su_id);
    let n = ids.len();
    let period = period_of(n, &assignments);
    // `if (!currentPeriod)`: nicht zugewiesen — auch die leere Id zählt so.
    let Some(current) = period[su as usize].filter(|p| !p.is_empty()) else {
        return valid();
    };
    let (younger_of, older_of) = adjacency(n, &edges);
    if younger_of[su as usize].is_empty() || older_of[su as usize].is_empty() {
        return valid();
    }
    let nearest_same = |adj: &[Vec<u32>]| -> Option<u32> {
        for x in reachable(n, su, adj) {
            match period[x as usize] {
                Some(p) if p == current => return Some(x),
                Some(_) => return None, // andere Periode: Suche endet
                None => {}
            }
        }
        None
    };
    if let (Some(y), Some(o)) = (nearest_same(&younger_of), nearest_same(&older_of)) {
        return to_json(&Verdict {
            valid: false,
            reason: Some("between-same-period"),
            su_id: Some(su_id),
            period_id: Some(current),
            younger_id: Some(ids.name(y)),
            older_id: Some(ids.name(o)),
        });
    }
    valid()
}

/// `findCascadePeriodNodes`: unzugewiesene SUs auf Pfaden zwischen `su` und
/// anderen SUs derselben Periode.
pub fn find_cascade_json(input: &str) -> Result<String, String> {
    let inp: BoundsIn = serde_json::from_str(input).map_err(bad_input)?;
    let chrono = inp.c.view()?;
    let su_id = need(&inp.su, "SU")?;
    let target = need(&inp.p, "Periode")?;
    if !chrono.span.contains_key(target) {
        return Ok("[]".to_string());
    }
    let mut ids = Interner::with_capacity(inp.e.len() + inp.sp.len() / 2 + 1);
    let edges = intern_edges(&mut ids, &inp.e)?;
    let assignments = intern_assignments(&mut ids, &inp.sp)?;
    let su = ids.id(su_id);
    let n = ids.len();
    let period = period_of(n, &assignments);
    let (younger_of, older_of) = adjacency(n, &edges);

    let search = |adj: &[Vec<u32>]| -> Vec<u32> {
        // Phase 1: erreichbare UNZUGEWIESENE Knoten; zugewiesene werden nicht durchquert.
        let mut interior = OrdSet::default();
        let mut visited = vec![false; n];
        visited[su as usize] = true;
        let mut queue: Vec<u32> = vec![su];
        let mut head = 0;
        while head < queue.len() {
            let cur = queue[head];
            head += 1;
            for &nbr in &adj[cur as usize] {
                if visited[nbr as usize] {
                    continue;
                }
                visited[nbr as usize] = true;
                if period[nbr as usize].is_none() {
                    interior.add(nbr);
                    queue.push(nbr);
                }
            }
        }
        // Phase 2: „gut" = hat einen gleich-periodigen Nachbarn oder erreicht
        // über gute Knoten einen — rückwärts von den Treffern.
        let mut good = OrdSet::default();
        let mut stack: Vec<u32> = Vec::new();
        let mut reverse: Vec<Vec<u32>> = vec![Vec::new(); n];
        for &u in &interior.keys {
            for &w in &adj[u as usize] {
                if period[w as usize] == Some(target) {
                    if good.add(u) {
                        stack.push(u);
                    }
                } else if interior.has(w) {
                    reverse[w as usize].push(u);
                }
            }
        }
        while let Some(w) = stack.pop() {
            for &u in &reverse[w as usize] {
                if good.add(u) {
                    stack.push(u);
                }
            }
        }
        good.keys
    };

    let mut all = OrdSet::default();
    for k in search(&younger_of).into_iter().chain(search(&older_of)) {
        all.add(k);
    }
    to_json(&all.keys.iter().map(|&k| ids.name(k)).collect::<Vec<_>>())
}

/// `findPeriodViolations`: zugewiesene SUs außerhalb dessen, was Relationen
/// und Schranken erlauben, samt SUs mit leerem Schranken-Bereich.
pub fn find_period_violations_json(input: &str) -> Result<String, String> {
    let inp: BoundsIn = serde_json::from_str(input).map_err(bad_input)?;
    let chrono = inp.c.view()?;
    let sus = inp.sus.as_ref().ok_or_else(|| bad_input("SUs fehlen"))?;
    sus.check()?;
    let mut ids = Interner::with_capacity(inp.e.len() + inp.sp.len() / 2);
    let edges = intern_edges(&mut ids, &inp.e)?;
    let assignments = intern_assignments(&mut ids, &inp.sp)?;
    let intrinsic = intrinsic_bounds(&mut ids, &chrono, sus);
    let n = ids.len();
    let assigned = span_of(&period_of(n, &assignments), &chrono);
    let bounds = compute_bounds(n, &edges, &assigned, Some(&intrinsic));
    let mut out: Vec<&str> = Vec::new();
    for &k in &bounds.keys {
        let (younger, older) = *bounds.get(k).expect("Schlüssel mit Wert");
        if let (Some(y), Some(o)) = (younger, older) {
            if y > o {
                out.push(ids.name(k));
                continue;
            }
        }
        let Some((lo, hi)) = assigned[k as usize] else { continue };
        if younger.is_some_and(|y| hi < y) || older.is_some_and(|o| lo > o) {
            out.push(ids.name(k));
        }
    }
    to_json(&out)
}

// ─── canReorderPeriod ───────────────────────────────────────────────────────

#[derive(Deserialize)]
struct ReorderIn<'a> {
    #[serde(borrow)]
    c: ChronoIn<'a>,
    #[serde(borrow)]
    id: Id<'a>,
    /// `direction === 'up'` bzw. `=== 'down'`.
    up: bool,
    down: bool,
    /// `periodById`: Schlüssel, Mitglieder, `subPeriodIds`.
    #[serde(borrow)]
    pk: Vec<Id<'a>>,
    #[serde(borrow)]
    pm: Vec<Vec<Id<'a>>>,
    #[serde(borrow)]
    ps: Vec<Vec<Id<'a>>>,
    #[serde(borrow)]
    e: Vec<Id<'a>>,
}

pub fn can_reorder_json(input: &str) -> Result<String, String> {
    let inp: ReorderIn = serde_json::from_str(input).map_err(bad_input)?;
    if inp.pm.len() != inp.pk.len() || inp.ps.len() != inp.pk.len() {
        return Err(bad_input("Perioden: Längen passen nicht"));
    }
    let chrono = inp.c.view()?;
    let period_id = inp.id.0.as_ref();
    // Getauscht wird mit dem GESCHWISTER-Knoten.
    let parent = chrono.parent_of.get(period_id).copied();
    let siblings: Vec<&str> = chrono.flat.iter().filter(|n| n.parent == parent).map(|n| n.id).collect();
    let Some(idx) = siblings.iter().position(|&s| s == period_id) else {
        return valid();
    };
    let adj_idx = if inp.up { idx as i64 - 1 } else { idx as i64 + 1 };
    if adj_idx < 0 || adj_idx >= siblings.len() as i64 {
        return valid();
    }
    let adj_id = siblings[adj_idx as usize];

    let mut by_id: IdMap<&str, usize> = IdMap::with_capacity_and_hasher(inp.pk.len(), Default::default());
    for (i, k) in inp.pk.iter().enumerate() {
        by_id.insert(k.0.as_ref(), i);
    }
    let mut ids = Interner::with_capacity(inp.e.len());
    let edges = intern_edges(&mut ids, &inp.e)?;
    // Mitglieder des ganzen Teilbaums.
    let id_members = subtree(&inp, &by_id, &mut ids, period_id);
    let adj_members = subtree(&inp, &by_id, &mut ids, adj_id);
    if id_members.keys.is_empty() || adj_members.keys.is_empty() {
        return valid();
    }
    let (younger_members, older_members) = if inp.down { (&adj_members, &id_members) } else { (&id_members, &adj_members) };

    // Verletzung: ein Mitglied der künftig jüngeren Periode erreicht (Richtung
    // älter, über mindestens eine Kante) ein Mitglied der künftig älteren.
    // Suche von allen Mitgliedern zugleich — dieselbe Menge wie je Mitglied einzeln.
    let n = ids.len();
    let mut older_of: Vec<Vec<u32>> = vec![Vec::new(); n];
    for &(from, to) in &edges {
        older_of[from as usize].push(to);
    }
    let mut visited = vec![false; n];
    let mut queue: Vec<u32> = younger_members.keys.clone();
    let mut head = 0;
    while head < queue.len() {
        let cur = queue[head];
        head += 1;
        for &next in &older_of[cur as usize] {
            if !visited[next as usize] {
                if older_members.has(next) {
                    return invalid("edge-crosses-swap");
                }
                visited[next as usize] = true;
                queue.push(next);
            }
        }
    }
    valid()
}

/// `subtreeMembers(rootId)`: Mitglieder der Periode samt aller Phasen.
fn subtree<'c>(inp: &'c ReorderIn<'c>, by_id: &IdMap<&'c str, usize>, ids: &mut Interner<'c>, root: &'c str) -> OrdSet {
    let mut out = OrdSet::default();
    let mut stack: Vec<&str> = vec![root];
    let mut seen: IdSet<&str> = IdSet::default();
    while let Some(cur) = stack.pop() {
        if !seen.insert(cur) {
            continue;
        }
        if let Some(&i) = by_id.get(cur) {
            for m in &inp.pm[i] {
                out.add(ids.id(m.0.as_ref()));
            }
            stack.extend(inp.ps[i].iter().map(|c| c.0.as_ref()));
        }
    }
    out
}

// ─── implizite Schranken ────────────────────────────────────────────────────

/// `boundPeriodForSlot`: die höchste Ebene, deren nicht strenge Schranke genau `slot` ergibt.
fn bound_period_for_slot<'c>(chrono: &Chrono<'c>, younger: bool, slot: i64) -> Option<&'c str> {
    if slot < 0 {
        return None;
    }
    let leaf = *chrono.slots.get(slot as usize)?;
    let mut chain: Vec<&str> = vec![leaf];
    let mut cur = chrono.parent_of.get(leaf).copied();
    while let Some(c) = cur {
        if chain.contains(&c) {
            break;
        }
        chain.push(c);
        cur = chrono.parent_of.get(c).copied();
    }
    chain.into_iter().rev().find(|&id| chrono.bound_slot(younger, Some(id), false) == Some(slot))
}

/// Eine Schranken-Angabe (`ZeitlosBounds`).
#[derive(Deserialize)]
struct ZeitlosIn<'a> {
    /// `olderOrEqualPeriodId`, `olderBoundStrict`.
    #[serde(borrow)]
    o: Option<Id<'a>>,
    os: bool,
    /// `youngerOrEqualPeriodId`, `youngerBoundStrict`.
    #[serde(borrow)]
    y: Option<Id<'a>>,
    ys: bool,
}

#[derive(Deserialize)]
struct ImplicitIn<'a> {
    #[serde(borrow)]
    c: ChronoIn<'a>,
    /// Seite „jünger/gleich" (`boundPeriodForSlot`).
    #[serde(default)]
    y: bool,
    #[serde(default)]
    slot: Option<i64>,
    #[serde(default)]
    lo: Option<i64>,
    #[serde(default)]
    hi: Option<i64>,
    /// Schranken-Angabe; null = keine.
    #[serde(borrow, default)]
    b: Option<ZeitlosIn<'a>>,
    /// Mitglieder (Ids nur für `checkGroupBounds`).
    #[serde(borrow, default)]
    ids: Vec<Id<'a>>,
    /// Schranken der Mitglieder flach `[younger0, older0, …]` (null = keine).
    #[serde(default)]
    m: Vec<Option<i64>>,
}

pub fn bound_period_for_slot_json(input: &str) -> Result<String, String> {
    let inp: ImplicitIn = serde_json::from_str(input).map_err(bad_input)?;
    let chrono = inp.c.view()?;
    let slot = inp.slot.ok_or_else(|| bad_input("Slot fehlt"))?;
    to_json(&bound_period_for_slot(&chrono, inp.y, slot))
}

/// `boundsInterval`: offene Seiten reichen bis zum Skalen-Rand.
fn bounds_interval(chrono: &Chrono, b: Option<&ZeitlosIn>) -> (i64, i64) {
    let lo = b.and_then(|b| chrono.bound_slot(false, opt(&b.o), b.os));
    let hi = b.and_then(|b| chrono.bound_slot(true, opt(&b.y), b.ys));
    (lo.unwrap_or(0), hi.unwrap_or(chrono.slot_count() - 1))
}

pub fn bounds_interval_json(input: &str) -> Result<String, String> {
    let inp: ImplicitIn = serde_json::from_str(input).map_err(bad_input)?;
    let chrono = inp.c.view()?;
    to_json(&bounds_interval(&chrono, inp.b.as_ref()))
}

/// `boundsFromSlots` → `[olderOrEqualPeriodId | null, youngerOrEqualPeriodId | null]`.
fn bounds_from_slots<'c>(chrono: &Chrono<'c>, lo: Option<i64>, hi: Option<i64>) -> (Option<&'c str>, Option<&'c str>) {
    (lo.and_then(|s| bound_period_for_slot(chrono, false, s)), hi.and_then(|s| bound_period_for_slot(chrono, true, s)))
}

pub fn bounds_from_slots_json(input: &str) -> Result<String, String> {
    let inp: ImplicitIn = serde_json::from_str(input).map_err(bad_input)?;
    let chrono = inp.c.view()?;
    to_json(&bounds_from_slots(&chrono, inp.lo, inp.hi))
}

/// `implicitGroupBounds`: der Bereich, der die Bereiche ALLER Mitglieder
/// umfasst; null = keine Schranken (keine Mitglieder / keine Slots).
pub fn implicit_group_bounds_json(input: &str) -> Result<String, String> {
    let inp: ImplicitIn = serde_json::from_str(input).map_err(bad_input)?;
    let chrono = inp.c.view()?;
    if inp.m.len() % 2 != 0 {
        return Err(bad_input("Mitglieder: ungerade Länge"));
    }
    if inp.m.is_empty() || chrono.slots.is_empty() {
        return Ok("null".to_string());
    }
    // Hat ein Mitglied auf einer Seite keine Schranke, bleibt die Seite offen.
    let mut lo: Option<i64> = Some(INF);
    let mut hi: Option<i64> = Some(i64::MIN);
    for b in inp.m.chunks_exact(2) {
        lo = match (lo, b[0]) {
            (Some(l), Some(y)) => Some(l.min(y)),
            _ => None,
        };
        hi = match (hi, b[1]) {
            (Some(h), Some(o)) => Some(h.max(o)),
            _ => None,
        };
    }
    to_json(&bounds_from_slots(&chrono, lo, hi))
}

/// `checkGroupBounds`.
pub fn check_group_bounds_json(input: &str) -> Result<String, String> {
    let inp: ImplicitIn = serde_json::from_str(input).map_err(bad_input)?;
    let chrono = inp.c.view()?;
    if inp.m.len() != inp.ids.len() * 2 {
        return Err(bad_input("Mitglieder: Längen passen nicht"));
    }
    let Some(bounds) = inp.b.as_ref() else { return valid() };
    if chrono.slots.is_empty() {
        return valid();
    }
    let (g_lo, g_hi) = bounds_interval(&chrono, Some(bounds));
    if g_lo > g_hi {
        return invalid("empty");
    }
    for (i, id) in inp.ids.iter().enumerate() {
        let lo = g_lo.max(inp.m[2 * i].unwrap_or(0));
        let hi = g_hi.min(inp.m[2 * i + 1].unwrap_or(chrono.slot_count() - 1));
        if lo > hi {
            return to_json(&Verdict { valid: false, reason: Some("member"), su_id: Some(id.0.as_ref()), ..Default::default() });
        }
    }
    valid()
}

// ─── findLinkEnclosedSus ────────────────────────────────────────────────────

#[derive(Deserialize)]
struct EnclosedIn<'a> {
    #[serde(borrow)]
    c: ChronoIn<'a>,
    /// Perioden in Listen-Reihenfolge: Id, Mitglieder.
    #[serde(borrow)]
    pk: Vec<Id<'a>>,
    #[serde(borrow)]
    pm: Vec<Vec<Id<'a>>>,
    /// Phasen der Verknüpfungs-Klasse.
    #[serde(borrow)]
    cls: Vec<Id<'a>>,
    #[serde(borrow)]
    e: Vec<Id<'a>>,
    /// Gleichsetzungs- und Zeitgleich-Paare flach.
    #[serde(borrow)]
    tp: Vec<Id<'a>>,
}

#[derive(Serialize)]
struct EnclosedOut<'a> {
    /// SU, bisherige Zuweisung (null = keine), vorgeschlagene Klassen-Phase.
    s: Vec<&'a str>,
    f: Vec<Option<&'a str>>,
    t: Vec<&'a str>,
}

/// Union-Find der Vorlage: `find` trägt den gefragten Knoten als Schlüssel ein
/// und verkürzt nur dessen eigenen Zeiger.
#[derive(Default)]
struct Classes {
    parent: OrdMap<u32>,
}

impl Classes {
    fn find(&mut self, x: u32) -> u32 {
        let mut r = x;
        while let Some(&p) = self.parent.get(r) {
            if p == r {
                break;
            }
            r = p;
        }
        self.parent.set(x, r);
        r
    }
}

const SUBTREE_LIMIT: usize = 1_000_000;

pub fn find_link_enclosed_json(input: &str) -> Result<String, String> {
    let inp: EnclosedIn = serde_json::from_str(input).map_err(bad_input)?;
    if inp.pm.len() != inp.pk.len() {
        return Err(bad_input("Perioden: Längen passen nicht"));
    }
    if inp.tp.len() % 2 != 0 {
        return Err(bad_input("Paare: ungerade Länge"));
    }
    let chrono = inp.c.view()?;
    let mut ids = Interner::with_capacity(inp.e.len() + inp.tp.len());

    // Zeit-Klassen zusammenfassen: Pfade laufen über die Klasse.
    let mut uf = Classes::default();
    for p in inp.tp.chunks_exact(2) {
        let pa = ids.id(p[0].0.as_ref());
        let pb = ids.id(p[1].0.as_ref());
        let a = uf.find(pa);
        let b = uf.find(pb);
        if a != b {
            uf.parent.set(b, a);
        }
    }
    let mut class_members: OrdMap<Vec<u32>> = OrdMap::default();
    for x in uf.parent.keys.clone() {
        let r = uf.find(x);
        match class_members.get_mut(r) {
            Some(list) => {
                if !list.contains(&x) {
                    list.push(x);
                }
            }
            None => class_members.set(r, vec![x]),
        }
    }

    // `byId` und `childIds`: je Id der LETZTE Eintrag.
    let mut by_id: IdMap<&str, usize> = IdMap::with_capacity_and_hasher(inp.pk.len(), Default::default());
    for (i, k) in inp.pk.iter().enumerate() {
        by_id.insert(k.0.as_ref(), i);
    }
    let mut child_ids: IdMap<&str, usize> = IdMap::with_capacity_and_hasher(chrono.flat.len(), Default::default());
    for (i, node) in chrono.flat.iter().enumerate() {
        child_ids.insert(node.id, i);
    }

    let link_class: Vec<&str> = inp.cls.iter().map(|c| c.0.as_ref()).collect();
    let mut in_class: IdSet<&str> = IdSet::default();
    let mut members_of: Vec<Vec<u32>> = Vec::with_capacity(link_class.len());
    for &pid in &link_class {
        // `subtree(pid)`: Phase samt Subphasen, Stapel-Reihenfolge.
        let mut tree: Vec<&str> = Vec::new();
        let mut stack: Vec<&str> = vec![pid];
        while let Some(cur) = stack.pop() {
            tree.push(cur);
            if tree.len() > SUBTREE_LIMIT {
                return Err(bad_input("Perioden-Baum mit Kreis"));
            }
            if let Some(&i) = child_ids.get(cur) {
                stack.extend(chrono.flat[i].children.iter().copied());
            }
        }
        let mut m: Vec<u32> = Vec::new();
        for id in tree {
            in_class.insert(id);
            if let Some(&i) = by_id.get(id) {
                for member in &inp.pm[i] {
                    let k = ids.id(member.0.as_ref());
                    m.push(uf.find(k));
                }
            }
        }
        members_of.push(m);
    }

    if inp.e.len() % 2 != 0 {
        return Err(bad_input("Kanten: ungerade Länge"));
    }
    let mut pairs: Vec<(u32, u32)> = Vec::with_capacity(inp.e.len() / 2);
    for p in inp.e.chunks_exact(2) {
        let pf = ids.id(p[0].0.as_ref());
        let pt = ids.id(p[1].0.as_ref());
        let f = uf.find(pf);
        let t = uf.find(pt);
        if f != t {
            pairs.push((f, t));
        }
    }
    let n = ids.len();
    let mut older: Vec<Vec<u32>> = vec![Vec::new(); n];
    let mut younger: Vec<Vec<u32>> = vec![Vec::new(); n];
    for &(f, t) in &pairs {
        older[f as usize].push(t);
        younger[t as usize].push(f);
    }
    let reach = |starts: &[u32], adj: &[Vec<u32>]| -> OrdSet {
        let mut seen = OrdSet::default();
        let mut stack: Vec<u32> = starts.to_vec();
        while let Some(cur) = stack.pop() {
            for &x in &adj[cur as usize] {
                if seen.add(x) {
                    stack.push(x);
                }
            }
        }
        seen
    };
    let below: Vec<OrdSet> = members_of.iter().map(|m| reach(m, &older)).collect(); // älter als ein Mitglied von Phase i
    let above: Vec<OrdSet> = members_of.iter().map(|m| reach(m, &younger)).collect(); // jünger als ein Mitglied von Phase j

    // `suToPeriodOf(periods)`: erste Zuweisung gewinnt.
    let mut su_to_period: IdMap<&str, &str> = IdMap::default();
    for (i, k) in inp.pk.iter().enumerate() {
        for m in &inp.pm[i] {
            su_to_period.entry(m.0.as_ref()).or_insert(k.0.as_ref());
        }
    }
    let ancestors_of = |id: &str| -> Vec<&str> {
        let mut out: Vec<&str> = Vec::new();
        let mut c = chrono.parent_of.get(id).copied();
        while let Some(x) = c {
            if out.contains(&x) {
                break;
            }
            out.push(x);
            c = chrono.parent_of.get(x).copied();
        }
        out
    };
    let class_anc: Vec<Vec<&str>> = link_class.iter().map(|id| ancestors_of(id)).collect();

    let mut out = EnclosedOut { s: Vec::new(), f: Vec::new(), t: Vec::new() };
    let mut seen = OrdSet::default();
    for i in 0..link_class.len() {
        for &r in &below[i].keys {
            if !above.iter().enumerate().any(|(j, set)| j != i && set.has(r)) {
                continue;
            }
            let single = [r];
            let expand: &[u32] = class_members.get(r).map(Vec::as_slice).unwrap_or(&single);
            for &s in expand {
                if !seen.add(s) {
                    continue;
                }
                let name = ids.name(s);
                match su_to_period.get(name).copied() {
                    None => {
                        out.s.push(name);
                        out.f.push(None);
                        out.t.push(link_class[0]);
                    }
                    Some(pid) => {
                        if in_class.contains(pid) || chrono.undated.contains(pid) {
                            continue; // schon drin bzw. nicht datierend: bleibt
                        }
                        // fremd zugewiesen (kein Vorfahr einer Klassen-Phase): meldet die Schranken-Prüfung
                        if let Some(k) = class_anc.iter().position(|a| a.contains(&pid)) {
                            out.s.push(name);
                            out.f.push(Some(pid));
                            out.t.push(link_class[k]);
                        }
                    }
                }
            }
        }
    }
    to_json(&out)
}

// ─── findRelationPeriodConflict ─────────────────────────────────────────────

#[derive(Deserialize)]
struct ConflictIn<'a> {
    #[serde(borrow)]
    c: ChronoIn<'a>,
    #[serde(borrow)]
    sus: SusIn<'a>,
    #[serde(borrow)]
    pk: Vec<Id<'a>>,
    #[serde(borrow)]
    pm: Vec<Vec<Id<'a>>>,
    /// Kollabierte Kanten OHNE die geplante.
    #[serde(borrow)]
    e: Vec<Id<'a>>,
    /// Gleichsetzungs-Vertreter flach `[su0, rep0, …]`.
    #[serde(borrow)]
    rep: Vec<Id<'a>>,
    #[serde(borrow)]
    from: Id<'a>,
    #[serde(borrow)]
    to: Id<'a>,
}

/// Datierungs-Intervall eines Vertreters; `lo` None = −∞, `hi` None = +∞.
#[derive(Clone, Copy)]
struct Witness<'a> {
    lo: Option<i64>,
    hi: Option<i64>,
    period: Option<&'a str>,
}

#[derive(Serialize, Default)]
struct WitnessList<'a> {
    /// Vertreter, Periode (null = nur Schranke), je zwei Werte lo/hi (null = offen).
    s: Vec<&'a str>,
    p: Vec<Option<&'a str>>,
    v: Vec<Option<i64>>,
}

impl<'a> WitnessList<'a> {
    fn push(&mut self, id: &'a str, w: &Witness<'a>) {
        self.s.push(id);
        self.p.push(w.period);
        self.v.push(w.lo);
        self.v.push(w.hi);
    }
}

#[derive(Serialize)]
struct ConflictOut<'a> {
    younger: WitnessList<'a>,
    older: WitnessList<'a>,
    a: &'a str,
    b: &'a str,
}

pub fn find_relation_period_conflict_json(input: &str) -> Result<String, String> {
    let inp: ConflictIn = serde_json::from_str(input).map_err(bad_input)?;
    inp.sus.check()?;
    if inp.pm.len() != inp.pk.len() {
        return Err(bad_input("Perioden: Längen passen nicht"));
    }
    if inp.rep.len() % 2 != 0 {
        return Err(bad_input("Vertreter: ungerade Länge"));
    }
    let none = || Ok("null".to_string());
    if inp.pk.is_empty() {
        return none();
    }
    let chrono = inp.c.view()?;
    let mut ids = Interner::with_capacity(inp.e.len() + inp.sus.s.len());
    let edges = intern_edges(&mut ids, &inp.e)?;
    let from = ids.id(inp.from.0.as_ref());
    let to = ids.id(inp.to.0.as_ref());

    // Intervall je Vertreter: Zuweisung ∩ Schranken, Klasse = Schnitt der Mitglieder.
    let mut rep: IdMap<&str, &str> = IdMap::with_capacity_and_hasher(inp.rep.len() / 2, Default::default());
    for p in inp.rep.chunks_exact(2) {
        rep.insert(p[0].0.as_ref(), p[1].0.as_ref());
    }
    let mut su_to_period: IdMap<&str, &str> = IdMap::default();
    for (i, k) in inp.pk.iter().enumerate() {
        for m in &inp.pm[i] {
            su_to_period.entry(m.0.as_ref()).or_insert(k.0.as_ref());
        }
    }
    let bounds = intrinsic_bounds(&mut ids, &chrono, &inp.sus);
    let mut iv: OrdMap<Witness> = OrdMap::default();
    for su in &inp.sus.s {
        let id = su.0.as_ref();
        let r = ids.id(rep.get(id).copied().unwrap_or(id));
        let pid = su_to_period.get(id).copied();
        if let Some(&(lo, hi)) = pid.and_then(|p| chrono.span.get(p)) {
            narrow(&mut iv, r, Some(lo), Some(hi), pid);
        }
        if let Some(&(min, max)) = ids.get(id).and_then(|k| bounds.get(k)) {
            narrow(&mut iv, r, min, max, None);
        }
    }
    if iv.keys.is_empty() {
        return none();
    }

    let n = ids.len();
    let mut fwd: Vec<Vec<u32>> = vec![Vec::new(); n];
    let mut back: Vec<Vec<u32>> = vec![Vec::new(); n];
    for &(a, b) in &edges {
        fwd[a as usize].push(b);
        back[b as usize].push(a);
    }
    // `reach`: Start inklusive, Tiefensuche über einen Stapel.
    let reach = |adj: &[Vec<u32>], start: u32| -> OrdSet {
        let mut seen = OrdSet::default();
        seen.add(start);
        let mut stack: Vec<u32> = vec![start];
        while let Some(cur) = stack.pop() {
            for &x in &adj[cur as usize] {
                if seen.add(x) {
                    stack.push(x);
                }
            }
        }
        seen
    };
    let upper: Vec<u32> = reach(&back, from).keys.into_iter().filter(|&k| iv.has(k)).collect();
    let lower: Vec<u32> = reach(&fwd, to).keys.into_iter().filter(|&k| iv.has(k)).collect();
    if upper.is_empty() || lower.is_empty() {
        return none();
    }
    let wit = |k: u32| *iv.get(k).expect("Vertreter mit Intervall");
    // min über hi (None = +∞) und max über lo (None = −∞); `maxLoUpper <= minHiLower` → kein Widerspruch.
    let min_hi_lower = lower.iter().map(|&k| wit(k).hi.unwrap_or(INF)).min().expect("nicht leer");
    let max_lo_upper = upper.iter().map(|&k| wit(k).lo.unwrap_or(i64::MIN)).max().expect("nicht leer");
    if max_lo_upper <= min_hi_lower {
        return none();
    }

    // Nur Paare, die erst durch die neue Relation verbunden werden.
    let mut reach_cache: OrdMap<OrdSet> = OrdMap::default();
    let mut younger = WitnessList::default();
    let mut older_keys = OrdSet::default();
    let mut pair: Option<(u32, u32)> = None;
    for &a in &upper {
        let a_lo = wit(a).lo.unwrap_or(i64::MIN);
        if a_lo <= min_hi_lower {
            continue;
        }
        let mut hit = false;
        for &b in &lower {
            if wit(b).hi.unwrap_or(INF) >= a_lo {
                continue;
            }
            if !reach_cache.has(a) {
                reach_cache.set(a, reach(&fwd, a));
            }
            if reach_cache.get(a).expect("gerade gesetzt").has(b) {
                continue;
            }
            hit = true;
            older_keys.add(b);
            if pair.is_none() {
                pair = Some((a, b));
            }
        }
        if hit {
            younger.push(ids.name(a), &wit(a));
        }
    }
    let Some((pa, pb)) = pair else { return none() };
    let mut older = WitnessList::default();
    for &b in &older_keys.keys {
        older.push(ids.name(b), &wit(b));
    }
    to_json(&ConflictOut { younger, older, a: ids.name(pa), b: ids.name(pb) })
}

/// `take` der Vorlage: Intervall des Vertreters enger ziehen.
fn narrow<'a>(iv: &mut OrdMap<Witness<'a>>, r: u32, lo: Option<i64>, hi: Option<i64>, period: Option<&'a str>) {
    if lo.is_none() && hi.is_none() {
        return;
    }
    let mut cur = iv.get(r).copied().unwrap_or(Witness { lo: None, hi: None, period: None });
    if let Some(l) = lo {
        if cur.lo.is_none_or(|c| l > c) {
            cur.lo = Some(l);
        }
    }
    if let Some(h) = hi {
        if cur.hi.is_none_or(|c| h < c) {
            cur.hi = Some(h);
        }
    }
    if period.is_some() && cur.period.is_none() {
        cur.period = period;
    }
    iv.set(r, cur);
}
