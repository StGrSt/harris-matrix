//! Import-Validierung (Stufe 4, 2026-12-10) — Vorlage
//! `web/src/state/utils/importValidation.ts` (`validateProjectSnapshot`) samt
//! `importAnalysis.ts` (`analyzeCycle`, `analyzePeriodConflicts`).
//!
//! EINE Operation: Eingabe ist der rohe Snapshot als JSON-Text, Ergebnis
//! `{findings, cleaned | null, sap, gu?}`. Das Ergebnis ist sprachunabhängig:
//!
//!   * TEXTE kommen als Textbaum (Schlüssel + Parameter) — die Brücke
//!     (`rulesImport.ts`) baut daraus den Text mit `i18n.t`:
//!       "…"                      fertiger Text
//!       zahl                     Zahl (nur als Parameter)
//!       {"k":schlüssel,"p":{…}}  `i18n.t(schlüssel, parameter)`
//!       {"c":[…]}                aneinandergehängt
//!       {"j":[…],"s":trenner}    mit Trenner verbunden
//!       {"nl":[…],"n":zahl}      `nameList`: die ersten fünf von `n` Namen
//!       {"so":[…],"s":trenner}   Namen sortiert (`localeCompare`, numerisch), dann verbunden
//!       {"sm":[t, i]}            Meldung i des Perioden-Konflikts t aus `sap`
//!   * `sap`: Fakten der Perioden-Konflikte über Zeit-Klassen, je Eintrag wie
//!     das Ergebnis der Operation 24 — den Text baut dieselbe Stelle wie dort.
//!   * Zyklen: die Fakten stehen unter `cy`; Gründe, Sortierung der
//!     Vorschläge (nach Namen, `localeCompare`) und die Auswahl macht die Brücke.
//!   * `subgroupIds: null` steht für einen vorhandenen Schlüssel mit dem Wert
//!     `undefined` (`gu` meldet, dass es solche gibt).
//!
//! NICHT hier: `attributeStage`, `cleanSnapshotSuTypes`, `sanitizeImportLog` —
//! sie bleiben TypeScript; die Brücke setzt ihre Ergebnisse an die Stelle der
//! Vorlage.
//!
//! Die Regeln lesen aus dem rohen Datensatz keine Zahl. Lehnt das Modul eine
//! Eingabe ab (ungültiges JSON, Schnitt durch ein Surrogat-Paar, zu tiefe
//! Verschachtelung), rechnet der Aufrufer mit der TypeScript-Fassung.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use crate::chrono::{self, BuildIn, Chrono};
use crate::classes::{can_add_contemporary_pair, can_add_same_as_pair, class_of, period_of_members};
use crate::graph::transitive_redundancy;
use crate::group_phases::{has_conflict, WorldIn};
use crate::import_json::{
    clamp_group_name, get, is_false, is_true, js_cmp, js_entries, parse, sanitize, sanitize_color, sanitize_str, string_id_array, w_key, w_str, w_strs, J,
};
use crate::intern::{Id, IdMap, OrdMap};
use crate::periods::{compute_bounds, Pair, SusIn};
use crate::same_as::build_same_as_rep;
use crate::same_as_periods::{self, SapRef};

// ─── Grenzen (`IMPORT_LIMITS` und Verwandte) ────────────────────────────────

const LIMIT_SUS: usize = 20_000;
const LIMIT_EDGES: usize = 60_000;
const LIMIT_GROUPS: usize = 2_000;
const LIMIT_PERIODS: usize = 500;
const NAME_LEN: usize = 200;
const DESC_LEN: usize = 5_000;
const LABEL_LEN: usize = 200;
const TYPE_LEN: usize = 100;
const ID_LEN: usize = 100;
const REDUNDANCY_EDGE_CAP: usize = 20_000;
const META_KEYS: usize = 40;
const META_KEY_LEN: usize = 60;
const META_VALUE_LEN: usize = 2_000;
const EXTERNAL_ID_LEN: usize = 120;
const GROUP_NAME_MAX_LEN: usize = 12;
/// `importAnalysis.ts`.
const CYCLE_EDGE_TEST_MAX: usize = 80;
const CYCLE_DRAW_MAX: usize = 40;
/// So viele Zyklen bekommen eine eigene Meldung.
const CYCLE_FINDINGS_MAX: usize = 10;
/// `nameList(names, max = 5)`.
const NAME_LIST_MAX: usize = 5;

const NONE: u32 = u32::MAX;

// ─── Id-Tabelle ─────────────────────────────────────────────────────────────

/// Nummer einer Zeichenkette in der Id-Tabelle. Die Ids der gültigen SUs
/// bekommen die ersten Nummern — `nummer < n_su` heißt „ist eine SU-Id".
type Sym = u32;

#[derive(Default)]
struct Tab {
    names: Vec<String>,
    index: IdMap<String, Sym>,
}

impl Tab {
    fn id(&mut self, s: &str) -> Sym {
        if let Some(&i) = self.index.get(s) {
            return i;
        }
        let i = self.names.len() as Sym;
        self.names.push(s.to_string());
        self.index.insert(s.to_string(), i);
        i
    }

    fn get(&self, s: &str) -> Option<Sym> {
        self.index.get(s).copied()
    }

    /// Nummer einer Zeichenkette, die aus der Tabelle stammt.
    fn sym(&self, s: &str) -> Sym {
        self.index[s]
    }

    fn name(&self, s: Sym) -> &str {
        &self.names[s as usize]
    }
}

fn idc(tab: &Tab, s: Sym) -> Id<'_> {
    Id(Cow::Borrowed(tab.name(s)))
}

// ─── Textbäume ──────────────────────────────────────────────────────────────

enum Tx {
    S(String),
    N(i64),
    K(&'static str, Vec<(&'static str, Tx)>),
    C(Vec<Tx>),
    J(Vec<Tx>, &'static str),
    /// Die ersten `NAME_LIST_MAX` Einträge und die Gesamtzahl.
    Nl(Vec<Tx>, usize),
    So(Vec<String>, &'static str),
    Sm(usize, usize),
}

fn s(x: &str) -> Tx {
    Tx::S(x.to_string())
}

fn k0(key: &'static str) -> Tx {
    Tx::K(key, Vec::new())
}

fn count(n: usize) -> (&'static str, Tx) {
    ("count", Tx::N(n as i64))
}

fn count_only(key: &'static str, n: usize) -> Tx {
    Tx::K(key, vec![count(n)])
}

/// `nameList(names)`.
fn name_list(items: impl IntoIterator<Item = Tx>) -> Tx {
    let mut shown: Vec<Tx> = Vec::new();
    let mut n = 0;
    for it in items {
        if n < NAME_LIST_MAX {
            shown.push(it);
        }
        n += 1;
    }
    Tx::Nl(shown, n)
}

fn name_list_str<'x>(items: impl IntoIterator<Item = &'x str>) -> Tx {
    name_list(items.into_iter().map(s))
}

fn w_tx(out: &mut String, t: &Tx) {
    match t {
        Tx::S(x) => w_str(out, x),
        Tx::N(n) => out.push_str(&n.to_string()),
        Tx::K(key, params) => {
            out.push_str("{\"k\":");
            w_str(out, key);
            if !params.is_empty() {
                out.push_str(",\"p\":{");
                for (name, v) in params {
                    w_key(out, name);
                    w_tx(out, v);
                }
                out.push('}');
            }
            out.push('}');
        }
        Tx::C(parts) => {
            out.push_str("{\"c\":");
            w_txs(out, parts);
            out.push('}');
        }
        Tx::J(parts, sep) => {
            out.push_str("{\"j\":");
            w_txs(out, parts);
            out.push_str(",\"s\":");
            w_str(out, sep);
            out.push('}');
        }
        Tx::Nl(parts, n) => {
            out.push_str("{\"nl\":");
            w_txs(out, parts);
            out.push_str(&format!(",\"n\":{n}}}"));
        }
        Tx::So(names, sep) => {
            out.push_str("{\"so\":");
            w_strs(out, names.iter().map(String::as_str));
            out.push_str(",\"s\":");
            w_str(out, sep);
            out.push('}');
        }
        Tx::Sm(t, i) => out.push_str(&format!("{{\"sm\":[{t},{i}]}}")),
    }
}

fn w_txs(out: &mut String, list: &[Tx]) {
    out.push('[');
    for (i, t) in list.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        w_tx(out, t);
    }
    out.push(']');
}

// ─── Befunde ────────────────────────────────────────────────────────────────

struct Finding {
    severity: &'static str,
    code: &'static str,
    resolution: Option<&'static str>,
    message: Tx,
    details: Option<Vec<Tx>>,
    analysis: Option<Analysis>,
    /// `resolution` steht in der Vorlage NACH `message` (Meldung „weitere Zyklen").
    late_resolution: bool,
}

fn finding(severity: &'static str, code: &'static str, resolution: &'static str, message: Tx) -> Finding {
    Finding { severity, code, resolution: Some(resolution), message, details: None, analysis: None, late_resolution: false }
}

fn finding_d(severity: &'static str, code: &'static str, resolution: &'static str, message: Tx, details: Vec<Tx>) -> Finding {
    Finding { details: Some(details), ..finding(severity, code, resolution, message) }
}

enum Analysis {
    Cycle(CycleFacts),
    Period(Vec<PcItem>),
    Contemporary(Vec<CcItem>),
}

struct CycleFacts {
    /// (Id, Name, Perioden-Name) — leer, wenn zu groß für die Zeichnung.
    nodes: Vec<(String, String, Option<String>)>,
    edges: Vec<(String, String)>,
    truncated: bool,
    suggestions: Vec<CycleSuggestion>,
}

struct CycleSuggestion {
    from: String,
    to: String,
    from_name: String,
    to_name: String,
    score: i64,
    contradicts_dating: bool,
    from_period: Option<String>,
    to_period: Option<String>,
    reverse_present: bool,
    breaks_alone: bool,
    reversible: bool,
}

struct PcConflict {
    id: String,
    name: String,
    period: String,
    below: bool,
    direct: bool,
}

struct PcItem {
    su_id: String,
    name: String,
    period: String,
    conflicts: Vec<PcConflict>,
    suggestion: Tx,
}

struct CcSide {
    names: Vec<String>,
    period: Option<String>,
}

struct CcItem {
    a: CcSide,
    b: CcSide,
    pair: (String, String),
    blocked: Option<Vec<String>>,
}

fn w_finding(out: &mut String, f: &Finding) {
    out.push('{');
    w_key(out, "severity");
    w_str(out, f.severity);
    w_key(out, "code");
    w_str(out, f.code);
    if let Some(r) = f.resolution {
        w_key(out, "resolution");
        w_str(out, r);
    }
    if f.late_resolution {
        w_key(out, "o");
        out.push('1');
    }
    w_key(out, "message");
    w_tx(out, &f.message);
    if let Some(d) = &f.details {
        w_key(out, "details");
        w_txs(out, d);
    }
    match &f.analysis {
        None => {}
        Some(Analysis::Cycle(c)) => {
            w_key(out, "cy");
            out.push('{');
            w_key(out, "n");
            out.push('[');
            for (i, (id, name, period)) in c.nodes.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push('[');
                w_str(out, id);
                out.push(',');
                w_str(out, name);
                out.push(',');
                w_opt(out, period.as_deref());
                out.push(']');
            }
            out.push(']');
            w_key(out, "e");
            w_strs(out, c.edges.iter().flat_map(|e| [e.0.as_str(), e.1.as_str()]));
            w_key(out, "t");
            w_bool(out, c.truncated);
            w_key(out, "s");
            out.push('[');
            for (i, g) in c.suggestions.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push('{');
                w_key(out, "f");
                w_str(out, &g.from);
                w_key(out, "t");
                w_str(out, &g.to);
                w_key(out, "fn");
                w_str(out, &g.from_name);
                w_key(out, "tn");
                w_str(out, &g.to_name);
                w_key(out, "sc");
                out.push_str(&g.score.to_string());
                w_key(out, "cd");
                w_bool(out, g.contradicts_dating);
                w_key(out, "fp");
                w_opt(out, g.from_period.as_deref());
                w_key(out, "tp");
                w_opt(out, g.to_period.as_deref());
                w_key(out, "rv");
                w_bool(out, g.reverse_present);
                w_key(out, "ba");
                w_bool(out, g.breaks_alone);
                w_key(out, "rp");
                w_bool(out, g.reversible);
                out.push('}');
            }
            out.push_str("]}");
        }
        Some(Analysis::Period(items)) => {
            w_key(out, "analysis");
            out.push_str("{\"kind\":\"period-conflict\",\"items\":[");
            for (i, it) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push('{');
                w_key(out, "suId");
                w_str(out, &it.su_id);
                w_key(out, "name");
                w_str(out, &it.name);
                w_key(out, "period");
                w_str(out, &it.period);
                w_key(out, "conflicts");
                out.push('[');
                for (j, c) in it.conflicts.iter().enumerate() {
                    if j > 0 {
                        out.push(',');
                    }
                    out.push('{');
                    w_key(out, "id");
                    w_str(out, &c.id);
                    w_key(out, "name");
                    w_str(out, &c.name);
                    w_key(out, "period");
                    w_str(out, &c.period);
                    w_key(out, "relation");
                    w_str(out, if c.below { "unter" } else { "über" });
                    w_key(out, "direct");
                    w_bool(out, c.direct);
                    out.push('}');
                }
                out.push(']');
                w_key(out, "suggestion");
                w_tx(out, &it.suggestion);
                out.push('}');
            }
            out.push_str("]}");
        }
        Some(Analysis::Contemporary(items)) => {
            w_key(out, "analysis");
            out.push_str("{\"kind\":\"contemporary-conflict\",\"items\":[");
            for (i, it) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push('{');
                for (key, side) in [("a", &it.a), ("b", &it.b)] {
                    w_key(out, key);
                    out.push('{');
                    w_key(out, "names");
                    w_strs(out, side.names.iter().map(String::as_str));
                    w_key(out, "period");
                    w_opt(out, side.period.as_deref());
                    out.push('}');
                }
                w_key(out, "pair");
                out.push('{');
                w_key(out, "a");
                w_str(out, &it.pair.0);
                w_key(out, "b");
                w_str(out, &it.pair.1);
                out.push('}');
                if let Some(b) = &it.blocked {
                    w_key(out, "blocked");
                    w_strs(out, b.iter().map(String::as_str));
                }
                out.push('}');
            }
            out.push_str("]}");
        }
    }
    out.push('}');
}

fn w_bool(out: &mut String, b: bool) {
    out.push_str(if b { "true" } else { "false" });
}

fn w_opt(out: &mut String, v: Option<&str>) {
    match v {
        Some(x) => w_str(out, x),
        None => out.push_str("null"),
    }
}

// ─── Datensätze ─────────────────────────────────────────────────────────────

/// Schlüssel einer SU, deren Reihenfolge im Objekt vom Datensatz abhängt.
const K_Y: u8 = 0;
const K_O: u8 = 1;
const K_YS: u8 = 2;
const K_OS: u8 = 3;
const K_LABEL: u8 = 4;
const K_META: u8 = 5;

struct Su {
    id: Sym,
    name: String,
    description: Option<String>,
    typ: Option<String>,
    subtype: Option<String>,
    external_id: Option<String>,
    y_eq: Option<Sym>,
    o_eq: Option<Sym>,
    y_strict: bool,
    o_strict: bool,
    meta: Option<Vec<(String, String)>>,
    /// Die Schlüssel `K_…` in der Reihenfolge, in der die Vorlage sie anlegt.
    ord: Vec<u8>,
}

