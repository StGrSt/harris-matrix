//! Ketten-Tausch (Option chainSwap, seit v4.16.0, ohne JS-Vorbild) — auf der fertigen Ordnung, vor dem letzten x-Lauf.
//!
//! Befund an einem Testfall: die Kanten 98→36 und 98→99 liefen vier Zeilen unmittelbar nebeneinander,
//! 98→36 links, und kreuzten sich über dem Ziel 36 (das rechts der Kette 98→99 steht). Beide kommen aus 98 — die
//! Kreuzung ist grundlos: steht 98→36 rechts, entfällt sie. Kein Löser davor findet das: die Zeilen-Löser der Ordnung
//! und die Ketten-Züge setzen je Zeile einen Dummy; jede einzelne Zeile kostet eine Kreuzung mit der Nachbarkette und
//! bringt erst in der letzten eine zurück (Gleichstand, der Dummy bleibt). Die Dummy-Neusetzung zählt Kanten derselben
//! Quelle als einen Lauf. Im Routing verließ 98→36 den gemeinsamen Stamm auf der eigenen Spalte links und kreuzte beim
//! Abbiegen nach rechts die Spalte von 98→99.
//!
//! Hier: zwei GESCHWISTER-Ketten — Dummy-Ketten derselben Quelle (bzw. desselben Ziels), die von dort an unmittelbar
//! nebeneinander im selben Container laufen — tauschen in ALLEN Zeilen des gemeinsamen Laufs die Plätze, wenn sie
//! sich am Ende des Laufs kreuzen und dort eine der beiden an ihrem Knoten ankommt. Zwischen den beiden steht nichts,
//! darum ändert sich nur ihr Verhältnis zueinander, und das nur an den beiden Enden des Laufs: die Kreuzung am einen
//! Ende entfällt, am gemeinsamen Knoten entsteht keine (Port-Ränge mitgezählt). Getauscht wird nur, wenn die
//! Kreuzungszahl (reine Kanten-Zählung mit Port-Rängen, wie refine/chainpass/dummyroute) sinkt; sie wird exakt aus den
//! beteiligten Segment-Paaren bestimmt. Die Ordnung aller anderen Elemente, Container und Wände bleiben unberührt.
//!
//! Stand und Grenzen:
//! · Der Schritt steht am Ende der Ordnungsstufen, nicht in der Montage-Schleife — dort verändert jeder zusätzliche
//!   Zug die Zugfolge der folgenden Runden (13 von 50 Läufen im Zeichnungsmaß schlechter, Ausreißer bis +181).
//! · Nur Geschwister: der Tausch beliebiger paralleler Paare verschlechterte mehr Läufe (19 von 50).
//! · Auch diese Fassung ist nicht in jedem Lauf besser: das Routing bündelt Geschwister meist ohnehin auf einen Stamm,
//!   der Tausch verschiebt dann nur Spalten. Im Mittel sinken Kreuzungspunkte und Maß, einzelne Läufe werden
//!   schlechter (so hingenommen).

#![allow(non_snake_case)]

use crate::types::*;

