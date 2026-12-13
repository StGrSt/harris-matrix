//! Port von src/layering.js (v3.1.1) — Layerungs-Verfahren (Stufe-2-Optionen der layering-Demo,
//! auf dem kontrahierten Klassen-Graphen; die Bandschnitte folgen unabhängig).
//!
//! Signaturen = JS-Argumentlisten: `C` ist die Graph-Sicht (`Ctr`: V, vE, topo, verts), `IN`/`OUTv`
//! die Adjazenzlisten (raster.js:97-98). Ränge sind ganzzahlig (`i64`, PORTING §2.2); die
//! Vorgabe-Layerung `layGiven` ohne Reparatur kann Kanten aufwärts führen (negative Differenzen),
//! darum überall `i64`. Zahlen-Parameter (`W`, `H`, `cap`, `K`) bleiben `f64` wie im JS.

#![allow(non_snake_case)]

use crate::jscoll::JsSet;
use crate::jsmath::{js_min_arr, parse_leading_digits};
use crate::types::{Ctr, Model};

/// Rückgabe von `layILP` / `layGiven`: `{rank, msg}` (msg null bei layGiven ohne Verstöße).
#[derive(Clone, Debug)]
pub struct LayResult {
    pub rank: Vec<i64>,
    pub msg: Option<String>,
}

/// `n.toLocaleString('de')` für Ganzzahlen (Node/ICU de-DE: Tausender-Punkt, Minus als '-').
/// Geprüft gegen Node 22: 0→"0", 999→"999", 1000→"1.000", 1234567→"1.234.567", -5→"-5".
/// PORT-RISK: nur Ganzzahlen; Node formatiert Brüche mit maximal 3 Nachkommastellen (hier nie:
/// `seen` ist ein Zähler).
pub fn to_locale_string_de(n: i64) -> String {
    let neg = n < 0;
    let digits = n.unsigned_abs().to_string();
    let mut out = String::new();
    let len = digits.len();
    for (i, ch) in digits.chars().enumerate() {
        if i > 0 && (len - i) % 3 == 0 { out.push('.'); }
        out.push(ch);
    }
    if neg { format!("-{out}") } else { out }
}

/// layering.js:3-7
pub fn lay_longest_path(c: &Ctr, IN: &[Vec<usize>]) -> Vec<i64> {
    let mut r = vec![0i64; c.V];
    for &v in &c.topo { for &u in &IN[v] { r[v] = r[v].max(r[u] + 1); } }
    r
}

/// layering.js:8-13
pub fn lay_to_sink(c: &Ctr, OUTv: &[Vec<usize>]) -> Vec<i64> {
    let mut d = vec![0i64; c.V];
    for i in (0..c.topo.len()).rev() { let v = c.topo[i];
        for &w in &OUTv[v] { d[v] = d[v].max(d[w] + 1); } }
    d
}

/// layering.js:14-40 — Coffman–Graham mit Breite W.
pub fn lay_coffman_graham(c: &Ctr, IN: &[Vec<usize>], W: f64) -> Vec<i64> {
    let N = c.V;
    let mut lab = vec![-1i64; N];
    // key(v): Labels der Vorgänger absteigend sortiert (`(x,y)=>y-x`; Labels eindeutig, kein NaN)
    let key = |v: usize, lab: &Vec<i64>| -> Vec<i64> {
        let mut k: Vec<i64> = IN[v].iter().map(|&u| lab[u]).collect();
        k.sort_by(|x, y| y.cmp(x));
        k
    };
    let lex = |a: &Vec<i64>, b: &Vec<i64>| -> i64 { let n = a.len().min(b.len());
        for i in 0..n { if a[i] != b[i] { return a[i] - b[i]; } }
        a.len() as i64 - b.len() as i64 };
    for step in 0..N {
        let mut pick: i64 = -1; let mut pk: Vec<i64> = Vec::new();
        for v in 0..N {
            if lab[v] >= 0 || IN[v].iter().any(|&u| lab[u] < 0) { continue; }
            let k = key(v, &lab);
            if pick < 0 || lex(&k, &pk) < 0 { pick = v as i64; pk = k; }
        }
        if pick < 0 { break; }
        lab[pick as usize] = step as i64;
    }
    // `[...Array(N).keys()].sort((a,b)=>lab[a]-lab[b])` — stabil, Labels eindeutig (−1 nur bei Abbruch)
    let mut order: Vec<usize> = (0..N).collect();
    order.sort_by(|&a, &b| lab[a].cmp(&lab[b]));
    let mut r = vec![0i64; N];
    let mut cnt: Vec<i64> = Vec::new();            // `cnt[k]||0` — dünn besetztes Array
    let at = |cnt: &Vec<i64>, k: i64| -> i64 { cnt.get(k as usize).copied().unwrap_or(0) };
    for &v in &order {
        let mut k: i64 = 0;
        for &u in &IN[v] { k = k.max(r[u] + 1); }
        while (at(&cnt, k) as f64) >= W { k += 1; }
        r[v] = k;
        let ku = k as usize;
        if cnt.len() <= ku { cnt.resize(ku + 1, 0); }
        cnt[ku] = at(&cnt, k) + 1;
    }
    r
}

