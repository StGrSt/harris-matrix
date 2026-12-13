//! JS/V8-exakte Zahlenhelfer für den bitidentischen Port.
//!
//! Jede Funktion hier ersetzt eine JS-Operation, deren Rust-Gegenstück **nicht** bitgleich ist
//! oder gar nicht existiert. Die Referenz ist Node 22 (V8 12.4).
//!
//! Direkt verwendbar (IEEE-exakt in beiden Welten): `f64::floor/ceil/trunc/abs/sqrt`, `+ - * /`,
//! Vergleiche. Nicht direkt verwendbar: `f64::round` (rundet weg von 0), `format!("{:.n}")`
//! (half-even), `f64::hypot` (libm, plattformabhängig), `f64::exp` (libm), `format!("{}")`
//! (anderes Format als `String(x)`), `as i32` (sättigt statt modulo 2^32), `f64::min/max`
//! (ignorieren NaN).

/* ───────────────────────────── 1. Math.round ───────────────────────────── */

/// `Math.round(x)`. JS rundet .5 nach +∞ (`Math.round(-2.5) = -2`, `Math.round(2.5) = 3`),
/// Rust `f64::round` rundet .5 weg von 0 (`(-2.5f64).round() = -3`) — falsch.
/// Die naive Form `floor(x + 0.5)` ist ebenfalls falsch: `0.49999999999999994 + 0.5` rundet
/// in f64 auf `1.0`, JS liefert aber 0. V8 (`CodeStubAssembler::Float64Round`) rechnet
/// `c = ceil(x); if (c - 0.5 <= x) c else c - 1` — exakt so hier. NaN/±Inf/±0 bleiben, ganze
/// Zahlen (auch > 2^53) bleiben, `Math.round(-0.3) = -0`.
pub fn js_round(x: f64) -> f64 {
    let c = x.ceil();
    if c - 0.5 <= x {
        c
    } else {
        c - 1.0
    }
}

/* ───────────────────────────── 2. Number.prototype.toFixed ───────────────────────────── */

/// Minimale vorzeichenlose Big-Integer-Arithmetik (little-endian u32-Glieder) für `to_fixed`:
/// nur Multiplikation mit kleiner Zahl, Schieben, Bit-Test, +1 und Dezimal-Ausgabe.
struct Big(Vec<u32>);

impl Big {
    fn from_u64(v: u64) -> Big {
        let mut b = Big(vec![v as u32, (v >> 32) as u32]);
        b.trim();
        b
    }
    fn trim(&mut self) {
        while self.0.last() == Some(&0) {
            self.0.pop();
        }
    }
    fn is_zero(&self) -> bool {
        self.0.is_empty()
    }
    fn mul_small(&mut self, m: u32) {
        let mut carry: u64 = 0;
        for d in self.0.iter_mut() {
            let v = (*d as u64) * (m as u64) + carry;
            *d = v as u32;
            carry = v >> 32;
        }
        if carry != 0 {
            self.0.push(carry as u32);
        }
    }
    fn add_one(&mut self) {
        for d in self.0.iter_mut() {
            let (v, of) = d.overflowing_add(1);
            *d = v;
            if !of {
                return;
            }
        }
        self.0.push(1);
    }
    fn bit(&self, i: usize) -> bool {
        let w = i / 32;
        w < self.0.len() && (self.0[w] >> (i % 32)) & 1 == 1
    }
    fn shl(&mut self, n: usize) {
        if self.is_zero() {
            return;
        }
        let words = n / 32;
        let bits = n % 32;
        if bits != 0 {
            let mut carry: u32 = 0;
            for d in self.0.iter_mut() {
                let v = ((*d as u64) << bits) | carry as u64;
                *d = v as u32;
                carry = (v >> 32) as u32;
            }
            if carry != 0 {
                self.0.push(carry);
            }
        }
        if words != 0 {
            let mut v = vec![0u32; words];
            v.extend_from_slice(&self.0);
            self.0 = v;
        }
    }
    fn shr(&mut self, n: usize) {
        let words = n / 32;
        let bits = n % 32;
        if words >= self.0.len() {
            self.0.clear();
            return;
        }
        self.0.drain(..words);
        if bits != 0 {
            let len = self.0.len();
            for i in 0..len {
                let lo = self.0[i] >> bits;
                let hi = if i + 1 < len { self.0[i + 1] << (32 - bits) } else { 0 };
                self.0[i] = lo | hi;
            }
        }
        self.trim();
    }
    /// Dezimaldarstellung (ohne führende Nullen; "0" für null).
    fn to_decimal(&self) -> String {
        if self.is_zero() {
            return "0".to_string();
        }
        let mut v = self.0.clone();
        let mut chunks: Vec<u32> = Vec::new(); // Basis 10^9, little-endian
        while !v.is_empty() {
            let mut rem: u64 = 0;
            for d in v.iter_mut().rev() {
                let cur = (rem << 32) | *d as u64;
                *d = (cur / 1_000_000_000) as u32;
                rem = cur % 1_000_000_000;
            }
            chunks.push(rem as u32);
            while v.last() == Some(&0) {
                v.pop();
            }
        }
        let mut s = String::new();
        for (i, c) in chunks.iter().rev().enumerate() {
            if i == 0 {
                s.push_str(&c.to_string());
            } else {
                s.push_str(&format!("{:09}", c));
            }
        }
        s
    }
}

