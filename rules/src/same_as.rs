//! Gleichsetzungs-Klassen — Vorlage `web/src/state/utils/sameAs.ts`.

use serde::Deserialize;

use crate::intern::{as_strs, Id, IdMap, Interner};
use crate::{bad_input, to_json};

#[derive(Deserialize)]
struct RepIn<'a> {
    /// Paare flach: `[a0, b0, a1, b1, …]`.
    #[serde(borrow)]
    p: Vec<Id<'a>>,
    /// `suOrder` der Vorlage; fehlt/null = nicht übergeben.
    #[serde(borrow, default)]
    order: Option<Vec<Id<'a>>>,
}

/// Ergebnis flach `[su0, rep0, su1, rep1, …]` in der Einfüge-Reihenfolge der
/// Ergebnis-Map der Vorlage.
pub fn build_same_as_rep_json(input: &str) -> Result<String, String> {
    let inp: RepIn = serde_json::from_str(input).map_err(bad_input)?;
    if inp.p.len() % 2 != 0 {
        return Err(bad_input("Paar-Liste mit ungerader Länge"));
    }
    let pairs = as_strs(&inp.p);
    let order: Option<Vec<&str>> = inp.order.as_deref().map(as_strs);
    let flat = build_same_as_rep(&pairs, order.as_deref());
    to_json(&flat)
}

/// `buildSameAsRep(pairs, suOrder?)`: suId → Repräsentant, nur Klassen ≥ 2.
/// Rückgabe: (su, rep) flach, in der Reihenfolge, in der die Vorlage die
/// Ergebnis-Map füllt.
pub fn build_same_as_rep<'a>(pairs_flat: &[&'a str], su_order: Option<&[&'a str]>) -> Vec<&'a str> {
    if pairs_flat.is_empty() {
        return Vec::new();
    }
    // Union-Find. Vorlage: `parent.set(rb, ra)` — die Wurzel von a bleibt.
    // Pfadverkürzung ändert die Wurzeln nicht, also auch nicht das Ergebnis.
    let mut ids = Interner::with_capacity(pairs_flat.len());
    let nums: Vec<u32> = pairs_flat.iter().map(|s| ids.id(s)).collect();
    let n = ids.len();
    let mut parent: Vec<u32> = (0..n as u32).collect();
    fn find(parent: &mut [u32], x: u32) -> u32 {
        let mut root = x;
        while parent[root as usize] != root {
            root = parent[root as usize];
        }
        let mut cur = x;
        while cur != root {
            let next = parent[cur as usize];
            parent[cur as usize] = root;
            cur = next;
        }
        root
    }
    for pair in nums.chunks_exact(2) {
        let ra = find(&mut parent, pair[0]);
        let rb = find(&mut parent, pair[1]);
        if ra != rb {
            parent[rb as usize] = ra;
        }
    }

    // Klassen einsammeln: je Wurzel die Mitglieder in der Reihenfolge des
    // ersten Auftretens; die Klassen selbst in der Reihenfolge, in der ihre
    // Wurzel zum ersten Mal gefunden wird (Map `members` der Vorlage).
    const NO_SLOT: u32 = u32::MAX;
    let mut slot_of_root: Vec<u32> = vec![NO_SLOT; n];
    let mut members: Vec<Vec<u32>> = Vec::new();
    let mut seen = vec![false; n];
    for &su in &nums {
        if seen[su as usize] {
            continue;
        }
        seen[su as usize] = true;
        let root = find(&mut parent, su) as usize;
        if slot_of_root[root] == NO_SLOT {
            slot_of_root[root] = members.len() as u32;
            members.push(vec![su]);
        } else {
            members[slot_of_root[root] as usize].push(su);
        }
    }

    // `suOrder?.forEach((id, i) => orderIdx.set(id, i))` — bei doppelten
    // Einträgen gilt die LETZTE Stelle.
    let order_idx: Option<IdMap<&str, usize>> = su_order.map(|o| {
        let mut m = IdMap::with_capacity_and_hasher(o.len(), Default::default());
        for (i, id) in o.iter().enumerate() {
            m.insert(*id, i);
        }
        m
    });

    let mut out: Vec<&'a str> = Vec::new();
    for list in &members {
        if list.len() < 2 {
            continue;
        }
        let mut rep = list[0];
        if let Some(idx) = &order_idx {
            // `(orderIdx.get(id) ?? Infinity) < (orderIdx.get(repId) ?? Infinity)`
            let pos = |su: u32| idx.get(ids.name(su)).copied();
            for &su in list {
                let better = match (pos(su), pos(rep)) {
                    (Some(a), Some(b)) => a < b,
                    (Some(_), None) => true,
                    (None, _) => false,
                };
                if better {
                    rep = su;
                }
            }
        }
        for &su in list {
            out.push(ids.name(su));
            out.push(ids.name(rep));
        }
    }
    out
}
