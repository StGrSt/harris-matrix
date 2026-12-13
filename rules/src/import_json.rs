//! Bausteine der Import-Validierung (Stufe 4, 2026-12-10): ein eigener,
//! GEORDNETER JSON-Leser und die Zeichenketten-Regeln von JavaScript.
//!
//! Warum kein `serde_json::Value`: die Vorlage läuft mit `Object.entries` über
//! Objekte — die Reihenfolge der Schlüssel ist Teil des Ergebnisses. Ein Objekt
//! ist hier darum die Liste seiner Einträge in der Reihenfolge des Textes.
//! Zahlen werden nur auf gültige Schreibweise geprüft: die Regeln, die hier
//! rechnen, lesen keine Zahl aus dem rohen Datensatz.
//!
//! Zeichenketten: JavaScript zählt und schneidet in UTF-16-Einheiten. Würde
//! ein Schnitt ein Surrogat-Paar teilen, entstünde dort eine einzelne
//! Surrogat-Hälfte, die Rust nicht tragen kann — dann lehnt das Modul die
//! Eingabe ab und TypeScript rechnet.

use std::borrow::Cow;
use std::cmp::Ordering;

use crate::bad_input;

/// Tiefer verschachtelte Eingaben lehnt das Modul ab (der Leser steigt rekursiv ab).
const MAX_DEPTH: usize = 128;

pub(crate) enum J {
    Null,
    Bool(bool),
    Num,
    Str(String),
    Arr(Vec<J>),
    /// Einträge in der Reihenfolge des Textes, doppelte Schlüssel bleiben stehen.
    Obj(Vec<(String, J)>),
}

/// `obj[key]`: bei doppeltem Schlüssel gilt wie in `JSON.parse` der letzte Wert.
pub(crate) fn get<'j>(obj: &'j [(String, J)], key: &str) -> Option<&'j J> {
    obj.iter().rev().find(|e| e.0 == key).map(|e| &e.1)
}

/// `Object.entries(obj)` in der Reihenfolge von JavaScript: zuerst die
/// Schlüssel, die ein Array-Index sind, aufsteigend, dann die übrigen in der
/// Reihenfolge des ersten Auftretens; je Schlüssel der letzte Wert.
pub(crate) fn js_entries(obj: &[(String, J)]) -> Vec<(&str, &J)> {
    let mut out: Vec<(&str, &J)> = Vec::with_capacity(obj.len());
    for (k, v) in obj {
        match out.iter_mut().find(|e| e.0 == k.as_str()) {
            Some(e) => e.1 = v,
            None => out.push((k.as_str(), v)),
        }
    }
    if out.iter().any(|e| array_index(e.0).is_some()) {
        let mut indexed: Vec<(u32, (&str, &J))> = Vec::new();
        let mut rest: Vec<(&str, &J)> = Vec::new();
        for e in out {
            match array_index(e.0) {
                Some(i) => indexed.push((i, e)),
                None => rest.push(e),
            }
        }
        indexed.sort_by_key(|e| e.0);
        out = indexed.into_iter().map(|e| e.1).collect();
        out.extend(rest);
    }
    out
}

/// Kanonischer Array-Index: „0" oder Ziffern ohne führende Null, höchstens 2³² − 2.
fn array_index(key: &str) -> Option<u32> {
    let b = key.as_bytes();
    if b.is_empty() || b.len() > 10 || !b.iter().all(u8::is_ascii_digit) || (b.len() > 1 && b[0] == b'0') {
        return None;
    }
    let n: u64 = key.parse().ok()?;
    if n <= 4_294_967_294 {
        Some(n as u32)
    } else {
        None
    }
}

// ─── Leser ──────────────────────────────────────────────────────────────────

pub(crate) fn parse(input: &str) -> Result<J, String> {
    let mut p = Parser { b: input.as_bytes(), s: input, i: 0 };
    p.ws();
    let v = p.value(0)?;
    p.ws();
    if p.i != p.b.len() {
        return Err(bad_input("JSON: Text nach dem Wert"));
    }
    Ok(v)
}

struct Parser<'a> {
    b: &'a [u8],
    s: &'a str,
    i: usize,
}