/// `x.toFixed(digits)` nach ECMA-262 (Number.prototype.toFixed), `digits` ∈ 0..=100.
///
/// Rust `format!("{:.1}", x)` rundet bei exaktem Gleichstand half-even (`0.25 → "0.2"`,
/// `10.75 → "10.8"`, `0.125 → "0.12"`), JS wählt bei Gleichstand das **größere** n
/// (`"0.3"`, `"10.8"`, `"0.13"`). Außerdem ist die Spec über die *exakte* reelle Zahl des
/// Doubles definiert — `x * 10^f` in f64 würde selbst runden und Gleichstände verfälschen.
/// Deshalb: exakte Zerlegung `x = m · 2^e`, dann `n = round_half_up(m · 10^f · 2^e)` in
/// Ganzzahl-Arithmetik. Spec-Details: `x < 0 → "-" + toFixed(-x)` (also `-0 → "0.00"`),
/// `|x| ≥ 1e21 → String(x)` (auch `Infinity`), `NaN → "NaN"`.
pub fn to_fixed(x: f64, digits: usize) -> String {
    assert!(digits <= 100, "toFixed: digits > 100 (JS: RangeError)");
    if x.is_nan() {
        return "NaN".to_string();
    }
    let (sign, x) = if x < 0.0 { ("-", -x) } else { ("", x) };
    if x >= 1e21 {
        return format!("{}{}", sign, js_number_to_string(x));
    }
    // exakte Zerlegung x = m · 2^e
    let bits = x.to_bits();
    let frac = bits & ((1u64 << 52) - 1);
    let expf = ((bits >> 52) & 0x7FF) as i64;
    let (m, e) = if expf == 0 { (frac, -1074i64) } else { (frac | (1u64 << 52), expf - 1075) };
    let mut n = Big::from_u64(m);
    for _ in 0..digits {
        n.mul_small(10);
    }
    if e >= 0 {
        n.shl(e as usize);
    } else {
        let s = (-e) as usize;
        // n = floor(num / 2^s); Rest ≥ 2^(s-1) ⟺ Bit (s-1) gesetzt → aufrunden (Gleichstand: größeres n)
        let up = n.bit(s - 1);
        n.shr(s);
        if up {
            n.add_one();
        }
    }
    let mut m = n.to_decimal();
    if digits != 0 {
        if m.len() <= digits {
            m = format!("{}{}", "0".repeat(digits + 1 - m.len()), m);
        }
        let k = m.len();
        m = format!("{}.{}", &m[..k - digits], &m[k - digits..]);
    }
    format!("{}{}", sign, m)
}

/* ───────────────────────────── 3. Math.hypot ───────────────────────────── */