/// `E.reduce((s,[a,b])=>s+(r[b]-r[a]),0)` — ganzzahlig, reihenfolgefrei exakt.
fn cost(E: &[[usize; 2]], r: &[i64]) -> i64 {
    let mut s = 0i64;
    for e in E { s += r[e[1]] - r[e[0]]; }
    s
}

/// `Math.min(...arr)` / `Math.max(...arr)` auf Ganzzahlen (Arrays hier nie leer, V ≥ 1).
fn min_i64(v: &[i64]) -> i64 { v.iter().copied().fold(i64::MAX, i64::min) }
fn max_i64(v: &[i64]) -> i64 { v.iter().copied().fold(i64::MIN, i64::max) }

/// layering.js:41-103 — Network Simplex (vereinfacht: Baum aus straffen Kanten, Pivot auf
/// negativem Schnitt, maximal 500 Iterationen).
pub fn lay_network_simplex(c: &Ctr, IN: &[Vec<usize>], OUTv: &[Vec<usize>]) -> Vec<i64> {
    let _ = OUTv;                                  // OUTv wird im JS nicht benutzt (Signatur beibehalten)
    let N = c.V; let E = &c.vE; let M = E.len();
    if N == 0 { return Vec::new(); }               // JS: `inT[0]=true` auf leerem Array ist harmlos, Ergebnis `[]`
    let mut r: Vec<i64> = lay_longest_path(c, IN);
    let slack = |i: usize, rr: &[i64]| -> i64 { rr[E[i][1]] - rr[E[i][0]] - 1 };
    // PORT-RISK: `tree` ist ein Set mit delete/add — Iterationsfolge (:82 erste Blattkante mit
    // cut<0 gewinnt; :65/:72 Adjazenz-Reihenfolge) = Einfügefolge nach delete/add; JsSet
    // (shift_remove) bildet das nach.
    let mut tree: JsSet<usize> = JsSet::new();
    let mut inT = vec![false; N];
    // maximaler Baum aus straffen Kanten
    let grow = |tree: &mut JsSet<usize>, inT: &mut Vec<bool>, r: &Vec<i64>| -> usize {
        tree.clear(); inT.iter_mut().for_each(|x| *x = false); inT[0] = true;
        let mut again = true;
        while again { again = false;
            for i in 0..M { let [a, b] = E[i];
                if tree.has(&i) || inT[a] == inT[b] { continue; }
                if slack(i, r) == 0 { tree.add(i); inT[a] = true; inT[b] = true; again = true; } } }
        inT.iter().filter(|&&x| x).count()
    };
    // straffziehen, bis der Baum spannt — `for(let g=0; grow()<N && g<4*N; g++)`
    let mut g = 0usize;
    while grow(&mut tree, &mut inT, &r) < N && g < 4 * N {
        let mut best: i64 = -1; let mut bs: i64 = i64::MAX;   // Infinity-Sentinel (nur Vergleich `s<bs`)
        for i in 0..M { let [a, b] = E[i];
            if inT[a] != inT[b] { let s = slack(i, &r); if s < bs { bs = s; best = i as i64; } } }
        if best < 0 {
            match inT.iter().position(|&x| !x) { None => break, Some(v) => { inT[v] = true; g += 1; continue; } }
        }
        let d = if inT[E[best as usize][0]] { bs } else { -bs };
        for v in 0..N { if inT[v] { r[v] += d; } }
        g += 1;
    }
    // 1 = Komponente des Kanten-Anfangs
    let side = |tree: &JsSet<usize>, ex: usize| -> Vec<u8> {
        let mut adj: Vec<Vec<usize>> = (0..N).map(|_| Vec::new()).collect();
        for &i in tree.iter() { if i == ex { continue; } let [a, b] = E[i]; adj[a].push(b); adj[b].push(a); }
        let mut s = vec![0u8; N]; let mut st = vec![E[ex][0]]; s[E[ex][0]] = 1;
        while let Some(v) = st.pop() { for &w in &adj[v] { if s[w] == 0 { s[w] = 1; st.push(w); } } }
        s
    };
    // Baumkanten sind straff ⇒ Rang = Weglänge
    let ranks_from_tree = |tree: &JsSet<usize>| -> Vec<i64> {
        let mut adj: Vec<Vec<(usize, i64)>> = (0..N).map(|_| Vec::new()).collect();
        for &i in tree.iter() { let [a, b] = E[i]; adj[a].push((b, 1)); adj[b].push((a, -1)); }
        let mut rr: Vec<Option<i64>> = vec![None; N];
        for s in 0..N { if rr[s].is_some() { continue; } rr[s] = Some(0); let mut st = vec![s];
            while let Some(v) = st.pop() {
                let rv = rr[v].unwrap();           // v wurde beim Push gesetzt
                for &(w, d) in &adj[v] { if rr[w].is_none() { rr[w] = Some(rv + d); st.push(w); } } } }
        let rr: Vec<i64> = rr.into_iter().map(|x| x.unwrap()).collect();   // jeder Knoten wird als Start s erreicht
        let mn = min_i64(&rr); rr.iter().map(|x| x - mn).collect()
    };
    let mut bestR = r.clone(); let mut bestC = cost(E, &r);
    for _it in 0..500 {
        let mut leave: i64 = -1; let mut ls: Vec<u8> = Vec::new();
        for &i in tree.iter() {
            let s = side(&tree, i);
            let mut cut: i64 = 0;
            for j in 0..M { let [a, b] = E[j];
                if s[a] == 1 && s[b] == 0 { cut += 1; } else if s[a] == 0 && s[b] == 1 { cut -= 1; } }
            if cut < 0 { leave = i as i64; ls = s; break; }
        }
        if leave < 0 { break; }
        let leave = leave as usize;
        let mut enter: i64 = -1; let mut bs: i64 = i64::MAX;
        for j in 0..M { if j == leave { continue; } let [a, b] = E[j];
            if ls[a] == 0 && ls[b] == 1 { let s = slack(j, &r); if s < bs { bs = s; enter = j as i64; } } }
        if enter < 0 { break; }
        let enter = enter as usize;
        tree.delete(&leave); tree.add(enter);
        let nr = ranks_from_tree(&tree);
        if (0..M).any(|i| slack(i, &nr) < 0) { tree.delete(&enter); tree.add(leave); break; }
        r = nr;
        let cc = cost(E, &r);
        if cc < bestC { bestC = cc; bestR = r.clone(); }
    }
    let mn = min_i64(&bestR);
    bestR.iter().map(|x| x - mn).collect()
}