impl Parser<'_> {
    fn ws(&mut self) {
        while self.i < self.b.len() && matches!(self.b[self.i], b' ' | b'\t' | b'\n' | b'\r') {
            self.i += 1;
        }
    }

    fn err<T>(&self, what: &str) -> Result<T, String> {
        Err(bad_input(format!("JSON: {what} an Stelle {}", self.i)))
    }

    fn lit(&mut self, word: &str, v: J) -> Result<J, String> {
        if self.b[self.i..].starts_with(word.as_bytes()) {
            self.i += word.len();
            Ok(v)
        } else {
            self.err("unbekanntes Wort")
        }
    }

    fn value(&mut self, depth: usize) -> Result<J, String> {
        let Some(&c) = self.b.get(self.i) else { return self.err("Wert fehlt") };
        match c {
            b'{' => {
                if depth >= MAX_DEPTH {
                    return self.err("zu tief verschachtelt");
                }
                self.i += 1;
                let mut entries: Vec<(String, J)> = Vec::new();
                self.ws();
                if self.b.get(self.i) == Some(&b'}') {
                    self.i += 1;
                    return Ok(J::Obj(entries));
                }
                loop {
                    self.ws();
                    if self.b.get(self.i) != Some(&b'"') {
                        return self.err("Schlüssel erwartet");
                    }
                    let key = self.string()?;
                    self.ws();
                    if self.b.get(self.i) != Some(&b':') {
                        return self.err("Doppelpunkt erwartet");
                    }
                    self.i += 1;
                    self.ws();
                    let v = self.value(depth + 1)?;
                    entries.push((key, v));
                    self.ws();
                    match self.b.get(self.i) {
                        Some(b',') => self.i += 1,
                        Some(b'}') => {
                            self.i += 1;
                            return Ok(J::Obj(entries));
                        }
                        _ => return self.err("Komma oder } erwartet"),
                    }
                }
            }
            b'[' => {
                if depth >= MAX_DEPTH {
                    return self.err("zu tief verschachtelt");
                }
                self.i += 1;
                let mut items: Vec<J> = Vec::new();
                self.ws();
                if self.b.get(self.i) == Some(&b']') {
                    self.i += 1;
                    return Ok(J::Arr(items));
                }
                loop {
                    self.ws();
                    items.push(self.value(depth + 1)?);
                    self.ws();
                    match self.b.get(self.i) {
                        Some(b',') => self.i += 1,
                        Some(b']') => {
                            self.i += 1;
                            return Ok(J::Arr(items));
                        }
                        _ => return self.err("Komma oder ] erwartet"),
                    }
                }
            }
            b'"' => Ok(J::Str(self.string()?)),
            b't' => self.lit("true", J::Bool(true)),
            b'f' => self.lit("false", J::Bool(false)),
            b'n' => self.lit("null", J::Null),
            b'-' | b'0'..=b'9' => self.number(),
            _ => self.err("unerwartetes Zeichen"),
        }
    }

    fn digits(&mut self) -> usize {
        let start = self.i;
        while self.i < self.b.len() && self.b[self.i].is_ascii_digit() {
            self.i += 1;
        }
        self.i - start
    }

    fn number(&mut self) -> Result<J, String> {
        if self.b[self.i] == b'-' {
            self.i += 1;
        }
        match self.b.get(self.i) {
            Some(b'0') => self.i += 1,
            Some(b'1'..=b'9') => {
                self.digits();
            }
            _ => return self.err("Zahl erwartet"),
        }
        if self.b.get(self.i) == Some(&b'.') {
            self.i += 1;
            if self.digits() == 0 {
                return self.err("Ziffern nach dem Punkt erwartet");
            }
        }
        if matches!(self.b.get(self.i), Some(b'e' | b'E')) {
            self.i += 1;
            if matches!(self.b.get(self.i), Some(b'+' | b'-')) {
                self.i += 1;
            }
            if self.digits() == 0 {
                return self.err("Exponent erwartet");
            }
        }
        Ok(J::Num)
    }

    fn hex4(&mut self) -> Result<u32, String> {
        let Some(h) = self.b.get(self.i..self.i + 4) else { return self.err("\\u unvollständig") };
        let mut v = 0u32;
        for &c in h {
            let d = match c {
                b'0'..=b'9' => c - b'0',
                b'a'..=b'f' => c - b'a' + 10,
                b'A'..=b'F' => c - b'A' + 10,
                _ => return self.err("\\u mit ungültiger Ziffer"),
            };
            v = v * 16 + d as u32;
        }
        self.i += 4;
        Ok(v)
    }

    /// Zeichenkette ab dem öffnenden Anführungszeichen.
    fn string(&mut self) -> Result<String, String> {
        self.i += 1;
        let mut out = String::new();
        let mut run = self.i;
        loop {
            let Some(&c) = self.b.get(self.i) else { return self.err("Zeichenkette nicht geschlossen") };
            match c {
                b'"' => {
                    out.push_str(&self.s[run..self.i]);
                    self.i += 1;
                    return Ok(out);
                }
                b'\\' => {
                    out.push_str(&self.s[run..self.i]);
                    self.i += 1;
                    let Some(&e) = self.b.get(self.i) else { return self.err("Escape unvollständig") };
                    self.i += 1;
                    match e {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{8}'),
                        b'f' => out.push('\u{c}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            let u = self.hex4()?;
                            let cp = if (0xD800..0xDC00).contains(&u) {
                                // Obere Hälfte: die untere muss als Escape folgen.
                                if self.b.get(self.i) != Some(&b'\\') || self.b.get(self.i + 1) != Some(&b'u') {
                                    return self.err("einzelne Surrogat-Hälfte");
                                }
                                self.i += 2;
                                let lo = self.hex4()?;
                                if !(0xDC00..0xE000).contains(&lo) {
                                    return self.err("einzelne Surrogat-Hälfte");
                                }
                                0x10000 + ((u - 0xD800) << 10) + (lo - 0xDC00)
                            } else if (0xDC00..0xE000).contains(&u) {
                                return self.err("einzelne Surrogat-Hälfte");
                            } else {
                                u
                            };
                            match char::from_u32(cp) {
                                Some(ch) => out.push(ch),
                                None => return self.err("ungültiges Zeichen"),
                            }
                        }
                        _ => return self.err("unbekanntes Escape"),
                    }
                    run = self.i;
                }
                0..=0x1f => return self.err("Steuerzeichen in Zeichenkette"),
                _ => self.i += 1,
            }
        }
    }
}