/// `Math.hypot(a, b)` wie V8 (`src/builtins/math.tq`, `MathHypot`). Rust `f64::hypot` ruft
/// die C-libm (plattformabhängig, meist korrekt gerundet) — V8 rechnet **nicht** korrekt
/// gerundet, sondern: `max = max(|a|,|b|)`; `max == ∞ → ∞` (vor dem NaN-Test!);
/// ein NaN → NaN; `max == 0 → +0`; sonst Kahan-Summe über `(|x|/max)²` und `sqrt(sum)·max`.
/// Reihenfolge der Kahan-Schritte exakt wie V8:
/// `summand = n*n - compensation; preliminary = sum + summand;
///  compensation = (preliminary - sum) - summand; sum = preliminary`.
pub fn hypot(a: f64, b: f64) -> f64 {
    let mut one_arg_is_nan = false;
    let mut max = 0.0f64;
    let mut abs_values = [0.0f64; 2]; // V8: AllocateZeroedFixedDoubleArray — NaN-Plätze bleiben 0
    for (i, &v) in [a, b].iter().enumerate() {
        if v.is_nan() {
            one_arg_is_nan = true;
        } else {
            let av = v.abs();
            abs_values[i] = av;
            if av > max {
                max = av;
            }
        }
    }
    if max == f64::INFINITY {
        return f64::INFINITY;
    } else if one_arg_is_nan {
        return f64::NAN;
    } else if max == 0.0 {
        return 0.0;
    }
    let mut sum = 0.0f64;
    let mut compensation = 0.0f64;
    for &av in abs_values.iter() {
        let n = av / max;
        let summand = n * n - compensation;
        let preliminary = sum + summand;
        compensation = (preliminary - sum) - summand;
        sum = preliminary;
    }
    sum.sqrt() * max
}

/* ───────────────────────────── 4. Math.exp ───────────────────────────── */

