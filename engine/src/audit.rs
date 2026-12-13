//! PRÜFBERICHT DES GRAPH-LAYOUTS (seit 2026-12-13 im Engine-Modul am Gerät,
//! vom 2026-12-09 bis dahin auf dem Server; vorher
//! `web/src/features/graph/layout/layoutAudit.ts` + `monotoneReading.ts`).
//!
//! EINZIGE Fassung der Prüfregeln. Der Client schickt Geometrie und
//! Zuordnungen (`AuditRequest`, gebaut von `buildAuditInput` + `auditWire.ts`)
//! und bekommt Befunde als CODE + PARAMETER zurück; die Texte setzt der Client
//! über seine i18n zusammen.
//!
//! VORGABE (2026-12-09): das Ergebnis ist EXAKT das der TS-Fassung — vor
//! deren Löschung per Vergleichstest abgenommen (null Abweichungen bei Regel,
//! Knoten, Koordinaten, Reihenfolge). Darum:
//!   - Zahlen wie in JS/V8: `Math.round`, `Math.hypot`, `Math.min/max` aus
//!     `layer_engine::jsmath` (dort gegen Node geprüft), NIE `f64::round`/`hypot`.
//!   - Reihenfolgen wie JS-`Map`/`Set` (Einfüge-Reihenfolge): `IndexMap`/`IndexSet`.
//!   - Sortierungen stabil mit demselben Vergleich.
//!   - Relations-Schlüssel sind wie im Original die Zeichenkette `von→nach`.
//! Wo hier anders gerechnet wird als im Original (Raster statt linearer Suche
//! bei Marken und Bögchen, Bedingungen in anderer Reihenfolge), ist das
//! Ergebnis beweisbar dasselbe — jeweils an der Stelle vermerkt.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};

use indexmap::{IndexMap, IndexSet};
use layer_engine::jsmath::{hypot as js_hypot, js_max, js_min, js_number_to_string, js_round};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

// ── Eingabe ──────────────────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct NodeIn {
    pub id: String,
    pub name: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeIn {
    pub from_id: String,
    pub to_id: String,
    /// Polygonzug flach: `[x0, y0, x1, y1, …]`.
    pub p: Vec<f64>,
    /// Kreuzungs-Marken `[x, y, r | null]`.
    #[serde(default)]
    pub c: Vec<(f64, f64, Option<f64>)>,
    #[serde(default)]
    pub fallback: bool,
}