impl Su {
    /// Zuweisung an einen Schlüssel: ein neuer kommt ans Ende, ein vorhandener bleibt, wo er ist.
    fn set(&mut self, key: u8) {
        if !self.ord.contains(&key) {
            self.ord.push(key);
        }
    }

    fn del(&mut self, key: u8) {
        self.ord.retain(|&k| k != key);
    }

    fn has_bound(&self) -> bool {
        self.y_eq.is_some() || self.o_eq.is_some()
    }
}

struct Edge {
    id: Sym,
    from: Sym,
    to: Sym,
    label: Option<String>,
}

/// `subgroupIds` einer Gruppe: fehlt, steht an seinem Platz oder — erst in der
/// Zyklen-Bereinigung angelegt — am Ende. `None` als Wert = `undefined`.
enum Sub {
    Absent,
    Here(Option<Vec<Sym>>),
    End(Option<Vec<Sym>>),
}

impl Sub {
    fn list(&self) -> &[Sym] {
        match self {
            Sub::Here(Some(l)) | Sub::End(Some(l)) => l,
            _ => &[],
        }
    }
}

struct Zb {
    older: Option<String>,
    older_strict: bool,
    younger: Option<String>,
    younger_strict: bool,
}

struct Group {
    id: Sym,
    name: String,
    color: String,
    category_period: bool,
    members: Vec<Sym>,
    full_name: Option<String>,
    description: Option<String>,
    sub: Sub,
    visible_false: bool,
    node_border: bool,
    is_virtual: bool,
    zeitlos: bool,
    zb: Option<Zb>,
}

/// Eine Periode ohne Mitglieder — die stehen je Stufe in eigenen Listen
/// (Stelle = Stelle der Periode).
struct Period {
    id: Sym,
    name: String,
    color: String,
    description: Option<String>,
    subs: Option<Vec<Sym>>,
    undated: bool,
    linked: bool,
}

struct Phase {
    id: Sym,
    name: String,
    group_id: Sym,
    members: Vec<Sym>,
    full_name: Option<String>,
    description: Option<String>,
    color: Option<String>,
    visible_false: bool,
}

// ─── roh gelesene Einträge der späteren Stufen ──────────────────────────────

/// `{id, a, b}` nach `sanitizeString`; None = kein Objekt.
type RawPair = Option<(Option<Sym>, Option<Sym>, Option<Sym>)>;

enum RawColor {
    Absent,
    Replaced,
    Ok(String),
}

struct RawPhase {
    id: Option<Sym>,
    given_name: String,
    name: String,
    full_name: Option<String>,
    group_id: Option<Sym>,
    /// `new Set(stringIdArray(raw.members))`.
    members: Vec<Sym>,
    description: Option<String>,
    color: RawColor,
    visible_false: bool,
}

struct Shape<'j> {
    id: String,
    name: String,
    sus: &'j [J],
    edges: &'j [J],
    groups: &'j [J],
    periods: &'j [J],
    same_as: &'j [J],
    contemporary: &'j [J],
    group_phases: &'j [J],
    gp_pairs: &'j [J],
    linked: &'j [J],
    periods_in_graph_false: bool,
    contemporary_in_graph_false: bool,
}

fn arr<'j>(o: &'j [(String, J)], key: &str) -> Option<&'j [J]> {
    match get(o, key) {
        Some(J::Arr(a)) => Some(a.as_slice()),
        _ => None,
    }
}

/// `coerceSnapshotShape`.
fn coerce(root: &J) -> Result<Option<Shape<'_>>, String> {
    let J::Obj(o) = root else { return Ok(None) };
    let id = sanitize(get(o, "id"), ID_LEN)?;
    let name = sanitize(get(o, "name"), NAME_LEN)?;
    let (Some(id), Some(name)) = (id, name) else { return Ok(None) };
    let (Some(sus), Some(edges), Some(groups), Some(periods)) = (arr(o, "sus"), arr(o, "edges"), arr(o, "groups"), arr(o, "periods")) else {
        return Ok(None);
    };
    Ok(Some(Shape {
        id,
        name,
        sus,
        edges,
        groups,
        periods,
        same_as: arr(o, "sameAs").unwrap_or(&[]),
        contemporary: arr(o, "contemporary").unwrap_or(&[]),
        group_phases: arr(o, "groupPhases").unwrap_or(&[]),
        gp_pairs: arr(o, "groupPhaseContemporary").unwrap_or(&[]),
        linked: arr(o, "linkedPhases").unwrap_or(&[]),
        periods_in_graph_false: is_false(get(o, "periodsInGraph")),
        contemporary_in_graph_false: is_false(get(o, "contemporaryInGraph")),
    }))
}

/// Alles, was die Stufen aus dem rohen Datensatz lesen — in einem Durchgang
/// VOR den Stufen, damit die Id-Tabelle danach feststeht.
struct Read {
    n_su: usize,
    sus: Vec<Su>,
    dropped_sus: usize,
    /// (Stelle der SU, Seite „jünger", Id der strengen Schranke).
    clash: Vec<(usize, bool, Sym)>,
    edges: Vec<Edge>,
    dropped_edges: usize,
    groups: Vec<Group>,
    dropped_groups: usize,
    truncated_group_names: Vec<String>,
    periods: Vec<Period>,
    period_members: Vec<Vec<Sym>>,
    dropped_periods: usize,
    replaced_colors: usize,
    same_as: Vec<RawPair>,
    contemporary: Vec<RawPair>,
    /// `{a, b}` der ersten `LIMIT_PERIODS` Einträge; None = kein Objekt.
    linked: Vec<Option<(Option<Sym>, Option<Sym>)>>,
    phases: Vec<Option<RawPhase>>,
    gp_pairs: Vec<RawPair>,
}

fn opt_id(tab: &mut Tab, v: Option<&J>) -> Result<Option<Sym>, String> {
    Ok(sanitize(v, ID_LEN)?.map(|x| tab.id(&x)))
}

fn read_pairs(tab: &mut Tab, list: &[J]) -> Result<Vec<RawPair>, String> {
    let mut out = Vec::with_capacity(list.len());
    for raw in list {
        out.push(match raw {
            J::Obj(o) => Some((opt_id(tab, get(o, "id"))?, opt_id(tab, get(o, "a"))?, opt_id(tab, get(o, "b"))?)),
            _ => None,
        });
    }
    Ok(out)
}

/// `sanitizeSuMeta`.
fn read_meta(v: Option<&J>) -> Result<Option<Vec<(String, String)>>, String> {
    let Some(J::Obj(o)) = v else { return Ok(None) };
    let mut out: Vec<(String, String)> = Vec::new();
    let mut n = 0;
    for (raw_key, raw_value) in js_entries(o) {
        if n >= META_KEYS {
            break;
        }
        let Some(key) = sanitize_str(raw_key, META_KEY_LEN)? else { continue };
        if key == "__proto__" || key == "constructor" || key == "prototype" {
            continue;
        }
        let Some(value) = sanitize(Some(raw_value), META_VALUE_LEN)? else { continue };
        match out.iter_mut().find(|e| e.0 == key) {
            Some(e) => e.1 = value,
            None => out.push((key, value)),
        }
        n += 1;
    }
    Ok(if n > 0 { Some(out) } else { None })
}

fn read_all(shape: &Shape, tab: &mut Tab) -> Result<Read, String> {
    // SUs — erst die Ids (sie bekommen die ersten Nummern), dann der Rest.
    let mut valid: Vec<(&[(String, J)], Sym, String)> = Vec::with_capacity(shape.sus.len());
    let mut dropped_sus = 0;
    for raw in shape.sus {
        let J::Obj(o) = raw else {
            dropped_sus += 1;
            continue;
        };
        let id = sanitize(get(o, "id"), ID_LEN)?;
        let name = sanitize(get(o, "name"), NAME_LEN)?;
        match (id, name) {
            (Some(id), Some(name)) => valid.push((o.as_slice(), tab.id(&id), name)),
            _ => dropped_sus += 1,
        }
    }
    let n_su = tab.names.len();

    let mut sus: Vec<Su> = Vec::with_capacity(valid.len());
    let mut clash: Vec<(usize, bool, Sym)> = Vec::new();
    for (o, id, name) in valid {
        let mut su = Su {
            id,
            name,
            description: sanitize(get(o, "description"), DESC_LEN)?,
            typ: sanitize(get(o, "type"), TYPE_LEN)?,
            subtype: None,
            external_id: None,
            y_eq: None,
            o_eq: None,
            y_strict: false,
            o_strict: false,
            meta: None,
            ord: Vec::new(),
        };
        // `s.subtype ?? s.depositKind`
        let subtype = match get(o, "subtype") {
            None | Some(J::Null) => get(o, "depositKind"),
            v => v,
        };
        su.subtype = sanitize(subtype, TYPE_LEN)?;
        su.external_id = sanitize(get(o, "externalId"), EXTERNAL_ID_LEN)?;
        let younger = opt_id(tab, get(o, "youngerOrEqualPeriodId"))?;
        if younger.is_some() {
            su.y_eq = younger;
            su.set(K_Y);
        }
        let older = opt_id(tab, get(o, "olderOrEqualPeriodId"))?;
        if older.is_some() {
            su.o_eq = older;
            su.set(K_O);
        }
        if younger.is_some() && is_true(get(o, "youngerBoundStrict")) {
            su.y_strict = true;
            su.set(K_YS);
        }
        if older.is_some() && is_true(get(o, "olderBoundStrict")) {
            su.o_strict = true;
            su.set(K_OS);
        }
        if let Some(than) = opt_id(tab, get(o, "youngerThanPeriodId"))? {
            if younger.is_none() {
                su.y_eq = Some(than);
                su.set(K_Y);
                su.y_strict = true;
                su.set(K_YS);
            } else {
                clash.push((sus.len(), true, than));
            }
        }
        if let Some(than) = opt_id(tab, get(o, "olderThanPeriodId"))? {
            if older.is_none() {
                su.o_eq = Some(than);
                su.set(K_O);
                su.o_strict = true;
                su.set(K_OS);
            } else {
                clash.push((sus.len(), false, than));
            }
        }
        if is_true(get(o, "sameAsLabel")) {
            su.set(K_LABEL);
        }
        su.meta = read_meta(get(o, "meta"))?;
        if su.meta.is_some() {
            su.set(K_META);
        }
        sus.push(su);
    }

    let mut edges: Vec<Edge> = Vec::with_capacity(shape.edges.len());
    let mut dropped_edges = 0;
    for raw in shape.edges {
        let J::Obj(o) = raw else {
            dropped_edges += 1;
            continue;
        };
        let id = opt_id(tab, get(o, "id"))?;
        let from = opt_id(tab, get(o, "from"))?;
        let to = opt_id(tab, get(o, "to"))?;
        let (Some(id), Some(from), Some(to)) = (id, from, to) else {
            dropped_edges += 1;
            continue;
        };
        edges.push(Edge { id, from, to, label: sanitize(get(o, "label"), LABEL_LEN)? });
    }

    let mut groups: Vec<Group> = Vec::with_capacity(shape.groups.len());
    let mut dropped_groups = 0;
    let mut replaced_colors = 0;
    let mut truncated_group_names: Vec<String> = Vec::new();
    for raw in shape.groups {
        let J::Obj(o) = raw else {
            dropped_groups += 1;
            continue;
        };
        let id = opt_id(tab, get(o, "id"))?;
        let given = sanitize(get(o, "name"), NAME_LEN)?;
        let (Some(id), Some(given)) = (id, given) else {
            dropped_groups += 1;
            continue;
        };
        let name = clamp_group_name(&given, GROUP_NAME_MAX_LEN)?;
        if name != given {
            truncated_group_names.push(given.clone());
        }
        if name.is_empty() {
            dropped_groups += 1;
            continue;
        }
        let full_name = if name != given { Some(given) } else { sanitize(get(o, "fullName"), NAME_LEN)? };
        let (color, replaced) = sanitize_color(get(o, "color"));
        if replaced {
            replaced_colors += 1;
        }
        let members: Vec<Sym> = string_id_array(get(o, "members")).into_iter().map(|m| tab.id(m)).collect();
        let description = sanitize(get(o, "description"), DESC_LEN)?;
        let subs: Vec<Sym> = string_id_array(get(o, "subgroupIds")).into_iter().map(|m| tab.id(m)).collect();
        let is_virtual = is_true(get(o, "virtual"));
        let zeitlos = is_true(get(o, "zeitlos")) && !is_virtual;
        let mut zb = None;
        if zeitlos {
            if let Some(J::Obj(b)) = get(o, "zeitlosBounds") {
                // `cleanZeitlosBounds`: Strenge nur mit Periode; ohne jede Periode nichts.
                let older = sanitize(get(b, "olderOrEqualPeriodId"), ID_LEN)?;
                let younger = sanitize(get(b, "youngerOrEqualPeriodId"), ID_LEN)?;
                if older.is_some() || younger.is_some() {
                    zb = Some(Zb {
                        older_strict: older.is_some() && is_true(get(b, "olderBoundStrict")),
                        younger_strict: younger.is_some() && is_true(get(b, "youngerBoundStrict")),
                        older,
                        younger,
                    });
                }
            }
        }
        groups.push(Group {
            id,
            full_name: full_name.filter(|f| *f != name),
            name,
            color,
            category_period: matches!(get(o, "category"), Some(J::Str(c)) if c == "period"),
            members,
            description,
            sub: if subs.is_empty() { Sub::Absent } else { Sub::Here(Some(subs)) },
            visible_false: is_false(get(o, "visible")),
            node_border: matches!(get(o, "display"), Some(J::Str(d)) if d == "NODE_BORDER"),
            is_virtual,
            zeitlos,
            zb,
        });
    }

    let mut periods: Vec<Period> = Vec::with_capacity(shape.periods.len());
    let mut period_members: Vec<Vec<Sym>> = Vec::with_capacity(shape.periods.len());
    let mut dropped_periods = 0;
    for raw in shape.periods {
        let J::Obj(o) = raw else {
            dropped_periods += 1;
            continue;
        };
        let id = opt_id(tab, get(o, "id"))?;
        let name = sanitize(get(o, "name"), NAME_LEN)?;
        let (Some(id), Some(name)) = (id, name) else {
            dropped_periods += 1;
            continue;
        };
        let (color, replaced) = sanitize_color(get(o, "color"));
        if replaced {
            replaced_colors += 1;
        }
        period_members.push(string_id_array(get(o, "members")).into_iter().map(|m| tab.id(m)).collect());
        let description = sanitize(get(o, "description"), DESC_LEN)?;
        let subs: Vec<Sym> = string_id_array(get(o, "subPeriodIds")).into_iter().map(|m| tab.id(m)).collect();
        periods.push(Period {
            id,
            name,
            color,
            description,
            subs: if subs.is_empty() { None } else { Some(subs) },
            undated: is_true(get(o, "undated")),
            linked: is_true(get(o, "linkedToNext")),
        });
    }

    // Spätere Stufen — nur, was die Vorlage dort auch anfasst.
    let in_limit = |list: &[J]| !list.is_empty() && list.len() <= LIMIT_SUS;
    let same_as = if in_limit(shape.same_as) { read_pairs(tab, shape.same_as)? } else { Vec::new() };
    let contemporary = if in_limit(shape.contemporary) { read_pairs(tab, shape.contemporary)? } else { Vec::new() };
    let mut linked = Vec::new();
    for raw in shape.linked.iter().take(LIMIT_PERIODS) {
        linked.push(match raw {
            J::Obj(o) => Some((opt_id(tab, get(o, "a"))?, opt_id(tab, get(o, "b"))?)),
            _ => None,
        });
    }
    let mut phases: Vec<Option<RawPhase>> = Vec::new();
    let mut gp_pairs: Vec<RawPair> = Vec::new();
    if !shape.group_phases.is_empty() && shape.group_phases.len() <= LIMIT_GROUPS && shape.gp_pairs.len() <= LIMIT_GROUPS {
        for raw in shape.group_phases {
            let J::Obj(o) = raw else {
                phases.push(None);
                continue;
            };
            let id = opt_id(tab, get(o, "id"))?;
            let given_name = sanitize(get(o, "name"), NAME_LEN)?.unwrap_or_default();
            let name = clamp_group_name(&given_name, GROUP_NAME_MAX_LEN)?;
            let full_name = if name != given_name { Some(given_name.clone()) } else { sanitize(get(o, "fullName"), NAME_LEN)? };
            let group_id = opt_id(tab, get(o, "groupId"))?;
            let mut members: Vec<Sym> = Vec::new();
            for m in string_id_array(get(o, "members")) {
                let m = tab.id(m);
                if !members.contains(&m) {
                    members.push(m);
                }
            }
            let color = match get(o, "color") {
                None | Some(J::Null) => RawColor::Absent,
                v => {
                    let (c, replaced) = sanitize_color(v);
                    if replaced {
                        RawColor::Replaced
                    } else {
                        RawColor::Ok(c)
                    }
                }
            };
            phases.push(Some(RawPhase {
                id,
                given_name,
                name,
                full_name,
                group_id,
                members,
                description: sanitize(get(o, "description"), DESC_LEN)?,
                color,
                visible_false: is_false(get(o, "visible")),
            }));
        }
        gp_pairs = read_pairs(tab, shape.gp_pairs)?;
    }

    Ok(Read {
        n_su,
        sus,
        dropped_sus,
        clash,
        edges,
        dropped_edges,
        groups,
        dropped_groups,
        truncated_group_names,
        periods,
        period_members,
        dropped_periods,
        replaced_colors,
        same_as,
        contemporary,
        linked,
        phases,
        gp_pairs,
    })
}