/// Tauscht benachbarte Geschwister-Ketten, die sich am Ende ihres gemeinsamen Laufs kreuzen. Rückgabe: Zahl der Tausche.
/// Ändert `fin.order/pos/cross/crossGap`.
pub fn chain_swap(Ent: &Ent, fin: &mut Fin) -> usize {
    let ents = &Ent.ents; let NE = Ent.NE; let segs = &Ent.segs; let chains = &Ent.chains;
    let mut pos = vec![0usize; NE];
    for row in &fin.order { for (i, &e) in row.iter().enumerate() { pos[e] = i; } }
    /* Kanten-Segment über (v == d) und unter (u == d) jedem Dummy */
    let mut seg_up: Vec<Option<usize>> = vec![None; NE]; let mut seg_dn: Vec<Option<usize>> = vec![None; NE];
    for (si, s) in segs.iter().enumerate() { if !s.edge { continue; }
        if ents[s.v].kind == "d" { seg_up[s.v] = Some(si); }
        if ents[s.u].kind == "d" { seg_dn[s.u] = Some(si); } }
    let PK: i64 = if Ent.portK != 0 { Ent.portK as i64 } else { 1 };
    let crosses = |pos: &[usize], a: usize, b: usize| -> i64 {
        let (sa, sb) = (&segs[a], &segs[b]);
        let ru = |t: &EntSeg| pos[t.u] as i64 * PK + match t.e { Some(e) => Ent.portU[e] as i64, None => 0 };
        let rv = |t: &EntSeg| pos[t.v] as i64 * PK + match t.e { Some(e) => Ent.portV[e] as i64, None => 0 };
        if (ru(sa) - ru(sb)) * (rv(sa) - rv(sb)) < 0 { 1 } else { 0 } };
    let mut n_swaps = 0usize;
    for _round in 0..4 {
        let mut any = false;
        for ei in 0..chains.len() {
            let ch_a = &chains[ei]; if ch_a.is_empty() { continue; }
            /* bottom: Kreuzung am unteren Ende der Kette (gemeinsame Quelle oben); sonst am oberen (gemeinsames Ziel unten) */
            'ends: for bottom in [true, false] {
                let d = if bottom { ch_a[ch_a.len() - 1] } else { ch_a[0] };
                let k = ents[d].lay;
                let a_end = match if bottom { seg_dn[d] } else { seg_up[d] } { Some(s) => s, None => continue };
                for right in [false, true] {
                    let row = &fin.order[k]; let p = pos[d];
                    if (right && p + 1 >= row.len()) || (!right && p == 0) { continue; }
                    let n = row[if right { p + 1 } else { p - 1 }];
                    if ents[n].kind != "d" || ents[n].owner != ents[d].owner { continue; }
                    let b_end = match if bottom { seg_dn[n] } else { seg_up[n] } { Some(s) => s, None => continue };
                    if segs[a_end].lay != segs[b_end].lay || segs[a_end].lay < 0 || crosses(&pos, a_end, b_end) == 0 { continue; }
                    /* am Kreuzungs-Ende kommt eine der beiden Ketten an ihrem Knoten an */
                    let arrives = if bottom { ents[segs[a_end].v].kind == "v" || ents[segs[b_end].v].kind == "v" }
                                  else { ents[segs[a_end].u].kind == "v" || ents[segs[b_end].u].kind == "v" };
                    if !arrives { continue; }
                    /* gemeinsamer Lauf vom Ende weg */
                    let en = match ents[n].e { Some(e) => e, None => continue };
                    let ch_b = &chains[en];
                    let mut ia = if bottom { ch_a.len() - 1 } else { 0 };
                    let mut ib = match ch_b.iter().position(|&x| x == n) { Some(i) => i, None => continue };
                    let mut run: Vec<(usize, usize)> = Vec::new();
                    loop {
                        let (x, y) = (ch_a[ia], ch_b[ib]);
                        if ents[x].lay != ents[y].lay || ents[x].owner != ents[y].owner { break; }
                        if if right { pos[y] != pos[x] + 1 } else { pos[x] != pos[y] + 1 } { break; }
                        run.push((x, y));
                        if bottom { if ia == 0 || ib == 0 { break; } ia -= 1; ib -= 1; }
                        else { if ia + 1 >= ch_a.len() || ib + 1 >= ch_b.len() { break; } ia += 1; ib += 1; }
                    }
                    if run.is_empty() { continue; }
                    let (fx, fy) = run[run.len() - 1];
                    let (a_far, b_far) = match if bottom { (seg_up[fx], seg_up[fy]) } else { (seg_dn[fx], seg_dn[fy]) } { (Some(a), Some(b)) => (a, b), _ => continue };
                    if segs[a_far].lay != segs[b_far].lay || segs[a_far].lay < 0 { continue; }
                    /* Geschwister: am fernen Ende des Laufs derselbe Knoten */
                    if if bottom { segs[a_far].u != segs[b_far].u } else { segs[a_far].v != segs[b_far].v } { continue; }
                    let before = (crosses(&pos, a_end, b_end), crosses(&pos, a_far, b_far));
                    for &(x, y) in &run { pos.swap(x, y); }
                    let after = (crosses(&pos, a_end, b_end), crosses(&pos, a_far, b_far));
                    if after.0 + after.1 >= before.0 + before.1 { for &(x, y) in &run { pos.swap(x, y); } continue; }
                    for &(x, y) in &run { let kk = ents[x].lay; fin.order[kk][pos[x]] = x; fin.order[kk][pos[y]] = y; }
                    let (g_end, g_far) = (segs[a_end].lay as usize, segs[a_far].lay as usize);
                    if g_end < fin.crossGap.len() { fin.crossGap[g_end] += after.0 - before.0; }
                    if g_far < fin.crossGap.len() { fin.crossGap[g_far] += after.1 - before.1; }
                    fin.cross += after.0 + after.1 - before.0 - before.1;
                    n_swaps += 1; any = true;
                    continue 'ends;
                }
            }
        }
        if !any { break; }
    }
    if n_swaps > 0 { for row in &fin.order { for (i, &e) in row.iter().enumerate() { fin.pos[e] = i as i32; } } }
    n_swaps
}