/// Zustand der rekursiven Suche `dfs(p)` (layering.js:128-142).
struct IlpDfs<'a> {
    E: &'a [[usize; 2]], IN: &'a [Vec<usize>], topo: &'a [usize], lo: &'a [i64], hi: &'a [f64],
    W: f64, cap: f64, N: usize,
    r: Vec<i64>, cnt: Vec<i64>, best: Option<Vec<i64>>, bestC: i64, seen: i64, capped: bool, LB: i64,
}
impl<'a> IlpDfs<'a> {
    fn bound(&self) -> i64 {
        let mut s = 0i64;
        for &[a, b] in self.E {
            if self.r[a] >= 0 && self.r[b] >= 0 { s += self.r[b] - self.r[a]; }
            else if self.r[a] >= 0 { s += (self.lo[b] - self.r[a]).max(1); }
            else { s += 1; }
        }
        s
    }
    fn dfs(&mut self, p: usize) {
        if self.capped || self.bestC <= self.LB { return; }
        self.seen += 1; if (self.seen as f64) > self.cap { self.capped = true; return; }
        if p == self.N { let c = cost(self.E, &self.r); if c < self.bestC { self.bestC = c; self.best = Some(self.r.clone()); } return; }
        let v = self.topo[p];
        let mut mn = self.lo[v];
        for &u in &self.IN[v] { mn = mn.max(self.r[u] + 1); }
        // `for(let k=mn; k<=hi[v]; k++)` — hi ist f64
        let mut k = mn;
        while (k as f64) <= self.hi[v] {
            if (self.cnt[k as usize] as f64) >= self.W { k += 1; continue; }
            self.r[v] = k; self.cnt[k as usize] += 1;
            if self.bound() < self.bestC { self.dfs(p + 1); }
            self.cnt[k as usize] -= 1; self.r[v] = -1;
            if self.capped { return; }
            k += 1;
        }
    }
}