// ─── gemeinsame Bausteine der Stufen ────────────────────────────────────────

/// Namen der SUs je Nummer (nach dem Entdoppeln hat jede SU-Id genau eine SU).
struct Names<'t> {
    tab: &'t Tab,
    su: Vec<String>,
}

impl Names<'_> {
    /// `suName.get(id) ?? id`.
    fn of(&self, id: Sym) -> &str {
        match self.su.get(id as usize) {
            Some(n) => n,
            None => self.tab.name(id),
        }
    }
}

/// `buildPeriodChronology(periods, periods.map(p => p.id))` als Eingabe des Baus.
fn tree_in<'t>(tab: &'t Tab, periods: &[Period]) -> BuildIn<'t> {
    BuildIn {
        ids: periods.iter().map(|p| idc(tab, p.id)).collect(),
        sub: periods.iter().map(|p| p.subs.as_deref().unwrap_or(&[]).iter().map(|&c| idc(tab, c)).collect()).collect(),
        fl: periods.iter().map(|p| (p.undated as u8) | ((p.linked as u8) << 1)).collect(),
        all: periods.iter().map(|p| idc(tab, p.id)).collect(),
    }
}

fn sus_in<'t>(tab: &'t Tab, sus: &[Su]) -> SusIn<'t> {
    SusIn {
        s: sus.iter().map(|x| idc(tab, x.id)).collect(),
        y: sus.iter().map(|x| x.y_eq.map(|p| idc(tab, p))).collect(),
        o: sus.iter().map(|x| x.o_eq.map(|p| idc(tab, p))).collect(),
        f: sus.iter().map(|x| (x.y_strict as u8) | ((x.o_strict as u8) << 1)).collect(),
    }
}

fn flat_ids<'t>(tab: &'t Tab, pairs: impl IntoIterator<Item = (Sym, Sym)>) -> Vec<Id<'t>> {
    pairs.into_iter().flat_map(|(a, b)| [idc(tab, a), idc(tab, b)]).collect()
}

fn flat_strs<'t>(tab: &'t Tab, pairs: impl IntoIterator<Item = (Sym, Sym)>) -> Vec<&'t str> {
    pairs.into_iter().flat_map(|(a, b)| [tab.name(a), tab.name(b)]).collect()
}

fn member_ids<'t>(tab: &'t Tab, members: &[Vec<Sym>]) -> Vec<Vec<Id<'t>>> {
    members.iter().map(|m| m.iter().map(|&x| idc(tab, x)).collect()).collect()
}

fn member_strs<'t>(tab: &'t Tab, members: &[Vec<Sym>]) -> Vec<Vec<&'t str>> {
    members.iter().map(|m| m.iter().map(|&x| tab.name(x)).collect()).collect()
}

/// Menge von Schlüsseln der Form `${a}→${b}`. Die Vorlage bildet sie als TEXT:
/// nur wenn eine SU-Id selbst den Pfeil enthält, können zwei verschiedene
/// Paare denselben Schlüssel haben — dann wird hier wirklich Text verglichen.
struct ArrowKeys<'t> {
    tab: &'t Tab,
    text: Option<HashSet<String>>,
    nums: HashSet<(Sym, Sym)>,
}

impl<'t> ArrowKeys<'t> {
    fn new(tab: &'t Tab, ambiguous: bool) -> Self {
        Self { tab, text: if ambiguous { Some(HashSet::new()) } else { None }, nums: HashSet::new() }
    }

    fn key(&self, a: Sym, b: Sym) -> String {
        format!("{}→{}", self.tab.name(a), self.tab.name(b))
    }

    /// true, wenn der Schlüssel neu ist.
    fn add(&mut self, a: Sym, b: Sym) -> bool {
        let key = if self.text.is_some() { Some(self.key(a, b)) } else { None };
        match (&mut self.text, key) {
            (Some(t), Some(k)) => t.insert(k),
            _ => self.nums.insert((a, b)),
        }
    }

    fn has(&self, a: Sym, b: Sym) -> bool {
        match &self.text {
            Some(t) => t.contains(&self.key(a, b)),
            None => self.nums.contains(&(a, b)),
        }
    }
}

/// SU → Stelle ihrer Periode; `first` = die erste Zuweisung gilt, sonst die letzte.
/// Dazu die SUs in der Reihenfolge ihres ersten Eintrags (Schlüssel der Map).
fn su_to_period(n_su: usize, members: &[Vec<Sym>], first: bool) -> (Vec<u32>, Vec<Sym>) {
    let mut of = vec![NONE; n_su];
    let mut order: Vec<Sym> = Vec::new();
    for (i, list) in members.iter().enumerate() {
        for &m in list {
            let slot = &mut of[m as usize];
            if *slot == NONE {
                order.push(m);
                *slot = i as u32;
            } else if !first {
                *slot = i as u32;
            }
        }
    }
    (of, order)
}

/// Spanne der Zuweisung je SU.
fn assigned_spans(of: &[u32], periods: &[Period], tab: &Tab, chrono: &Chrono) -> Vec<Option<(i64, i64)>> {
    of.iter().map(|&p| if p == NONE { None } else { chrono.span.get(tab.name(periods[p as usize].id)).copied() }).collect()
}

// ─── Zyklen ─────────────────────────────────────────────────────────────────

/// `findCycleSccs`: iterativer Tarjan; nur Komponenten mit mehr als einem
/// Knoten, Mitglieder in der Reihenfolge, in der sie vom Stapel kommen.
fn find_cycle_sccs(n: usize, edges: &[(Sym, Sym)]) -> Vec<Vec<Sym>> {
    let mut adj: Vec<Vec<Sym>> = vec![Vec::new(); n];
    let mut nodes: Vec<Sym> = Vec::new();
    let mut is_node = vec![false; n];
    for &(from, to) in edges {
        for x in [from, to] {
            if !is_node[x as usize] {
                is_node[x as usize] = true;
                nodes.push(x);
            }
        }
        adj[from as usize].push(to);
    }
    let mut index = vec![NONE; n];
    let mut low = vec![0u32; n];
    let mut on_stack = vec![false; n];
    let mut stack: Vec<Sym> = Vec::new();
    let mut counter = 0u32;
    let mut sccs: Vec<Vec<Sym>> = Vec::new();

    for &root in &nodes {
        if index[root as usize] != NONE {
            continue;
        }
        let mut work: Vec<(Sym, usize)> = vec![(root, 0)];
        while let Some(&(v, i)) = work.last() {
            let vi = v as usize;
            if i == 0 {
                index[vi] = counter;
                low[vi] = counter;
                counter += 1;
                stack.push(v);
                on_stack[vi] = true;
            }
            if i < adj[vi].len() {
                work.last_mut().expect("nicht leer").1 = i + 1;
                let w = adj[vi][i];
                if index[w as usize] == NONE {
                    work.push((w, 0));
                } else if on_stack[w as usize] {
                    low[vi] = low[vi].min(index[w as usize]);
                }
            } else {
                if low[vi] == index[vi] {
                    let mut scc: Vec<Sym> = Vec::new();
                    loop {
                        let w = stack.pop().expect("Stapel");
                        on_stack[w as usize] = false;
                        scc.push(w);
                        if w == v {
                            break;
                        }
                    }
                    if scc.len() > 1 {
                        sccs.push(scc);
                    }
                }
                work.pop();
                if let Some(&(parent, _)) = work.last() {
                    low[parent as usize] = low[parent as usize].min(low[vi]);
                }
            }
        }
    }
    sccs
}

/// `isAcyclic(nodes, edges)` — `skip` = diese Kante auslassen, `extra` = eine dazu.
fn is_acyclic(nodes: &[Sym], edges: &[(Sym, Sym)], skip: usize, extra: Option<(Sym, Sym)>) -> bool {
    let mut num: HashMap<Sym, usize> = HashMap::with_capacity(nodes.len());
    for &x in nodes {
        let k = num.len();
        num.entry(x).or_insert(k);
    }
    let used: Vec<(Sym, Sym)> = edges.iter().enumerate().filter(|(i, _)| *i != skip).map(|(_, e)| *e).chain(extra).collect();
    for &(from, to) in &used {
        for x in [from, to] {
            let k = num.len();
            num.entry(x).or_insert(k);
        }
    }
    let n = num.len();
    let mut indeg = vec![0usize; n];
    let mut succ: Vec<Vec<usize>> = vec![Vec::new(); n];
    for &(from, to) in &used {
        indeg[num[&to]] += 1;
        succ[num[&from]].push(num[&to]);
    }
    let mut queue: Vec<usize> = (0..n).filter(|&i| indeg[i] == 0).collect();
    let mut seen = 0;
    while let Some(u) = queue.pop() {
        seen += 1;
        for &w in &succ[u] {
            indeg[w] -= 1;
            if indeg[w] == 0 {
                queue.push(w);
            }
        }
    }
    seen == n
}

/// Was die Ursachen-Analysen über die Datierung wissen (`AnalysisContext`).
struct DatingCtx<'a> {
    names: &'a Names<'a>,
    /// SU → Stelle der Periode (erste Zuweisung).
    period_of: &'a [u32],
    periods: &'a [Period],
    spans: &'a [Option<(i64, i64)>],
}

impl DatingCtx<'_> {
    fn period_name(&self, su: Sym) -> Option<&str> {
        let p = self.period_of[su as usize];
        if p == NONE {
            None
        } else {
            Some(&self.periods[p as usize].name)
        }
    }
}

/// `analyzeCycle` — die Fakten; Gründe und Sortierung baut die Brücke.
fn analyze_cycle(scc: &[Sym], inner: &[(Sym, Sym)], ctx: &DatingCtx, arrow: bool) -> CycleFacts {
    let tab = ctx.names.tab;
    let mut keys = ArrowKeys::new(tab, arrow);
    for &(from, to) in inner {
        keys.add(from, to);
    }
    let test_each = inner.len() <= CYCLE_EDGE_TEST_MAX;
    let mut suggestions: Vec<CycleSuggestion> = Vec::new();
    for (i, &(from, to)) in inner.iter().enumerate() {
        let mut score = 0;
        let sf = ctx.spans[from as usize];
        let st = ctx.spans[to as usize];
        // from = jünger: seine Periode darf nicht älter (größerer Slot) sein als die des Ziels.
        let contradicts_dating = matches!((sf, st), (Some(f), Some(t)) if f.0 > t.1);
        if contradicts_dating {
            score += 4;
        }
        let reverse_present = keys.has(to, from);
        if reverse_present {
            score += 2;
        }
        let mut breaks_alone = false;
        let mut reversible = false;
        if test_each {
            breaks_alone = is_acyclic(scc, inner, i, None);
            if breaks_alone {
                score += 3;
                let reversed_ok = !matches!((sf, st), (Some(f), Some(t)) if t.0 > f.1);
                reversible = reversed_ok && is_acyclic(scc, inner, i, Some((to, from)));
            }
        }
        if score > 0 {
            suggestions.push(CycleSuggestion {
                from: tab.name(from).to_string(),
                to: tab.name(to).to_string(),
                from_name: ctx.names.of(from).to_string(),
                to_name: ctx.names.of(to).to_string(),
                score,
                contradicts_dating,
                from_period: ctx.period_name(from).map(str::to_string),
                to_period: ctx.period_name(to).map(str::to_string),
                reverse_present,
                breaks_alone,
                reversible,
            });
        }
    }
    let truncated = scc.len() > CYCLE_DRAW_MAX;
    CycleFacts {
        nodes: if truncated {
            Vec::new()
        } else {
            scc.iter().map(|&id| (tab.name(id).to_string(), ctx.names.of(id).to_string(), ctx.period_name(id).map(str::to_string))).collect()
        },
        edges: if truncated { Vec::new() } else { inner.iter().map(|&(a, b)| (tab.name(a).to_string(), tab.name(b).to_string())).collect() },
        truncated,
        suggestions,
    }
}