#[derive(Deserialize, Clone, Copy)]
pub struct RectIn {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameIn {
    pub id: String,
    pub name: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub outline_rects: Vec<RectIn>,
    #[serde(default)]
    pub zeitlos: bool,
}

/// Perioden-Band (`kind === 'period'` — die Auswahl trifft der Client).
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BandIn {
    pub id: String,
    pub name: String,
    pub y: f64,
    pub height: f64,
    pub depth: Option<f64>,
    #[serde(default)]
    pub link_ids: Option<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeriodIn {
    pub id: String,
    pub name: String,
    pub members: Vec<String>,
    #[serde(default)]
    pub sub_period_ids: Option<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupIn {
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    pub members: Vec<String>,
    #[serde(default)]
    pub subgroup_ids: Option<Vec<String>>,
}

/// Engine-Verstoß der Regel 15 mit Quelle und Ziel (`ref.ns`).
#[derive(Deserialize)]
pub struct EngineR15 {
    pub index: i64,
    pub s: String,
    pub t: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditRequest {
    #[serde(default)]
    pub direction: Option<String>,
    pub nodes: Vec<NodeIn>,
    pub edges: Vec<EdgeIn>,
    pub frames: Vec<FrameIn>,
    pub bands: Vec<BandIn>,
    #[serde(default)]
    pub contemporary_off: bool,
    #[serde(default)]
    pub engine_r15: Vec<EngineR15>,
    pub relations: Vec<(String, String)>,
    pub periods: Vec<PeriodIn>,
    pub groups: Vec<GroupIn>,
    #[serde(default)]
    pub contemporary_classes: Option<Vec<Vec<String>>>,
    #[serde(default)]
    pub forced_period_of_su: Option<Vec<(String, String)>>,
    #[serde(default)]
    pub hint_period_of_su: Option<Vec<(String, String)>>,
    #[serde(default)]
    pub allowed_periods_of_su: Option<Vec<(String, Vec<String>)>>,
}

// ── Ergebnis ─────────────────────────────────────────────────────────────

#[derive(Serialize, Clone, Copy, PartialEq)]
pub struct Pt {
    pub x: f64,
    pub y: f64,
}

/// Text als Code + Parameter; ein Parameter kann selbst ein `Msg` sein.
#[derive(Serialize)]
pub struct Msg {
    pub code: &'static str,
    pub params: Map<String, Value>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Finding {
    #[serde(flatten)]
    pub msg: Msg,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub su_ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub at: Option<At>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<Vec<Pt>>,
}

/// Zeig-Punkt eines Befunds. `r` nur bei „gestapelte Bögchen": die TS-Fassung
/// reichte dort das Marken-Objekt (x, y, r) durch — der Bericht trägt es darum mit.
#[derive(Serialize, Clone, Copy)]
pub struct At {
    pub x: f64,
    pub y: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub r: Option<f64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleResult {
    pub rule_id: &'static str,
    pub severity: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tabu_no: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app_no: Option<u32>,
    pub checked: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skipped: Option<Msg>,
    pub findings: Vec<Finding>,
}

#[derive(Serialize)]
pub struct Counts {
    pub tabu: usize,
    pub regel: usize,
    pub hinweis: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Crossings {
    pub total: usize,
    pub wanted: usize,
    pub unwanted_marked: usize,
    pub unwanted_unmarked: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditResponse {
    pub ms: u64,
    pub counts: Counts,
    pub crossings: Crossings,
    pub rules: Vec<RuleResult>,
    /// Fehllesungs-Linienzüge zu Engine-R15-Verstößen, Schlüssel = Index in `viol[]`.
    pub engine_paths: BTreeMap<i64, Vec<Pt>>,
}

/// Der Aufrufer hat abgebrochen (Verbindung getrennt).
pub struct Cancelled;

// ── Zahlen und Texte wie in JS ───────────────────────────────────────────

/// Zahl als JSON-Wert; ganze Zahlen ohne Nachkommastelle (wie `String(n)` sie zeigt).
fn num(x: f64) -> Value {
    if x.is_finite() && x == x.trunc() && x.abs() < 9.0e15 {
        Value::from(x as i64)
    } else {
        serde_json::Number::from_f64(x).map(Value::Number).unwrap_or(Value::Null)
    }
}

/// `Math.round(x)` als Parameter.
fn rnd(x: f64) -> Value {
    num(js_round(x))
}

fn msg(code: &'static str, params: Value) -> Msg {
    Msg {
        code,
        params: match params {
            Value::Object(m) => m,
            _ => Map::new(),
        },
    }
}

/// `g.id.split('@@')[0]`
fn base_of(id: &str) -> &str {
    match id.find("@@") {
        Some(i) => &id[..i],
        None => id,
    }
}

// ── Geometrie-Helfer ─────────────────────────────────────────────────────

type Rect = RectIn;

fn center_of(n: &NodeIn) -> Pt {
    Pt { x: n.x + n.width / 2.0, y: n.y + n.height / 2.0 }
}

fn in_rect(p: Pt, r: &Rect) -> bool {
    p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height
}

/// Render-Region einer Gruppe: Kontur-Rechtecke, sonst die Box.
fn region_of(g: &FrameIn) -> Vec<Rect> {
    if !g.outline_rects.is_empty() {
        g.outline_rects.clone()
    } else {
        vec![Rect { x: g.x, y: g.y, width: g.width, height: g.height }]
    }
}

/// Schneidet die Strecke p1→p2 das INNERE des Rechtecks? (Liang-Barsky, Rechteck um 0,5 geschrumpft.)
fn segment_hits_rect(p1: Pt, p2: Pt, r: &Rect) -> bool {
    let shrink = 0.5;
    let (min_x, max_x) = (r.x + shrink, r.x + r.width - shrink);
    let (min_y, max_y) = (r.y + shrink, r.y + r.height - shrink);
    if min_x >= max_x || min_y >= max_y {
        return false;
    }
    let (dx, dy) = (p2.x - p1.x, p2.y - p1.y);
    let (mut t0, mut t1) = (0.0f64, 1.0f64);
    let mut clip = |p: f64, q: f64| -> bool {
        if p.abs() < 1e-12 {
            return q >= 0.0;
        }
        let t = q / p;
        if p < 0.0 {
            if t > t1 {
                return false;
            }
            if t > t0 {
                t0 = t;
            }
        } else {
            if t < t0 {
                return false;
            }
            if t < t1 {
                t1 = t;
            }
        }
        true
    };
    if !clip(-dx, p1.x - min_x) {
        return false;
    }
    if !clip(dx, max_x - p1.x) {
        return false;
    }
    if !clip(-dy, p1.y - min_y) {
        return false;
    }
    if !clip(dy, max_y - p1.y) {
        return false;
    }
    t1 - t0 > 1e-9
}

/// Echter Schnittpunkt zweier Strecken (kein Enden-Berühren, keine Kollinearität).
fn proper_intersect(a1: Pt, a2: Pt, b1: Pt, b2: Pt) -> Option<Pt> {
    let (rx, ry) = (a2.x - a1.x, a2.y - a1.y);
    let (sx, sy) = (b2.x - b1.x, b2.y - b1.y);
    let den = rx * sy - ry * sx;
    if den.abs() < 1e-9 {
        return None;
    }
    let t = ((b1.x - a1.x) * sy - (b1.y - a1.y) * sx) / den;
    let u = ((b1.x - a1.x) * ry - (b1.y - a1.y) * rx) / den;
    const IN: f64 = 1e-6;
    if t <= IN || t >= 1.0 - IN || u <= IN || u >= 1.0 - IN {
        return None;
    }
    Some(Pt { x: a1.x + t * rx, y: a1.y + t * ry })
}

#[derive(Clone, Copy)]
struct BBox {
    min_x: f64,
    min_y: f64,
    max_x: f64,
    max_y: f64,
}

fn bbox_of(pts: &[Pt]) -> BBox {
    let mut b = BBox { min_x: f64::INFINITY, min_y: f64::INFINITY, max_x: f64::NEG_INFINITY, max_y: f64::NEG_INFINITY };
    for p in pts {
        if p.x < b.min_x {
            b.min_x = p.x;
        }
        if p.x > b.max_x {
            b.max_x = p.x;
        }
        if p.y < b.min_y {
            b.min_y = p.y;
        }
        if p.y > b.max_y {
            b.max_y = p.y;
        }
    }
    b
}

/// Gleichmäßiges Raster über Punkte: liefert Kandidaten aus der Zelle eines
/// Punkts und ihren acht Nachbarn. Mit Zellgröße ≥ Suchradius ist das eine
/// Obermenge aller Punkte im Radius — das Prädikat selbst rechnet der Aufrufer
/// unverändert, das Ergebnis ist dasselbe wie bei der Suche über alle Punkte.
struct Grid {
    cell: f64,
    cells: HashMap<(i64, i64), Vec<usize>>,
}

impl Grid {
    fn new(cell: f64, pts: impl Iterator<Item = (f64, f64)>) -> Grid {
        let mut cells: HashMap<(i64, i64), Vec<usize>> = HashMap::new();
        for (i, (x, y)) in pts.enumerate() {
            cells.entry(((x / cell).floor() as i64, (y / cell).floor() as i64)).or_default().push(i);
        }
        Grid { cell, cells }
    }

    fn near(&self, x: f64, y: f64, mut f: impl FnMut(usize)) {
        let (cx, cy) = ((x / self.cell).floor() as i64, (y / self.cell).floor() as i64);
        for dx in -1..=1 {
            for dy in -1..=1 {
                if let Some(list) = self.cells.get(&(cx.saturating_add(dx), cy.saturating_add(dy))) {
                    for &i in list {
                        f(i);
                    }
                }
            }
        }
    }
}

// ── Monotones Lesemodell (vorher monotoneReading.ts) ─────────────────────
//
// Eine Relation s→t gilt als LESBAR, wenn vom Ausgangs-Port von s ein Pfad
// über visuelle Linien bis zu einem Kanten-Einlauf in t führt, der nie
// aufwärts läuft. Visuelle Linie = kollineare, sich berührende Segmente
// beliebiger Kanten; Linienwechsel nur an Junctions (ein Segment-Endpunkt
// liegt auf der jeweils anderen Linie). Getrennt gezeichnete Linien sind
// getrennt (2026-10-26): Toleranz nur im Gleitkomma-Rauschen.

const AXIS_EPS: f64 = 0.5;
const TOUCH: f64 = AXIS_EPS;
const TOUCH_KEYS: i64 = 1; // Math.ceil(TOUCH)
const MIN_LEN: f64 = 1.0;

#[derive(Clone)]
struct MLine {
    /// Logischer Linien-Index (nach dem Vereinigen kann er auf eine andere Linie zeigen).
    idx: usize,
    pos: f64,
    lo: f64,
    hi: f64,
}

struct Lines {
    /// Schlüssel (gerundete Lage) → Positionen in `all`, in Einfüge-Reihenfolge.
    by_key: IndexMap<i64, Vec<usize>>,
    all: Vec<MLine>,
}

#[derive(Clone, Copy, PartialEq)]
enum Axis {
    X,
    Y,
}

fn build_lines(edges: &[Vec<Pt>], axis: Axis) -> Lines {
    struct Seg {
        lo: f64,
        hi: f64,
        pos: f64,
    }
    let mut raw: IndexMap<i64, Vec<Seg>> = IndexMap::new();
    for pts in edges {
        for i in 0..pts.len().saturating_sub(1) {
            let (a, b) = (pts[i], pts[i + 1]);
            let is_match = if axis == Axis::Y {
                (a.y - b.y).abs() <= AXIS_EPS && (a.x - b.x).abs() > MIN_LEN
            } else {
                (a.x - b.x).abs() <= AXIS_EPS && (a.y - b.y).abs() > MIN_LEN
            };
            if !is_match {
                continue;
            }
            let pos = if axis == Axis::Y { a.y } else { a.x };
            let key = js_round(pos) as i64;
            let (lo, hi) = if axis == Axis::Y { (js_min(a.x, b.x), js_max(a.x, b.x)) } else { (js_min(a.y, b.y), js_max(a.y, b.y)) };
            raw.entry(key).or_default().push(Seg { lo, hi, pos });
        }
    }
    let mut by_key: IndexMap<i64, Vec<usize>> = IndexMap::new();
    let mut all: Vec<MLine> = Vec::new();
    for (key, mut segs) in raw {
        // stabil, Vergleich wie `(m, n) => m.lo - n.lo`
        segs.sort_by(|m, n| m.lo.partial_cmp(&n.lo).unwrap_or(std::cmp::Ordering::Equal));
        let mut merged: Vec<MLine> = Vec::new();
        for s in segs {
            match merged.last_mut() {
                Some(last) if s.lo <= last.hi + TOUCH => last.hi = js_max(last.hi, s.hi),
                _ => merged.push(MLine { idx: 0, pos: s.pos, lo: s.lo, hi: s.hi }),
            }
        }
        let mut ids = Vec::with_capacity(merged.len());
        for mut m in merged {
            m.idx = all.len();
            ids.push(all.len());
            all.push(m);
        }
        by_key.insert(key, ids);
    }
    // Linien in Nachbar-Buckets, deren exakte Lage sich um weniger als TOUCH
    // unterscheidet (Rundungsgrenze) und deren Bereiche sich berühren, sind
    // dieselbe Linie: die obere wird Alias der unteren (gleicher Index).
    let mut keys: Vec<i64> = by_key.keys().copied().collect();
    keys.sort();
    for j in 1..keys.len() {
        let upper = by_key[&keys[j]].clone();
        let mut i = j;
        while i > 0 && keys[j] - keys[i - 1] <= TOUCH_KEYS {
            i -= 1;
            let lower = by_key[&keys[i]].clone();
            for &u in &upper {
                let hit = lower.iter().copied().find(|&l| {
                    all[l].idx != all[u].idx
                        && (all[u].pos - all[l].pos).abs() < TOUCH
                        && all[u].lo <= all[l].hi + TOUCH
                        && all[l].lo <= all[u].hi + TOUCH
                });
                let Some(hit) = hit else { continue };
                all[hit].lo = js_min(all[hit].lo, all[u].lo);
                all[hit].hi = js_max(all[hit].hi, all[u].hi);
                all[u].idx = all[hit].idx;
                all[u].lo = all[hit].lo;
                all[u].hi = all[hit].hi;
            }
        }
    }
    Lines { by_key, all }
}

/// Linie bei Koordinate `coord` (exakt), die `pos` abdeckt — innerhalb ±TOUCH die NÄCHSTE.
fn line_at(lines: &Lines, coord: f64, pos: f64) -> Option<usize> {
    let key = js_round(coord) as i64;
    let mut best: Option<usize> = None;
    let mut best_d = f64::INFINITY;
    for k in (key - TOUCH_KEYS)..=(key + TOUCH_KEYS) {
        let Some(list) = lines.by_key.get(&k) else { continue };
        for &li in list {
            let l = &lines.all[li];
            if pos < l.lo - TOUCH || pos > l.hi + TOUCH {
                continue;
            }
            let d = (l.pos - coord).abs();
            if d <= TOUCH && d < best_d {
                best = Some(li);
                best_d = d;
            }
        }
    }
    best.map(|li| lines.all[li].idx)
}

#[derive(Clone, Copy)]
struct Junction {
    v: usize,
    h: usize,
    x: f64,
    y: f64,
}

#[derive(Clone, Copy)]
struct Anchor {
    v: Option<usize>,
    h: Option<usize>,
    y: f64,
}

struct ReadingModel<'a> {
    n_v: usize,
    n_h: usize,
    junctions: Vec<Junction>,
    v_junc: Vec<Vec<usize>>,
    h_junc: Vec<Vec<usize>>,
    starts_by_source: IndexMap<&'a str, Vec<Anchor>>,
    /// Ein End-Anker je Kante (Einlauf beim Ziel).
    ends: Vec<(&'a str, Anchor)>,
}

fn build_reading_model<'a>(edges: &'a [EdgeIn], points: &[Vec<Pt>]) -> ReadingModel<'a> {
    let v = build_lines(points, Axis::X);
    let h = build_lines(points, Axis::Y);

    let mut junctions: Vec<Junction> = Vec::new();
    let mut v_junc: Vec<Vec<usize>> = vec![Vec::new(); v.all.len()];
    let mut h_junc: Vec<Vec<usize>> = vec![Vec::new(); h.all.len()];
    let mut by_pair: HashMap<(usize, usize), usize> = HashMap::new();
    for pts in points {
        for p in pts {
            let hl = line_at(&h, p.y, p.x);
            let vl = line_at(&v, p.x, p.y);
            let (Some(hl), Some(vl)) = (hl, vl) else { continue };
            by_pair.entry((vl, hl)).or_insert_with(|| {
                let j = junctions.len();
                junctions.push(Junction { v: vl, h: hl, x: p.x, y: p.y });
                v_junc[vl].push(j);
                h_junc[hl].push(j);
                j
            });
        }
    }

    let mut starts_by_source: IndexMap<&str, Vec<Anchor>> = IndexMap::new();
    let mut ends: Vec<(&str, Anchor)> = Vec::new();
    for (e, pts) in edges.iter().zip(points) {
        if pts.len() < 2 {
            continue;
        }
        let (p0, p1) = (pts[0], pts[1]);
        let start = if (p0.x - p1.x).abs() <= AXIS_EPS {
            Anchor { v: line_at(&v, p0.x, (p0.y + p1.y) / 2.0), h: None, y: p0.y }
        } else {
            Anchor { v: None, h: line_at(&h, p0.y, (p0.x + p1.x) / 2.0), y: p0.y }
        };
        starts_by_source.entry(e.from_id.as_str()).or_default().push(start);
        let (q0, q1) = (pts[pts.len() - 2], pts[pts.len() - 1]);
        let end = if (q0.x - q1.x).abs() <= AXIS_EPS {
            Anchor { v: line_at(&v, q1.x, (q0.y + q1.y) / 2.0), h: None, y: q1.y }
        } else {
            Anchor { v: None, h: line_at(&h, q1.y, (q0.x + q1.x) / 2.0), y: q1.y }
        };
        ends.push((e.to_id.as_str(), end));
    }

    ReadingModel { n_v: v.all.len(), n_h: h.all.len(), junctions, v_junc, h_junc, starts_by_source, ends }
}

struct Sweep {
    best_y: Vec<f64>,
    h_seen: Vec<bool>,
    /// Junction, über die die Linie erreicht wurde; `None` = Start-Anker oder nicht erreicht.
    p_v: Vec<Option<usize>>,
    p_h: Vec<Option<usize>>,
}

/// Monotone Erreichbarkeit ab Quelle `src`.
fn sweep(model: &ReadingModel, src: &str) -> Sweep {
    let mut s = Sweep {
        best_y: vec![f64::INFINITY; model.n_v],
        h_seen: vec![false; model.n_h],
        p_v: vec![None; model.n_v],
        p_h: vec![None; model.n_h],
    };
    let mut v_queue: Vec<usize> = Vec::new();

    fn enter_v(s: &mut Sweep, q: &mut Vec<usize>, v_idx: usize, y: f64, from: Option<usize>) {
        if y < s.best_y[v_idx] - AXIS_EPS {
            s.best_y[v_idx] = y;
            s.p_v[v_idx] = from;
            q.push(v_idx);
        }
    }
    fn mark_h(model: &ReadingModel, s: &mut Sweep, q: &mut Vec<usize>, h_idx: Option<usize>, from: Option<usize>) {
        let Some(h_idx) = h_idx else { return };
        if s.h_seen[h_idx] {
            return;
        }
        s.h_seen[h_idx] = true;
        s.p_h[h_idx] = from;
        for &j in &model.h_junc[h_idx] {
            let jn = model.junctions[j];
            enter_v(s, q, jn.v, jn.y, Some(j));
        }
    }

    if let Some(anchors) = model.starts_by_source.get(src) {
        for a in anchors {
            match a.v {
                Some(v) => enter_v(&mut s, &mut v_queue, v, a.y, None),
                None => mark_h(model, &mut s, &mut v_queue, a.h, None),
            }
        }
    }
    while let Some(v_idx) = v_queue.pop() {
        let y0 = s.best_y[v_idx];
        for &j in &model.v_junc[v_idx] {
            let jn = model.junctions[j];
            if jn.y >= y0 - AXIS_EPS {
                mark_h(model, &mut s, &mut v_queue, Some(jn.h), Some(j));
            }
        }
    }
    s
}

fn anchor_readable(s: &Sweep, a: &Anchor) -> bool {
    if let Some(v) = a.v {
        return s.best_y[v] <= a.y + AXIS_EPS;
    }
    if let Some(h) = a.h {
        return s.h_seen[h];
    }
    false
}

/// Alle lesbaren, nicht existenten Relationen (eine Sweep je Quelle).
fn all_false_pairs<'a>(model: &ReadingModel<'a>, relation_keys: &IndexSet<String>, cancel: &AtomicBool) -> Result<Vec<(&'a str, &'a str)>, Cancelled> {
    let mut pairs = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for &src in model.starts_by_source.keys() {
        if cancel.load(Ordering::Relaxed) {
            return Err(Cancelled);
        }
        let sw = sweep(model, src);
        for (to, anchor) in &model.ends {
            // Reihenfolge der (seiteneffektfreien) Bedingungen gegenüber dem
            // Original getauscht: erst die billige Lesbarkeit, dann die Schlüssel.
            if *to == src || !anchor_readable(&sw, anchor) {
                continue;
            }
            let k = format!("{src}→{to}");
            if relation_keys.contains(&k) || seen.contains(&k) {
                continue;
            }
            seen.insert(k);
            pairs.push((src, *to));
        }
    }
    Ok(pairs)
}

#[derive(Clone, Copy, PartialEq)]
enum StepDir {
    /// H→V (Abstieg beginnt)
    IntoV,
    /// V→H (Linie wird verlassen)
    OutOfV,
}

/// Zeugen-Pfad für EIN Paar (oder `None`, wenn nicht lesbar): Junction-Folge vom Quell-Port bis zum Ziel-Einlauf.
fn find_witness(model: &ReadingModel, src: &str, to: &str) -> Option<Vec<(Junction, StepDir)>> {
    let sw = sweep(model, src);
    let end = model.ends.iter().find(|(t, a)| *t == to && anchor_readable(&sw, a)).map(|(_, a)| *a)?;
    let mut steps: Vec<(Junction, StepDir)> = Vec::new();
    // (true = V-Linie, Index)
    let mut cur: (bool, usize) = match end.v {
        Some(v) => (true, v),
        None => (false, end.h?),
    };
    for _ in 0..100 {
        let j = if cur.0 { sw.p_v[cur.1] } else { sw.p_h[cur.1] };
        let Some(j) = j else { break }; // Start-Anker erreicht
        let jn = model.junctions[j];
        steps.insert(0, (jn, if cur.0 { StepDir::IntoV } else { StepDir::OutOfV }));
        cur = if cur.0 { (false, jn.h) } else { (true, jn.v) };
    }
    Some(steps)
}

/// Enthält der Linienzug einen Schritt, der in BEIDEN Achsen mehr als 0,5 px versetzt?
fn has_diagonal_step(path: &[Pt]) -> bool {
    path.windows(2).any(|w| (w[1].x - w[0].x).abs() > 0.5 && (w[1].y - w[0].y).abs() > 0.5)
}

/// Linienzug einer Fehllesung aus dem Zeugen-Pfad: Quell-Port → Junctions → Ziel-Einlauf.
fn witness_path(witness: &[(Junction, StepDir)], src: &NodeIn, tgt: &NodeIn) -> Vec<Pt> {
    let (sc, tc) = (center_of(src), center_of(tgt));
    let edge_y = |n: &NodeIn, c: Pt, towards: f64| if towards >= c.y { n.y + n.height } else { n.y };
    if witness.is_empty() {
        return vec![Pt { x: sc.x, y: edge_y(src, sc, tc.y) }, Pt { x: tc.x, y: edge_y(tgt, tc, sc.y) }];
    }
    let (first, first_dir) = witness[0];
    let (last, last_dir) = witness[witness.len() - 1];
    let (sy, ty) = (edge_y(src, sc, first.y), edge_y(tgt, tc, last.y));
    let mut pts = Vec::new();
    if first_dir == StepDir::OutOfV {
        pts.push(Pt { x: first.x, y: sy });
    } else {
        pts.push(Pt { x: sc.x, y: sy });
        pts.push(Pt { x: sc.x, y: first.y });
    }
    for (j, _) in witness {
        pts.push(Pt { x: j.x, y: j.y });
    }
    if last_dir == StepDir::IntoV {
        pts.push(Pt { x: last.x, y: ty });
    } else {
        pts.push(Pt { x: tc.x, y: last.y });
        pts.push(Pt { x: tc.x, y: ty });
    }
    pts
}

// ── Kontext, den sich die Regeln teilen ──────────────────────────────────

struct Ctx<'a> {
    req: &'a AuditRequest,
    cancel: &'a AtomicBool,
    /// Polygonzüge der Kanten (aus `EdgeIn.p`).
    points: Vec<Vec<Pt>>,
    /// Id → Position in `req.nodes` (bei doppelter Id die letzte, wie `new Map(…)`).
    node_by_id: HashMap<&'a str, usize>,
    relation_keys: IndexSet<String>,
    /// Nachfolger je Knoten aus `relation_keys`, in deren Reihenfolge.
    adj: HashMap<String, Vec<String>>,
    /// SU → Position der direkt zugewiesenen Periode (erste gewinnt).
    period_of_su: IndexMap<&'a str, usize>,
    /// Perioden-Id → Kette der Vorfahren-Ids (Mutter zuerst).
    ancestors_of: HashMap<&'a str, Vec<&'a str>>,
    /// Gruppen-Id → transitive Layout-Mitglieder.
    trans_members_of: IndexMap<&'a str, IndexSet<&'a str>>,
    reading_down: bool,
    trapped_in_period: IndexMap<&'a str, usize>,
    hint_period_of: IndexMap<&'a str, usize>,
    allowed_periods_of: HashMap<&'a str, &'a Vec<String>>,
    engine_paths: BTreeMap<i64, Vec<Pt>>,
}

impl<'a> Ctx<'a> {
    fn check(&self) -> Result<(), Cancelled> {
        if self.cancel.load(Ordering::Relaxed) {
            Err(Cancelled)
        } else {
            Ok(())
        }
    }

    fn node(&self, id: &str) -> Option<&'a NodeIn> {
        self.node_by_id.get(id).map(|&i| &self.req.nodes[i])
    }

    /// `nameOf.get(id) ?? id`
    fn label(&self, id: &str) -> String {
        match self.node(id) {
            Some(n) => n.name.clone(),
            None => id.to_string(),
        }
    }

    fn edge_name(&self, e: &EdgeIn) -> String {
        format!("{}→{}", self.label(&e.from_id), self.label(&e.to_id))
    }

    fn ancestors(&self, id: &str) -> &[&'a str] {
        self.ancestors_of.get(id).map(Vec::as_slice).unwrap_or(&[])
    }
}

/// Zeitgleich-Klasse, die den Relationen WIDERSPRICHT: liegt ein Mitglied über
/// einem anderen (Pfad über die Relationen), liefert das ein Zeugen-Paar [oben, unten].
fn contemporary_contradiction(cls: &[&str], adj: &HashMap<String, Vec<String>>) -> Option<(String, String)> {
    let members: HashSet<&str> = cls.iter().copied().collect();
    for &start in cls {
        let mut seen: HashSet<&str> = HashSet::new();
        seen.insert(start);
        let mut queue: Vec<&str> = vec![start];
        let mut q = 0;
        while q < queue.len() {
            if let Some(list) = adj.get(queue[q]) {
                for n in list {
                    if seen.contains(n.as_str()) {
                        continue;
                    }
                    if members.contains(n.as_str()) {
                        return Some((start.to_string(), n.clone()));
                    }
                    seen.insert(n.as_str());
                    queue.push(n.as_str());
                }
            }
            q += 1;
        }
    }
    None
}

// ── Kreuzungs-Klassifikation ─────────────────────────────────────────────

struct CrossingStats {
    /// Gewollte Junctions: gemeinsamer Endpunkt oder beide Kreuz-Lesungen echte Relationen.
    wanted: usize,
    /// Ungewollt, aber markiert (Marke innerhalb ihrer halben Breite r + 2 px).
    unwanted_marked: usize,
    /// Ungewollt UND unmarkiert — die Befunde der Regel 3.
    findings: Vec<Finding>,
}

/// Klassifiziert JEDEN echten Schnittpunkt zweier Kanten. Läuft einmal je Bericht.
fn compute_crossing_stats(ctx: &Ctx) -> Result<CrossingStats, Cancelled> {
    let req = ctx.req;
    // Rückfall-Kanten nicht prüfen: ihr Polygonzug ist eine ungezeichnete Ersatz-Gerade.
    let edges: Vec<usize> = (0..req.edges.len()).filter(|&i| !req.edges[i].fallback).collect();
    // Marken ALLER Kanten.
    let marks: Vec<(f64, f64, f64)> =
        req.edges.iter().flat_map(|e| e.c.iter().map(|&(x, y, r)| (x, y, r.unwrap_or(0.0) + 2.0))).collect();
    // Eine Marke deckt den Schnittpunkt, wenn er innerhalb `r + 2` liegt.
    // Raster statt Suche über alle Marken: Zellgröße über dem größten Radius.
    let max_r = marks.iter().fold(0.0f64, |m, k| if k.2 > m { k.2 } else { m });
    let grid = Grid::new(max_r * 1.01 + 1.0, marks.iter().map(|m| (m.0, m.1)));
    let is_marked = |p: Pt| -> bool {
        let mut hit = false;
        grid.near(p.x, p.y, |i| {
            let m = marks[i];
            if !hit && js_hypot(m.0 - p.x, m.1 - p.y) <= m.2 {
                hit = true;
            }
        });
        hit
    };
    let boxes: Vec<BBox> = edges.iter().map(|&i| bbox_of(&ctx.points[i])).collect();
    let mut stats = CrossingStats { wanted: 0, unwanted_marked: 0, findings: Vec::new() };
    for i in 0..edges.len() {
        ctx.check()?;
        let a_edge = &req.edges[edges[i]];
        let a_pts = &ctx.points[edges[i]];
        if a_pts.len() < 2 {
            continue;
        }
        let ba = boxes[i];
        for j in (i + 1)..edges.len() {
            let b_pts = &ctx.points[edges[j]];
            if b_pts.len() < 2 {
                continue;
            }
            let bb = boxes[j];
            if ba.max_x < bb.min_x || bb.max_x < ba.min_x || ba.max_y < bb.min_y || bb.max_y < ba.min_y {
                continue;
            }
            let b_edge = &req.edges[edges[j]];
            // `legit` hängt nur vom Kantenpaar ab — erst beim ersten Schnittpunkt gerechnet.
            let mut legit: Option<bool> = None;
            let mut seen: Vec<String> = Vec::new();
            for a in 1..a_pts.len() {
                for b in 1..b_pts.len() {
                    let Some(pt) = proper_intersect(a_pts[a - 1], a_pts[a], b_pts[b - 1], b_pts[b]) else { continue };
                    let key = format!("{},{}", js_number_to_string(js_round(pt.x)), js_number_to_string(js_round(pt.y)));
                    if seen.contains(&key) {
                        continue;
                    }
                    seen.push(key.clone());
                    let is_legit = *legit.get_or_insert_with(|| {
                        a_edge.from_id == b_edge.from_id
                            || a_edge.to_id == b_edge.to_id
                            || a_edge.from_id == b_edge.to_id
                            || a_edge.to_id == b_edge.from_id
                            || (ctx.relation_keys.contains(&format!("{}→{}", a_edge.from_id, b_edge.to_id))
                                && ctx.relation_keys.contains(&format!("{}→{}", b_edge.from_id, a_edge.to_id)))
                    });
                    if is_legit {
                        stats.wanted += 1;
                        continue;
                    }
                    if is_marked(pt) {
                        stats.unwanted_marked += 1;
                        continue;
                    }
                    stats.findings.push(Finding {
                        msg: msg("unmarkedCrossing", json!({ "a": ctx.edge_name(a_edge), "b": ctx.edge_name(b_edge), "at": key })),
                        su_ids: Some(vec![a_edge.from_id.clone(), a_edge.to_id.clone(), b_edge.from_id.clone(), b_edge.to_id.clone()]),
                        at: Some(At { x: pt.x, y: pt.y, r: None }),
                        path: None,
                    });
                }
            }
        }
    }
    Ok(stats)
}

// ── Regeln ───────────────────────────────────────────────────────────────

enum Outcome {
    Findings(Vec<Finding>),
    Skipped(Msg),
}

type RuleFn = fn(&mut Ctx, &CrossingStats) -> Result<Outcome, Cancelled>;

struct Rule {
    id: &'static str,
    severity: &'static str,
    tabu_no: Option<u32>,
    app_no: Option<u32>,
    run: RuleFn,
}

fn finding(m: Msg, su_ids: Vec<String>, at: Option<Pt>) -> Finding {
    Finding { msg: m, su_ids: Some(su_ids), at: at.map(|p| At { x: p.x, y: p.y, r: None }), path: None }
}

fn rects_overlap(a: &Rect, b: &Rect) -> bool {
    a.x < b.x + b.width - 0.5 && b.x < a.x + a.width - 0.5 && a.y < b.y + b.height - 0.5 && b.y < a.y + a.height - 0.5
}

fn rule_upward(ctx: &mut Ctx, _: &CrossingStats) -> Result<Outcome, Cancelled> {
    if matches!(ctx.req.direction.as_deref(), Some("LEFT") | Some("RIGHT")) {
        return Ok(Outcome::Skipped(msg("verticalOnly", json!({}))));
    }
    let mut out = Vec::new();
    for e in &ctx.req.edges {
        let (Some(s), Some(t)) = (ctx.node(&e.from_id), ctx.node(&e.to_id)) else { continue };
        let bad = if ctx.reading_down { t.y < s.y + s.height - 0.5 } else { s.y < t.y + t.height - 0.5 };
        if bad {
            out.push(finding(
                msg("upward", json!({ "edge": ctx.edge_name(e), "sy": rnd(s.y), "ty": rnd(t.y) })),
                vec![e.from_id.clone(), e.to_id.clone()],
                Some(center_of(t)),
            ));
        }
    }
    Ok(Outcome::Findings(out))
}

fn rule_through_node(ctx: &mut Ctx, _: &CrossingStats) -> Result<Outcome, Cancelled> {
    let mut out = Vec::new();
    let nodes = &ctx.req.nodes;
    for (ei, e) in ctx.req.edges.iter().enumerate() {
        ctx.check()?;
        let pts = &ctx.points[ei];
        // Rückfall-Kante: Ersatz-Gerade, nicht gezeichnet
        if pts.len() < 2 || e.fallback {
            continue;
        }
        let bb = bbox_of(pts);
        let mut hit: Vec<&str> = Vec::new();
        for n in nodes {
            // Reihenfolge der (seiteneffektfreien) Bedingungen getauscht: erst die Zahlen.
            if n.x > bb.max_x || n.x + n.width < bb.min_x || n.y > bb.max_y || n.y + n.height < bb.min_y {
                continue;
            }
            if n.id == e.from_id || n.id == e.to_id || hit.contains(&n.id.as_str()) {
                continue;
            }
            let r = Rect { x: n.x, y: n.y, width: n.width, height: n.height };
            for i in 1..pts.len() {
                if segment_hits_rect(pts[i - 1], pts[i], &r) {
                    hit.push(n.id.as_str());
                    out.push(finding(
                        msg("throughNode", json!({ "edge": ctx.edge_name(e), "node": n.name })),
                        vec![e.from_id.clone(), e.to_id.clone(), n.id.clone()],
                        Some(center_of(n)),
                    ));
                    break;
                }
            }
        }
    }
    Ok(Outcome::Findings(out))
}

fn rule_unmarked_crossing(_: &mut Ctx, _: &CrossingStats) -> Result<Outcome, Cancelled> {
    // Die Befunde liegen in den Kreuzungs-Statistiken; `audit` setzt sie ein.
    Ok(Outcome::Findings(Vec::new()))
}

fn rule_foreign_in_group(ctx: &mut Ctx, _: &CrossingStats) -> Result<Outcome, Cancelled> {
    let mut out = Vec::new();
    for g in &ctx.req.frames {
        let base = base_of(&g.id);
        let Some(members) = ctx.trans_members_of.get(base) else { continue }; // keine Domain-Gruppe
        let region = region_of(g);
        for n in &ctx.req.nodes {
            if members.contains(n.id.as_str()) {
                continue;
            }
            let c = center_of(n);
            if region.iter().any(|r| in_rect(c, r)) {
                let group = if g.name.is_empty() { base } else { g.name.as_str() };
                out.push(finding(msg("foreignInGroup", json!({ "node": n.name, "group": group })), vec![n.id.clone()], Some(c)));
            }
        }
    }
    Ok(Outcome::Findings(out))
}

fn rule_group_overlap(ctx: &mut Ctx, _: &CrossingStats) -> Result<Outcome, Cancelled> {
    let mut out = Vec::new();
    let gs: Vec<&FrameIn> = ctx.req.frames.iter().filter(|g| ctx.trans_members_of.contains_key(base_of(&g.id))).collect();
    let related = |a: &str, b: &str| -> bool {
        let (ma, mb) = (&ctx.trans_members_of[a], &ctx.trans_members_of[b]);
        ma.iter().any(|m| mb.contains(m))
    };
    for i in 0..gs.len() {
        for j in (i + 1)..gs.len() {
            let (a, b) = (gs[i], gs[j]);
            let (base_a, base_b) = (base_of(&a.id), base_of(&b.id));
            if base_a == base_b || related(base_a, base_b) {
                continue;
            }
            let (ra, rb) = (region_of(a), region_of(b));
            if ra.iter().any(|x| rb.iter().any(|y| rects_overlap(x, y))) {
                let na = if a.name.is_empty() { base_a } else { a.name.as_str() };
                let nb = if b.name.is_empty() { base_b } else { b.name.as_str() };
                out.push(Finding { msg: msg("groupOverlap", json!({ "a": na, "b": nb })), su_ids: None, at: None, path: None });
            }
        }
    }
    Ok(Outcome::Findings(out))
}

fn rule_foreign_in_band(ctx: &mut Ctx, _: &CrossingStats) -> Result<Outcome, Cancelled> {
    let bands = &ctx.req.bands;
    if bands.is_empty() {
        return Ok(Outcome::Findings(Vec::new()));
    }
    let mut link_class_of: HashMap<&str, &Vec<String>> = HashMap::new();
    for b in bands {
        if let Some(ids) = &b.link_ids {
            for id in ids {
                link_class_of.insert(id.as_str(), ids);
            }
        }
    }
    let band_in = |b: &BandIn, ids: &HashSet<&str>| -> bool {
        ids.contains(b.id.as_str()) || b.link_ids.as_ref().map(|l| l.iter().any(|id| ids.contains(id.as_str()))).unwrap_or(false)
    };
    // Zeitlosgruppen: undatierte Knoten in ihrem Rahmen sind keine Fremden im Band.
    let zeitlos: Vec<&FrameIn> = ctx.req.frames.iter().filter(|g| g.zeitlos).collect();
    let in_zeitlos = |x: f64, y: f64| zeitlos.iter().any(|g| x >= g.x && x <= g.x + g.width && y >= g.y && y <= g.y + g.height);
    let mut out = Vec::new();
    for n in &ctx.req.nodes {
        let c = center_of(n);
        // Innerstes Band am Knoten (größte Tiefe gewinnt).
        let mut innermost: Option<&BandIn> = None;
        for b in bands {
            if c.y < b.y || c.y > b.y + b.height {
                continue;
            }
            // `b.depth > innermost.depth` wie in JS: fehlt eine der Tiefen, ist der Vergleich falsch
            if innermost.map(|i| matches!((b.depth, i.depth), (Some(x), Some(y)) if x > y)).unwrap_or(true) {
                innermost = Some(b);
            }
        }
        let Some(innermost) = innermost else { continue };
        let mut allowed: HashSet<&str> = HashSet::new();
        let trap = ctx.trapped_in_period.get(n.id.as_str()).map(|&i| &ctx.req.periods[i]);
        if let Some(&pi) = ctx.period_of_su.get(n.id.as_str()) {
            let assigned = &ctx.req.periods[pi];
            allowed.insert(assigned.id.as_str());
            allowed.extend(ctx.ancestors(&assigned.id).iter().copied());
            // Verknüpfte Subphasen: Klassen-Band und die Bänder ALLER Mütter der Klasse.
            if let Some(ids) = link_class_of.get(assigned.id.as_str()) {
                for id in ids.iter() {
                    allowed.insert(id.as_str());
                    allowed.extend(ctx.ancestors(id).iter().copied());
                }
            }
            // Zwingende Sub-Phase: das Stehen in deren Band ist die einzig mögliche wahre Position.
            if let Some(t) = trap {
                allowed.insert(t.id.as_str());
                allowed.extend(ctx.ancestors(&t.id).iter().copied());
            }
            // Jedes Band, dessen Spanne das Datierungs-Intervall schneidet, ist erlaubt.
            if let Some(ids) = ctx.allowed_periods_of.get(n.id.as_str()) {
                for id in ids.iter() {
                    allowed.insert(id.as_str());
                    allowed.extend(ctx.ancestors(id).iter().copied());
                }
            }
            if !band_in(innermost, &allowed) {
                out.push(finding(
                    msg("foreignInBandAssigned", json!({ "node": n.name, "assigned": assigned.name, "band": innermost.name })),
                    vec![n.id.clone()],
                    Some(c),
                ));
            }
        } else {
            if let Some(t) = trap {
                allowed.insert(t.id.as_str());
                allowed.extend(ctx.ancestors(&t.id).iter().copied());
            }
            if let Some(ids) = ctx.allowed_periods_of.get(n.id.as_str()) {
                for id in ids.iter() {
                    allowed.insert(id.as_str());
                    allowed.extend(ctx.ancestors(id).iter().copied());
                }
            }
            if !allowed.is_empty() && band_in(innermost, &allowed) {
                continue;
            }
            if in_zeitlos(c.x, c.y) {
                continue;
            }
            out.push(finding(msg("foreignInBandUnassigned", json!({ "node": n.name, "band": innermost.name })), vec![n.id.clone()], Some(c)));
        }
    }
    Ok(Outcome::Findings(out))
}

fn rule_outside_band(ctx: &mut Ctx, _: &CrossingStats) -> Result<Outcome, Cancelled> {
    let mut band_by_id: IndexMap<&str, &BandIn> = IndexMap::new();
    for b in &ctx.req.bands {
        band_by_id.insert(b.id.as_str(), b);
    }
    // Verknüpfte Subphasen: alle Klassen-Phasen zeigen auf das EINE Band.
    let values: Vec<&BandIn> = band_by_id.values().copied().collect();
    for b in values {
        if let Some(ids) = &b.link_ids {
            for id in ids {
                band_by_id.insert(id.as_str(), b);
            }
        }
    }
    if band_by_id.is_empty() && ctx.period_of_su.is_empty() {
        return Ok(Outcome::Findings(Vec::new()));
    }
    let mut out = Vec::new();
    for (&su_id, &pi) in &ctx.period_of_su {
        let p = &ctx.req.periods[pi];
        let (Some(n), Some(band)) = (ctx.node(su_id), band_by_id.get(p.id.as_str())) else { continue };
        let c = center_of(n);
        if c.y < band.y || c.y > band.y + band.height {
            out.push(finding(
                msg(
                    "outsideBand",
                    json!({ "node": n.name, "period": p.name, "y": rnd(c.y), "y0": rnd(band.y), "y1": rnd(band.y + band.height) }),
                ),
                vec![su_id.to_string()],
                Some(c),
            ));
        }
    }
    Ok(Outcome::Findings(out))
}

fn rule_band_missing(ctx: &mut Ctx, _: &CrossingStats) -> Result<Outcome, Cancelled> {
    let mut band_ids: HashSet<&str> = HashSet::new();
    for b in &ctx.req.bands {
        band_ids.insert(b.id.as_str());
        if let Some(ids) = &b.link_ids {
            band_ids.extend(ids.iter().map(String::as_str));
        }
    }
    let mut out = Vec::new();
    for p in &ctx.req.periods {
        let present: Vec<&String> = p.members.iter().filter(|m| ctx.node_by_id.contains_key(m.as_str())).collect();
        if !present.is_empty() && !band_ids.contains(p.id.as_str()) {
            let list = present.iter().map(|m| ctx.label(m)).collect::<Vec<_>>().join(", ");
            out.push(Finding {
                msg: msg("bandMissing", json!({ "period": p.name, "count": present.len(), "list": list })),
                su_ids: Some(present.iter().map(|m| (*m).clone()).collect()),
                at: None,
                path: None,
            });
        }
    }
    Ok(Outcome::Findings(out))
}

fn rule_box_overlap(ctx: &mut Ctx, _: &CrossingStats) -> Result<Outcome, Cancelled> {
    let mut out = Vec::new();
    let ns = &ctx.req.nodes;
    for i in 0..ns.len() {
        if i % 256 == 0 {
            ctx.check()?;
        }
        for j in (i + 1)..ns.len() {
            let (a, b) = (&ns[i], &ns[j]);
            if a.x < b.x + b.width - 0.5 && b.x < a.x + a.width - 0.5 && a.y < b.y + b.height - 0.5 && b.y < a.y + a.height - 0.5 {
                out.push(finding(msg("boxOverlap", json!({ "a": a.name, "b": b.name })), vec![a.id.clone(), b.id.clone()], Some(center_of(a))));
            }
        }
    }
    Ok(Outcome::Findings(out))
}

fn rule_ghost_edge(ctx: &mut Ctx, _: &CrossingStats) -> Result<Outcome, Cancelled> {
    const TOL: f64 = 6.0;
    let near_box = |p: Pt, n: &NodeIn| p.x >= n.x - TOL && p.x <= n.x + n.width + TOL && p.y >= n.y - TOL && p.y <= n.y + n.height + TOL;
    let mut out = Vec::new();
    for (ei, e) in ctx.req.edges.iter().enumerate() {
        let pts = &ctx.points[ei];
        if pts.len() < 2 {
            continue;
        }
        let (Some(s), Some(t)) = (ctx.node(&e.from_id), ctx.node(&e.to_id)) else { continue };
        let (first, last) = (pts[0], pts[pts.len() - 1]);
        if !near_box(first, s) {
            let px = js_hypot(first.x - (s.x + s.width / 2.0), first.y - (s.y + s.height / 2.0));
            out.push(finding(
                msg("ghostStart", json!({ "edge": ctx.edge_name(e), "px": rnd(px) })),
                vec![e.from_id.clone(), e.to_id.clone()],
                Some(first),
            ));
        }
        if !near_box(last, t) {
            let px = js_hypot(last.x - (t.x + t.width / 2.0), last.y - (t.y + t.height / 2.0));
            out.push(finding(
                msg("ghostEnd", json!({ "edge": ctx.edge_name(e), "px": rnd(px) })),
                vec![e.from_id.clone(), e.to_id.clone()],
                Some(last),
            ));
        }
    }
    Ok(Outcome::Findings(out))
}

/// Im Layout vorhandene Mitglieder einer Zeitgleich-Klasse.
fn present_of<'a>(ctx: &Ctx<'a>, cls: &[String]) -> Vec<&'a NodeIn> {
    cls.iter().filter_map(|id| ctx.node(id)).collect()
}

fn rule_contemporary_split(ctx: &mut Ctx, _: &CrossingStats) -> Result<Outcome, Cancelled> {
    // Zeitgleich-Klassen „Aus": gewollt nicht auf einer Höhe.
    if ctx.req.contemporary_off {
        return Ok(Outcome::Findings(Vec::new()));
    }
    let mut out = Vec::new();
    for cls in ctx.req.contemporary_classes.as_deref().unwrap_or(&[]) {
        let present = present_of(ctx, cls);
        if present.len() < 2 {
            continue;
        }
        let ids: Vec<&str> = present.iter().map(|n| n.id.as_str()).collect();
        // Widerspricht die Klasse den Relationen, ist sie Sache der Hinweis-Regel.
        if contemporary_contradiction(&ids, &ctx.adj).is_some() {
            continue;
        }
        // Math.min(...ys) / Math.max(...ys)
        let (mut min_y, mut max_y) = (f64::INFINITY, f64::NEG_INFINITY);
        for n in &present {
            min_y = js_min(min_y, n.y);
            max_y = js_max(max_y, n.y);
        }
        if max_y - min_y > 1.0 {
            let list = present.iter().map(|n| n.name.as_str()).collect::<Vec<_>>().join(" ~ ");
            out.push(finding(
                msg("contemporarySplit", json!({ "list": list, "dy": rnd(max_y - min_y) })),
                present.iter().map(|n| n.id.clone()).collect(),
                Some(center_of(present[0])),
            ));
        }
    }
    Ok(Outcome::Findings(out))
}

fn rule_contemporary_contradiction(ctx: &mut Ctx, _: &CrossingStats) -> Result<Outcome, Cancelled> {
    if ctx.req.contemporary_off {
        return Ok(Outcome::Findings(Vec::new()));
    }
    let mut out = Vec::new();
    for cls in ctx.req.contemporary_classes.as_deref().unwrap_or(&[]) {
        let present = present_of(ctx, cls);
        if present.len() < 2 {
            continue;
        }
        let ids: Vec<&str> = present.iter().map(|n| n.id.as_str()).collect();
        let Some((upper, lower)) = contemporary_contradiction(&ids, &ctx.adj) else { continue };
        let list = present.iter().map(|n| n.name.as_str()).collect::<Vec<_>>().join(" ~ ");
        out.push(finding(
            msg("contemporaryContradiction", json!({ "list": list, "upper": ctx.label(&upper), "lower": ctx.label(&lower) })),
            present.iter().map(|n| n.id.clone()).collect(),
            Some(center_of(present[0])),
        ));
    }
    Ok(Outcome::Findings(out))
}

fn rule_stacked_arcs(ctx: &mut Ctx, _: &CrossingStats) -> Result<Outcome, Cancelled> {
    // Zwei Hop-Punkte näher als der Bogen-Durchmesser (10 px) übermalen sich.
    const MIN_DIST: f64 = 10.0;
    let mut pts: Vec<(Pt, usize, Option<f64>)> = Vec::new();
    for (ei, e) in ctx.req.edges.iter().enumerate() {
        for &(x, y, r) in &e.c {
            pts.push((Pt { x, y }, ei, r));
        }
    }
    // Raster statt aller Paare: Kandidaten j > i aus den Nachbarzellen,
    // aufsteigend — dieselben Paare in derselben Reihenfolge.
    let grid = Grid::new(MIN_DIST + 0.5, pts.iter().map(|p| (p.0.x, p.0.y)));
    let mut out = Vec::new();
    let mut cand: Vec<usize> = Vec::new();
    for i in 0..pts.len() {
        if i % 1024 == 0 {
            ctx.check()?;
        }
        let a = pts[i];
        cand.clear();
        grid.near(a.0.x, a.0.y, |j| {
            if j > i {
                cand.push(j);
            }
        });
        cand.sort_unstable();
        for &j in &cand {
            let b = pts[j];
            let d = js_hypot(a.0.x - b.0.x, a.0.y - b.0.y);
            if d < MIN_DIST && d > 0.01 {
                let (ea, eb) = (&ctx.req.edges[a.1], &ctx.req.edges[b.1]);
                let mut f = finding(
                    msg("stackedArcs", json!({ "a": ctx.edge_name(ea), "b": ctx.edge_name(eb), "d": rnd(d) })),
                    vec![ea.from_id.clone(), ea.to_id.clone(), eb.from_id.clone(), eb.to_id.clone()],
                    Some(a.0),
                );
                if let Some(at) = f.at.as_mut() {
                    at.r = a.2;
                }
                out.push(f);
            }
        }
    }
    Ok(Outcome::Findings(out))
}

fn rule_false_reading(ctx: &mut Ctx, _: &CrossingStats) -> Result<Outcome, Cancelled> {
    let req = ctx.req;
    let model = build_reading_model(&req.edges, &ctx.points);
    let pairs = all_false_pairs(&model, &ctx.relation_keys, ctx.cancel)?;
    let path_for = |ctx: &Ctx, s: &str, t: &str, witness: &Option<Vec<(Junction, StepDir)>>| -> Option<Vec<Pt>> {
        match (witness, ctx.node(s), ctx.node(t)) {
            (Some(w), Some(sn), Some(tn)) => Some(witness_path(w, sn, tn)),
            _ => None,
        }
    };
    // Engine-R15-Verstöße: derselbe Linienzug zum Rot-Einfärben, auch wenn die
    // App die Stelle nicht meldet.
    for v in &req.engine_r15 {
        ctx.check()?;
        let w = find_witness(&model, &v.s, &v.t);
        if let Some(p) = path_for(ctx, &v.s, &v.t, &w) {
            ctx.engine_paths.insert(v.index, p);
        }
    }
    let mut out = Vec::new();
    for (s, t) in pairs {
        ctx.check()?;
        let witness = find_witness(&model, s, t);
        let first = witness.as_ref().and_then(|w| w.first()).map(|(j, _)| *j);
        // Sicherheitsnetz: eine Lesung, deren Linienzug einen schrägen Schritt
        // bräuchte, wäre ein Sprung zwischen getrennt gezeichneten Linien.
        let path = path_for(ctx, s, t, &witness);
        if path.as_ref().map(|p| has_diagonal_step(p)).unwrap_or(false) {
            continue;
        }
        let via = match &witness {
            Some(w) if !w.is_empty() => {
                json!({ "code": "falseReadingVia", "params": { "count": w.len(), "x": rnd(w[0].0.x), "y": rnd(w[0].0.y) } })
            }
            _ => Value::String(String::new()),
        };
        out.push(Finding {
            msg: msg("falseReading", json!({ "s": ctx.label(s), "t": ctx.label(t), "via": via })),
            su_ids: Some(vec![s.to_string(), t.to_string()]),
            at: first.map(|j| At { x: j.x, y: j.y, r: None }),
            path,
        });
    }
    Ok(Outcome::Findings(out))
}

fn rule_fallback_edge(ctx: &mut Ctx, _: &CrossingStats) -> Result<Outcome, Cancelled> {
    let mut out = Vec::new();
    for (ei, e) in ctx.req.edges.iter().enumerate() {
        if !e.fallback {
            continue;
        }
        let at = match ctx.node(&e.from_id) {
            Some(s) => Some(center_of(s)),
            None => ctx.points[ei].first().copied(),
        };
        out.push(finding(msg("fallbackEdge", json!({ "edge": ctx.edge_name(e) })), vec![e.from_id.clone(), e.to_id.clone()], at));
    }
    Ok(Outcome::Findings(out))
}

fn rule_trapped(ctx: &mut Ctx, _: &CrossingStats) -> Result<Outcome, Cancelled> {
    let mut out = Vec::new();
    for (&su_id, &pi) in &ctx.hint_period_of {
        let p = &ctx.req.periods[pi];
        let Some(n) = ctx.node(su_id) else { continue };
        if let Some(&ai) = ctx.period_of_su.get(su_id) {
            let assigned = &ctx.req.periods[ai];
            // Nur melden, wenn die Relationen eine STRENGERE Aussage erzwingen als die Zuweisung.
            if assigned.id == p.id {
                continue;
            }
            out.push(finding(
                msg("trappedRefine", json!({ "node": n.name, "assigned": assigned.name, "period": p.name })),
                vec![su_id.to_string()],
                Some(center_of(n)),
            ));
            continue;
        }
        out.push(finding(msg("trappedMissing", json!({ "node": n.name, "period": p.name })), vec![su_id.to_string()], Some(center_of(n))));
    }
    Ok(Outcome::Findings(out))
}

fn rule_outside_group(ctx: &mut Ctx, _: &CrossingStats) -> Result<Outcome, Cancelled> {
    let mut regions_of_base: HashMap<&str, Vec<Rect>> = HashMap::new();
    for g in &ctx.req.frames {
        let base = base_of(&g.id);
        if !ctx.trans_members_of.contains_key(base) {
            continue;
        }
        regions_of_base.entry(base).or_default().extend(region_of(g));
    }
    let mut out = Vec::new();
    for (&base, members) in &ctx.trans_members_of {
        let Some(region) = regions_of_base.get(base) else { continue }; // Gruppe gar nicht gezeichnet
        // `groups.find(g => g.id === base)?.name ?? base`
        let gname: &str = ctx.req.groups.iter().find(|g| g.id == base).and_then(|g| g.name.as_deref()).unwrap_or(base);
        for &m in members {
            let Some(n) = ctx.node(m) else { continue };
            let c = center_of(n);
            if !region.iter().any(|r| in_rect(c, r)) {
                out.push(finding(msg("outsideGroup", json!({ "node": n.name, "group": gname })), vec![m.to_string()], Some(c)));
            }
        }
    }
    Ok(Outcome::Findings(out))
}

/// Reihenfolge wie das Register der TS-Fassung; sortiert wird danach stabil nach Schwere und Nummer.
const RULES: &[Rule] = &[
    Rule { id: "aufwaertskante", severity: "TABU", tabu_no: Some(1), app_no: None, run: rule_upward },
    Rule { id: "kante-durch-knoten", severity: "TABU", tabu_no: Some(2), app_no: None, run: rule_through_node },
    Rule { id: "unmarkierte-kreuzung", severity: "TABU", tabu_no: Some(3), app_no: None, run: rule_unmarked_crossing },
    Rule { id: "fremd-in-gruppe", severity: "TABU", tabu_no: Some(4), app_no: None, run: rule_foreign_in_group },
    Rule { id: "gruppen-ueberlappung", severity: "TABU", tabu_no: Some(11), app_no: None, run: rule_group_overlap },
    Rule { id: "fremd-im-band", severity: "TABU", tabu_no: Some(4), app_no: None, run: rule_foreign_in_band },
    Rule { id: "mitglied-ausserhalb-band", severity: "TABU", tabu_no: Some(6), app_no: None, run: rule_outside_band },
    Rule { id: "band-fehlt", severity: "TABU", tabu_no: Some(7), app_no: None, run: rule_band_missing },
    Rule { id: "box-ueberlappung", severity: "TABU", tabu_no: Some(8), app_no: None, run: rule_box_overlap },
    Rule { id: "kante-ohne-knoten", severity: "TABU", tabu_no: Some(9), app_no: None, run: rule_ghost_edge },
    Rule { id: "zeitgleich-getrennt", severity: "TABU", tabu_no: Some(10), app_no: None, run: rule_contemporary_split },
    Rule { id: "zeitgleich-widerspruch", severity: "HINWEIS", tabu_no: None, app_no: None, run: rule_contemporary_contradiction },
    Rule { id: "gestapelte-boegchen", severity: "TABU", tabu_no: Some(5), app_no: None, run: rule_stacked_arcs },
    Rule { id: "fehl-lesung", severity: "TABU", tabu_no: Some(15), app_no: None, run: rule_false_reading },
    Rule { id: "kante-ohne-linienzug", severity: "HINWEIS", tabu_no: None, app_no: None, run: rule_fallback_edge },
    Rule { id: "eingeschlossen-ohne-zuweisung", severity: "HINWEIS", tabu_no: None, app_no: None, run: rule_trapped },
    Rule { id: "gruppen-mitglied-ausserhalb", severity: "TABU", tabu_no: Some(16), app_no: None, run: rule_outside_group },
];

fn severity_order(s: &str) -> usize {
    match s {
        "TABU" => 0,
        "REGEL" => 1,
        _ => 2,
    }
}

/// Sortierschlüssel: Engine-Nummern zuerst, dann App-Regeln, dann der Rest.
fn rule_no_order(r: &RuleResult) -> u32 {
    r.tabu_no.unwrap_or(match r.app_no {
        Some(a) => 100 + a,
        None => 999,
    })
}

// ── Hauptfunktion ────────────────────────────────────────────────────────

pub fn audit(req: &AuditRequest, cancel: &AtomicBool) -> Result<AuditResponse, Cancelled> {
    let t0 = std::time::Instant::now();

    let points: Vec<Vec<Pt>> = req.edges.iter().map(|e| e.p.chunks_exact(2).map(|c| Pt { x: c[0], y: c[1] }).collect()).collect();
    let mut node_by_id: HashMap<&str, usize> = HashMap::new();
    for (i, n) in req.nodes.iter().enumerate() {
        node_by_id.insert(n.id.as_str(), i);
    }
    let relation_keys: IndexSet<String> = req.relations.iter().map(|(f, t)| format!("{f}→{t}")).collect();
    let mut adj: HashMap<String, Vec<String>> = HashMap::new();
    for k in &relation_keys {
        // `k.indexOf('→')` — die ERSTE Fundstelle trennt
        if let Some(i) = k.find('→') {
            adj.entry(k[..i].to_string()).or_default().push(k[i + '→'.len_utf8()..].to_string());
        }
    }

    let mut period_of_su: IndexMap<&str, usize> = IndexMap::new();
    for (pi, p) in req.periods.iter().enumerate() {
        for m in &p.members {
            period_of_su.entry(m.as_str()).or_insert(pi);
        }
    }
    let mut parent_of: HashMap<&str, &str> = HashMap::new();
    for p in &req.periods {
        for sub in p.sub_period_ids.as_deref().unwrap_or(&[]) {
            parent_of.insert(sub.as_str(), p.id.as_str());
        }
    }
    let mut ancestors_of: HashMap<&str, Vec<&str>> = HashMap::new();
    for p in &req.periods {
        let mut chain: Vec<&str> = Vec::new();
        let mut cur = parent_of.get(p.id.as_str()).copied();
        // `while (cur && !chain.includes(cur))` — eine leere Id gilt in JS als „nichts"
        while let Some(c) = cur {
            if c.is_empty() || chain.contains(&c) {
                break;
            }
            chain.push(c);
            cur = parent_of.get(c).copied();
        }
        ancestors_of.insert(p.id.as_str(), chain);
    }

    // Id → Gruppe (bei doppelter Id die letzte)
    let mut group_by_id: HashMap<&str, &GroupIn> = HashMap::new();
    for g in &req.groups {
        group_by_id.insert(g.id.as_str(), g);
    }
    fn collect<'a>(
        gid: &'a str,
        into: &mut IndexSet<&'a str>,
        seen: &mut HashSet<&'a str>,
        group_by_id: &HashMap<&'a str, &'a GroupIn>,
        node_by_id: &HashMap<&'a str, usize>,
    ) {
        if !seen.insert(gid) {
            return;
        }
        let Some(&g) = group_by_id.get(gid) else { return };
        for m in &g.members {
            if node_by_id.contains_key(m.as_str()) {
                into.insert(m.as_str());
            }
        }
        for s in g.subgroup_ids.as_deref().unwrap_or(&[]) {
            collect(s.as_str(), into, seen, group_by_id, node_by_id);
        }
    }
    let mut trans_members_of: IndexMap<&str, IndexSet<&str>> = IndexMap::new();
    for g in &req.groups {
        let mut set = IndexSet::new();
        collect(g.id.as_str(), &mut set, &mut HashSet::new(), &group_by_id, &node_by_id);
        trans_members_of.insert(g.id.as_str(), set);
    }