// ─── Schreiber ──────────────────────────────────────────────────────────────

/// Zeichenkette als JSON an `out` anhängen.
pub(crate) fn w_str(out: &mut String, s: &str) {
    out.push('"');
    let mut run = 0;
    for (i, c) in s.char_indices() {
        let esc: Option<&str> = match c {
            '"' => Some("\\\""),
            '\\' => Some("\\\\"),
            '\n' => Some("\\n"),
            '\r' => Some("\\r"),
            '\t' => Some("\\t"),
            '\u{0}'..='\u{1f}' => None,
            _ => continue,
        };
        out.push_str(&s[run..i]);
        match esc {
            Some(e) => out.push_str(e),
            None => out.push_str(&format!("\\u{:04x}", c as u32)),
        }
        run = i + c.len_utf8();
    }
    out.push_str(&s[run..]);
    out.push('"');
}

/// `"schlüssel":` anhängen, mit Komma davor, wenn schon etwas im Objekt steht.
pub(crate) fn w_key(out: &mut String, key: &str) {
    if !out.ends_with('{') {
        out.push(',');
    }
    out.push('"');
    out.push_str(key);
    out.push_str("\":");
}

/// Liste von Zeichenketten als JSON-Array.
pub(crate) fn w_strs<'s>(out: &mut String, list: impl IntoIterator<Item = &'s str>) {
    out.push('[');
    for (i, s) in list.into_iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        w_str(out, s);
    }
    out.push(']');
}

// ─── Zeichenketten wie in JavaScript ────────────────────────────────────────

/// `s.length` (UTF-16-Einheiten).
pub(crate) fn utf16_len(s: &str) -> usize {
    if s.is_ascii() {
        s.len()
    } else {
        s.chars().map(char::len_utf16).sum()
    }
}

/// Vergleich wie `a < b` in JavaScript: nach UTF-16-Einheiten.
pub(crate) fn js_cmp(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// WhiteSpace und LineTerminator von ECMAScript (`trim()`, `\s`). Anders als
/// `char::is_whitespace`: mit U+FEFF, ohne U+0085.
pub(crate) fn is_js_ws(c: char) -> bool {
    matches!(
        c,
        '\u{9}'..='\u{d}'
            | ' '
            | '\u{a0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200a}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202f}'
            | '\u{205f}'
            | '\u{3000}'
            | '\u{feff}'
    )
}

/// `s.trim()`.
pub(crate) fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_ws)
}