/// `analyzePeriodConflicts`.
fn analyze_period_conflicts(violators: &[Sym], edges: &[(Sym, Sym)], ctx: &DatingCtx, n_su: usize, arrow: bool) -> Vec<PcItem> {
    let tab = ctx.names.tab;
    let mut succ: Vec<Vec<Sym>> = vec![Vec::new(); n_su];
    let mut pred: Vec<Vec<Sym>> = vec![Vec::new(); n_su];
    let mut edge_key = ArrowKeys::new(tab, arrow);
    for &(from, to) in edges {
        succ[from as usize].push(to);
        pred[to as usize].push(from);
        edge_key.add(from, to);
    }
    let period_of = |id: Sym| ctx.period_name(id).unwrap_or("—").to_string();

    // Nächste DATIERTE SUs in einer Richtung (durch undatierte hindurch).
    let mut stamp = vec![0u32; n_su];
    let mut round = 0u32;
    let mut nearest = |start: Sym, adj: &[Vec<Sym>]| -> Vec<Sym> {
        round += 1;
        let mut out: Vec<Sym> = Vec::new();
        stamp[start as usize] = round;
        let mut seen = 1;
        let mut queue: Vec<Sym> = vec![start];
        let mut head = 0;
        while head < queue.len() && seen < 2000 {
            let u = queue[head];
            head += 1;
            for &w in &adj[u as usize] {
                if stamp[w as usize] == round {
                    continue;
                }
                stamp[w as usize] = round;
                seen += 1;
                if ctx.spans[w as usize].is_some() {
                    out.push(w);
                } else {
                    queue.push(w);
                }
            }
        }
        out
    };

    struct Raw {
        v: Sym,
        conflicts: Vec<(Sym, bool, bool)>,
    }
    let mut items: Vec<Raw> = Vec::new();
    let mut conflict_count = vec![0usize; n_su];
    for &v in violators {
        let Some(vs) = ctx.spans[v as usize] else { continue };
        let mut conflicts: Vec<(Sym, bool, bool)> = Vec::new();
        // Jüngere Nachbarn (über v) dürfen nicht ÄLTER datiert sein als v.
        for a in nearest(v, &pred) {
            let sp = ctx.spans[a as usize].expect("datiert");
            if sp.0 > vs.1 {
                conflicts.push((a, false, edge_key.has(a, v)));
            }
        }
        // Ältere Nachbarn (unter v) dürfen nicht JÜNGER datiert sein als v.
        for d in nearest(v, &succ) {
            let sp = ctx.spans[d as usize].expect("datiert");
            if sp.1 < vs.0 {
                conflicts.push((d, true, edge_key.has(v, d)));
            }
        }
        if conflicts.is_empty() {
            continue;
        }
        conflict_count[v as usize] += 1;
        for c in &conflicts {
            conflict_count[c.0 as usize] += 1;
        }
        items.push(Raw { v, conflicts });
    }

    items
        .into_iter()
        .map(|it| {
            let name = ctx.names.of(it.v).to_string();
            let period = period_of(it.v);
            let own = conflict_count[it.v as usize];
            let mut worst = it.conflicts[0].0;
            for c in &it.conflicts {
                if conflict_count[c.0 as usize] > conflict_count[worst as usize] {
                    worst = c.0;
                }
            }
            let worst_count = conflict_count[worst as usize];
            let mut suggestion = if worst_count > own {
                Tx::K(
                    "validation:analysis.suggestOther",
                    vec![("name", s(ctx.names.of(worst))), ("period", Tx::S(period_of(worst))), count(worst_count), ("self", s(&name)), ("own", Tx::N(own as i64))],
                )
            } else {
                Tx::K("validation:analysis.suggestSelf", vec![("name", s(&name)), ("period", s(&period)), count(it.conflicts.len())])
            };
            if let Some(direct) = it.conflicts.iter().find(|c| c.2) {
                let other = s(ctx.names.of(direct.0));
                let check = if direct.1 {
                    Tx::K("validation:analysis.checkRelation", vec![("from", s(&name)), ("to", other)])
                } else {
                    Tx::K("validation:analysis.checkRelation", vec![("from", other), ("to", s(&name))])
                };
                suggestion = Tx::C(vec![suggestion, check]);
            }
            PcItem {
                su_id: tab.name(it.v).to_string(),
                conflicts: it
                    .conflicts
                    .iter()
                    .map(|&(id, below, direct)| PcConflict { id: tab.name(id).to_string(), name: ctx.names.of(id).to_string(), period: period_of(id), below, direct })
                    .collect(),
                name,
                period,
                suggestion,
            }
        })
        .collect()
}

// ─── die Stufen ─────────────────────────────────────────────────────────────

struct Out {
    findings: Vec<Finding>,
    /// Fakten der Perioden-Konflikte über Zeit-Klassen (je Eintrag JSON wie Operation 24).
    sap: Vec<String>,
    /// Es gibt Gruppen mit `subgroupIds: undefined`.
    undefined_subgroups: bool,
}

/// `dedupeById`: die erste je Id bleibt; `label` = Name oder Id der Verworfenen.
fn dedupe<T>(items: Vec<T>, id: impl Fn(&T) -> Sym, label: impl Fn(&T) -> String, kind: &'static str, out: &mut Out) -> Vec<T> {
    let mut seen: HashSet<Sym> = HashSet::with_capacity(items.len());
    let mut kept: Vec<T> = Vec::with_capacity(items.len());
    let mut dropped: Vec<Tx> = Vec::new();
    for item in items {
        if seen.insert(id(&item)) {
            kept.push(item);
        } else {
            dropped.push(Tx::S(label(&item)));
        }
    }
    if !dropped.is_empty() {
        out.findings.push(finding_d(
            "error",
            "duplicate-id",
            "dropped",
            Tx::K("validation:import.duplicateId", vec![count(dropped.len()), ("label", k0(kind))]),
            dropped,
        ));
    }
    kept
}

fn bound_word(younger: bool, strict: bool) -> Tx {
    k0(match (younger, strict) {
        (true, true) => "validation:bound.youngerStrict",
        (true, false) => "validation:bound.youngerEq",
        (false, true) => "validation:bound.olderStrict",
        (false, false) => "validation:bound.olderEq",
    })
}

