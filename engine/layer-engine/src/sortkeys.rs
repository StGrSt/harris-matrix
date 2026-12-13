//! Port von src/sortkeys.js — Sortierschlüssel (aus der layering-Demo, ohne ω-Gewichte).

/// `baryKey(ps)`: Mittelwert der Positionen, −1 bei leerer Liste.
/// `ps.reduce((a,b)=>a+b,0)/ps.length` — Summation in Listenfolge ab 0.
pub fn bary_key(ps: &[f64]) -> f64 {
    if !ps.is_empty() {
        let mut a = 0.0;
        for &b in ps { a = a + b; }
        a / (ps.len() as f64)
    } else {
        -1.0
    }
}

/// `medianKey(ps)`: gewichteter Median (Gansner et al.), −1 bei leerer Liste.
pub fn median_key(ps: &[f64]) -> f64 {
    let d = ps.len();
    if d == 0 { return -1.0; }
    let mut m: Vec<f64> = ps.to_vec();
    // PORT-RISK: Komparator `x-y` — bei NaN in ps inkonsistent (in src/ kommen nur endliche Positionen vor)
    m.sort_by(|x, y| x.partial_cmp(y).unwrap_or(std::cmp::Ordering::Equal));
    let h = d >> 1;
    if d & 1 == 1 { return m[h]; }
    if d == 2 { return (m[0] + m[1]) / 2.0; }
    let l_s = m[h - 1] - m[0];
    let r_s = m[d - 1] - m[h];
    // `(lS+rS) ? … : …` — JS-Wahrheitswert einer Zahl: 0 und NaN sind falsch
    let s = l_s + r_s;
    if s != 0.0 && !s.is_nan() { (m[h - 1] * r_s + m[h] * l_s) / (l_s + r_s) } else { (m[h - 1] + m[h]) / 2.0 }
}
