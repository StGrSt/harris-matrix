//! Räumliche Indizes für Kandidaten-Suchen (seit v3.5.1). Sie liefern stets eine OBERMENGE der Treffer
//! (Ränder großzügig, Toleranzen addiert); die exakten Bedingungen prüft der unveränderte Aufrufer-Code.
//! Damit Ergebnisse bitidentisch bleiben, sortieren die Aufrufer die gelieferten Ids (Positionen in der
//! Original-Reihenfolge) und arbeiten sie in dieser Reihenfolge ab.

use std::collections::HashMap;

/// Intervalle (key, lo, hi) in Eimern nach `floor(key)` (Breite 1); je Eimer nach lo sortiert, mit
/// laufendem Maximum von hi — Abfrage aller Intervalle nahe einem key, die einen Bereich [qlo, qhi] berühren.
pub struct IvIndex { b: HashMap<i64, (Vec<(f64, f64, f64, usize)>, Vec<f64>)> }

impl IvIndex {
    pub fn new(items: impl Iterator<Item = (f64, f64, f64, usize)>) -> IvIndex {
        let mut b: HashMap<i64, (Vec<(f64, f64, f64, usize)>, Vec<f64>)> = HashMap::new();
        for (key, lo, hi, id) in items {
            let (lo, hi) = if lo <= hi { (lo, hi) } else { (hi, lo) };
            b.entry(key.floor() as i64).or_insert_with(|| (Vec::new(), Vec::new())).0.push((lo, hi, key, id));
        }
        for (v, mx) in b.values_mut() {
            v.sort_by(|p, q| p.0.partial_cmp(&q.0).unwrap_or(std::cmp::Ordering::Equal));
            let mut m = f64::NEG_INFINITY;
            for e in v.iter() { if e.1 > m { m = e.1; } mx.push(m); }
        }
        IvIndex { b }
    }
    /// Ids aller Einträge mit |key − k| ≤ kpad, deren [lo−pad, hi+pad] den Bereich [qlo, qhi] schneidet
    pub fn query(&self, k: f64, kpad: f64, qlo: f64, qhi: f64, pad: f64, out: &mut Vec<usize>) {
        let (k0, k1) = ((k - kpad).floor() as i64, (k + kpad).floor() as i64);
        for kk in k0..=k1 {
            let (v, mx) = match self.b.get(&kk) { Some(x) => x, None => continue };
            let mut i = v.partition_point(|e| e.0 - pad <= qhi);
            while i > 0 {
                i -= 1;
                if mx[i] + pad < qlo { break; }
                let e = &v[i];
                if e.1 + pad >= qlo && (e.2 - k).abs() <= kpad { out.push(e.3); }
            }
        }
    }
}

/// Einträge (a, b_lo, b_hi) in Zellen der Breite w über ihren b-Bereich (± pad); je Zelle nach a sortiert —
/// Abfrage aller Einträge, deren b-Bereich einen Punkt b enthält und deren a in [alo, ahi] liegt.
pub struct CellIndex { w: f64, c: HashMap<i64, Vec<(f64, usize)>> }

impl CellIndex {
    pub fn new(w: f64, pad: f64, items: impl Iterator<Item = (f64, f64, f64, usize)>) -> CellIndex {
        let mut c: HashMap<i64, Vec<(f64, usize)>> = HashMap::new();
        for (a, b0, b1, id) in items {
            let (b0, b1) = if b0 <= b1 { (b0, b1) } else { (b1, b0) };
            let (c0, c1) = (((b0 - pad) / w).floor() as i64, ((b1 + pad) / w).floor() as i64);
            for cc in c0..=c1 { c.entry(cc).or_insert_with(Vec::new).push((a, id)); }
        }
        for v in c.values_mut() { v.sort_by(|p, q| p.0.partial_cmp(&q.0).unwrap_or(std::cmp::Ordering::Equal)); }
        CellIndex { w, c }
    }
    /// Ids der Einträge in allen Zellen von [b0, b1] mit a ∈ [alo, ahi] — kann Ids mehrfach liefern
    pub fn query_range(&self, b0: f64, b1: f64, alo: f64, ahi: f64, out: &mut Vec<usize>) {
        let (b0, b1) = if b0 <= b1 { (b0, b1) } else { (b1, b0) };
        for cc in ((b0 / self.w).floor() as i64)..=((b1 / self.w).floor() as i64) {
            if let Some(v) = self.c.get(&cc) {
                let mut i = v.partition_point(|e| e.0 < alo);
                while i < v.len() && v[i].0 <= ahi { out.push(v[i].1); i += 1; }
            }
        }
    }
    /// Ids der Einträge in der Zelle von b mit a ∈ [alo, ahi] (Obermenge: Zellen-Zugehörigkeit mit pad)
    pub fn query(&self, b: f64, alo: f64, ahi: f64, out: &mut Vec<usize>) {
        if let Some(v) = self.c.get(&((b / self.w).floor() as i64)) {
            let mut i = v.partition_point(|e| e.0 < alo);
            while i < v.len() && v[i].0 <= ahi { out.push(v[i].1); i += 1; }
        }
    }
}