fn run(root: &J, out: &mut Out) -> Result<Option<String>, String> {
    let Some(shape) = coerce(root)? else {
        out.findings.push(Finding {
            severity: "error",
            code: "not-a-project",
            resolution: None,
            message: k0("validation:import.notAProject"),
            details: None,
            analysis: None,
            late_resolution: false,
        });
        return Ok(None);
    };

    // ── Stufe 1: Schema ─────────────────────────────────────────────────
    if shape.sus.len() > LIMIT_SUS || shape.edges.len() > LIMIT_EDGES || shape.groups.len() > LIMIT_GROUPS || shape.periods.len() > LIMIT_PERIODS {
        let n = |v: usize| Tx::N(v as i64);
        out.findings.push(Finding {
            severity: "error",
            code: "limit-exceeded",
            resolution: None,
            message: Tx::K(
                "validation:import.limitExceeded",
                vec![
                    ("sus", n(LIMIT_SUS)),
                    ("edges", n(LIMIT_EDGES)),
                    ("groups", n(LIMIT_GROUPS)),
                    ("periods", n(LIMIT_PERIODS)),
                    ("susN", n(shape.sus.len())),
                    ("edgesN", n(shape.edges.len())),
                    ("groupsN", n(shape.groups.len())),
                    ("periodsN", n(shape.periods.len())),
                ],
            ),
            details: None,
            analysis: None,
            late_resolution: false,
        });
        return Ok(None);
    }

    let mut tab = Tab::default();
    let read = read_all(&shape, &mut tab)?;
    let tab = &tab;
    let n_su = read.n_su;
    // Enthält eine SU-Id den Pfeil, sind Text-Schlüssel `${a}→${b}` nicht mehr eindeutig.
    let arrow = tab.names[..n_su].iter().any(|n| n.contains('→'));
    let Read {
        mut sus, clash, edges, groups, truncated_group_names, mut periods, period_members, replaced_colors, same_as: raw_same_as, contemporary: raw_contemporary, linked: raw_linked, phases: raw_phases, gp_pairs: raw_gp_pairs, ..
    } = read;

    if read.dropped_sus > 0 {
        out.findings.push(finding("error", "su-invalid", "dropped", count_only("validation:import.suInvalid", read.dropped_sus)));
    }
    if read.dropped_edges > 0 {
        out.findings.push(finding("error", "edge-invalid", "dropped", count_only("validation:import.edgeInvalid", read.dropped_edges)));
    }
    if read.dropped_groups > 0 {
        out.findings.push(finding("error", "group-invalid", "dropped", count_only("validation:import.groupInvalid", read.dropped_groups)));
    }
    if !truncated_group_names.is_empty() {
        out.findings.push(finding(
            "warning",
            "group-name-truncated",
            "kept",
            Tx::K(
                "validation:import.groupNameTruncated",
                vec![count(truncated_group_names.len()), ("max", Tx::N(GROUP_NAME_MAX_LEN as i64)), ("names", name_list_str(truncated_group_names.iter().map(String::as_str)))],
            ),
        ));
    }
    if read.dropped_periods > 0 {
        out.findings.push(finding("error", "period-invalid", "dropped", count_only("validation:import.periodInvalid", read.dropped_periods)));
    }
    if replaced_colors > 0 {
        out.findings.push(finding("warning", "color-replaced", "cleared", count_only("validation:import.colorReplaced", replaced_colors)));
    }
    // Zwei Schranken auf einer Seite: die engere auf der Slot-Skala gilt.
    if !clash.is_empty() {
        let tree = tree_in(tab, &periods);
        let built = chrono::build(&tree)?;
        let scale = built.chrono();
        let mut details: Vec<Tx> = Vec::new();
        for &(at, younger, strict_id) in &clash {
            let su = &mut sus[at];
            let eq_id = if younger { su.y_eq } else { su.o_eq }.expect("Schranke steht");
            let s_strict = scale.bound_slot(younger, Some(tab.name(strict_id)), true);
            let s_eq = scale.bound_slot(younger, Some(tab.name(eq_id)), false);
            let strict_wins = match (s_strict, s_eq) {
                (None, _) => false,
                (Some(_), None) => true,
                (Some(a), Some(b)) => {
                    if younger {
                        a < b
                    } else {
                        a > b
                    }
                }
            };
            let words = vec![
                ("su", s(&su.name)),
                ("strictId", s(tab.name(strict_id))),
                ("eqId", s(tab.name(eq_id))),
                ("strict", bound_word(younger, true)),
                ("eq", bound_word(younger, false)),
            ];
            if strict_wins {
                if younger {
                    su.y_eq = Some(strict_id);
                    su.y_strict = true;
                    su.set(K_YS);
                } else {
                    su.o_eq = Some(strict_id);
                    su.o_strict = true;
                    su.set(K_OS);
                }
                details.push(Tx::K("validation:import.boundStrictKept", words));
            } else {
                details.push(Tx::K("validation:import.boundEqKept", words));
            }
        }
        out.findings.push(finding_d("warning", "period-bound-double", "dropped", count_only("validation:import.periodBoundDouble", clash.len()), details));
    }

    // ── Stufe 2: Referenzen & Constraints ───────────────────────────────
    let mut sus = dedupe(sus, |x| x.id, |x| x.name.clone(), "validation:import.labelSus", out);
    let mut su_names: Vec<String> = vec![String::new(); n_su];
    let mut su_at: Vec<usize> = vec![0; n_su];
    for (i, su) in sus.iter().enumerate() {
        su_names[su.id as usize] = su.name.clone();
        su_at[su.id as usize] = i;
    }
    let names = Names { tab, su: su_names };
    let is_su = |id: Sym| (id as usize) < n_su;
    let su_label = |id: Sym| -> Tx {
        if is_su(id) {
            s(names.of(id))
        } else {
            Tx::K("validation:unknownSu", vec![("id", s(tab.name(id)))])
        }
    };

    let edges = dedupe(edges, |e| e.id, |e| tab.name(e.id).to_string(), "validation:import.labelEdges", out);
    let mut dropped_edges: Vec<Tx> = Vec::new();
    let mut edges: Vec<Edge> = edges
        .into_iter()
        .filter(|e| {
            let ok = is_su(e.from) && is_su(e.to);
            if !ok {
                dropped_edges.push(Tx::C(vec![su_label(e.from), s(" → "), su_label(e.to)]));
            }
            ok
        })
        .collect();
    if !dropped_edges.is_empty() {
        out.findings.push(finding_d("error", "edge-missing-endpoint", "dropped", count_only("validation:import.edgeMissingEndpoint", dropped_edges.len()), dropped_edges));
    }

    // Gruppen: Mitglieder, eine Gruppe je SU, eine Mutter je Untergruppe, Wald.
    let mut groups = dedupe(groups, |g| g.id, |g| g.name.clone(), "validation:import.labelGroups", out);
    let group_at: HashMap<Sym, usize> = groups.iter().enumerate().map(|(i, g)| (g.id, i)).collect();
    let group_names: Vec<String> = groups.iter().map(|g| g.name.clone()).collect();
    {
        let mut removed: Vec<Tx> = Vec::new();
        let mut multi: Vec<Tx> = Vec::new();
        let mut owner: Vec<u32> = vec![NONE; n_su];
        for (gi, g) in groups.iter_mut().enumerate() {
            let mut members: Vec<Sym> = Vec::with_capacity(g.members.len());
            for &m in &g.members {
                if !is_su(m) {
                    removed.push(Tx::K("validation:import.memberIn", vec![("member", s(tab.name(m))), ("owner", s(&g.name))]));
                    continue;
                }
                let first = owner[m as usize];
                if first != NONE {
                    multi.push(Tx::K("validation:import.keptIn", vec![("su", su_label(m)), ("dropped", s(&g.name)), ("kept", s(&group_names[first as usize]))]));
                    continue;
                }
                owner[m as usize] = gi as u32;
                members.push(m);
            }
            g.members = members;
        }
        if !removed.is_empty() {
            out.findings.push(finding_d("warning", "group-member-missing", "cleared", count_only("validation:import.groupMemberMissing", removed.len()), removed));
        }
        if !multi.is_empty() {
            out.findings.push(finding_d("error", "multi-group", "cleared", count_only("validation:import.multiGroup", multi.len()), multi));
        }

        let mut removed_subrefs: Vec<Tx> = Vec::new();
        let mut multi_parent: Vec<Tx> = Vec::new();
        let mut has_parent: HashMap<Sym, usize> = HashMap::new();
        for (gi, g) in groups.iter_mut().enumerate() {
            let Sub::Here(Some(list)) = &g.sub else { continue };
            let mut subs: Vec<Sym> = Vec::with_capacity(list.len());
            for &sub in list {
                if !group_at.contains_key(&sub) || sub == g.id {
                    removed_subrefs.push(Tx::K("validation:import.subRef", vec![("parent", s(&g.name)), ("child", s(tab.name(sub)))]));
                    continue;
                }
                if let Some(&first) = has_parent.get(&sub) {
                    multi_parent.push(Tx::K(
                        "validation:import.keptUnder",
                        vec![("child", s(&group_names[group_at[&sub]])), ("dropped", s(&g.name)), ("kept", s(&group_names[first]))],
                    ));
                    continue;
                }
                has_parent.insert(sub, gi);
                subs.push(sub);
            }
            g.sub = Sub::Here(if subs.is_empty() { None } else { Some(subs) });
        }
        if !removed_subrefs.is_empty() {
            out.findings.push(finding_d("warning", "subgroup-missing", "cleared", count_only("validation:import.subgroupMissing", removed_subrefs.len()), removed_subrefs));
        }
        if !multi_parent.is_empty() {
            out.findings.push(finding_d("error", "multi-parent", "cleared", count_only("validation:import.multiParent", multi_parent.len()), multi_parent));
        }

        // Wald: nach „eine Mutter" kann ein Zyklus nur ein Ring sein — aufwärts
        // laufen und den schließenden Link kappen. Die Schlüssel sind TEXT.
        let mut parent_of: HashMap<Sym, Sym> = HashMap::new();
        for g in &groups {
            for &sub in g.sub.list() {
                parent_of.insert(sub, g.id);
            }
        }
        let link_key = |parent: Sym, child: Sym| format!("{}→{}", tab.name(parent), tab.name(child));
        let mut cut_links: Vec<String> = Vec::new();
        let mut cut_set: HashSet<String> = HashSet::new();
        for g in &groups {
            let mut path: HashSet<Sym> = HashSet::from([g.id]);
            let mut cur = parent_of.get(&g.id).copied();
            let mut prev = g.id;
            while let Some(c) = cur {
                if path.contains(&c) {
                    let key = link_key(c, prev);
                    if cut_set.insert(key.clone()) {
                        cut_links.push(key);
                    }
                    break;
                }
                path.insert(c);
                prev = c;
                cur = parent_of.get(&c).copied();
            }
        }
        if !cut_links.is_empty() {
            for g in &mut groups {
                let kept: Vec<Sym> = g.sub.list().iter().copied().filter(|&sub| !cut_set.contains(&link_key(g.id, sub))).collect();
                let value = if kept.is_empty() { None } else { Some(kept) };
                g.sub = match g.sub {
                    Sub::Here(_) => Sub::Here(value),
                    _ => Sub::End(value),
                };
            }
            let group_name_of = |text: &str| -> String {
                match tab.get(text).and_then(|id| group_at.get(&id)) {
                    Some(&i) => group_names[i].clone(),
                    None => text.to_string(),
                }
            };
            let details: Vec<Tx> = cut_links
                .iter()
                .map(|l| {
                    // `const [p, c] = l.split('→')`
                    let mut parts = l.split('→');
                    let p = parts.next().unwrap_or("");
                    let c = parts.next().unwrap_or("");
                    Tx::K("validation:import.link", vec![("from", Tx::S(group_name_of(p))), ("to", Tx::S(group_name_of(c)))])
                })
                .collect();
            out.findings.push(finding_d("error", "group-cycle", "cleared", count_only("validation:import.groupCycle", cut_links.len()), details));
        }
    }

    // Perioden: Mitglieder, eine Periode je SU, Unter-Perioden.
    let mut member_iter = period_members.into_iter();
    let periods_with: Vec<(Period, Vec<Sym>)> = periods.drain(..).map(|p| (p, member_iter.next().expect("gleich lang"))).collect();
    let periods_with = dedupe(periods_with, |p| p.0.id, |p| p.0.name.clone(), "validation:import.labelPeriods", out);
    let (mut periods, raw_members): (Vec<Period>, Vec<Vec<Sym>>) = periods_with.into_iter().unzip();
    let period_at: HashMap<Sym, usize> = periods.iter().enumerate().map(|(i, p)| (p.id, i)).collect();
    let period_names: Vec<String> = periods.iter().map(|p| p.name.clone()).collect();
    let mut members_refs: Vec<Vec<Sym>> = Vec::with_capacity(periods.len());
    {
        let mut removed: Vec<Tx> = Vec::new();
        let mut multi: Vec<Tx> = Vec::new();
        let mut owner: Vec<u32> = vec![NONE; n_su];
        for (pi, list) in raw_members.iter().enumerate() {
            let p_name = &period_names[pi];
            let mut members: Vec<Sym> = Vec::with_capacity(list.len());
            for &m in list {
                if !is_su(m) {
                    removed.push(Tx::K("validation:import.memberIn", vec![("member", s(tab.name(m))), ("owner", s(p_name))]));
                    continue;
                }
                let first = owner[m as usize];
                if first != NONE {
                    multi.push(Tx::K("validation:import.keptIn", vec![("su", su_label(m)), ("dropped", s(p_name)), ("kept", s(&period_names[first as usize]))]));
                    continue;
                }
                owner[m as usize] = pi as u32;
                members.push(m);
            }
            members_refs.push(members);
        }
        if !removed.is_empty() {
            out.findings.push(finding_d("warning", "period-member-missing", "cleared", count_only("validation:import.periodMemberMissing", removed.len()), removed));
        }
        if !multi.is_empty() {
            out.findings.push(finding_d("error", "multi-period", "cleared", count_only("validation:import.multiPeriod", multi.len()), multi));
        }

        let mut bad_sub_refs: Vec<Tx> = Vec::new();
        let mut phase_multi_parent: Vec<Tx> = Vec::new();
        let mut phase_self_parent: Vec<Tx> = Vec::new();
        let mut parent_claimed: HashMap<Sym, usize> = HashMap::new();
        for (pi, p) in periods.iter_mut().enumerate() {
            let Some(list) = &p.subs else { continue };
            let mut subs: Vec<Sym> = Vec::with_capacity(list.len());
            for &c in list {
                if c == p.id {
                    phase_self_parent.push(Tx::K("validation:q", vec![("v", s(&p.name))]));
                    continue;
                }
                let Some(&ci) = period_at.get(&c) else {
                    bad_sub_refs.push(Tx::K("validation:import.subRef", vec![("parent", s(&p.name)), ("child", s(tab.name(c)))]));
                    continue;
                };
                if let Some(&first) = parent_claimed.get(&c) {
                    phase_multi_parent.push(Tx::K(
                        "validation:import.keptUnder",
                        vec![("child", s(&period_names[ci])), ("dropped", s(&p.name)), ("kept", s(&period_names[first]))],
                    ));
                    continue;
                }
                parent_claimed.insert(c, pi);
                subs.push(c);
            }
            p.subs = Some(subs);
        }
        if !bad_sub_refs.is_empty() {
            out.findings.push(finding_d("warning", "period-subref-missing", "cleared", count_only("validation:import.periodSubrefMissing", bad_sub_refs.len()), bad_sub_refs));
        }
        if !phase_multi_parent.is_empty() {
            out.findings.push(finding_d("error", "period-multi-parent", "cleared", count_only("validation:import.periodMultiParent", phase_multi_parent.len()), phase_multi_parent));
        }
        if !phase_self_parent.is_empty() {
            out.findings.push(finding_d("error", "period-self-parent", "cleared", count_only("validation:import.periodSelfParent", phase_self_parent.len()), phase_self_parent));
        }
    }

    // ── Stufe 2b: Verknüpfte Subphasen ──────────────────────────────────
    {
        let mut taken: Vec<String> = Vec::new();
        let mut dropped: Vec<Tx> = Vec::new();
        let mut link: Vec<usize> = Vec::new();
        {
            let tree = tree_in(tab, &periods);
            let built = chrono::build(&tree)?;
            let name = |id: Sym| -> &str {
                match period_at.get(&id) {
                    Some(&i) => &period_names[i],
                    None => tab.name(id),
                }
            };
            for raw in &raw_linked {
                let Some((a, b)) = raw else {
                    dropped.push(k0("validation:import.linkEntryInvalid"));
                    continue;
                };
                let known = |x: &Option<Sym>| x.is_some_and(|id| period_at.contains_key(&id));
                if !known(a) || !known(b) {
                    let label = |x: &Option<Sym>| s(x.map(name).unwrap_or("?"));
                    dropped.push(Tx::K("validation:import.linkUnknown", vec![("a", label(a)), ("b", label(b))]));
                    continue;
                }
                let (a, b) = (a.expect("bekannt"), b.expect("bekannt"));
                let from = if built.link_candidate(tab.name(a)) == Some(tab.name(b)) {
                    Some(a)
                } else if built.link_candidate(tab.name(b)) == Some(tab.name(a)) {
                    Some(b)
                } else {
                    None
                };
                let Some(from) = from else {
                    dropped.push(Tx::K("validation:import.linkNotAdjacent", vec![("a", s(name(a))), ("b", s(name(b)))]));
                    continue;
                };
                link.push(period_at[&from]);
                taken.push(format!("{} = {}", name(a), name(b)));
            }
        }
        for i in link {
            periods[i].linked = true;
        }
        if !taken.is_empty() {
            let list = format!("{}{}", taken.iter().take(5).map(String::as_str).collect::<Vec<_>>().join(", "), if taken.len() > 5 { " …" } else { "" });
            out.findings.push(finding_d(
                "info",
                "period-link-pairs",
                "kept",
                Tx::K("validation:import.linkPairs", vec![count(taken.len()), ("list", Tx::S(list))]),
                taken.into_iter().map(Tx::S).collect(),
            ));
        }
        if !dropped.is_empty() {
            out.findings.push(finding_d("warning", "period-link-invalid", "dropped", count_only("validation:import.linkInvalid", dropped.len()), dropped));
        }
        let tree = tree_in(tab, &periods);
        let after = chrono::build(&tree)?;
        let orphan: Vec<Tx> = periods.iter().filter(|p| p.linked && !after.has_link_next(tab.name(p.id))).map(|p| s(&p.name)).collect();
        if !orphan.is_empty() {
            out.findings.push(finding_d("info", "period-link-orphan", "kept", count_only("validation:import.linkOrphan", orphan.len()), orphan));
        }
    }
    let periods = periods;

    // ── Stufe 3: Topologie ──────────────────────────────────────────────
    // Der Perioden-Baum steht ab hier fest (die Stufen ändern nur Mitglieder).
    let tree = tree_in(tab, &periods);
    let built = chrono::build(&tree)?;
    let scale = built.chrono();

    let self_loops: Vec<Sym> = edges.iter().filter(|e| e.from == e.to).map(|e| e.from).collect();
    if !self_loops.is_empty() {
        edges.retain(|e| e.from != e.to);
        out.findings.push(finding(
            "error",
            "edge-self-loop",
            "dropped",
            Tx::K("validation:import.selfLoop", vec![count(self_loops.len()), ("names", name_list_str(self_loops.iter().map(|&id| names.of(id))))]),
        ));
    }
    let arrow_text = |from: Sym, to: Sym| format!("{} → {}", names.of(from), names.of(to));
    {
        let mut seen_pair = ArrowKeys::new(tab, arrow);
        let mut dupes: Vec<Tx> = Vec::new();
        edges.retain(|e| {
            if seen_pair.add(e.from, e.to) {
                true
            } else {
                dupes.push(Tx::S(arrow_text(e.from, e.to)));
                false
            }
        });
        if !dupes.is_empty() {
            out.findings.push(finding_d("warning", "edge-duplicate", "dropped", count_only("validation:import.edgeDuplicate", dupes.len()), dupes));
        }
    }

    // Zyklen
    let pairs_of = |edges: &[Edge]| -> Vec<(Sym, Sym)> { edges.iter().map(|e| (e.from, e.to)).collect() };
    let sccs = find_cycle_sccs(n_su, &pairs_of(&edges));
    if !sccs.is_empty() {
        let mut scc_of = vec![NONE; n_su];
        for (i, scc) in sccs.iter().enumerate() {
            for &id in scc {
                scc_of[id as usize] = i as u32;
            }
        }
        let in_scc = |e: &Edge| scc_of[e.from as usize] != NONE && scc_of[e.from as usize] == scc_of[e.to as usize];
        let cyclic: Vec<(Sym, Sym)> = edges.iter().filter(|e| in_scc(e)).map(|e| (e.from, e.to)).collect();
        let dropped_count = cyclic.len();
        let (first_period, _) = su_to_period(n_su, &members_refs, true);
        let spans = assigned_spans(&first_period, &periods, tab, &scale);
        let ctx = DatingCtx { names: &names, period_of: &first_period, periods: &periods, spans: &spans };
        edges.retain(|e| !in_scc(e));
        for (i, scc) in sccs.iter().enumerate().take(CYCLE_FINDINGS_MAX) {
            let inner: Vec<(Sym, Sym)> = cyclic.iter().copied().filter(|e| scc_of[e.0 as usize] == i as u32).collect();
            let facts = analyze_cycle(scc, &inner, &ctx, arrow);
            out.findings.push(Finding {
                severity: "error",
                code: "edge-cycle",
                resolution: Some("dropped"),
                message: Tx::K("validation:import.edgeCycle", vec![("names", name_list_str(scc.iter().map(|&id| names.of(id))))]),
                details: Some(inner.iter().map(|&(a, b)| Tx::S(arrow_text(a, b))).collect()),
                analysis: Some(Analysis::Cycle(facts)),
                late_resolution: false,
            });
        }
        if sccs.len() > CYCLE_FINDINGS_MAX {
            out.findings.push(Finding {
                severity: "error",
                code: "edge-cycle",
                resolution: Some("dropped"),
                message: Tx::K("validation:import.moreCycles", vec![count(sccs.len() - CYCLE_FINDINGS_MAX), ("dropped", Tx::N(dropped_count as i64))]),
                details: None,
                analysis: None,
                late_resolution: true,
            });
        }
    }
    let edges = edges;
    let edge_syms = pairs_of(&edges);
    let edge_strs: Vec<&str> = flat_strs(tab, edge_syms.iter().copied());
    let edge_ids: Vec<Id> = flat_ids(tab, edge_syms.iter().copied());
    let edge_triples: Vec<(&str, &str, &str)> = edges.iter().map(|e| (tab.name(e.id), tab.name(e.from), tab.name(e.to))).collect();

    // Redundanz (erlaubt — nur Info; bei sehr großen Graphen übersprungen)
    let mut raw_redundant: Option<HashSet<&str>> = None;
    if edges.len() <= REDUNDANCY_EDGE_CAP {
        let redundant: HashSet<&str> = transitive_redundancy(&edge_triples, false).into_iter().collect();
        if !redundant.is_empty() {
            let high = redundant.len() as f64 / edges.len() as f64 > 0.3;
            let message = count_only("validation:import.edgeRedundant", redundant.len());
            out.findings.push(finding(
                if high { "warning" } else { "info" },
                "edge-redundant",
                "kept",
                if high { Tx::C(vec![message, k0("validation:import.edgeRedundantHigh")]) } else { message },
            ));
        }
        raw_redundant = Some(redundant);
    }

    // Perioden-Topologie: jüngere SU darf keine ältere Periode tragen.
    let mut members_topo = members_refs;
    if !periods.is_empty() && !edges.is_empty() {
        let (last_period, order) = su_to_period(n_su, &members_topo, false);
        let spans = assigned_spans(&last_period, &periods, tab, &scale);
        let bounds = compute_bounds(n_su, &edge_syms, &spans, None);
        let mut violators: Vec<Sym> = Vec::new();
        let mut is_violator = vec![false; n_su];
        for &su in &order {
            let Some(&(younger, older)) = bounds.get(su) else { continue };
            let Some((lo, hi)) = spans[su as usize] else { continue };
            if younger.is_some_and(|y| hi < y) || older.is_some_and(|o| lo > o) {
                violators.push(su);
                is_violator[su as usize] = true;
            }
        }
        if !violators.is_empty() {
            let (first_period, _) = su_to_period(n_su, &members_topo, true);
            let first_spans = assigned_spans(&first_period, &periods, tab, &scale);
            let ctx = DatingCtx { names: &names, period_of: &first_period, periods: &periods, spans: &first_spans };
            let items = analyze_period_conflicts(&violators, &edge_syms, &ctx, n_su, arrow);
            for list in &mut members_topo {
                list.retain(|&m| !is_violator[m as usize]);
            }
            let details: Vec<Tx> = items
                .iter()
                .map(|it| {
                    let partners: Vec<Tx> = it
                        .conflicts
                        .iter()
                        .map(|c| {
                            Tx::K(
                                "validation:import.conflictPartner",
                                vec![("name", s(&c.name)), ("period", s(&c.period)), ("relation", k0(if c.below { "validation:relBelow" } else { "validation:relAbove" }))],
                            )
                        })
                        .collect();
                    Tx::K("validation:import.conflictDetail", vec![("name", s(&it.name)), ("period", s(&it.period)), ("list", Tx::J(partners, ", "))])
                })
                .collect();
            out.findings.push(Finding {
                severity: "error",
                code: "period-topology",
                resolution: Some("cleared"),
                message: Tx::K("validation:import.periodTopology", vec![count(violators.len()), ("names", name_list_str(violators.iter().map(|&id| names.of(id))))]),
                details: Some(details),
                analysis: Some(Analysis::Period(items)),
                late_resolution: false,
            });
        }
    }
    let members_topo = members_topo;

    // Perioden-SCHRANKEN-Attribute: unbekannte Perioden und Widersprüche entfernen.
    {
        let mut stripped: Vec<Tx> = Vec::new();
        for su in &mut sus {
            for younger in [true, false] {
                let (eq, strict) = if younger { (su.y_eq, su.y_strict) } else { (su.o_eq, su.o_strict) };
                let Some(pid) = eq else { continue };
                if period_at.contains_key(&pid) {
                    continue;
                }
                stripped.push(Tx::K("validation:import.boundRefDetail", vec![("su", s(&su.name)), ("bound", bound_word(younger, strict)), ("period", s(tab.name(pid)))]));
                if younger {
                    su.y_eq = None;
                    su.y_strict = false;
                    su.del(K_Y);
                    su.del(K_YS);
                } else {
                    su.o_eq = None;
                    su.o_strict = false;
                    su.del(K_O);
                    su.del(K_OS);
                }
            }
        }
        if !stripped.is_empty() {
            out.findings.push(finding_d("warning", "period-bound-ref", "cleared", count_only("validation:import.periodBoundRef", stripped.len()), stripped));
        }
        if !periods.is_empty() {
            let (last_period, _) = su_to_period(n_su, &members_topo, false);
            let spans = assigned_spans(&last_period, &periods, tab, &scale);
            // `intrinsicPeriodBounds(sus, chrono)`: SU → (min, max).
            let mut intrinsic: OrdMap<Pair> = OrdMap::default();
            for su in &sus {
                let max = scale.bound_slot(true, su.y_eq.map(|p| tab.name(p)), su.y_strict);
                let min = scale.bound_slot(false, su.o_eq.map(|p| tab.name(p)), su.o_strict);
                if min.is_none() && max.is_none() {
                    continue;
                }
                intrinsic.set(su.id, (min, max));
            }
            let bounds = compute_bounds(n_su, &edge_syms, &spans, Some(&intrinsic));
            let mut conflicted: Vec<String> = Vec::new();
            for su in &mut sus {
                if !su.has_bound() {
                    continue;
                }
                let b = bounds.get(su.id).copied().unwrap_or((None, None));
                let min_i = b.0.unwrap_or(0);
                let max_i = b.1.unwrap_or(scale.slot_count() - 1);
                let bad = min_i > max_i || spans[su.id as usize].is_some_and(|(lo, hi)| hi < min_i || lo > max_i);
                if !bad {
                    continue;
                }
                conflicted.push(su.name.clone());
                su.y_eq = None;
                su.o_eq = None;
                su.y_strict = false;
                su.o_strict = false;
                for key in [K_Y, K_O, K_YS, K_OS] {
                    su.del(key);
                }
            }
            if !conflicted.is_empty() {
                out.findings.push(finding(
                    "warning",
                    "period-bound-conflict",
                    "cleared",
                    Tx::K("validation:import.periodBoundConflict", vec![("names", name_list_str(conflicted.iter().map(String::as_str)))]),
                ));
            }
        }
    }
    let sus = sus;
    let sus_wire = sus_in(tab, &sus);
    let pk_strs: Vec<&str> = periods.iter().map(|p| tab.name(p.id)).collect();
    let pk_ids: Vec<Id> = periods.iter().map(|p| idc(tab, p.id)).collect();
    let pair_text = |a: Sym, sep: &str, b: Sym| format!("{}{}{}", names.of(a), sep, names.of(b));
    let path_text = |path: &Option<Vec<&str>>| -> Option<Tx> {
        path.as_ref().map(|p| {
            let joined = p.iter().map(|x| names.of(tab.sym(x))).collect::<Vec<_>>().join(" → ");
            Tx::K("validation:path", vec![("path", Tx::S(joined))])
        })
    };

    // ── Stufe 3b: Gleichsetzungen ───────────────────────────────────────
    let mut same_as: Vec<(Sym, Sym, Sym)> = Vec::new();
    if shape.same_as.len() > LIMIT_SUS {
        out.findings.push(finding("error", "same-as-limit", "dropped", k0("validation:import.sameAsLimit")));
    } else if !shape.same_as.is_empty() {
        let mut invalid = 0;
        let mut missing: Vec<Tx> = Vec::new();
        let mut duplicates: Vec<Tx> = Vec::new();
        let mut conflicts: Vec<Tx> = Vec::new();
        let mut accepted_flat: Vec<&str> = Vec::new();
        let mut seen_ids: HashSet<Sym> = HashSet::new();
        for raw in &raw_same_as {
            let Some((Some(id), Some(a), Some(b))) = *raw else {
                invalid += 1;
                continue;
            };
            if a == b || seen_ids.contains(&id) {
                invalid += 1;
                continue;
            }
            if !is_su(a) || !is_su(b) {
                missing.push(Tx::S(pair_text(a, " / ", b)));
                continue;
            }
            let check = can_add_same_as_pair(&accepted_flat, &edge_strs, tab.name(a), tab.name(b));
            if !check.valid {
                if check.reason == Some("duplicate") {
                    duplicates.push(Tx::S(pair_text(a, " = ", b)));
                    continue;
                }
                let label = Tx::S(pair_text(a, " = ", b));
                conflicts.push(match path_text(&check.path) {
                    Some(p) => Tx::C(vec![label, p]),
                    None => label,
                });
                continue;
            }
            seen_ids.insert(id);
            accepted_flat.push(tab.name(a));
            accepted_flat.push(tab.name(b));
            same_as.push((id, a, b));
        }
        if invalid > 0 {
            out.findings.push(finding("error", "same-as-invalid", "dropped", count_only("validation:import.sameAsInvalid", invalid)));
        }
        if !missing.is_empty() {
            out.findings.push(finding_d("warning", "same-as-missing-su", "dropped", count_only("validation:import.sameAsMissingSu", missing.len()), missing));
        }
        if !duplicates.is_empty() {
            out.findings.push(finding_d("info", "same-as-duplicate", "dropped", count_only("validation:import.sameAsDuplicate", duplicates.len()), duplicates));
        }
        if !conflicts.is_empty() {
            let n = conflicts.len();
            out.findings.push(finding("error", "same-as-chronological", "dropped", Tx::K("validation:import.sameAsChronological", vec![count(n), ("names", name_list(conflicts))])));
        }
    }
    let same_as = same_as;
    let same_strs: Vec<&str> = flat_strs(tab, same_as.iter().map(|p| (p.1, p.2)));
    let same_ids: Vec<Id> = flat_ids(tab, same_as.iter().map(|p| (p.1, p.2)));

    // ── Stufe 3b'': erst durch die Gleichsetzung redundante Relationen ──
    if !same_as.is_empty() {
        let su_order: Vec<&str> = sus.iter().map(|x| tab.name(x.id)).collect();
        let rep_flat = build_same_as_rep(&same_strs, Some(&su_order));
        let mut rep: Vec<u32> = vec![NONE; n_su];
        for p in rep_flat.chunks_exact(2) {
            rep[tab.sym(p[0]) as usize] = tab.sym(p[1]);
        }
        let raw: HashSet<&str> = match raw_redundant.take() {
            Some(r) => r,
            None => transitive_redundancy(&edge_triples, false).into_iter().collect(),
        };
        let class: HashSet<&str> = if rep_flat.is_empty() {
            raw.clone()
        } else {
            let rep_of = |id: Sym| if rep[id as usize] == NONE { id } else { rep[id as usize] };
            let mapped: Vec<(&str, &str, &str)> = edges.iter().map(|e| (tab.name(e.id), tab.name(rep_of(e.from)), tab.name(rep_of(e.to)))).collect();
            transitive_redundancy(&mapped, true).into_iter().collect()
        };
        let only_by_class: Vec<&Edge> = edges.iter().filter(|e| class.contains(tab.name(e.id)) && !raw.contains(tab.name(e.id))).collect();
        if !only_by_class.is_empty() {
            // Mitglieder je Vertreter in SU-Reihenfolge.
            let mut members: Vec<Vec<Sym>> = vec![Vec::new(); n_su];
            for su in &sus {
                let r = if rep[su.id as usize] == NONE { su.id } else { rep[su.id as usize] };
                members[r as usize].push(su.id);
            }
            let class_label = |id: Sym| -> Tx {
                let r = rep[id as usize];
                if r == NONE {
                    return s(names.of(id));
                }
                let list = &members[r as usize];
                let ids: &[Sym] = if list.is_empty() { std::slice::from_ref(&id) } else { list };
                Tx::So(ids.iter().map(|&m| names.of(m).to_string()).collect(), "=")
            };
            let pairs: Vec<String> = only_by_class.iter().map(|e| arrow_text(e.from, e.to)).collect();
            let lines: Vec<Tx> = only_by_class
                .iter()
                .zip(&pairs)
                .map(|(e, pair)| Tx::C(vec![Tx::S(format!("{pair}  (")), class_label(e.from), s(" → "), class_label(e.to), s(")")]))
                .collect();
            out.findings.push(finding_d(
                "info",
                "same-as-redundant-relations",
                "kept",
                Tx::K("validation:import.sameAsRedundantRelations", vec![count(only_by_class.len()), ("names", name_list_str(pairs.iter().map(String::as_str)))]),
                lines,
            ));
        }
    }

    // ── Stufe 3b': Perioden über Gleichsetzungen hinweg ─────────────────
    let mut members_cur = members_topo.clone();
    if !same_as.is_empty() && !periods.is_empty() {
        let pm = member_ids(tab, &members_cur);
        let world = SapRef { sus: &sus_wire, e: &edge_ids, pk: &pk_ids, pm: &pm, s: &same_ids, z: &[] };
        let found = same_as_periods::find(&world, &scale)?;
        if let Some(found) = found.filter(|f| f.len() > 0) {
            let (first_period, _) = su_to_period(n_su, &members_cur, true);
            let period_name = |pid: &str| -> String {
                match tab.get(pid).and_then(|p| period_at.get(&p)) {
                    Some(&i) => period_names[i].clone(),
                    None => pid.to_string(),
                }
            };
            let table = out.sap.len();
            let mut drop: Vec<Sym> = Vec::new();
            let mut is_dropped = vec![false; tab.names.len()];
            let mut items: Vec<PcItem> = Vec::new();
            for i in 0..found.len() {
                let culprits = found.culprits(i);
                let assignments = found.assignments(i);
                let witnesses = found.witnesses(i);
                for &id_str in &culprits {
                    let id = tab.sym(id_str);
                    if !is_dropped[id as usize] {
                        is_dropped[id as usize] = true;
                        drop.push(id);
                    }
                    let name = names.of(id).to_string();
                    let own = first_period.get(id as usize).copied().unwrap_or(NONE);
                    let message = || Tx::Sm(table, i);
                    let suggestion = if found.is_disjoint(i) {
                        let others: Vec<Tx> = assignments
                            .iter()
                            .filter(|a| a.0 != id_str)
                            .map(|a| Tx::K("validation:import.sameAsPeriodItem", vec![("name", s(names.of(tab.sym(a.0)))), ("period", Tx::S(period_name(a.1)))]))
                            .collect();
                        Tx::C(vec![
                            Tx::K("validation:import.sameAsPeriodSuggestDisjoint", vec![("message", message()), ("name", s(&name))]),
                            if others.is_empty() { s(".") } else { Tx::K("validation:import.sameAsPeriodMatching", vec![("list", Tx::J(others, ", "))]) },
                        ])
                    } else {
                        Tx::K("validation:import.sameAsPeriodSuggestRelation", vec![("message", message()), ("name", s(&name))])
                    };
                    items.push(PcItem {
                        su_id: id_str.to_string(),
                        name,
                        period: if own == NONE { "—".to_string() } else { period_names[own as usize].clone() },
                        conflicts: witnesses
                            .iter()
                            .map(|w| PcConflict { id: w.0.to_string(), name: names.of(tab.sym(w.0)).to_string(), period: period_name(w.1), below: w.2, direct: false })
                            .collect(),
                        suggestion,
                    });
                }
            }
            let details: Vec<Tx> = (0..found.len()).map(|i| Tx::Sm(table, i)).collect();
            out.sap.push(found.wire_json(None)?);
            out.findings.push(Finding {
                severity: "error",
                code: "same-as-period-conflict",
                resolution: Some("cleared"),
                message: Tx::K("validation:import.sameAsPeriodConflict", vec![count(drop.len()), ("names", name_list_str(drop.iter().map(|&id| names.of(id))))]),
                details: Some(details),
                analysis: Some(Analysis::Period(items)),
                late_resolution: false,
            });
            for list in &mut members_cur {
                list.retain(|&m| !is_dropped[m as usize]);
            }
        }
    }

    // ── Stufe 3c: Zeitgleichheiten ──────────────────────────────────────
    let mut contemporary: Vec<(Sym, Sym, Sym)> = Vec::new();
    if shape.contemporary.len() > LIMIT_SUS {
        out.findings.push(finding("error", "contemporary-limit", "dropped", k0("validation:import.contemporaryLimit")));
    } else if !shape.contemporary.is_empty() {
        let mut invalid = 0;
        let mut missing: Vec<Tx> = Vec::new();
        let mut duplicates: Vec<Tx> = Vec::new();
        let mut chrono_messages: Vec<Tx> = Vec::new();
        let mut period_conflicts: Vec<String> = Vec::new();
        let mut conflict_items: Vec<CcItem> = Vec::new();
        let mut bounds_conflicts: Vec<Tx> = Vec::new();
        let mut propagated_names: Vec<String> = Vec::new();
        let mut accepted_flat: Vec<&str> = Vec::new();
        let mut seen_ids: HashSet<Sym> = HashSet::new();
        // Skala der Übernahme-Prüfung: die FLACHE Perioden-Liste (jede Periode ein Slot).
        let flat_tree = BuildIn { ids: pk_ids.iter().map(|p| Id(p.0.clone())).collect(), sub: periods.iter().map(|_| Vec::new()).collect(), fl: vec![0; periods.len()], all: pk_ids.iter().map(|p| Id(p.0.clone())).collect() };
        let flat_built = chrono::build(&flat_tree)?;
        let flat_chrono = flat_built.chrono();
        // Schlüssel der Perioden-Konflikte des aktuellen Stands (Mitglieder + angenommene Paare), soweit bekannt.
        let mut known_keys: Option<HashSet<String>> = None;

        for raw in &raw_contemporary {
            let Some((Some(id), Some(a), Some(b))) = *raw else {
                invalid += 1;
                continue;
            };
            if a == b || seen_ids.contains(&id) {
                invalid += 1;
                continue;
            }
            if !is_su(a) || !is_su(b) {
                missing.push(Tx::S(pair_text(a, " / ", b)));
                continue;
            }
            let pm_strs = member_strs(tab, &members_cur);
            let check = can_add_contemporary_pair(&accepted_flat, &same_strs, &edge_strs, &pk_strs, &pm_strs, tab.name(a), tab.name(b));
            let pair_label = pair_text(a, " ≈ ", b);
            // Seite eines Konflikts: Zeitgleich-Klasse (Namen) + Periode der Klasse.
            let side = |su: Sym, pm: &[Vec<&str>]| -> CcSide {
                let cls = class_of(&accepted_flat, tab.name(su));
                let pid = period_of_members(&cls, &pk_strs, pm);
                CcSide { names: cls.iter().map(|x| names.of(tab.sym(x)).to_string()).collect(), period: pid.map(|p| period_names[period_at[&tab.sym(p)]].clone()) }
            };
            let pair_names = (names.of(a).to_string(), names.of(b).to_string());
            if !check.valid {
                match check.reason {
                    Some("duplicate") | Some("same-class") => duplicates.push(Tx::S(pair_label)),
                    Some("period-conflict") => {
                        period_conflicts.push(pair_label);
                        conflict_items.push(CcItem { a: side(a, &pm_strs), b: side(b, &pm_strs), pair: pair_names, blocked: None });
                    }
                    _ => {
                        let label = Tx::S(pair_label);
                        chrono_messages.push(match path_text(&check.path) {
                            Some(p) => Tx::C(vec![label, p]),
                            None => label,
                        });
                    }
                }
                continue;
            }
            let mut propagated_now: Vec<(usize, Sym)> = Vec::new();
            if let Some(prop) = &check.propagate {
                // Einseitige Zuweisung vervollständigen — nur, wenn die
                // Perioden-Topologie das für JEDEN Partner erlaubt.
                let target = prop.period_id;
                let su_ids: Vec<Sym> = prop.su_ids.iter().map(|x| tab.sym(x)).collect();
                let ok = if flat_chrono.undated.contains(target) {
                    true
                } else if let Some(&(t_lo, t_hi)) = flat_chrono.span.get(target) {
                    let (first_period, _) = su_to_period(n_su, &members_cur, true);
                    let spans = assigned_spans(&first_period, &periods, tab, &flat_chrono);
                    let bounds = compute_bounds(n_su, &edge_syms, &spans, None);
                    su_ids.iter().all(|&su| {
                        let b = bounds.get(su).copied().unwrap_or((None, None));
                        let min_i = b.0.unwrap_or(0);
                        let max_i = b.1.unwrap_or(flat_chrono.slot_count() - 1);
                        t_hi >= min_i && t_lo <= max_i
                    })
                } else {
                    false
                };
                if !ok {
                    period_conflicts.push(pair_label);
                    conflict_items.push(CcItem {
                        a: side(a, &pm_strs),
                        b: side(b, &pm_strs),
                        pair: pair_names,
                        blocked: Some(su_ids.iter().map(|&x| names.of(x).to_string()).collect()),
                    });
                    continue;
                }
                let pi = period_at[&tab.sym(target)];
                for &su in &su_ids {
                    if !members_cur[pi].contains(&su) {
                        members_cur[pi].push(su);
                        propagated_now.push((pi, su));
                    }
                }
            }
            if !periods.is_empty() {
                // Vorher/Nachher-Vergleich der Perioden-Konflikte. „Vorher"
                // trägt in der Vorlage schon die übernommenen Mitglieder
                // (dieselben Listen) — es unterscheidet sich nur das Paar.
                let pm = member_ids(tab, &members_cur);
                let z_before: Vec<Id> = accepted_flat.iter().map(|x| Id(Cow::Borrowed(*x))).collect();
                let mut z_after: Vec<Id> = accepted_flat.iter().map(|x| Id(Cow::Borrowed(*x))).collect();
                z_after.push(idc(tab, a));
                z_after.push(idc(tab, b));
                let saved = known_keys.take();
                let (old, earlier): (HashSet<String>, Option<HashSet<String>>) = match saved {
                    Some(keys) if propagated_now.is_empty() => (keys, None),
                    other => {
                        let before = SapRef { sus: &sus_wire, e: &edge_ids, pk: &pk_ids, pm: &pm, s: &same_ids, z: &z_before };
                        let keys = match same_as_periods::find(&before, &scale)? {
                            Some(f) => (0..f.len()).map(|i| f.key(i)).collect(),
                            None => HashSet::new(),
                        };
                        (keys, other)
                    }
                };
                let after = SapRef { sus: &sus_wire, e: &edge_ids, pk: &pk_ids, pm: &pm, s: &same_ids, z: &z_after };
                let found = same_as_periods::find(&after, &scale)?;
                let after_keys: Vec<String> = match &found {
                    Some(f) => (0..f.len()).map(|i| f.key(i)).collect(),
                    None => Vec::new(),
                };
                if let Some(fresh) = after_keys.iter().position(|k| !old.contains(k)) {
                    // Übernahme zurücknehmen, Paar verwerfen
                    let table = out.sap.len();
                    out.sap.push(found.as_ref().expect("Konflikt gefunden").wire_json(Some(fresh))?);
                    bounds_conflicts.push(Tx::C(vec![Tx::S(format!("{pair_label}: ")), Tx::Sm(table, 0)]));
                    let had_propagation = !propagated_now.is_empty();
                    for (pi, su) in propagated_now {
                        if let Some(at) = members_cur[pi].iter().position(|&m| m == su) {
                            members_cur[pi].remove(at);
                        }
                    }
                    known_keys = if had_propagation { earlier } else { Some(old) };
                    continue;
                }
                known_keys = Some(after_keys.into_iter().collect());
            }
            for (_, su) in propagated_now {
                propagated_names.push(names.of(su).to_string());
            }
            seen_ids.insert(id);
            accepted_flat.push(tab.name(a));
            accepted_flat.push(tab.name(b));
            contemporary.push((id, a, b));
        }

        if invalid > 0 {
            out.findings.push(finding("error", "contemporary-invalid", "dropped", count_only("validation:import.contemporaryInvalid", invalid)));
        }
        if !missing.is_empty() {
            out.findings.push(finding_d("warning", "contemporary-missing-su", "dropped", count_only("validation:import.contemporaryMissingSu", missing.len()), missing));
        }
        if !duplicates.is_empty() {
            out.findings.push(finding_d("info", "contemporary-duplicate", "dropped", count_only("validation:import.contemporaryDuplicate", duplicates.len()), duplicates));
        }
        if !chrono_messages.is_empty() {
            let n = chrono_messages.len();
            out.findings.push(finding(
                "error",
                "contemporary-chronological",
                "dropped",
                Tx::K("validation:import.contemporaryChronological", vec![count(n), ("names", name_list(chrono_messages))]),
            ));
        }
        if !period_conflicts.is_empty() {
            let side_text = |side: &CcSide| -> Tx {
                let joined = Tx::S(side.names.join(" = "));
                match &side.period {
                    Some(p) => Tx::K("validation:import.contemporaryConflictSideDated", vec![("names", joined), ("period", s(p))]),
                    None => Tx::K("validation:import.contemporaryConflictSideUndated", vec![("names", joined)]),
                }
            };
            let details: Vec<Tx> = conflict_items
                .iter()
                .map(|it| match &it.blocked {
                    Some(blocked) => Tx::K(
                        "validation:import.contemporaryConflictBlocked",
                        vec![("a", side_text(&it.a)), ("b", side_text(&it.b)), ("names", Tx::S(blocked.join(", ")))],
                    ),
                    None => Tx::K("validation:import.contemporaryConflictDetail", vec![("a", side_text(&it.a)), ("b", side_text(&it.b))]),
                })
                .collect();
            out.findings.push(Finding {
                severity: "error",
                code: "contemporary-period-conflict",
                resolution: Some("dropped"),
                message: Tx::K(
                    "validation:import.contemporaryPeriodConflict",
                    vec![count(period_conflicts.len()), ("names", name_list_str(period_conflicts.iter().map(String::as_str)))],
                ),
                details: Some(details),
                analysis: Some(Analysis::Contemporary(conflict_items)),
                late_resolution: false,
            });
        }
        if !bounds_conflicts.is_empty() {
            out.findings.push(finding_d("error", "contemporary-bounds-conflict", "dropped", count_only("validation:import.contemporaryBoundsConflict", bounds_conflicts.len()), bounds_conflicts));
        }
        if !propagated_names.is_empty() {
            out.findings.push(finding(
                "info",
                "contemporary-period-propagated",
                "kept",
                Tx::K("validation:import.contemporaryPropagated", vec![("names", name_list_str(propagated_names.iter().map(String::as_str)))]),
            ));
        }
    }
    let contemporary = contemporary;
    let members_final = members_cur;

    // ── Stufe 3d: Gruppenphasen ─────────────────────────────────────────
    let mut phases: Vec<Phase> = Vec::new();
    let mut gp_pairs: Vec<(Sym, Sym, Sym)> = Vec::new();
    if shape.group_phases.is_empty() {
        if !shape.gp_pairs.is_empty() {
            out.findings.push(finding("warning", "group-phase-contemporary-ref", "dropped", count_only("validation:import.gpContemporaryNoPhases", shape.gp_pairs.len())));
        }
    } else if shape.group_phases.len() > LIMIT_GROUPS || shape.gp_pairs.len() > LIMIT_GROUPS {
        out.findings.push(finding("error", "group-phase-limit", "dropped", k0("validation:import.gpLimit")));
    } else {
        // SUs einer Gruppe samt Untergruppen.
        let mut transitive: HashMap<Sym, Rc<HashSet<Sym>>> = HashMap::new();
        let mut sus_of_group = |gid: Sym| -> Rc<HashSet<Sym>> {
            if let Some(set) = transitive.get(&gid) {
                return set.clone();
            }
            let mut set: HashSet<Sym> = HashSet::new();
            let mut seen: HashSet<Sym> = HashSet::new();
            let mut stack = vec![gid];
            while let Some(cur) = stack.pop() {
                if !seen.insert(cur) {
                    continue;
                }
                let Some(&gi) = group_at.get(&cur) else { continue };
                set.extend(groups[gi].members.iter().copied());
                stack.extend(groups[gi].sub.list().iter().copied());
            }
            let set = Rc::new(set);
            transitive.insert(gid, set.clone());
            set
        };

        let mut invalid = 0;
        let mut replaced = 0;
        let mut no_group: Vec<Tx> = Vec::new();
        let mut foreign: Vec<Tx> = Vec::new();
        let mut multi: Vec<Tx> = Vec::new();
        let mut seen_ids: HashSet<Sym> = HashSet::new();
        let mut taken: HashSet<Sym> = HashSet::new();
        let assign_detail = |m: Sym, phase: &str| Tx::K("validation:import.gpAssignDetail", vec![("su", s(names.of(m))), ("phase", s(phase))]);
        for raw in raw_phases {
            let Some(raw) = raw else {
                invalid += 1;
                continue;
            };
            let (Some(id), Some(group_id)) = (raw.id, raw.group_id) else {
                invalid += 1;
                continue;
            };
            if raw.name.is_empty() || seen_ids.contains(&id) {
                invalid += 1;
                continue;
            }
            if !group_at.contains_key(&group_id) {
                no_group.push(Tx::K("validation:import.gpNoGroupDetail", vec![("name", s(&raw.given_name)), ("group", s(tab.name(group_id)))]));
                continue;
            }
            seen_ids.insert(id);
            let allowed = sus_of_group(group_id);
            let mut members: Vec<Sym> = Vec::new();
            for &m in &raw.members {
                if !allowed.contains(&m) {
                    foreign.push(assign_detail(m, &raw.name));
                    continue;
                }
                if !taken.insert(m) {
                    multi.push(assign_detail(m, &raw.name));
                    continue;
                }
                members.push(m);
            }
            let color = match raw.color {
                RawColor::Absent => None,
                RawColor::Replaced => {
                    replaced += 1;
                    None
                }
                RawColor::Ok(c) => Some(c),
            };
            phases.push(Phase {
                id,
                full_name: match raw.full_name {
                    Some(f) if !f.is_empty() && f != raw.name => Some(f),
                    _ => None,
                },
                name: raw.name,
                group_id,
                members,
                description: raw.description,
                color,
                visible_false: raw.visible_false,
            });
        }
        if invalid > 0 {
            out.findings.push(finding("error", "group-phase-invalid", "dropped", count_only("validation:import.gpInvalid", invalid)));
        }
        if !no_group.is_empty() {
            out.findings.push(finding_d("error", "group-phase-group-missing", "dropped", count_only("validation:import.gpGroupMissing", no_group.len()), no_group));
        }
        if !foreign.is_empty() {
            out.findings.push(finding_d("warning", "group-phase-member-foreign", "cleared", count_only("validation:import.gpMemberForeign", foreign.len()), foreign));
        }
        if !multi.is_empty() {
            out.findings.push(finding_d("error", "group-phase-multi", "cleared", count_only("validation:import.gpMulti", multi.len()), multi));
        }
        if replaced > 0 {
            out.findings.push(finding("warning", "color-replaced", "cleared", count_only("validation:import.gpColorReplaced", replaced)));
        }

        // Chronologie der Zuordnungen
        let mut world = WorldIn {
            e: flat_ids(tab, edge_syms.iter().copied()),
            s: flat_ids(tab, same_as.iter().map(|p| (p.1, p.2))),
            z: flat_ids(tab, contemporary.iter().map(|p| (p.1, p.2))),
            gi: phases.iter().map(|p| idc(tab, p.id)).collect(),
            gg: phases.iter().map(|p| idc(tab, p.group_id)).collect(),
            gm: phases.iter().map(|p| p.members.iter().map(|&m| idc(tab, m)).collect()).collect(),
            gc: Vec::new(),
            sus: Some(sus_in(tab, &sus)),
            t: Some(tree_in(tab, &periods)),
            pm: member_ids(tab, &members_final),
            anchor: None,
            inc: false,
            c: Vec::new(),
        };
        if has_conflict(&world)? {
            for list in &mut world.gm {
                list.clear();
            }
            let mut rejected: Vec<Tx> = Vec::new();
            for (i, p) in phases.iter_mut().enumerate() {
                let mut kept: Vec<Sym> = Vec::with_capacity(p.members.len());
                for &m in &p.members {
                    world.gm[i].push(idc(tab, m));
                    if has_conflict(&world)? {
                        world.gm[i].pop();
                        rejected.push(assign_detail(m, &p.name));
                    } else {
                        kept.push(m);
                    }
                }
                p.members = kept;
            }
            if !rejected.is_empty() {
                let n = rejected.len();
                let mut list: Vec<Tx> = vec![Tx::J(rejected.into_iter().take(8).collect(), ", ")];
                if n > 8 {
                    list.push(count_only("validation:moreCount", n - 8));
                }
                out.findings.push(finding("error", "group-phase-conflict", "cleared", Tx::K("validation:import.gpConflict", vec![count(n), ("list", Tx::C(list))])));
            } else {
                // Die Folge selbst (ohne Mitglieder) kann nicht widersprechen —
                // bleibt ein Widerspruch, kam er aus der Reihenfolge der Prüfung.
                out.findings.push(finding("warning", "group-phase-conflict", "kept", k0("validation:import.gpConflictWhole")));
            }
        }

        // Zeitgleich gesetzte Gruppenphasen
        let phase_at: HashMap<Sym, usize> = phases.iter().enumerate().map(|(i, p)| (p.id, i)).collect();
        let mut bad_pairs = 0;
        let mut pair_conflicts: Vec<Tx> = Vec::new();
        let mut seen_pairs: HashSet<String> = HashSet::new();
        let mut seen_pair_ids: HashSet<Sym> = HashSet::new();
        for raw in &raw_gp_pairs {
            let Some((Some(id), Some(a), Some(b))) = *raw else {
                bad_pairs += 1;
                continue;
            };
            let (Some(&pa), Some(&pb)) = (phase_at.get(&a), phase_at.get(&b)) else {
                bad_pairs += 1;
                continue;
            };
            if a == b || seen_pair_ids.contains(&id) {
                bad_pairs += 1;
                continue;
            }
            // `a < b ? `${a}|${b}` : `${b}|${a}`` — Vergleich nach UTF-16-Einheiten.
            let (an, bn) = (tab.name(a), tab.name(b));
            let key = if js_cmp(an, bn).is_lt() { format!("{an}|{bn}") } else { format!("{bn}|{an}") };
            if seen_pairs.contains(&key) {
                continue;
            }
            let label = Tx::K("validation:import.gpPairLabel", vec![("a", s(&phases[pa].name)), ("b", s(&phases[pb].name))]);
            let mut conflict = phases[pa].group_id == phases[pb].group_id;
            if !conflict {
                world.gc.push(idc(tab, a));
                world.gc.push(idc(tab, b));
                conflict = has_conflict(&world)?;
                if conflict {
                    world.gc.pop();
                    world.gc.pop();
                }
            }
            if conflict {
                pair_conflicts.push(label);
                continue;
            }
            seen_pairs.insert(key);
            seen_pair_ids.insert(id);
            gp_pairs.push((id, a, b));
        }
        if bad_pairs > 0 {
            out.findings.push(finding("warning", "group-phase-contemporary-ref", "dropped", count_only("validation:import.gpContemporaryRef", bad_pairs)));
        }
        if !pair_conflicts.is_empty() {
            let n = pair_conflicts.len();
            let mut list: Vec<Tx> = vec![Tx::J(pair_conflicts.into_iter().take(8).collect(), ", ")];
            if n > 8 {
                list.push(s(" …"));
            }
            out.findings.push(finding(
                "error",
                "group-phase-contemporary-conflict",
                "dropped",
                Tx::K("validation:import.gpContemporaryConflict", vec![count(n), ("list", Tx::C(list))]),
            ));
        }
        if !gp_pairs.is_empty() {
            out.findings.push(finding("info", "group-phase-contemporary-not-drawn", "kept", count_only("validation:import.gpContemporaryNotDrawn", gp_pairs.len())));
        }
    }

    // ── Stufe 4: weiche Warnungen (auf dem Stand nach der Topologie) ────
    {
        let mut connected = vec![false; n_su];
        for &(from, to) in &edge_syms {
            connected[from as usize] = true;
            connected[to as usize] = true;
        }
        let orphans = sus.iter().filter(|x| !connected[x.id as usize]).count();
        if orphans > 0 && !edges.is_empty() {
            out.findings.push(finding("info", "su-orphan", "kept", count_only("validation:import.suOrphan", orphans)));
        }

        let mut name_at: HashMap<&str, usize> = HashMap::new();
        let mut name_count: Vec<(&str, usize)> = Vec::new();
        for su in &sus {
            match name_at.get(su.name.as_str()) {
                Some(&i) => name_count[i].1 += 1,
                None => {
                    name_at.insert(&su.name, name_count.len());
                    name_count.push((&su.name, 1));
                }
            }
        }
        let dup_names: Vec<&str> = name_count.iter().filter(|e| e.1 > 1).map(|e| e.0).collect();
        if !dup_names.is_empty() {
            out.findings.push(finding(
                "warning",
                "su-duplicate-name",
                "kept",
                Tx::K("validation:import.suDuplicateName", vec![count(dup_names.len()), ("names", name_list_str(dup_names.iter().copied()))]),
            ));
        }

        let empty_groups = groups.iter().filter(|g| g.members.is_empty() && g.sub.list().is_empty()).count();
        if empty_groups > 0 {
            out.findings.push(finding("info", "group-empty", "kept", count_only("validation:import.groupEmpty", empty_groups)));
        }
        let empty_periods = members_topo.iter().filter(|m| m.is_empty()).count();
        if empty_periods > 0 {
            out.findings.push(finding("info", "period-empty", "kept", count_only("validation:import.periodEmpty", empty_periods)));
        }

        // Eingeschlossene SUs ohne Zuweisung: auf einem Weg zwischen zwei
        // Mitgliedern DERSELBEN Periode.
        let mut assigned = vec![false; n_su];
        let mut any_assigned = false;
        for list in &members_topo {
            for &m in list {
                assigned[m as usize] = true;
                any_assigned = true;
            }
        }
        if any_assigned {
            let mut succ: Vec<Vec<Sym>> = vec![Vec::new(); n_su];
            let mut pred: Vec<Vec<Sym>> = vec![Vec::new(); n_su];
            for &(from, to) in &edge_syms {
                succ[from as usize].push(to);
                pred[to as usize].push(from);
            }
            // `reach(seed, adj)`: Besuchte in Einfüge-Reihenfolge, dazu die Marken.
            let reach = |seed: &[Sym], adj: &[Vec<Sym>]| -> (Vec<Sym>, Vec<bool>) {
                let mut seen = vec![false; n_su];
                let mut order: Vec<Sym> = Vec::new();
                for &x in seed {
                    if !seen[x as usize] {
                        seen[x as usize] = true;
                        order.push(x);
                    }
                }
                let mut stack: Vec<Sym> = seed.to_vec();
                while let Some(cur) = stack.pop() {
                    for &nx in &adj[cur as usize] {
                        if seen[nx as usize] {
                            continue;
                        }
                        seen[nx as usize] = true;
                        order.push(nx);
                        stack.push(nx);
                    }
                }
                (order, seen)
            };
            let mut trapped: Vec<(Sym, usize)> = Vec::new();
            let mut is_trapped = vec![false; n_su];
            for (pi, list) in members_topo.iter().enumerate() {
                if list.len() < 2 {
                    continue;
                }
                let (down, _) = reach(list, &succ);
                let (_, up) = reach(list, &pred);
                for id in down {
                    let i = id as usize;
                    if !up[i] || assigned[i] || is_trapped[i] {
                        continue;
                    }
                    is_trapped[i] = true;
                    trapped.push((id, pi));
                }
            }
            // Schranken zählen als „teilweise übernommen".
            let mut without_bound: Vec<Tx> = Vec::new();
            let mut with_bound: Vec<&str> = Vec::new();
            for &(id, pi) in &trapped {
                if sus[su_at[id as usize]].has_bound() {
                    with_bound.push(names.of(id));
                } else {
                    without_bound.push(Tx::K("validation:import.trappedItem", vec![("name", s(names.of(id))), ("period", s(&period_names[pi]))]));
                }
            }
            if !without_bound.is_empty() {
                let n = without_bound.len();
                out.findings.push(finding(
                    "warning",
                    "period-trapped-unassigned",
                    "kept",
                    Tx::K("validation:import.trappedUnassigned", vec![count(n), ("names", name_list(without_bound))]),
                ));
            }
            if !with_bound.is_empty() {
                out.findings.push(finding(
                    "info",
                    "period-trapped-bounded",
                    "kept",
                    Tx::K("validation:import.trappedBounded", vec![count(with_bound.len()), ("names", name_list_str(with_bound.iter().copied()))]),
                ));
            }
        }
    }

    // ── der bereinigte Snapshot ─────────────────────────────────────────
    let mut c = String::with_capacity(64 * (sus.len() + edges.len()) + 256);
    c.push('{');
    w_key(&mut c, "id");
    w_str(&mut c, &shape.id);
    w_key(&mut c, "name");
    w_str(&mut c, &shape.name);
    w_key(&mut c, "sus");
    c.push('[');
    for (i, su) in sus.iter().enumerate() {
        if i > 0 {
            c.push(',');
        }
        w_su(&mut c, tab, su);
    }
    c.push(']');
    w_key(&mut c, "edges");
    c.push('[');
    for (i, e) in edges.iter().enumerate() {
        if i > 0 {
            c.push(',');
        }
        c.push('{');
        w_key(&mut c, "id");
        w_str(&mut c, tab.name(e.id));
        w_key(&mut c, "from");
        w_str(&mut c, tab.name(e.from));
        w_key(&mut c, "to");
        w_str(&mut c, tab.name(e.to));
        if let Some(l) = &e.label {
            w_key(&mut c, "label");
            w_str(&mut c, l);
        }
        c.push('}');
    }
    c.push(']');
    w_key(&mut c, "groups");
    c.push('[');
    for (i, g) in groups.iter().enumerate() {
        if i > 0 {
            c.push(',');
        }
        if w_group(&mut c, tab, g) {
            out.undefined_subgroups = true;
        }
    }
    c.push(']');
    w_key(&mut c, "periods");
    c.push('[');
    for (i, p) in periods.iter().enumerate() {
        if i > 0 {
            c.push(',');
        }
        c.push('{');
        w_key(&mut c, "id");
        w_str(&mut c, tab.name(p.id));
        w_key(&mut c, "name");
        w_str(&mut c, &p.name);
        w_key(&mut c, "color");
        w_str(&mut c, &p.color);
        w_key(&mut c, "members");
        w_syms(&mut c, tab, &members_final[i]);
        if let Some(d) = &p.description {
            w_key(&mut c, "description");
            w_str(&mut c, d);
        }
        if let Some(subs) = &p.subs {
            w_key(&mut c, "subPeriodIds");
            w_syms(&mut c, tab, subs);
        }
        if p.undated {
            w_key(&mut c, "undated");
            c.push_str("true");
        }
        if p.linked {
            w_key(&mut c, "linkedToNext");
            c.push_str("true");
        }
        c.push('}');
    }
    c.push(']');
    w_key(&mut c, "sameAs");
    w_pairs(&mut c, tab, &same_as);
    w_key(&mut c, "contemporary");
    w_pairs(&mut c, tab, &contemporary);
    if !phases.is_empty() {
        w_key(&mut c, "groupPhases");
        c.push('[');
        for (i, p) in phases.iter().enumerate() {
            if i > 0 {
                c.push(',');
            }
            c.push('{');
            w_key(&mut c, "id");
            w_str(&mut c, tab.name(p.id));
            w_key(&mut c, "name");
            w_str(&mut c, &p.name);
            w_key(&mut c, "groupId");
            w_str(&mut c, tab.name(p.group_id));
            w_key(&mut c, "members");
            w_syms(&mut c, tab, &p.members);
            if let Some(f) = &p.full_name {
                w_key(&mut c, "fullName");
                w_str(&mut c, f);
            }
            if let Some(d) = &p.description {
                w_key(&mut c, "description");
                w_str(&mut c, d);
            }
            if let Some(col) = &p.color {
                w_key(&mut c, "color");
                w_str(&mut c, col);
            }
            if p.visible_false {
                w_key(&mut c, "visible");
                c.push_str("false");
            }
            c.push('}');
        }
        c.push(']');
    }
    if !gp_pairs.is_empty() {
        w_key(&mut c, "groupPhaseContemporary");
        w_pairs(&mut c, tab, &gp_pairs);
    }
    if shape.periods_in_graph_false {
        w_key(&mut c, "periodsInGraph");
        c.push_str("false");
    }
    if shape.contemporary_in_graph_false {
        w_key(&mut c, "contemporaryInGraph");
        c.push_str("false");
    }
    c.push('}');
    Ok(Some(c))
}