    // Id → Position der Periode (bei doppelter Id die letzte)
    let mut period_by_id: HashMap<&str, usize> = HashMap::new();
    for (pi, p) in req.periods.iter().enumerate() {
        period_by_id.insert(p.id.as_str(), pi);
    }

    // Eingeschlossene SUs: chronologisch zwingend in einer Periode/Phase.
    // Primär aus den Schranken (`forcedPeriodOfSu` des Clients); ohne den
    // Eintrag: Nachbar-Suche.
    let mut trapped_in_period: IndexMap<&str, usize> = IndexMap::new();
    if let Some(forced) = &req.forced_period_of_su {
        for (su, pid) in forced {
            if let Some(&pi) = period_by_id.get(pid.as_str()) {
                trapped_in_period.insert(su.as_str(), pi);
            }
        }
    } else {
        let mut succ: HashMap<&str, Vec<&str>> = HashMap::new();
        let mut pred: HashMap<&str, Vec<&str>> = HashMap::new();
        for (f, t) in &req.relations {
            succ.entry(f.as_str()).or_default().push(t.as_str());
            pred.entry(t.as_str()).or_default().push(f.as_str());
        }
        fn reach_periods<'a>(
            start: &'a str,
            adj: &HashMap<&'a str, Vec<&'a str>>,
            period_of_su: &IndexMap<&'a str, usize>,
            periods: &'a [PeriodIn],
        ) -> IndexSet<&'a str> {
            let mut seen: HashSet<&str> = HashSet::new();
            seen.insert(start);
            let mut stack: Vec<&str> = vec![start];
            let mut found: IndexSet<&str> = IndexSet::new();
            while let Some(cur) = stack.pop() {
                for &nx in adj.get(cur).map(Vec::as_slice).unwrap_or(&[]) {
                    if !seen.insert(nx) {
                        continue;
                    }
                    stack.push(nx);
                    if let Some(&pi) = period_of_su.get(nx) {
                        found.insert(periods[pi].id.as_str());
                    }
                }
            }
            found
        }
        fn anc<'m, 'a>(ancestors_of: &'m HashMap<&'a str, Vec<&'a str>>, id: &str) -> &'m [&'a str] {
            ancestors_of.get(id).map(Vec::as_slice).unwrap_or(&[])
        }
        for n in &req.nodes {
            if period_of_su.contains_key(n.id.as_str()) {
                continue;
            }
            let up = reach_periods(&n.id, &pred, &period_of_su, &req.periods);
            if up.is_empty() {
                continue;
            }
            let down = reach_periods(&n.id, &succ, &period_of_su, &req.periods);
            if down.is_empty() {
                continue;
            }
            // TIEFSTE gemeinsame Periode über alle (Vorfahr, Nachfahr)-Paare.
            let mut best: Option<usize> = None;
            let mut best_depth: i64 = -1;
            for &u in &up {
                let mut chain_u: Vec<&str> = vec![u];
                chain_u.extend(anc(&ancestors_of, u).iter().copied());
                for &d in &down {
                    let mut set_d: HashSet<&str> = HashSet::new();
                    set_d.insert(d);
                    set_d.extend(anc(&ancestors_of, d).iter().copied());
                    let Some(&common) = chain_u.iter().find(|id| set_d.contains(**id)) else { continue };
                    // `if (!common) continue` — eine leere Id gilt in JS als „nichts gefunden"
                    if common.is_empty() {
                        continue;
                    }
                    let depth = anc(&ancestors_of, common).len() as i64;
                    if depth > best_depth {
                        best_depth = depth;
                        best = period_by_id.get(common).copied();
                    }
                }
            }
            if let Some(b) = best {
                trapped_in_period.insert(n.id.as_str(), b);
            }
        }
    }

    let hint_period_of: IndexMap<&str, usize> = match &req.hint_period_of_su {
        Some(hint) => {
            let mut m = IndexMap::new();
            for (su, pid) in hint {
                if let Some(&pi) = period_by_id.get(pid.as_str()) {
                    m.insert(su.as_str(), pi);
                }
            }
            m
        }
        None => trapped_in_period.clone(),
    };

    let mut allowed_periods_of: HashMap<&str, &Vec<String>> = HashMap::new();
    for (su, ids) in req.allowed_periods_of_su.as_deref().unwrap_or(&[]) {
        allowed_periods_of.insert(su.as_str(), ids);
    }

    let mut ctx = Ctx {
        req,
        cancel,
        points,
        node_by_id,
        relation_keys,
        adj,
        period_of_su,
        ancestors_of,
        trans_members_of,
        reading_down: req.direction.as_deref() != Some("UP"),
        trapped_in_period,
        hint_period_of,
        allowed_periods_of,
        engine_paths: BTreeMap::new(),
    };
    let mut crossing_stats = compute_crossing_stats(&ctx)?;
    let crossings = Crossings {
        total: crossing_stats.wanted + crossing_stats.unwanted_marked + crossing_stats.findings.len(),
        wanted: crossing_stats.wanted,
        unwanted_marked: crossing_stats.unwanted_marked,
        unwanted_unmarked: crossing_stats.findings.len(),
    };

    let mut rules: Vec<RuleResult> = Vec::new();
    for rule in RULES {
        let outcome = if rule.id == "unmarkierte-kreuzung" {
            Ok(Ok(Outcome::Findings(std::mem::take(&mut crossing_stats.findings))))
        } else {
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| (rule.run)(&mut ctx, &crossing_stats)))
        };
        let outcome = match outcome {
            Ok(Ok(o)) => o,
            Ok(Err(Cancelled)) => return Err(Cancelled),
            Err(panic) => {
                let error = panic
                    .downcast_ref::<&str>()
                    .map(|s| s.to_string())
                    .or_else(|| panic.downcast_ref::<String>().cloned())
                    .unwrap_or_else(|| "panic".to_string());
                Outcome::Skipped(msg("ruleFailed", json!({ "error": error })))
            }
        };
        rules.push(match outcome {
            Outcome::Findings(findings) => RuleResult {
                rule_id: rule.id,
                severity: rule.severity,
                tabu_no: rule.tabu_no,
                app_no: rule.app_no,
                checked: true,
                skipped: None,
                findings,
            },
            Outcome::Skipped(m) => RuleResult {
                rule_id: rule.id,
                severity: rule.severity,
                tabu_no: rule.tabu_no,
                app_no: rule.app_no,
                checked: false,
                skipped: Some(m),
                findings: Vec::new(),
            },
        });
    }
    // Innerhalb der Schwere nach NUMMER — mehrere Regeln derselben Nummer stehen beieinander (stabil).
    rules.sort_by(|a, b| severity_order(a.severity).cmp(&severity_order(b.severity)).then(rule_no_order(a).cmp(&rule_no_order(b))));
    let count = |sev: &str| rules.iter().filter(|r| r.severity == sev).map(|r| r.findings.len()).sum::<usize>();
    Ok(AuditResponse {
        ms: t0.elapsed().as_millis() as u64,
        counts: Counts { tabu: count("TABU"), regel: count("REGEL"), hinweis: count("HINWEIS") },
        crossings,
        rules,
        engine_paths: ctx.engine_paths,
    })
}