/// `Math.exp(x)` wie V8: `base::ieee754::exp` (src/base/ieee754.cc), ein Port von fdlibm
/// `__ieee754_exp` (FreeBSD msun e_exp.c) mit V8-Sonderfall `exp(1) = 2.718281828459045`.
/// Rust `f64::exp` ruft die System-libm (glibc/MSVCRT/…), deren Ergebnisse sich im letzten
/// Bit unterscheiden — und `runSA` vergleicht `rand() < Math.exp(-d/T)`, jedes Bit zählt.
///
/// Algorithmus (wörtlich): Argumentreduktion `x = k·ln2 + r`, |r| ≤ 0.5·ln2, mit ln2 in zwei
/// Teilen (ln2HI exakt multiplizierbar, ln2LO Rest); dann `exp(r) = 1 + 2r/(R(r)−r)` mit
/// Polynom `R(r) = r − r²·(P1 + r²·(P2 + … P5))`; Skalierung mit `2^k` über direktes Setzen
/// des Exponentfelds (`twopk`), für k < −1021 in zwei Schritten (`· 2^-1000`).
/// Hinweis: C-Compiler dürfen `x - t*(…)` ohne FMA-Hardware nicht kontrahieren; Node auf
/// x86-64 ist ohne FMA-Baseline gebaut — Rust kontrahiert nie. Bitgleich geprüft (Test).
pub fn exp(x: f64) -> f64 {
    const ONE: f64 = 1.0;
    const HALF: [f64; 2] = [0.5, -0.5];
    const O_THRESHOLD: f64 = 7.09782712893383973096e+02; /* 0x40862E42, 0xFEFA39EF */
    const U_THRESHOLD: f64 = -7.45133219101941108420e+02; /* 0xc0874910, 0xD52D3051 */
    const LN2HI: [f64; 2] = [6.93147180369123816490e-01, -6.93147180369123816490e-01];
    const LN2LO: [f64; 2] = [1.90821492927058770002e-10, -1.90821492927058770002e-10];
    const INVLN2: f64 = 1.44269504088896338700e+00; /* 0x3ff71547, 0x652b82fe */
    const P1: f64 = 1.66666666666666019037e-01; /* 0x3FC55555, 0x5555553E */
    const P2: f64 = -2.77777777770155933842e-03; /* 0xBF66C16C, 0x16BEBD93 */
    const P3: f64 = 6.61375632143793436117e-05; /* 0x3F11566A, 0xAF25DE2C */
    const P4: f64 = -1.65339022054652515390e-06; /* 0xBEBBBD41, 0xC5D26BF1 */
    const P5: f64 = 4.13813679705723846039e-08; /* 0x3E663769, 0x72BEA4D0 */
    const E: f64 = 2.718281828459045; /* 0x4005bf0a, 0x8b145769 */
    const HUGE: f64 = 1.0e+300;
    const TWOM1000: f64 = 9.33263618503218878990e-302; /* 2**-1000 = 0x01700000,0 */
    const TWO1023: f64 = 8.988465674311579539e307; /* 0x1p1023 */

    let mut x = x;
    let (mut hi, mut lo) = (0.0f64, 0.0f64);
    let mut k: i32 = 0;
    let bits = x.to_bits();
    let mut hx = (bits >> 32) as u32; // GET_HIGH_WORD
    let xsb = ((hx >> 31) & 1) as usize; // Vorzeichenbit
    hx &= 0x7FFF_FFFF; // High-Word von |x|

    /* nicht-endliche Argumente und Über-/Unterlauf */
    if hx >= 0x4086_2E42 {
        /* |x| >= 709.78… */
        if hx >= 0x7FF0_0000 {
            let lx = bits as u32; // GET_LOW_WORD
            if ((hx & 0xF_FFFF) | lx) != 0 {
                return x + x; /* NaN */
            } else {
                return if xsb == 0 { x } else { 0.0 }; /* exp(±inf) = {inf, 0} */
            }
        }
        if x > O_THRESHOLD {
            return HUGE * HUGE; /* Überlauf */
        }
        if x < U_THRESHOLD {
            return TWOM1000 * TWOM1000; /* Unterlauf */
        }
    }

    /* V8: exp(1.0) liefert sonst 2.7182818284590455; 2.718281828459045 ist näher. */
    if x == 1.0 {
        return E;
    }

    /* Argumentreduktion */
    if hx > 0x3FD6_2E42 {
        /* |x| > 0.5 ln2 */
        if hx < 0x3FF0_A2B2 {
            /* und |x| < 1.5 ln2 */
            hi = x - LN2HI[xsb];
            lo = LN2LO[xsb];
            k = 1 - xsb as i32 - xsb as i32;
        } else {
            k = (INVLN2 * x + HALF[xsb]) as i32; // static_cast<int>: Abschneiden Richtung 0
            let t = k as f64;
            hi = x - t * LN2HI[0]; /* t*ln2HI ist hier exakt */
            lo = t * LN2LO[0];
        }
        x = hi - lo;
    } else if hx < 0x3E30_0000 {
        /* |x| < 2**-28 */
        if HUGE + x > ONE {
            return ONE + x; /* inexact auslösen */
        }
    } else {
        k = 0;
    }

    /* x liegt jetzt im Primärbereich */
    let t = x * x;
    let twopk = if k >= -1021 {
        f64::from_bits(((0x3FF0_0000i32 + (k << 20)) as u32 as u64) << 32) // INSERT_WORDS(twopk, …, 0)
    } else {
        f64::from_bits(((0x3FF0_0000i32 + ((k + 1000) << 20)) as u32 as u64) << 32)
    };
    let c = x - t * (P1 + t * (P2 + t * (P3 + t * (P4 + t * P5))));
    let y;
    if k == 0 {
        return ONE - ((x * c) / (c - 2.0) - x);
    } else {
        y = ONE - ((lo - (x * c) / (2.0 - c)) - hi);
    }
    if k >= -1021 {
        if k == 1024 {
            return y * 2.0 * TWO1023;
        }
        y * twopk
    } else {
        y * twopk * TWOM1000
    }
}

/* ───────────────────────────── 5. String(x) ───────────────────────────── */