fn w_syms(out: &mut String, tab: &Tab, list: &[Sym]) {
    w_strs(out, list.iter().map(|&x| tab.name(x)));
}

fn w_pairs(out: &mut String, tab: &Tab, pairs: &[(Sym, Sym, Sym)]) {
    out.push('[');
    for (i, &(id, a, b)) in pairs.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push('{');
        w_key(out, "id");
        w_str(out, tab.name(id));
        w_key(out, "a");
        w_str(out, tab.name(a));
        w_key(out, "b");
        w_str(out, tab.name(b));
        out.push('}');
    }
    out.push(']');
}

fn w_su(out: &mut String, tab: &Tab, su: &Su) {
    out.push('{');
    w_key(out, "id");
    w_str(out, tab.name(su.id));
    w_key(out, "name");
    w_str(out, &su.name);
    for (key, v) in [("description", &su.description), ("type", &su.typ), ("subtype", &su.subtype), ("externalId", &su.external_id)] {
        if let Some(v) = v {
            w_key(out, key);
            w_str(out, v);
        }
    }
    for &key in &su.ord {
        match key {
            K_Y => {
                w_key(out, "youngerOrEqualPeriodId");
                w_str(out, tab.name(su.y_eq.expect("Schlüssel mit Wert")));
            }
            K_O => {
                w_key(out, "olderOrEqualPeriodId");
                w_str(out, tab.name(su.o_eq.expect("Schlüssel mit Wert")));
            }
            K_YS => {
                w_key(out, "youngerBoundStrict");
                out.push_str("true");
            }
            K_OS => {
                w_key(out, "olderBoundStrict");
                out.push_str("true");
            }
            K_LABEL => {
                w_key(out, "sameAsLabel");
                out.push_str("true");
            }
            _ => {
                w_key(out, "meta");
                out.push('{');
                for (k, v) in su.meta.as_deref().unwrap_or(&[]) {
                    if !out.ends_with('{') {
                        out.push(',');
                    }
                    w_str(out, k);
                    out.push(':');
                    w_str(out, v);
                }
                out.push('}');
            }
        }
    }
    out.push('}');
}