/// layering.js:104-148 — Branch & Bound mit Breite W, Höhe H, Knotenlimit cap.
pub fn lay_ilp(c: &Ctr, IN: &[Vec<usize>], OUTv: &[Vec<usize>], W: f64, H: f64, cap: f64) -> LayResult {
    let N = c.V; let E = &c.vE;
    let height = |r: &[i64]| -> i64 { max_i64(r) + 1 };
    let widths = |r: &[i64]| -> Vec<i64> { let mut w = vec![0i64; height(r) as usize]; for &k in r { w[k as usize] += 1; } w };
    let lo = lay_longest_path(c, IN); let ts = lay_to_sink(c, OUTv);
    // `H-1-ts[v]` — H ist eine JS-Zahl (f64); Ränge ganzzahlig → Vergleich in f64
    let hi: Vec<f64> = (0..N).map(|v| H - 1.0 - ts[v] as f64).collect();
    if (0..N).any(|v| (lo[v] as f64) > hi[v]) { return LayResult { rank: lo, msg: Some("ILP unzulässig: Höhe zu klein — Longest-Path verwendet".into()) }; }
    if (N as f64) > W * H { return LayResult { rank: lo, msg: Some("ILP unzulässig: W·H < Klassenzahl — Longest-Path verwendet".into()) }; }
    // PORT-RISK: `new Array(H)` wirft im JS bei nicht-ganzzahligem/negativem H (RangeError) — hier Panik.
    if H.fract() != 0.0 || H < 0.0 { panic!("layILP: Invalid array length (H={H})"); }
    let r = vec![-1i64; N]; let cnt = vec![0i64; H as usize];
    let mut best: Option<Vec<i64>> = None; let mut bestC: i64 = i64::MAX;   // Infinity-Sentinel
    let cg = lay_coffman_graham(c, IN, W);
    if (height(&cg) as f64) <= H { bestC = cost(E, &cg); best = Some(cg.clone()); }
    let ns = lay_network_simplex(c, IN, OUTv); let LB = cost(E, &ns);   // untere Schranke
    if (height(&ns) as f64) <= H && (max_i64(&widths(&ns)) as f64) <= W && LB < bestC { best = Some(ns.clone()); bestC = LB; }
    let mut d = IlpDfs { E, IN, topo: &c.topo, lo: &lo, hi: &hi, W, cap, N, r, cnt, best, bestC, seen: 0, capped: false, LB };
    d.dfs(0);
    let IlpDfs { best, bestC, seen, capped, .. } = d;
    let Some(best) = best else { return LayResult { rank: lo, msg: Some("ILP: keine zulässige Lösung — Longest-Path verwendet".into()) }; };
    let proven = !capped || bestC <= LB;
    LayResult { rank: best, msg: Some(if proven {
        format!("ILP: Optimalität bewiesen ({} Suchknoten, Schranke {})", to_locale_string_de(seen), LB)
    } else {
        format!("ILP: Knotenlimit erreicht ({}) — beste Lösung Σ={}, Schranke {}, Lücke {}", to_locale_string_de(seen), bestC, LB, bestC - LB)
    }) }
}