/// `String(x)` / `` `${x}` `` (ECMA-262 Number::toString, Basis 10). Rust `format!("{}", x)`
/// liefert zwar dieselben kürzesten Round-Trip-Ziffern (Grisu/Dragon, nächstgelegen —
/// wie V8), aber ein anderes Format: `1e21` → `"1000000000000000000000"` statt `"1e+21"`,
/// `1e-7` → `"0.0000001"` statt `"1e-7"`, `1.0` → `"1"` (zufällig gleich), `NaN`/`inf`
/// statt `"NaN"`/`"Infinity"`, `-0` → `"-0"` statt `"0"`.
/// Zweiter Unterschied: Gibt es zwei kürzeste Ziffernfolgen in gleichem Abstand zum exakten
/// Wert (z. B. 816885571494926.25 → "…926.2" oder "…926.3"), wählt die Spec die **gerade**
/// (V8: "…926.2"), Rusts Dragon/Grisu die obere ("…926.3"). Deshalb wird nach dem Rust-Ergebnis
/// über die exakte Dezimalentwicklung des Doubles (`m·5^s/10^s`) geprüft, ob ein solcher
/// Gleichstand vorliegt; dann wird der gerade Kandidat genommen, sofern er noch zu `x`
/// zurückparst (bei Zweierpotenzen ist das Rundungsintervall unten halb so breit).
/// Hier: Ziffern + Exponent aus Rust `{:e}` (kürzeste Darstellung), dann die Spec-Fallunterscheidung:
/// k Ziffern s, Exponent n (Wert = s·10^(n−k)):
/// `k ≤ n ≤ 21` → Ziffern + (n−k) Nullen; `0 < n ≤ 21` → Dezimalpunkt nach n Ziffern;
/// `−6 < n ≤ 0` → "0." + (−n) Nullen + Ziffern; sonst Exponentform `d[.ddd]e±(n−1)`.
pub fn js_number_to_string(x: f64) -> String {
    if x.is_nan() {
        return "NaN".to_string();
    }
    if x == f64::INFINITY {
        return "Infinity".to_string();
    }
    if x == f64::NEG_INFINITY {
        return "-Infinity".to_string();
    }
    if x == 0.0 {
        return "0".to_string(); // auch -0
    }
    let (sign, ax) = if x < 0.0 { ("-", -x) } else { ("", x) };
    let e = format!("{:e}", ax); // z. B. "1.2345e-7", "1e21", "5e-324"
    let (mant, ex) = e.split_once('e').expect("LowerExp hat immer 'e'");
    let mut n: i64 = ex.parse::<i64>().expect("Exponent ganzzahlig") + 1;
    let mut digits: String = mant.chars().filter(|c| *c != '.').collect();
    if let Some((d2, n2)) = shortest_tie_even(ax, &digits, n) {
        digits = d2;
        n = n2;
    }
    let k = digits.len() as i64;
    let body = if k <= n && n <= 21 {
        format!("{}{}", digits, "0".repeat((n - k) as usize))
    } else if 0 < n && n <= 21 {
        format!("{}.{}", &digits[..n as usize], &digits[n as usize..])
    } else if -6 < n && n <= 0 {
        format!("0.{}{}", "0".repeat((-n) as usize), digits)
    } else {
        let es = if n - 1 >= 0 { format!("e+{}", n - 1) } else { format!("e-{}", -(n - 1)) };
        if k == 1 {
            format!("{}{}", digits, es)
        } else {
            format!("{}.{}{}", &digits[..1], &digits[1..], es)
        }
    };
    format!("{}{}", sign, body)
}