/// `s.slice(0, max)` in UTF-16-Einheiten; teilt der Schnitt ein Surrogat-Paar,
/// lehnt das Modul die Eingabe ab.
pub(crate) fn slice16(s: &str, max: usize) -> Result<&str, String> {
    if s.is_ascii() {
        return Ok(&s[..s.len().min(max)]);
    }
    let mut units = 0;
    for (i, c) in s.char_indices() {
        let w = c.len_utf16();
        if units + w > max {
            if units < max {
                return Err(bad_input("Schnitt durch ein Surrogat-Paar"));
            }
            return Ok(&s[..i]);
        }
        units += w;
    }
    Ok(s)
}

fn is_control(c: char) -> bool {
    matches!(c, '\u{0}'..='\u{8}' | '\u{b}' | '\u{c}' | '\u{e}'..='\u{1f}' | '\u{7f}')
}

/// `sanitizeString` auf einer Zeichenkette: Steuerzeichen raus (außer \n, \r,
/// \t), trimmen, leer → None, auf `max` UTF-16-Einheiten kürzen.
pub(crate) fn sanitize_str(s: &str, max: usize) -> Result<Option<String>, String> {
    let cleaned: Cow<str> = if s.chars().any(is_control) { Cow::Owned(s.chars().filter(|&c| !is_control(c)).collect()) } else { Cow::Borrowed(s) };
    let t = js_trim(&cleaned);
    if t.is_empty() {
        return Ok(None);
    }
    Ok(Some(if utf16_len(t) > max { slice16(t, max)?.to_string() } else { t.to_string() }))
}

/// `sanitizeString(value, maxLen)`: alles außer einer Zeichenkette → None.
pub(crate) fn sanitize(v: Option<&J>, max: usize) -> Result<Option<String>, String> {
    match v {
        Some(J::Str(s)) => sanitize_str(s, max),
        _ => Ok(None),
    }
}

/// `clampGroupName(name)`: `name.trim().slice(0, 12).trim()`.
pub(crate) fn clamp_group_name(name: &str, max: usize) -> Result<String, String> {
    Ok(js_trim(slice16(js_trim(name), max)?).to_string())
}

pub(crate) const FALLBACK_COLOR: &str = "#868e96";

/// Die drei Muster von `sanitizeColor` (mit `/i`; ohne `/u` treffen die
/// Buchstaben-Klassen nur ASCII).
fn color_ok(v: &str) -> bool {
    let b = v.as_bytes();
    // /^#[0-9a-f]{3}([0-9a-f]{3})?([0-9a-f]{2})?$/i
    if b.first() == Some(&b'#') && matches!(b.len(), 4 | 6 | 7 | 9) && b[1..].iter().all(u8::is_ascii_hexdigit) {
        return true;
    }
    // /^[a-z]{3,25}$/i
    if (3..=25).contains(&b.len()) && b.iter().all(u8::is_ascii_alphabetic) {
        return true;
    }
    // /^(rgb|rgba|hsl|hsla)\(\s*[0-9.,%\s/]+\)$/i
    let lower = |n: usize| -> Option<String> { v.get(..n).map(str::to_ascii_lowercase) };
    let head = match (lower(5).as_deref(), lower(4).as_deref()) {
        (Some("rgba(" | "hsla("), _) => 5,
        (_, Some("rgb(" | "hsl(")) => 4,
        _ => return false,
    };
    let Some(inner) = v[head..].strip_suffix(')') else { return false };
    !inner.is_empty() && inner.chars().all(|c| matches!(c, '0'..='9' | '.' | ',' | '%' | '/') || is_js_ws(c))
}

/// `sanitizeColor(value)` → (Farbe, ersetzt).
pub(crate) fn sanitize_color(v: Option<&J>) -> (String, bool) {
    if let Some(J::Str(s)) = v {
        let t = js_trim(s);
        if color_ok(t) {
            return (t.to_string(), false);
        }
    }
    (FALLBACK_COLOR.to_string(), true)
}

/// `stringIdArray(v)`: die Zeichenketten mit 1 bis 100 UTF-16-Einheiten, unverändert.
pub(crate) fn string_id_array(v: Option<&J>) -> Vec<&str> {
    let Some(J::Arr(items)) = v else { return Vec::new() };
    items
        .iter()
        .filter_map(|x| match x {
            J::Str(s) if !s.is_empty() && utf16_len(s) <= 100 => Some(s.as_str()),
            _ => None,
        })
        .collect()
}

pub(crate) fn is_true(v: Option<&J>) -> bool {
    matches!(v, Some(J::Bool(true)))
}

pub(crate) fn is_false(v: Option<&J>) -> bool {
    matches!(v, Some(J::Bool(false)))
}