/// Schreibt die Gruppe; true, wenn sie `subgroupIds: undefined` trägt.
fn w_group(out: &mut String, tab: &Tab, g: &Group) -> bool {
    let mut undefined_subs = false;
    let mut subs = |out: &mut String, list: &Option<Vec<Sym>>| {
        w_key(out, "subgroupIds");
        match list {
            Some(l) => w_syms(out, tab, l),
            None => {
                out.push_str("null");
                undefined_subs = true;
            }
        }
    };
    out.push('{');
    w_key(out, "id");
    w_str(out, tab.name(g.id));
    w_key(out, "name");
    w_str(out, &g.name);
    w_key(out, "color");
    w_str(out, &g.color);
    w_key(out, "category");
    w_str(out, if g.category_period { "period" } else { "group" });
    w_key(out, "members");
    w_syms(out, tab, &g.members);
    if let Some(f) = &g.full_name {
        w_key(out, "fullName");
        w_str(out, f);
    }
    if let Some(d) = &g.description {
        w_key(out, "description");
        w_str(out, d);
    }
    if let Sub::Here(list) = &g.sub {
        subs(out, list);
    }
    if g.visible_false {
        w_key(out, "visible");
        out.push_str("false");
    }
    if g.node_border {
        w_key(out, "display");
        out.push_str("\"NODE_BORDER\"");
    }
    if g.is_virtual {
        w_key(out, "virtual");
        out.push_str("true");
    }
    if g.zeitlos {
        w_key(out, "zeitlos");
        out.push_str("true");
    }
    if let Some(zb) = &g.zb {
        w_key(out, "zeitlosBounds");
        out.push('{');
        if let Some(p) = &zb.older {
            w_key(out, "olderOrEqualPeriodId");
            w_str(out, p);
            if zb.older_strict {
                w_key(out, "olderBoundStrict");
                out.push_str("true");
            }
        }
        if let Some(p) = &zb.younger {
            w_key(out, "youngerOrEqualPeriodId");
            w_str(out, p);
            if zb.younger_strict {
                w_key(out, "youngerBoundStrict");
                out.push_str("true");
            }
        }
        out.push('}');
    }
    if let Sub::End(list) = &g.sub {
        subs(out, list);
    }
    out.push('}');
    undefined_subs
}

/// `validateProjectSnapshot(raw)` — Eingabe: der rohe Snapshot als JSON-Text.
pub fn validate_project_snapshot_json(input: &str) -> Result<String, String> {
    let root = parse(input)?;
    let mut out = Out { findings: Vec::new(), sap: Vec::new(), undefined_subgroups: false };
    let cleaned = run(&root, &mut out)?;
    let mut w = String::with_capacity(cleaned.as_ref().map_or(0, String::len) + 1024);
    w.push_str("{\"findings\":[");
    for (i, f) in out.findings.iter().enumerate() {
        if i > 0 {
            w.push(',');
        }
        w_finding(&mut w, f);
    }
    w.push_str("],\"cleaned\":");
    match &cleaned {
        Some(c) => w.push_str(c),
        None => w.push_str("null"),
    }
    w.push_str(",\"sap\":[");
    w.push_str(&out.sap.join(","));
    w.push(']');
    if out.undefined_subgroups {
        w.push_str(",\"gu\":true");
    }
    w.push('}');
    Ok(w)
}