/// layering.js:149-165 — Vorgegebene Layer aus den SU-Nummern (K je Ebene), optional repariert.
pub fn lay_given(m: &Model, c: &Ctr, IN: &[Vec<usize>], K: f64, repair: bool) -> LayResult {
    let N = c.V;
    // `Math.min(...mem.map(n => +match(/\d+/)[0] || 0))` — kleinste Nummer der Klasse (f64 wie `+x[0]`)
    let num: Vec<f64> = c.verts.iter().map(|mem| {
        let xs: Vec<f64> = mem.iter().map(|&n| parse_leading_digits(&m.nodes[n].name)).collect();
        js_min_arr(&xs)
    }).collect();
    // PORT-RISK: Komparator `num[a]-num[b] || a-b` — bei num = ±Infinity (leere Klasse, kommt nicht
    // vor) wäre die Differenz NaN (falsy → a-b); hier: Differenz ≠ 0 und nicht NaN → Vorzeichen, sonst Index.
    let mut seq: Vec<usize> = (0..N).collect();
    seq.sort_by(|&a, &b| { let d = num[a] - num[b];
        if d != 0.0 && !d.is_nan() { d.partial_cmp(&0.0).unwrap() } else { a.cmp(&b) } });
    let mut r0 = vec![0i64; N];
    for (i, &v) in seq.iter().enumerate() { r0[v] = ((i as f64) / K).floor() as i64; }   // PORT-RISK: K=0 → Infinity im JS
    let mut r = r0.clone();
    if repair {                                    // Vorgabe als Untergrenze
        for &v in &c.topo { for &u in &IN[v] { r[v] = r[v].max(r[u] + 1); } }
        let mn = min_i64(&r); r = r.iter().map(|x| x - mn).collect();
    }
    let bad = c.vE.iter().filter(|&&[a, b]| r[b] <= r[a]).count();
    LayResult { rank: r, msg: if bad > 0 {
        Some(format!("Vorgegebene Layer: {} Kanten laufen nicht abwärts{}", bad,
            if repair { " (trotz Reparatur)" } else { " — „Verstöße reparieren\" aktivieren" }))
    } else { None } }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn locale_de() {
        assert_eq!(to_locale_string_de(0), "0");
        assert_eq!(to_locale_string_de(999), "999");
        assert_eq!(to_locale_string_de(1000), "1.000");
        assert_eq!(to_locale_string_de(12345), "12.345");
        assert_eq!(to_locale_string_de(300000), "300.000");
        assert_eq!(to_locale_string_de(1234567), "1.234.567");
        assert_eq!(to_locale_string_de(-5), "-5");
    }
    fn ctr(V: usize, vE: Vec<[usize; 2]>) -> Ctr {
        // Kahn FIFO wie validate.js
        let mut indeg = vec![0usize; V]; let mut adj: Vec<Vec<usize>> = vec![vec![]; V];
        for &[a, b] in &vE { adj[a].push(b); indeg[b] += 1; }
        let mut q: Vec<usize> = (0..V).filter(|&v| indeg[v] == 0).collect(); let mut i = 0;
        while i < q.len() { let v = q[i]; i += 1; for &w in &adj[v] { indeg[w] -= 1; if indeg[w] == 0 { q.push(w); } } }
        Ctr { verts: (0..V).map(|v| vec![v]).collect(), vOf: (0..V).collect(), V, vE, topo: q.clone(), acyclic: q.len() == V }
    }
    fn adj(c: &Ctr) -> (Vec<Vec<usize>>, Vec<Vec<usize>>) {
        let mut IN: Vec<Vec<usize>> = vec![vec![]; c.V]; let mut OUT: Vec<Vec<usize>> = vec![vec![]; c.V];
        for &[a, b] in &c.vE { OUT[a].push(b); IN[b].push(a); }
        (IN, OUT)
    }
    #[test]
    fn longest_path_and_sink() {
        let c = ctr(4, vec![[0, 1], [1, 2], [0, 3]]);
        let (IN, OUT) = adj(&c);
        assert_eq!(lay_longest_path(&c, &IN), vec![0, 1, 2, 1]);
        assert_eq!(lay_to_sink(&c, &OUT), vec![2, 1, 0, 0]);
    }
    #[test]
    fn ns_is_valid_layering() {
        let c = ctr(5, vec![[0, 1], [1, 2], [0, 3], [3, 4], [2, 4]]);
        let (IN, OUT) = adj(&c);
        let r = lay_network_simplex(&c, &IN, &OUT);
        for &[a, b] in &c.vE { assert!(r[b] > r[a]); }
        assert_eq!(r.iter().min(), Some(&0));
    }
}