/// Gleichstands-Korrektur für `js_number_to_string`: `digits`/`n` sind Rusts kürzeste Darstellung
/// von `x > 0` (Wert = digits·10^(n−k)). Liegt der exakte Wert von `x` genau in der Mitte des
/// Rasters 10^(n−k), sind beide Nachbarn gleich nah; die Spec wählt den mit gerader letzter
/// Ziffer. Gibt `Some((digits, n))` zurück, wenn der gerade Kandidat ein anderer ist und zu `x`
/// zurückparst (Round-Trip), sonst `None`.
fn shortest_tie_even(x: f64, digits: &str, n: i64) -> Option<(String, i64)> {
    let k = digits.len() as i64;
    let g = n - k; // Raster-Exponent
    // exakte Dezimalentwicklung: x = m·2^e = (m·5^s)·10^(−s) für e = −s < 0, sonst (m·2^e)·10^0
    let bits = x.to_bits();
    let frac = bits & ((1u64 << 52) - 1);
    let expf = ((bits >> 52) & 0x7FF) as i64;
    let (m, e) = if expf == 0 { (frac, -1074i64) } else { (frac | (1u64 << 52), expf - 1075) };
    let mut big = Big::from_u64(m);
    let s: i64;
    if e >= 0 {
        big.shl(e as usize);
        s = 0;
    } else {
        s = -e;
        for _ in 0..s {
            big.mul_small(5);
        }
    }
    let dig = big.to_decimal(); // x = dig · 10^(−s)
    let p = s + g; // x / 10^g = dig · 10^(−p)
    if p <= 0 {
        return None; // auf dem Raster ganzzahlig: kein Gleichstand
    }
    let p = p as usize;
    let dig = if dig.len() < p { format!("{}{}", "0".repeat(p - dig.len()), dig) } else { dig };
    let (q, rest) = dig.split_at(dig.len() - p);
    let tie = rest.as_bytes()[0] == b'5' && rest.bytes().skip(1).all(|c| c == b'0');
    if !tie {
        return None;
    }
    // Kandidaten q und q+1; der gerade ist gesucht
    let q = if q.is_empty() { "0".to_string() } else { q.to_string() };
    let q_even = if (q.as_bytes()[q.len() - 1] - b'0') % 2 == 0 { q.clone() } else { decimal_inc(&q) };
    // Round-Trip prüfen
    let back: f64 = format!("{}e{}", q_even, g).parse().ok()?;
    if back.to_bits() != x.to_bits() {
        return None;
    }
    // Ziffern ohne führende/abschließende Nullen, Exponent anpassen
    let trimmed = q_even.trim_start_matches('0');
    if trimmed.is_empty() {
        return None;
    }
    let tz = trimmed.len() - trimmed.trim_end_matches('0').len();
    let d2 = trimmed[..trimmed.len() - tz].to_string();
    let n2 = g + tz as i64 + d2.len() as i64;
    if d2 == digits && n2 == n {
        None
    } else {
        Some((d2, n2))
    }
}

/// Dezimalstring + 1 (nur ASCII-Ziffern).
fn decimal_inc(q: &str) -> String {
    let mut b: Vec<u8> = q.as_bytes().to_vec();
    let mut i = b.len();
    loop {
        if i == 0 {
            b.insert(0, b'1');
            break;
        }
        i -= 1;
        if b[i] == b'9' {
            b[i] = b'0';
        } else {
            b[i] += 1;
            break;
        }
    }
    String::from_utf8(b).expect("ascii")
}

/* ───────────────────────────── 6. ToInt32 / ToUint32 / Bit-Operatoren ───────────────────────────── */

/// `ToUint32(x)` (`x >>> 0`): NaN/±Inf → 0, sonst `trunc(x) mod 2^32`. Rust `x as u32`
/// **sättigt** (−1 → 0, 2^32 → u32::MAX) statt modulo zu rechnen — falsch.
/// `fmod` (`%` auf f64) ist exakt, daher ist `trunc(x) % 2^32` ohne Rundungsfehler.
pub fn to_uint32(x: f64) -> u32 {
    if !x.is_finite() {
        return 0;
    }
    let mut i = x.trunc() % 4294967296.0;
    if i < 0.0 {
        i += 4294967296.0;
    }
    i as u32 // jetzt in [0, 2^32)
}

/// `ToInt32(x)` (`x | 0`): wie `to_uint32`, als vorzeichenbehaftete 32-Bit-Zahl interpretiert.
pub fn to_int32(x: f64) -> i32 {
    to_uint32(x) as i32
}

/// `a >> b`: arithmetisches Schieben von `ToInt32(a)` um `ToUint32(b) & 31`.
pub fn js_shr(a: f64, b: f64) -> i32 {
    to_int32(a) >> (to_uint32(b) & 31)
}

/// `a >>> b`: logisches Schieben von `ToUint32(a)` um `ToUint32(b) & 31`; Ergebnis als JS-Zahl
/// ist vorzeichenlos (bis 2^32−1).
pub fn js_ushr(a: f64, b: f64) -> u32 {
    to_uint32(a) >> (to_uint32(b) & 31)
}

/// `a << b`: `ToInt32(a)` um `ToUint32(b) & 31` nach links (Überlauf verworfen, Ergebnis Int32).
pub fn js_shl(a: f64, b: f64) -> i32 {
    to_int32(a).wrapping_shl(to_uint32(b) & 31)
}

/// `a & b` auf ToInt32-Operanden.
pub fn js_and(a: f64, b: f64) -> i32 {
    to_int32(a) & to_int32(b)
}

/// `a | b` auf ToInt32-Operanden.
pub fn js_or(a: f64, b: f64) -> i32 {
    to_int32(a) | to_int32(b)
}

/// `a ^ b` auf ToInt32-Operanden.
pub fn js_xor(a: f64, b: f64) -> i32 {
    to_int32(a) ^ to_int32(b)
}

/// `Math.imul(a, b)`: 32-Bit-Multiplikation modulo 2^32 der ToInt32-Operanden.
pub fn js_imul(a: f64, b: f64) -> i32 {
    to_int32(a).wrapping_mul(to_int32(b))
}

/* ───────────────────────────── 7. Math.min / Math.max ───────────────────────────── */

/// `Math.min(a, b)`: NaN gewinnt (Rust `f64::min` ignoriert NaN), `Math.min(0, -0) = -0`
/// (Rust unspezifiziert). Bei Gleichheit entscheidet das Vorzeichenbit (−0 < +0).
pub fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a < b {
        a
    } else if b < a {
        b
    } else if a.is_sign_negative() {
        a
    } else {
        b
    }
}

/// `Math.max(a, b)`: NaN gewinnt, `Math.max(-0, 0) = 0`.
pub fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a > b {
        a
    } else if b > a {
        b
    } else if a.is_sign_positive() {
        a
    } else {
        b
    }
}

/// `Math.min(...arr)`: `Infinity` bei leerem Array, sonst Faltung mit `js_min`.
pub fn js_min_arr(v: &[f64]) -> f64 {
    v.iter().fold(f64::INFINITY, |acc, &x| js_min(acc, x))
}

/// `Math.max(...arr)`: `-Infinity` bei leerem Array, sonst Faltung mit `js_max`.
pub fn js_max_arr(v: &[f64]) -> f64 {
    v.iter().fold(f64::NEG_INFINITY, |acc, &x| js_max(acc, x))
}

/* ───────────────────────────── 8. JS % ───────────────────────────── */

/// `a % b` in JS = IEEE-`fmod` (Vorzeichen des Dividenden, exakt, `x % 0 = NaN`,
/// `x % ±Inf = x`). Rust `%` auf f64 ist ebenfalls `fmod` — reiner Doku-Wrapper, damit die
/// Stelle im Port als geprüft markiert ist.
pub fn js_mod(a: f64, b: f64) -> f64 {
    a % b
}

/* ───────────────────────────── 9. /\d+/ ───────────────────────────── */

/// `String(name).match(/\d+/) ? +x[0] : 0` (layering.js:152, ordering.js:256): die erste
/// Ziffernfolge im String als Zahl, sonst 0. JS `\d` ohne `u`-Flag matcht **nur ASCII 0–9**
/// — Rust `char::is_numeric`/`is_ascii_digit` müssen deshalb auf ASCII beschränkt sein
/// (arabisch-indische oder vollbreite Ziffern zählen nicht). `+"000123"` = 123; sehr lange
/// Ziffernfolgen werden wie `ToNumber` korrekt gerundet (Rust `str::parse::<f64>` ebenso,
/// Überlauf → `Infinity` in beiden).
pub fn parse_leading_digits(s: &str) -> f64 {
    let b = s.as_bytes();
    let start = match b.iter().position(|c| c.is_ascii_digit()) {
        Some(i) => i,
        None => return 0.0,
    };
    let end = b[start..].iter().position(|c| !c.is_ascii_digit()).map_or(b.len(), |n| start + n);
    s[start..end].parse::<f64>().unwrap_or(0.0) // reine ASCII-Ziffernfolge: parse schlägt nie fehl
}
