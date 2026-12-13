//! Port von src/routingOrtho.js (v3.1.1) — gemergtes orthogonales Routing (route 'm1').
//!
//! Struktur des Ports:
//! · Segmente leben in einer Arena (`SegArena`, Index = Identität); `S` ist die Liste der lebenden
//!   Segment-Indizes in JS-Reihenfolge. `RT.segs` und die by-value-Referenzen (crossPts/arcs/m2)
//!   entstehen erst bei der Ausgabe als Kopien.
//! · Netze leben in einer Arena (`Vec<Net>`); die Maps netA/netC/netB halten Indizes, so dass ein
//!   Netz unter mehreren Schlüsseln (geteilte Sammel-Netze) dieselbe Identität hat.
//! · Die lazy Eigentümer-Caches `_tc/_nb/_sc` (JS: number | MIX | undefined) sind `Cell<i64>` in der
//!   Arena (−2 = undefined, −1 = MIX, ≥ 0 = Wert) — inhaltlich gleiche Logik, im Dump ignoriert.
//! · `RouteCtx` ersetzt die JS-Closures `RT.compact()`/`RT.repair(sel)`: `route_ortho` gibt
//!   `(RT, RouteCtx)` zurück; `routing_compact::compact_routing(&mut ctx, o, log)` und
//!   `routing_repair::repair_routing(&mut ctx, sel, log)` sind freie Funktionen darauf.
//!
//! Die deutschen Kommentare des JS sind übernommen (sie dokumentieren das Verfahren).

#![allow(non_snake_case)]
#![allow(clippy::too_many_arguments)]

use crate::constants::*;
use crate::jscoll::{JsMap, JsSet};
use crate::jsmath::*;
use crate::spatial::{CellIndex, IvIndex};
use crate::types::*;
use serde_json::{json, Value};
use std::cell::Cell;
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

/* ── Kantenrouting — Verfahren „orthogonal" ─────
   Erster Wurf, nur Modus 1 (orthogonal). Grundsätze:
   · Jeder Knoten hat genau EINEN ausgehenden und EINEN eingehenden
     vertikalen Stub (Mindestlänge RT_STUB = halbe Knotenhöhe).
   · Fan-out teilt sich unter dem Knoten einen Verteil-Trunk, Fan-in über
     dem Knoten einen Sammel-Trunk — Regel M1: Kanten mit demselben Ziel
     münden ineinander (gemeinsamer Trunk bzw. gemeinsame Senkrechte am
     Ziel-x bei Einzelsprüngen).
   · Kanal-Modell: jeder waagerechte Lauf ist ein Netz (Trunk auf einer
     Spur + senkrechte Beinchen zu den Pins oben/unten).
   · Regel M2: kollineare Überlappungen von Kanten, die NICHT dasselbe
     Ziel haben, werden erkannt und als Verstoß gemeldet.
   Das Routing ändert nur den Kantenverlauf — Ebenen, Reihenfolgen und
   x-Positionen aus den Stufen 1–8 bleiben unangetastet. */

/// Mindestlänge der vertikalen Andock-Kanten
pub const RT_STUB: f64 = NH / 2.0;
/// Wunschabstand zwischen Spuren — ein Markerdurchmesser plus ein Radius Spielraum (R5)
pub const RT_TS: f64 = 3.0 * MR + 1.0;
/// Mindest-x-Lücke zweier Netze auf derselben Spur
pub const RT_GAPX: f64 = 6.0;

/// Log-Callback (`o.log`, PORTING §2.12)
pub type Log<'a> = Option<&'a mut dyn FnMut(&str)>;
/// Beobachtungs-Array (`o.trace`): je Eintrag ein JSON-Objekt wie im JS; je Lauf geleert.
pub type Trace<'a> = Option<&'a mut Vec<Value>>;
/// `o.relayout(chTracks, Xc)` (pipeline.js:133, Option yCompact) → `{Xc, G}` oder null
pub type Relayout<'a> = Option<&'a dyn Fn(&[f64], &Xc) -> Option<Relaid>>;   // seit v3.11.0: Höhenbedarf je Kanal (px) statt Spurzahl

#[inline]
fn fcmp(a: f64, b: f64) -> Ordering {
    // PORT-RISK: Komparator `a-b` auf f64; NaN kommt in Koordinaten nicht vor → Equal als Rückfall
    a.partial_cmp(&b).unwrap_or(Ordering::Equal)
}
/// Schlüssel-Bits einer JS-Zahl (SameValueZero: −0 ≡ 0; NaN kommt nicht vor)
#[inline]
fn kb(x: f64) -> u64 { if x == 0.0 { 0 } else { x.to_bits() } }
/// `Math.round(x*100)/100`
#[inline]
fn r2(x: f64) -> f64 { js_round(x * 100.0) / 100.0 }
#[inline]
fn log(l: &mut Log, s: String) { if let Some(f) = l.as_mut() { f(&s); } }

/* ═══ interne Strukturen ═══════════════════════════════════════════════ */

/// Spalte einer Kante `{k, x}` (routingOrtho.js:299/:304-306)
#[derive(Clone, Copy, Debug)]
pub struct Col { pub k: usize, pub x: f64 }
/// Kante als Spaltenfolge (routingOrtho.js:298/:310)
#[derive(Clone, Debug)]
pub struct Edge { pub id: usize, pub na: usize, pub nb: usize, pub tCls: usize, pub eCls: usize, pub cols: Vec<Col> }

/// Kreuzung in Index-Form (JS: `{x,y,hSeg,vSeg}` mit Segment-Referenzen)
#[derive(Clone, Copy, Debug)]
pub struct CpI { pub x: f64, pub y: f64, pub h: usize, pub v: usize }
/// Bogen in Index-Form (JS: `{hSeg,y,xa,xb,cps}`)
#[derive(Clone, Debug)]
pub struct ArcI { pub h: usize, pub y: f64, pub xa: f64, pub xb: f64, pub cps: Vec<CpI> }
/// Ergebnis von `marksNow()` (routingOrtho.js:1512-1633) in Index-Form
#[derive(Clone, Debug, Default)]
pub struct Marks { pub cross: Vec<CpI>, pub m2: Vec<(usize, usize)>, pub dots: Vec<Pt>, pub arcs: Vec<ArcI> }

const CACHE_UNDEF: i64 = -2;
const CACHE_MIX: i64 = -1;

/// Segment-Arena: Index = Objekt-Identität des JS-Segments. Caches parallel (Cell → `&self`-Zugriff).
#[derive(Clone, Debug, Default)]
pub struct SegArena {
    pub v: Vec<Seg>,
    tc: Vec<Cell<i64>>,
    nb: Vec<Cell<i64>>,
    sc: Vec<Cell<i64>>,
}
impl SegArena {
    pub fn push(&mut self, s: Seg) -> usize {
        self.v.push(s);
        self.tc.push(Cell::new(CACHE_UNDEF)); self.nb.push(Cell::new(CACHE_UNDEF)); self.sc.push(Cell::new(CACHE_UNDEF));
        self.v.len() - 1
    }
    #[inline] pub fn len(&self) -> usize { self.v.len() }
    #[inline] pub fn is_empty(&self) -> bool { self.v.is_empty() }
    /// `unCache(s)`: `s._tc=s._nb=s._sc=undefined`
    #[inline] pub fn un_cache(&self, i: usize) { self.tc[i].set(CACHE_UNDEF); self.nb[i].set(CACHE_UNDEF); self.sc[i].set(CACHE_UNDEF); }
}
impl std::ops::Index<usize> for SegArena { type Output = Seg; #[inline] fn index(&self, i: usize) -> &Seg { &self.v[i] } }
impl std::ops::IndexMut<usize> for SegArena { #[inline] fn index_mut(&mut self, i: usize) -> &mut Seg { &mut self.v[i] } }

/// Kontext des Routing-Laufs — ersetzt das JS-`ctx`-Objekt der Closures `RT.repair`/`RT.compact`
/// (routingOrtho.js:1723/:1727: `{S, G, marksNow, related, disjoint, log, RT, Xc, Ent, C, convergeOK, cpsByV}`).
///
/// Nutzung in pipeline.rs wie im JS:
/// ```text
/// let (mut RT, mut ctx) = route_ortho(m, C, Ras, Ent, &Xc, &G, &p, relayout, log, trace);
/// if p.compact { RT = compact_routing(&mut ctx, &p, log); G = RT.G.clone().unwrap(); Xc = RT.Xc.clone().unwrap(); }
/// … xDef-Runden (jeder Lauf ein neuer ctx) …
/// if p.repair.truthy() { RT = repair_routing(&mut ctx, &p.repair, log); }
/// ```
/// `compact_routing` setzt `G`, `rt`, `marks` im Kontext fort (JS: `out.repair`-Closure mit `G:G2, RT:out`),
/// `repair_routing` mutiert Segmente in place und hängt Brücken an `S`/`segs` (JS: `S.push`).
pub struct RouteCtx {
    /// Segment-Arena (alle je erzeugten Segmente; `dead`/nicht in `S` = entfallen)
    pub segs: SegArena,
    /// lebende Segmente in JS-Reihenfolge (`let S`)
    pub S: Vec<usize>,
    /// Kanten (ids = Index); nur na/nb/tCls/eCls/cols
    pub edges: Vec<Edge>,
    /// `o.srcStem` → `related = allSameTgt || allSameSrc`
    pub src_stem: bool,
    /// Geometrie des Laufs (nach relayout; nach Kompaktierung die Kopie G2)
    pub G: G,
    /// x-Lagen des Laufs (nach relayout)
    pub Xc: Xc,
    /// `Ent.ents[i].kind==='d' ? lay : None` (für die Kompaktierung, RT.Xadj-Säulen)
    pub ent_d_lay: Vec<Option<usize>>,
    /// `Ent.entOfV`
    pub ent_of_v: Vec<usize>,
    /// `C.verts`
    pub verts: Vec<Vec<usize>>,
    /// `C.vOf` (Knoten -> kontrahierte Einheit) — R15-Erkennung im Reparatur-Nachpass (seit v3.5.0)
    pub v_of: Vec<usize>,
    /// alle Kanten des Modells als (vOf[a], vOf[b]) — R15-Erkennung im Reparatur-Nachpass (seit v3.5.0)
    pub real_v: JsSet<(usize, usize)>,
    /// zuletzt erzeugtes RT (Basis für `Object.assign({}, RT, …)` in compact/repair)
    pub rt: RT,
    /// Marken des letzten `marksNow()` (Start-Marken der Reparatur, routingRepair.js:96)
    pub marks: Marks,
    /// Kanten mit Stamm-Ende (Option stemEnd, seit v4.12.0) — 0: der Schalter hat in diesem Lauf nichts geändert
    pub n_stem_end: usize,
}

impl RouteCtx {
    /// `disjoint(A,B)`
    #[inline]
    pub fn disjoint(a: &JsSet<usize>, b: &JsSet<usize>) -> bool { for x in a.iter() { if b.has(x) { return false; } } true }
    fn cache_of(&self, s: usize, which: u8) -> i64 {
        let cell = match which { 0 => &self.segs.tc[s], 1 => &self.segs.nb[s], _ => &self.segs.sc[s] };
        if cell.get() == CACHE_UNDEF {
            let mut t = CACHE_MIX; let mut first = true;
            for &id in self.segs[s].own.iter() {
                let e = &self.edges[id];
                let c = match which { 0 => e.tCls, 1 => e.nb, _ => e.na } as i64;
                if first { t = c; first = false; } else if c != t { t = CACHE_MIX; break; }
            }
            cell.set(t);
        }
        cell.get()
    }
    /// `tcOf(s)` — Sichtziel-Klasse aller Eigentümer oder MIX
    #[inline] pub fn tc_of(&self, s: usize) -> i64 { self.cache_of(s, 0) }
    /// `nbOf(s)`
    #[inline] pub fn nb_of(&self, s: usize) -> i64 { self.cache_of(s, 1) }
    /// `scOf(s)`
    #[inline] pub fn sc_of(&self, s: usize) -> i64 { self.cache_of(s, 2) }
    #[inline] pub fn un_cache(&self, s: usize) { self.segs.un_cache(s); }
    /// `allSameTgt(a,b)`
    #[inline] pub fn all_same_tgt(&self, a: usize, b: usize) -> bool { let t = self.tc_of(a); t != CACHE_MIX && t == self.tc_of(b) }
    /// `sameNb(a,b)` — Einmündung verlangt dasselbe SICHTZIEL (nb)
    #[inline] pub fn same_nb(&self, a: usize, b: usize) -> bool { let n = self.nb_of(a); n != CACHE_MIX && n == self.nb_of(b) }
    /// `allSameSrc(a,b)` — exakt dieselbe Sicht-Quelle
    #[inline] pub fn all_same_src(&self, a: usize, b: usize) -> bool { let n = self.sc_of(a); n != CACHE_MIX && n == self.sc_of(b) }
    /// `related(a,b)`: gleiches Ziel; mit srcStem auch gleiche Quelle (routingOrtho.js:1049)
    #[inline] pub fn related(&self, a: usize, b: usize) -> bool { self.all_same_tgt(a, b) || (self.src_stem && self.all_same_src(a, b)) }
    /// `[...a.own].some(id=>b.own.has(id))`
    #[inline] pub fn share_owner(&self, a: usize, b: usize) -> bool { !Self::disjoint(&self.segs[a].own, &self.segs[b].own) }

    /* Verschmelzbarkeit gleich-zieliger Senkrechter a, b (xDef-Ausnahme,
       auch Rest-Engstellen der Kompaktierung): nur harmlose Konvergenz, wenn
       kein kreuzender Lauf im y-Überlapp eine Verbindungsstelle (Lauf-Ende,
       Einmündungspunkt) im Spalt [xa, xb] hat — sonst kreuzt er nur die eine
       Säule und knickt an der anderen ab, das Bögchen wird auf ARC_MIN
       geklemmt und sein Fuß landet auf dem Knick. cpsOf: Senkrechte → Kreuzungen. */
    pub fn cps_by_v(cps: &[CpI]) -> JsMap<usize, Vec<CpI>> {
        let mut m: JsMap<usize, Vec<CpI>> = JsMap::new();
        for cp in cps { m.entry_or_insert_with(cp.v, Vec::new).push(*cp); }
        m
    }
    /// Lauf-Enden-Index für `converge_ok` (seit v3.10.0): gerundetes x → (x, y) aller Enden lebender Quer-Läufe.
    pub fn run_ends_index(&self) -> HashMap<i64, Vec<(f64, f64, f64)>> {
        let mut m: HashMap<i64, Vec<(f64, f64, f64)>> = HashMap::new();           // x → (x, y, x des anderen Endes)
        for &s in &self.S { let g = &self.segs[s]; if !g.h || g.dead == Some(true) { continue; }
            m.entry(js_round(g.x1) as i64).or_default().push((g.x1, g.y1, g.x2));
            m.entry(js_round(g.x2) as i64).or_default().push((g.x2, g.y1, g.x1)); }
        m
    }
    /// Verbindungsstelle im Überlapp zweier Säulen (x-Lagen xa, xb; y-Überlapp [yl, yh]): ein Quer-Lauf endet an
    /// einer der beiden, ohne die andere zu verbinden (ein Lauf von xa nach xb ist die erlaubte Einmündung).
    pub fn run_end_between(ends: &HashMap<i64, Vec<(f64, f64, f64)>>, xa: f64, xb: f64, yl: f64, yh: f64, eps: f64) -> bool {
        for (cx, ox) in [(xa, xb), (xb, xa)] { let k = js_round(cx) as i64;
            for kk in k - 1..=k + 1 { if let Some(l) = ends.get(&kk) { for &(x, y, xo) in l {
                if (x - cx).abs() < 0.25 && y >= yl - eps && y <= yh + eps && (xo - ox).abs() >= 0.25 { return true; } } } } }
        false
    }
    /// Seit v3.10.0 zusätzlich (Befunde H5000_1/H5000_2, R15): KEINE Konvergenz, wenn im y-Überlapp an einer
    /// der beiden Säulen ein Quer-Lauf ENDET (T-Stück/Ecke), der nicht beide verbindet — der Lauf liest sich
    /// sonst in die Nachbarsäule hinein (bis R15_TOL). `ends` = `run_ends_index()`.
    pub fn converge_ok(&self, a: usize, b: usize, cps_of: &JsMap<usize, Vec<CpI>>, dots: &[Pt], ends: &HashMap<i64, Vec<(f64, f64, f64)>>) -> bool {
        let (sa, sb) = (&self.segs[a], &self.segs[b]);
        let yl = js_max(sa.y1, sb.y1); let yh = js_min(sa.y2, sb.y2);
        let gl = js_min(sa.x1, sb.x1) - 0.25; let gr = js_max(sa.x1, sb.x1) + 0.25;
        let in_gap = |p: f64, cx: f64| p >= gl && p <= gr && (p - cx).abs() > 0.25;
        if Self::run_end_between(ends, sa.x1, sb.x1, yl, yh, 0.25) { return false; }
        for v in [a, b] {
            if let Some(list) = cps_of.get(&v) {
                for cp in list {
                    if cp.y < yl - 0.25 || cp.y > yh + 0.25 { continue; }
                    let h = &self.segs[cp.h];
                    if in_gap(h.x1, cp.x) || in_gap(h.x2, cp.x) { return false; }
                    for d in dots {
                        if (d.y - h.y1).abs() < 0.3 && d.x > h.x1 - 0.3 && d.x < h.x2 + 0.3 && in_gap(d.x, cp.x) { return false; }
                    }
                }
            }
        }
        true
    }

    /* Marken (Kreuzungen · M2 · Einmündungs-Punkte · Bögchen) als Funktion
       der aktuellen Segmentmenge: der Reparatur-Nachpass (routingRepair.js,
       Option repair) legt Säulen um und berechnet sie danach neu. */
    pub fn marks_now(&self) -> Marks {
        let S = &self.S; let segs = &self.segs;
        /* Kreuzungen (H×V fremder Kanten) und M2-Prüfung (kollineare
           Überlappung fremder Kanten ohne gemeinsames Ziel). Deckungsgleiche
           Kreuzungen VERWANDTER Senkrechter (gemeinsame Ziel-Säule = eine
           Linie) zählen als EIN Kreuzungspunkt — ein Bögchen statt exakt
           gestapelter Marker; fremde Koinzidenzen bleiben getrennt (R13-Fall). */
        let mut cross: Vec<CpI> = Vec::new(); let mut m2: Vec<(usize, usize)> = Vec::new();
        let mut cp_seen: HashMap<(u64, u64), usize> = HashMap::new();
        /* Kandidatenpaare statt aller Paare (seit v3.5.1, Ergebnis bitidentisch): nur Paare, die sich nahe
           kommen, können eine Marke ergeben (alle Bedingungen unten verlangen Abstand < 0,25 px). Gesucht
           mit Rand 0,5 px über räumliche Indizes, dann nach (i, j) sortiert und in genau der Reihenfolge der
           früheren Doppelschleife abgearbeitet — cross, m2 und cp_seen sehen dieselbe Folge. Übersprungene
           Paare hatten keine Wirkung außer dem Füllen der Eigentümer-Caches (reine Memo-Werte). */
        let n = S.len();
        let hpos: Vec<usize> = (0..n).filter(|&i| segs[S[i]].h).collect();
        let vpos: Vec<usize> = (0..n).filter(|&i| !segs[S[i]].h).collect();
        let hix = IvIndex::new(hpos.iter().map(|&i| { let g = &segs[S[i]]; (g.y1, g.x1, g.x2, i) }));
        let vix = IvIndex::new(vpos.iter().map(|&i| { let g = &segs[S[i]]; (g.x1, g.y1, g.y2, i) }));
        let mut pairs: Vec<(usize, usize)> = Vec::new();
        {
            let cells = CellIndex::new(32.0, 0.5, vpos.iter().map(|&i| { let g = &segs[S[i]]; (g.x1, g.y1, g.y2, i) }));
            let mut buf: Vec<usize> = Vec::new();
            for &i in &hpos { let g = &segs[S[i]];
                buf.clear(); cells.query(g.y1, js_min(g.x1, g.x2) - 0.5, js_max(g.x1, g.x2) + 0.5, &mut buf);
                for &j in &buf { pairs.push(if i < j { (i, j) } else { (j, i) }); }
                buf.clear(); hix.query(g.y1, 0.5, g.x1, g.x2, 0.5, &mut buf);
                for &j in &buf { if j > i { pairs.push((i, j)); } } }
            for &i in &vpos { let g = &segs[S[i]];
                buf.clear(); vix.query(g.x1, 0.5, g.y1, g.y2, 0.5, &mut buf);
                for &j in &buf { if j > i { pairs.push((i, j)); } } }
        }
        pairs.sort_unstable(); pairs.dedup();
        for &(i, j) in &pairs {
            let (si, ti) = (S[i], S[j]); let (s, t) = (&segs[si], &segs[ti]);
            if s.h != t.h {
                let (hi, vi) = if s.h { (si, ti) } else { (ti, si) };
                let (h, v) = (&segs[hi], &segs[vi]);
                if v.x1 > h.x1 + 0.25 && v.x1 < h.x2 - 0.25 && h.y1 > v.y1 + 0.25 && h.y1 < v.y2 - 0.25
                   && Self::disjoint(&s.own, &t.own) {
                    let cp = CpI { x: v.x1, y: h.y1, h: hi, v: vi };
                    let key = (kb(r2(cp.x)), kb(r2(cp.y)));
                    let prev = cp_seen.get(&key).copied();
                    if let Some(p) = prev { if self.related(cross[p].v, cp.v) { continue; } }
                    if prev.is_none() { cp_seen.insert(key, cross.len()); }
                    cross.push(cp);
                } else if Self::disjoint(&s.own, &t.own) && !self.related(si, ti) {
                    /* Berührung: Endpunkt des einen im Innern des anderen — liest
                       sich als Anschluss und ist ohne gemeinsames Ziel verboten */
                    let h_end_on_v = ((h.x1 - v.x1).abs() < 0.25 || (h.x2 - v.x1).abs() < 0.25) && h.y1 > v.y1 + 0.25 && h.y1 < v.y2 - 0.25;
                    let v_end_on_h = ((v.y1 - h.y1).abs() < 0.25 || (v.y2 - h.y1).abs() < 0.25) && v.x1 > h.x1 + 0.25 && v.x1 < h.x2 - 0.25;
                    if h_end_on_v || v_end_on_h { m2.push((si, ti)); }
                }
            } else if s.h {
                if (s.y1 - t.y1).abs() < 0.25 && s.x1 < t.x2 - 0.25 && t.x1 < s.x2 - 0.25
                   && Self::disjoint(&s.own, &t.own) && !self.related(si, ti) { m2.push((si, ti)); }
            } else if (s.x1 - t.x1).abs() < 0.25 && s.y1 < t.y2 - 0.25 && t.y1 < s.y2 - 0.25
                   && Self::disjoint(&s.own, &t.own) && !self.related(si, ti) { m2.push((si, ti)); }
        }
        /* Einmündungs-Punkte aus der finalen Geometrie — allgemeine Regel:
           ein Punkt markiert jede gewollte Verbindung, an der mindestens DREI
           Arme zusammenlaufen: Ende auf fremdem Innern (T-Stück), Treffpunkt
           mehrerer Enden oder Einmündung auf gerader Linie. Reine Ecken (zwei
           Arme) und reine Kreuzungen (keine Enden) bekommen keinen Punkt.
           Beteiligt sein dürfen nur paarweise verwandte Segmente (gemeinsamer
           Eigentümer oder gleiches Ziel) — fremde Kontakte sind M2-Verstöße. */
        let mut dots: Vec<Pt> = Vec::new();
        {
            struct P { x: f64, y: f64, list: Vec<(usize, bool)> }
            let mut pts: JsMap<(u64, u64), P> = JsMap::new();
            let mut add_pt = |x: f64, y: f64, s: usize| {
                let k = (kb(r2(x)), kb(r2(y)));
                pts.entry_or_insert_with(k, || P { x, y, list: Vec::new() }).list.push((s, true));
            };
            for &s in S { let g = &segs[s]; add_pt(g.x1, g.y1, s); add_pt(g.x2, g.y2, s); }
            let interior = |s: &Seg, x: f64, y: f64| if s.h { (y - s.y1).abs() < 0.25 && x > s.x1 + 0.25 && x < s.x2 - 0.25 }
                                                      else { (x - s.x1).abs() < 0.25 && y > s.y1 + 0.25 && y < s.y2 - 0.25 };
            let mut cand: Vec<usize> = Vec::new();
            for p in pts.values() {
                let mut at = p.list.clone();
                /* nur Segmente nahe dem Punkt, in S-Reihenfolge (seit v3.5.1, wie zuvor der Lauf über S) */
                cand.clear(); hix.query(p.y, 0.5, p.x, p.x, 0.5, &mut cand); vix.query(p.x, 0.5, p.y, p.y, 0.5, &mut cand);
                cand.sort_unstable(); cand.dedup();
                for &i in &cand { let s = S[i]; if interior(&segs[s], p.x, p.y) { at.push((s, false)); } }
                let mut arms = 0; for q in &at { arms += if q.1 { 1 } else { 2 }; }
                if arms < 3 { continue; }
                let mut rel = true;
                'outer: for i in 0..at.len() { for j in i + 1..at.len() {
                    if !(self.share_owner(at[i].0, at[j].0) || self.related(at[i].0, at[j].0)) { rel = false; break 'outer; }
                } }
                if rel { dots.push(Pt { x: p.x, y: p.y }); }
            }
        }
        /* ── Bögchen-Geometrie (R5) ──
           Jede Kreuzung springt per Bögchen auf dem Quer-Lauf über die
           Senkrechte, Standard-Halbbreite MR. Wo benachbarte Bögchen sich
           überlappen würden, werden bis zu DREI aufeinanderfolgende Kreuzungen
           unter EINEM breiten Bogen zusammengelegt — erlaubt nur, wenn zwischen
           ihnen keine Verbindungsstelle liegt. Wo nicht zusammengelegt werden
           darf, schrumpfen die Bögchen auf den halben Nachbarabstand bzw. den
           Abstand zur Verbindungsstelle. Unter ARC_MIN wird nicht geschrumpft. */
        let mut arcs: Vec<ArcI> = Vec::new();
        {
            const ARC_MIN: f64 = 2.5; const MRG: f64 = 0.5;
            let mut by_h: JsMap<usize, Vec<CpI>> = JsMap::new();
            for cp in &cross { by_h.entry_or_insert_with(cp.h, Vec::new).push(*cp); }
            for (&hi, cps0) in by_h.iter() {
                let mut cps = cps0.clone(); cps.sort_by(|a, b| fcmp(a.x, b.x));
                let h = &segs[hi];
                let mut prot = vec![h.x1, h.x2];
                for d in &dots { if (d.y - h.y1).abs() < 0.3 && d.x > h.x1 - 0.3 && d.x < h.x2 + 0.3 { prot.push(d.x); } }
                let prot_l = |x: f64| { let mut m = MR; for &p in &prot { if p <= x { m = js_min(m, x - p); } } m };
                let prot_r = |x: f64| { let mut m = MR; for &p in &prot { if p >= x { m = js_min(m, p - x); } } m };
                let prot_in = |a: f64, b: f64| prot.iter().any(|&p| p > a + 0.25 && p < b - 0.25);
                let mut runs: Vec<Vec<CpI>> = Vec::new(); let mut cur = vec![cps[0]];
                for i in 1..cps.len() {
                    let cp = cps[i]; let pv = cur[cur.len() - 1];
                    if cp.x - pv.x < 2.0 * MR + MRG && cur.len() < 3 && !prot_in(pv.x, cp.x) { cur.push(cp); }
                    else { runs.push(std::mem::replace(&mut cur, vec![cp])); }
                }
                runs.push(cur);
                for ri in 0..runs.len() {
                    let run = &runs[ri];
                    let x0 = run[0].x; let x1r = run[run.len() - 1].x;
                    let mut r_l = js_min(MR, prot_l(x0) - MRG);
                    let mut r_r = js_min(MR, prot_r(x1r) - MRG);
                    if ri > 0 { let pv = &runs[ri - 1]; r_l = js_min(r_l, (x0 - pv[pv.len() - 1].x) / 2.0 - MRG); }
                    if ri + 1 < runs.len() { r_r = js_min(r_r, (runs[ri + 1][0].x - x1r) / 2.0 - MRG); }
                    r_l = js_max(ARC_MIN, r_l); r_r = js_max(ARC_MIN, r_r);
                    arcs.push(ArcI { h: hi, y: h.y1, xa: x0 - r_l, xb: x1r + r_r, cps: run.clone() });
                }
            }
        }
        Marks { cross, m2, dots, arcs }
    }

    /* ── Ausgabe-Konvertierung (by-value-Kopien wie canon.js) ── */
    pub fn rt_cp(&self, cp: &CpI) -> RtCrossPt { RtCrossPt { x: cp.x, y: cp.y, hSeg: self.segs[cp.h].clone(), vSeg: self.segs[cp.v].clone(), t: None, k: None } }
    pub fn rt_arc(&self, a: &ArcI) -> RtArc {
        RtArc { hSeg: self.segs[a.h].clone(), y: a.y, xa: a.xa, xb: a.xb, cps: a.cps.iter().map(|c| self.rt_cp(c)).collect(),
                ta: None, tb: None, len: None, poly: None, ax: None, ay: None, bx: None, by: None }
    }
    pub fn rt_segs(&self) -> Vec<Seg> { self.S.iter().map(|&i| self.segs[i].clone()).collect() }
    pub fn rt_cross(&self, m: &Marks) -> Vec<RtCrossPt> { m.cross.iter().map(|c| self.rt_cp(c)).collect() }
    pub fn rt_m2(&self, m: &Marks) -> Vec<M2> { m.m2.iter().map(|&(a, b)| M2 { a: self.segs[a].clone(), b: self.segs[b].clone() }).collect() }
    pub fn rt_arcs(&self, m: &Marks) -> Vec<RtArc> { m.arcs.iter().map(|a| self.rt_arc(a)).collect() }
}

/* ═══ Säulen-Register der Korridor-Glättung ═══════════════════════════ */

/// Registereintrag (routingOrtho.js:106 Dummy `{d, e, offs}` bzw. :117 Knoten `{x, v, resv}`)
struct ColReg { d: Option<usize>, e: Option<usize>, offs: Option<Vec<f64>>, x: f64, v: Option<usize>, resv: Option<f64> }
impl ColReg {
    /// `colXs(col)`: Säulen-x eines Registereintrags (aufgetrennte Ketten: alle Säulen)
    fn xs(&self, XA: &[f64]) -> Vec<f64> {
        match self.d { Some(d) => match &self.offs { Some(o) => o.iter().map(|&oo| XA[d] + oo).collect(), None => vec![XA[d]] }, None => vec![self.x] }
    }
}

/// Netz = ein waagerechter Trunk plus senkrechte Beinchen (routingOrtho.js:715-782)
#[derive(Clone, Debug)]
struct Net {
    g: usize, kind: char,
    pins: Vec<f64>, up_legs: Vec<f64>, down_legs: Vec<f64>, edges: Vec<usize>,
    stub_x: Option<f64>,
    /// Verteil-Netz: `stubs: Map(na -> {x, eids})`
    stubs_a: Option<JsMap<usize, (f64, Vec<usize>)>>,
    /// geteiltes Sammel-Netz: `stubs: [{x, eid}]`
    stubs_c: Option<Vec<(f64, usize)>>,
    pin_of: JsMap<usize, f64>,
    leg_of: Option<JsMap<usize, f64>>,
    drop_legs: Option<Vec<f64>>,
    shared: bool, stem_jog: bool,
    x1: f64, x2: f64, bar: bool,
    prec: Option<JsSet<usize>>,
    ci: usize, t: usize, y: f64,
}
impl Net {
    fn new(g: usize, kind: char) -> Net {
        Net { g, kind, pins: vec![], up_legs: vec![], down_legs: vec![], edges: vec![], stub_x: None, stubs_a: None, stubs_c: None,
              pin_of: JsMap::new(), leg_of: None, drop_legs: None, shared: false, stem_jog: false,
              x1: 0.0, x2: 0.0, bar: false, prec: None, ci: 0, t: 0, y: 0.0 }
    }
}
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum NetKey { Tgt(usize, usize), Str(String), EdgeI(usize, usize) }
/// Einzelsprung-Verbinder (routingOrtho.js:790)
struct Kon { g: usize, x: f64, a: usize, c: usize, id: usize }
/// Zeile der Slot-Vergabe (routingOrtho.js:613)
struct SlotRow { k: usize, ids: Vec<usize>, lo: f64, hi: f64, tx: f64 }

#[inline]
fn bx(G: &G, n: usize) -> &Box { G.r#box[n].as_ref().expect("G.box[n] fehlt für geroutete Kante") } // PORT-RISK: JS würde mit TypeError abbrechen

/// `routeOrtho(m, C, Ras, Ent, Xc, G, opts)` — routingOrtho.js:31-1729.
/// `relayout` = `opts.relayout` (yCompact), `log` = `opts.log`, `trace` = `opts.trace`.
pub fn route_ortho(m: &Model, C: &C, Ras: &Ras, Ent: &Ent, Xc_in: &Xc, G_in: &G, o: &Params,
                   relayout: Relayout, mut lg: Log, mut tr: Trace) -> (RT, RouteCtx) {
    if let Some(t) = tr.as_mut() { t.clear(); }
    let L = Ras.L;
    /* Spur-Sperrzonen (Option frameClear, geometry::clear_zones): je Kanal die Zonen der Rahmen- und Bandkanten mit
       x-Spanne und Abstand zur Reihe. Die Abstände hängen nicht von den Ebenenabständen ab — sie gelten auch nach
       der y-Kompaktierung (relayout), x bleibt dort unverändert. Leer = aus (Spuren wie bisher). */
    let zones: Vec<crate::geometry::ClearZone> = crate::geometry::clear_zones(m, G_in, &Xc_in.layerY, o);
    let mut zone_ch: Vec<Vec<usize>> = vec![Vec::new(); L.saturating_sub(1)];
    for (i, z) in zones.iter().enumerate() { if z.ch < zone_ch.len() { zone_ch[z.ch].push(i); } }

    /* ── Korridor-Glättung gegen Zickzack ──
       Eine Dummy-Kette darf von ihren Stufe-8-Positionen abweichen, solange
       sie zwischen ihren Zeilen-Nachbarn bleibt. Je Kette wird das freie
       Intervall (Nachbar-Kante + Abstand) über alle Ebenen geschnitten;
       ist der Schnitt nicht leer, bekommt die ganze Kette EIN gemeinsames x
       — bevorzugt Quell- oder Ziel-x (spart einen weiteren Knick), sonst
       die Intervallmitte. Bewegt wird nur innerhalb der jeweils aktuellen
       Nachbarpositionen: die Reihenfolge je Ebene, die Kreuzungszahl und
       Regel 2 bleiben dadurch per Konstruktion erhalten. Lange Ketten
       zuerst; spätere Ketten sehen die neuen Positionen der früheren. */
    /* Säulen-Auftrennung (Klassen-Kanten mit ≥2 Quellen UND ≥2 Sichtzielen,
       entities.js split): je Sichtziel ein Versatz, symmetrisch um die
       Dummy-Säule (i − (n−1)/2)·RT_TS. */
    let mut split_off: JsMap<usize, JsMap<usize, f64>> = JsMap::new();   // eCls -> Map(Sichtziel -> Versatz)
    let mut split_offs: JsMap<usize, Vec<f64>> = JsMap::new();           // eCls -> [Versätze]
    let e_idx: HashMap<(usize, usize), usize> = C.graph.vE.iter().enumerate().map(|(i, &[a, b])| ((a, b), i)).collect();
    {
        let mut tg: JsMap<usize, JsSet<usize>> = JsMap::new();
        for &[na, nb] in &m.E {
            let (a, b) = (C.graph.vOf[na], C.graph.vOf[nb]); if a == b { continue; }
            let ei = match e_idx.get(&(a, b)) { Some(&ei) => ei, None => continue };
            if Ent.splitN.is_empty() || Ent.splitN[ei] < 2 || Ent.chains[ei].is_empty() { continue; }
            tg.entry_or_insert_with(ei, JsSet::new).add(nb);
        }
        for (&ei, set) in tg.iter() {
            let mut nbs: Vec<usize> = set.iter().copied().collect();
            nbs.sort_by(|&p, &q| fcmp(bx(G_in, p).x, bx(G_in, q).x));
            let n = nbs.len();
            let mut mp = JsMap::new(); let mut offs = Vec::new();
            for (i, &nb) in nbs.iter().enumerate() { let off = (i as f64 - (n as f64 - 1.0) / 2.0) * RT_TS; mp.set(nb, off); offs.push(off); }
            split_off.set(ei, mp); split_offs.set(ei, offs);
        }
    }
    /// halbe Breite eines Dummys inkl. Auftrennung: `(DW + ((e.split||1)-1)*RT_TS)/2`
    fn d_half(e: &Entity) -> f64 { let n = e.split.unwrap_or(1); let n = if n == 0 { 1 } else { n }; (DW + ((n - 1) as f64) * RT_TS) / 2.0 }
    let hw_of = |ei: usize| -> f64 { let e = &Ent.ents[ei];
        if e.kind == "v" { let n = C.graph.verts[e.v.unwrap()].len() as f64; return (n * NW + (n - 1.0) * ZGAP) / 2.0; }
        if e.kind == "d" { return d_half(e); }
        0.0 };
    let mut XA: Vec<f64> = Xc_in.X.clone();
    let indeg_v: Vec<i32> = { let mut v = vec![0; C.graph.V]; for &[_, b] in &C.graph.vE { v[b] += 1; } v };
    let outdeg_v: Vec<i32> = { let mut v = vec![0; C.graph.V]; for &[a, _] in &C.graph.vE { v[a] += 1; } v };
    if !o.noGhost {
        const CLEAR: f64 = 6.0;
        let mut rows: Vec<Vec<usize>> = vec![Vec::new(); L];
        for (ei, e) in Ent.ents.iter().enumerate() { rows[e.lay].push(ei); }
        for r in rows.iter_mut() { r.sort_by(|&a, &b| fcmp(XA[a], XA[b])); }
        let mut idx_in: Vec<usize> = vec![0; Ent.NE];
        for r in &rows { for (i, &ei) in r.iter().enumerate() { idx_in[ei] = i; } }
        let mut chain_order: Vec<usize> = (0..C.graph.vE.len()).filter(|&ei| !Ent.chains[ei].is_empty()).collect();
        chain_order.sort_by(|&a, &b| Ent.chains[b].len().cmp(&Ent.chains[a].len()).then(a.cmp(&b)));
        /* Säulen-Register: JEDE senkrechte Säule ist Hindernis — die Dummy-
           Säulen ALLER Ketten und die Knoten-Spalten (Stubs). Parallel-Restriktion:
           fremde Säulen, deren Zeilenbereiche sich berühren, halten mindestens
           Markerabstand RT_TS. Einzige Ausnahme: Säulen von Kanten mit demselben
           Ziel dürfen EXAKT zusammenfallen (M1). */
        /* Ausweichschritte (3 px) bis über die größte Reservierung hinaus */
        let mut STEPS: Vec<f64> = Vec::new(); { let mut s = 3.0; while s <= 2.0 * RT_TS + 3.0 { STEPS.push(s); s += 3.0; } }
        let mut cols: Vec<ColReg> = Vec::new();
        let mut cols_row: Vec<Vec<usize>> = vec![Vec::new(); L];
        for (d, en) in Ent.ents.iter().enumerate() {
            if en.kind == "d" { let e = en.e.unwrap();
                cols_row[en.lay].push(cols.len());
                cols.push(ColReg { d: Some(d), e: Some(e), offs: split_offs.get(&e).cloned(), x: 0.0, v: None, resv: None }); }
        }
        /* Knoten-Spalten mit Fächer-Einlauf (Eingangsgrad ≥ 2) bekommen die
           doppelte Reservierung: direkt neben ihnen entstehen später die
           Ankunfts-Slots (tx±OFF), die selbst Markerabstand brauchen */
        for v in 0..C.graph.V { for &n in &C.graph.verts[v] {
            cols_row[Ras.rank[v]].push(cols.len());
            cols.push(ColReg { d: None, e: None, offs: None, x: bx(G_in, n).x, v: Some(v), resv: Some(if indeg_v[v] >= 2 { 2.0 * RT_TS } else { RT_TS }) });
        } }
        /* Segmentweise: ist der Schnitt über die ganze Kette leer, zerfällt
           sie gierig in maximale Läufe mit nichtleerem Schnitt (Intervall-
           Stabbing). Je Lauf EIN x — erster Lauf bevorzugt Quell-x, letzter
           Ziel-x, mittlere das x des vorigen Laufs, sonst Schnittmitte. */
        for &ei in &chain_order {
            let ch = &Ent.chains[ei];
            let iv: Vec<(f64, f64)> = ch.iter().map(|&d| {
                let r = &rows[Ent.ents[d].lay]; let i = idx_in[d]; let hw = hw_of(d);
                let mut lo = f64::NEG_INFINITY; let mut hi = f64::INFINITY;
                if i > 0 { lo = XA[r[i - 1]] + hw_of(r[i - 1]) + CLEAR + hw; }
                if i + 1 < r.len() { hi = XA[r[i + 1]] - hw_of(r[i + 1]) - CLEAR - hw; }
                (lo, hi) }).collect();
            struct Run { i: usize, j: usize, lo: f64, hi: f64 }
            let mut runs_ch: Vec<Run> = Vec::new();
            let mut i = 0;
            while i < ch.len() {
                let (mut lo, mut hi) = iv[i];
                if lo > hi { i += 1; continue; }                    // Dummy ohne Spielraum: bleibt
                let mut j = i + 1;
                while j < ch.len() {
                    let l = js_max(lo, iv[j].0); let h = js_min(hi, iv[j].1);
                    if l > h { break; } lo = l; hi = h; j += 1;
                }
                runs_ch.push(Run { i, j, lo, hi }); i = j;
            }
            let [a, b] = C.graph.vE[ei];
            let sx = XA[Ent.entOfV[a]]; let tx = XA[Ent.entOfV[b]];
            let mut prev_x = f64::NAN;
            let n_runs = runs_ch.len();
            for (ri, run) in runs_ch.iter().enumerate() {
                let (lo, hi) = (run.lo, run.hi); let seg: Vec<usize> = ch[run.i..run.j].to_vec();
                let first = run.i == 0; let last = run.j == ch.len();
                let in_iv = |x: f64| x >= lo && x <= hi;
                let k1 = seg.iter().map(|&d| Ent.ents[d].lay).min().unwrap();
                let k2 = seg.iter().map(|&d| Ent.ents[d].lay).max().unwrap();
                let k_lo = k1.saturating_sub(1); let k_hi = (k2 + 1).min(L - 1);
                let own_offs: Vec<f64> = split_offs.get(&ei).cloned().unwrap_or_else(|| vec![0.0]);  // eigene Säulen (Auftrennung)
                /* Säulen von Kanten mit demselben Ziel im Korridor (M1-Fluss: dort
                   lohnt das Rücken, zwei Kanten werden EINE Linie) */
                let mut snaps: Vec<f64> = Vec::new();
                for k in k_lo..=k_hi { for &ci in &cols_row[k] { let col = &cols[ci];
                    if let Some(ce) = col.e { if ce != ei && C.graph.vE[ce][1] == b {
                        let cx = XA[col.d.unwrap()];
                        if cx >= lo && cx <= hi && !snaps.contains(&cx) { snaps.push(cx); }
                    } }
                } }
                /* Ziel-x vor Quell-x, wenn das Ziel allein andockt und die Quelle
                   fächert (seit v2.4.3): am Fächer der Quelle knickt die Kante
                   ohnehin, vor dem allein andockenden Ziel liest der Knick sich als Umweg. */
                let (mut x, why): (f64, &str);
                /* Ziel-x zuerst, wenn in der Zielzeile Knoten zwischen Quelle und Ziel stehen (seit v4.10.0):
                   ihre Abstiege kreuzte der Sammel-Balken sonst im Kanal über dem Ziel — unter der Quelle
                   entlang und erst dort abzubiegen kostete 4→68 acht Kreuzungen unter dem Fächer von 20; der Knick oben
                   (Verteil-Balken der Quelle) kreuzt in der Regel weniger. Die Etappe-4-Glättung setzt dieselbe Regel. */
                let between_t = { let (lo_x, hi_x) = (js_min(sx, tx), js_max(sx, tx)); let bv = Ent.entOfV[b];
                    rows[Ras.rank[b]].iter().filter(|&&ei| ei != bv && Ent.ents[ei].kind == "v" && XA[ei] > lo_x + 0.5 && XA[ei] < hi_x - 0.5).count() };
                if last && in_iv(tx) && indeg_v[b] == 1 && outdeg_v[a] > 1 { x = tx; why = "Ziel-x vor Quell-x: Ziel dockt allein an, Quelle fächert"; }
                else if last && in_iv(tx) && between_t >= 2 { x = tx; why = "Ziel-x vor Quell-x: Knoten der Zielzeile zwischen Quelle und Ziel (Abstiege)"; }
                else if first && in_iv(sx) { x = sx; why = "Quell-x liegt im Korridor (erster Lauf)"; }
                else if last && in_iv(tx) { x = tx; why = "Ziel-x liegt im Korridor (letzter Lauf)"; }
                else if !first && in_iv(prev_x) { x = prev_x; why = "x des vorigen Laufs liegt im Korridor"; }
                else if in_iv(sx) { x = sx; why = "Quell-x liegt im Korridor"; }
                else if in_iv(tx) { x = tx; why = "Ziel-x liegt im Korridor"; }
                else { x = js_min(hi, js_max(lo, (sx + tx) / 2.0)); why = "weder Quell- noch Ziel-x im Korridor: Mitte Quelle/Ziel, auf den Korridor geklemmt"; }
                let wish = x;
                let conflict = |c: f64, dist: f64, use_resv: bool| -> bool {
                    for k in k_lo..=k_hi { for &ci in &cols_row[k] { let col = &cols[ci];
                        if col.e == Some(ei) { continue; }                                   // eigene Kette
                        if let Some(v) = col.v { if v == a || v == b { continue; } }          // eigener Quell-/Zielknoten
                        let need = match col.resv { Some(r) if use_resv => r, _ => dist };
                        for cx in col.xs(&XA) { for &oo in &own_offs {
                            let dd = (cx - (c + oo)).abs();
                            if dd >= need { continue; }
                            if let Some(ce) = col.e { if C.graph.vE[ce][1] == b && dd < 0.5 { continue; } } // Ziel-Genossin: Koinzidenz ok
                            return true;
                        } }
                    } }
                    false
                };
                /* Kandidaten: Wunsch-x; exakte Säulen von Ziel-Genossinnen (Fluss);
                   dann Ausweichschritte bis zur größten Reservierung. Dreistufig:
                   voller Abstand inkl. Slot-Reservierung, dann voller Markerabstand
                   ohne Reservierung, sonst wenigstens raus aus der Koinzidenz. */
                let mut placed = false;
                let mut cands: Vec<f64> = vec![x]; cands.extend(snaps.iter().copied());
                for &s in &STEPS { cands.push(x + s); cands.push(x - s); }
                for use_resv in [true, false] {
                    for &c in &cands {
                        if c < lo || c > hi { continue; }
                        if !conflict(c, RT_TS, use_resv) { x = c; placed = true; break; }
                    }
                    if placed { break; }
                }
                if !placed {
                    for c in [x, x + 1.5, x - 1.5, x + 3.0, x - 3.0, x + 4.5, x - 4.5] {
                        if c < lo || c > hi { continue; }
                        if !conflict(c, 1.0, false) { x = c; break; }
                    }
                }
                for &d in &seg { XA[d] = x; }
                if let Some(t) = tr.as_mut() {
                    let moved: Value = if (x - wish).abs() > 0.05 {
                        if snaps.contains(&x) { json!("auf die Säule einer Kante mit demselben Ziel gerückt (Fluss/M1)") }
                        else if placed { json!(format!("um {} px ausgewichen: fremde Säule näher als Markerabstand ({} px, R5)", js_number_to_string(js_round((x - wish) * 10.0) / 10.0), js_number_to_string(RT_TS))) }
                        else { json!(format!("Notstufe: um {} px aus der Koinzidenz gerückt, Markerabstand nicht erreichbar", js_number_to_string(js_round((x - wish) * 10.0) / 10.0))) }
                    } else { Value::Null };
                    t.push(json!({"t":"run","eCls":ei,"k1":Ent.ents[seg[0]].lay,"k2":Ent.ents[seg[seg.len()-1]].lay,
                        "ri":ri,"nRuns":n_runs,"x":x,"wish":wish,"why":why,"lo":lo,"hi":hi,"moved":moved}));
                }
                prev_x = x;
            }
        }
        log(&mut lg, format!("  Korridor-Glättung: {} Ketten", chain_order.len()));
        /* Rest-Restriktion je Dummy: Ketten OHNE gemeinsamen Korridor
           (Zickzack) entgehen der Glättung, ihre Säulen können fremden
           Säulen der Nachbarzeilen beliebig nahe kommen. Deshalb einzeln
           nachrücken: liegt eine Dummy-Säule unter Markerabstand an einer
           fremden, weicht sie im eigenen Zeilen-Intervall aus.
           Nutzlose Züge bleiben aus (seit v2.4.2): bleibt ein Nachbar-Dummy
           derselben Kette mit derselben fremden Säule in Konflikt, ändert der
           Zug an der R5-Lage nichts und kostet nur zwei Ecken. */
        let mut chain_row: JsMap<usize, JsMap<usize, usize>> = JsMap::new();   // eCls → Map(Ebene → Dummy)
        for (d, en) in Ent.ents.iter().enumerate() { if en.kind != "d" { continue; }
            chain_row.entry_or_insert_with(en.e.unwrap(), JsMap::new).set(en.lay, d); }
        /* Fremde Säulen, die bei x=c unter Markerabstand liegen (Zeilen k±1) */
        let hits = |XA: &[f64], d: usize, en: &Entity, a2: usize, b2: usize, own_offs: &[f64], c: f64, kc: usize, mut out: Option<&mut Vec<usize>>| -> bool {
            for kk in kc.saturating_sub(1)..=(kc + 1).min(L - 1) {
                for &ci in &cols_row[kk] { let col = &cols[ci];
                    if col.d == Some(d) { continue; }
                    if col.e.is_some() && col.e == en.e { continue; }                     // eigene Kante
                    if let Some(v) = col.v { if v == a2 || v == b2 { continue; } }
                    for cx in col.xs(XA) { for &oo in own_offs {
                        let dd = (cx - (c + oo)).abs();
                        if dd >= col.resv.unwrap_or(RT_TS) { continue; }
                        if let Some(ce) = col.e { if C.graph.vE[ce][1] == b2 && dd < 0.5 { continue; } } // Ziel-Genossin exakt: ok
                        match out.as_mut() { None => return true, Some(o) => { if !o.contains(&ci) { o.push(ci); } } }
                    } }
                }
            }
            match out { Some(o) => !o.is_empty(), None => false }
        };
        for (d, en) in Ent.ents.iter().enumerate() {
            if en.kind != "d" { continue; }
            let e = en.e.unwrap(); let [a2, b2] = C.graph.vE[e]; let k = en.lay;
            let own_offs: Vec<f64> = split_offs.get(&e).cloned().unwrap_or_else(|| vec![0.0]);
            let mut cur: Vec<usize> = Vec::new(); hits(&XA, d, en, a2, b2, &own_offs, XA[d], k, Some(&mut cur));
            if cur.is_empty() { continue; }
            /* Zug unterlassen, wenn er nichts löst: ein Nachbar-Dummy derselben
               Kette steht auf derselben Spur und bleibt mit einer der Säulen in Konflikt */
            let cr = chain_row.get(&e).unwrap();
            let kn_list: Vec<i64> = vec![k as i64 - 1, k as i64 + 1];
            let stuck = kn_list.iter().any(|&kn| {
                let nb = if kn < 0 { None } else { cr.get(&(kn as usize)).copied() };
                let nb = match nb { Some(nb) => nb, None => return false };
                if (XA[nb] - XA[d]).abs() > 0.05 { return false; }
                let mut nh: Vec<usize> = Vec::new(); hits(&XA, d, en, a2, b2, &own_offs, XA[nb], kn as usize, Some(&mut nh));
                cur.iter().any(|c| nh.contains(c)) });
            if stuck { if let Some(t) = tr.as_mut() { t.push(json!({"t":"restSkip","eCls":e,"k":k,"x":XA[d]})); } continue; }
            let r = &rows[k]; let i = idx_in[d]; let hw = hw_of(d);
            let lo = if i > 0 { XA[r[i - 1]] + hw_of(r[i - 1]) + CLEAR + hw } else { f64::NEG_INFINITY };
            let hi = if i + 1 < r.len() { XA[r[i + 1]] - hw_of(r[i + 1]) - CLEAR - hw } else { f64::INFINITY };
            let x0 = XA[d];
            let mut cands: Vec<f64> = Vec::new(); for &s in &STEPS { cands.push(x0 + s); cands.push(x0 - s); }
            for c in cands {
                if c < lo || c > hi { continue; }
                if !hits(&XA, d, en, a2, b2, &own_offs, c, k, None) { XA[d] = c; break; }
            }
            if let Some(t) = tr.as_mut() { if XA[d] != x0 { t.push(json!({"t":"rest","eCls":e,"k":k,"x0":x0,"x":XA[d]})); } }
        }
    }

    /* Kanten als Spaltenfolge (Quelle · Dummies · Ziel); nicht-monotone
       Layerungen (Vorgabe ohne Reparatur) fallen auf eine rohe Polylinie
       zurück und bleiben von Merging und Zählung ausgenommen. */
    let mut edges: Vec<Edge> = Vec::new(); let mut raw: Vec<RawPath> = Vec::new();
    for &[na, nb] in &m.E {
        let (a, b) = (C.graph.vOf[na], C.graph.vOf[nb]);
        if a == b { continue; }
        let ei = match e_idx.get(&(a, b)) { Some(&ei) => ei, None => continue };
        if o.noGhost {
            /* Test-Modus: ohne Ghost-Knoten — die Kante läuft direkt von der
               Quelle zum Ziel, egal wie viele Ebenen dazwischen liegen */
            if Ras.rank[b] > Ras.rank[a] {
                edges.push(Edge { id: edges.len(), na, nb, tCls: b, eCls: ei,
                    cols: vec![Col { k: Ras.rank[a], x: bx(G_in, na).x }, Col { k: Ras.rank[b], x: bx(G_in, nb).x }] });
            } else {
                raw.push(RawPath { na, nb, pts: vec![RawPt { x: bx(G_in, na).x, y: Xc_in.layerY[Ras.rank[a]], k: Ras.rank[a] },
                                                     RawPt { x: bx(G_in, nb).x, y: Xc_in.layerY[Ras.rank[b]], k: Ras.rank[b] }] });
            }
            continue;
        }
        let mut cols = vec![Col { k: Ras.rank[a], x: bx(G_in, na).x }];
        for &d in &Ent.chains[ei] { cols.push(Col { k: Ent.ents[d].lay, x: XA[d] }); }
        cols.push(Col { k: Ras.rank[b], x: bx(G_in, nb).x });
        let mut mono = true;
        for i in 0..cols.len() - 1 { if cols[i + 1].k != cols[i].k + 1 { mono = false; } }
        if !mono { raw.push(RawPath { na, nb, pts: cols.iter().map(|c| RawPt { x: c.x, y: Xc_in.layerY[c.k], k: c.k }).collect() }); continue; }
        edges.push(Edge { id: edges.len(), na, nb, tCls: b, eCls: ei, cols });
    }
    /* Geteilte Dummy-Säule (eine kontrahierte Kante = mehrere Sichtkanten
       bei Zeitgleich-Paaren): Säulen werden nach Sichtziel in parallele
       Säulen (Abstand RT_TS) aufgetrennt — Versätze aus splitOff. */
    for e in edges.iter_mut() {
        if e.cols.len() < 3 { continue; }
        let mp = match split_off.get(&e.eCls) { Some(mp) => mp, None => continue };
        let off = match mp.get(&e.nb) { Some(&off) if off != 0.0 => off, _ => continue };   // `if(!off) return` — 0 ist falsy
        for j in 1..e.cols.len() - 1 { e.cols[j].x += off; }
        if let Some(t) = tr.as_mut() { t.push(json!({"t":"split","id":e.id,"off":off,"n":mp.len()})); }
    }

    /* Quell-Stamm (Option srcStem, Default aus): Kanten derselben Sicht-
       Quelle, deren Dummies Ebene für Ebene UNMITTELBAR nebeneinander stehen,
       laufen auf EINER Säule — der Säule eines Wirts aus der Gruppe — und
       teilen sich erst dort, wo sie auseinanderlaufen. Abzweig = eigener
       Quer-Lauf (B-Netz) im Kanal über der ersten nicht mehr geteilten Zeile,
       oder direkt der Sammel-Trunk des Ziels, wenn ALLE Kanten dieses Ziels
       aus derselben Quelle kommen. Abzweig-Läufe und Stamm-Senkrechte sind
       für spätere Einmündungen fremder Quellen gesperrt (stemJog/stem).
       Nur die Spaltenfolge der Gäste (e.cols) folgt dem Wirt. */
    /* Schlüssel (Kante, Zeile/Kanal): (id, j) */
    let mut stem_row: HashSet<(usize, usize)> = HashSet::new(); let mut tgt_row: HashSet<(usize, usize)> = HashSet::new();
    let mut stem_x: HashMap<usize, f64> = HashMap::new(); let mut tgt_x: HashMap<usize, f64> = HashMap::new();   // Dummy -> Stamm-x
    let mut stem_host: HashMap<(usize, usize), usize> = HashMap::new(); let mut tgt_host: HashMap<(usize, usize), usize> = HashMap::new();
    let mut stem_b: HashMap<(usize, usize), String> = HashMap::new();   // (e,i) — Schlüssel des geteilten B-Netzes (Kanal i→i+1)
    let mut stem_c: HashMap<usize, String> = HashMap::new();            // e.id -> Schlüssel des geteilten Sammel-Laufs
    let mut ts_host: HashMap<usize, usize> = HashMap::new();            // Ziel-Stamm-Anfang: reine Quelle -> Wirts-Quelle
    /* Stamm-Ende bei Zielen mit fremden Quellen (Option stemEnd, seit v4.12.0): e.id -> Slot-x neben dem Ziel (Abstieg vom
       geteilten Lauf auf den Sammel-Trunk des Ziels) bzw. Kante, die auf der Stamm-Säule selbst ankommt */
    let mut end_slot: HashMap<usize, f64> = HashMap::new();
    let mut end_direct: HashSet<usize> = HashSet::new();
    let mut n_stem = 0usize; let mut n_tstem = 0usize;
    if (o.srcStem || o.tgtStem) && !o.noGhost {
        let mut per_cls: JsMap<usize, usize> = JsMap::new();
        for e in &edges { *per_cls.entry_or_insert_with(e.eCls, || 0) += 1; }
        let mut srcs_of: JsMap<usize, JsSet<usize>> = JsMap::new(); let mut out_deg: JsMap<usize, usize> = JsMap::new();
        for &[na, nb] in &m.E { srcs_of.entry_or_insert_with(nb, JsSet::new).add(na); *out_deg.entry_or_insert_with(na, || 0) += 1; }
        let pure_t = |e: &Edge| { let q = srcs_of.get(&e.nb).unwrap(); q.len() == 1 && q.has(&e.na) };
        let pure_s = |e: &Edge| out_deg.get(&e.na).copied() == Some(1);
        let mut pos_in: Vec<usize> = vec![0; Ent.NE];                    // Dummy -> Platz in seiner Zeile
        let mut rows_s: Vec<Vec<usize>> = vec![Vec::new(); L];
        for (ei, en) in Ent.ents.iter().enumerate() { rows_s[en.lay].push(ei); }
        for r in rows_s.iter_mut() { r.sort_by(|&a, &b| fcmp(XA[a], XA[b]).then(a.cmp(&b))); for (i, &ei) in r.iter().enumerate() { pos_in[ei] = i; } }
        /* stemEnd: Einzelsprung-Zuläufe je Ziel (Quell-x) — ihre Ankunfts-Slots liegen direkt neben der Zielspalte,
           der Slot des Stamm-Endes jenseits davon; vergebene Slots je (Ziel, Seite) und je Zielzeile */
        let mut single_in: HashMap<usize, Vec<f64>> = HashMap::new();
        for e in &edges { if e.cols.len() == 2 { single_in.entry(e.nb).or_default().push(bx(G_in, e.na).x); } }
        let mut slot_n: HashMap<(usize, bool), usize> = HashMap::new();
        let mut slot_xs: HashMap<usize, Vec<f64>> = HashMap::new();
        let dum_of = |e: &Edge, j: usize| Ent.chains[e.eCls][j - 1];
        /* Ziel-Stamm (Option tgtStem): Spiegelbild des Quell-Stamms. */
        struct Grp { mem: Vec<usize>, px: f64, host: Option<usize> }
        for is_s in [true, false] {
            if is_s && !o.srcStem { continue; }
            if !is_s && !o.tgtStem { continue; }
            let mut by_key: JsMap<usize, Vec<usize>> = JsMap::new();
            for e in &edges {
                if e.cols.len() < 3 || per_cls.get(&e.eCls).copied() != Some(1) || split_off.has(&e.eCls) { continue; }
                let k = if is_s { e.na } else { e.nb }; by_key.entry_or_insert_with(k, Vec::new).push(e.id);
            }
            let row_of = |e: &Edge, t: i64| -> i64 { if is_s { t } else { e.cols.len() as i64 - 1 - t } };  // Schritt t -> Zeilenindex
            for (&key, list) in by_key.iter() {
                if list.len() < 2 { continue; }
                let mut groups = vec![Grp { mem: list.clone(), px: bx(G_in, key).x, host: None }];
                let mut t: i64 = 1;
                while !groups.is_empty() {
                    let mut next: Vec<Grp> = Vec::new();
                    for g in &groups {
                        /* aktiv im Schritt t: hat dort einen Dummy; in der Zeile am
                           anderen Ende nur bei reinem Ziel bzw. reiner Quelle;
                           Zeilen des Quell-Stamms nicht für den Ziel-Stamm */
                        let mut act: Vec<usize> = g.mem.iter().copied().filter(|&id| { let e = &edges[id]; let j = row_of(e, t);
                            if j < 1 || j > e.cols.len() as i64 - 2 { return false; }
                            let j = j as usize;
                            if !is_s && stem_row.contains(&(e.id, j)) { return false; }
                            /* kein Ziel-Stamm direkt unter einem Quell-Stamm derselben Kante (R15) */
                            if !is_s && j >= 2 && stem_row.contains(&(e.id, j - 1)) { return false; }
                            let end = if is_s { j == e.cols.len() - 2 } else { j == 1 };
                            !end || (if is_s { pure_t(e) || o.stemEnd } else { pure_s(e) }) }).collect();
                        act.sort_by(|&a, &b| { let (ea, eb) = (&edges[a], &edges[b]);
                            pos_in[dum_of(ea, row_of(ea, t) as usize)].cmp(&pos_in[dum_of(eb, row_of(eb, t) as usize)]) });
                        let mut runs: Vec<Vec<usize>> = Vec::new(); let mut cur: Vec<usize> = Vec::new();
                        for &id in &act { let e = &edges[id];
                            if !cur.is_empty() { let last = &edges[cur[cur.len() - 1]];
                                if pos_in[dum_of(e, row_of(e, t) as usize)] != pos_in[dum_of(last, row_of(last, t) as usize)] + 1 {
                                    runs.push(std::mem::take(&mut cur)); } }
                            cur.push(id); }
                        if !cur.is_empty() { runs.push(cur); }
                        let mut qi = 0;
                        while qi < runs.len() {
                            let run_v: Vec<usize> = runs[qi].clone(); qi += 1;
                            let run = &run_v;
                            if run.len() < 2 { continue; }
                            /* Wirt: bisheriger Wirt, sonst das Mitglied am nächsten an der
                               bisherigen Stamm-Säule (kürzester Versatz), dann das am weitesten reichende */
                            let mut host: Option<usize> = match g.host { Some(h) if run.contains(&h) => Some(h), _ => None };
                            if host.is_none() { for &id in run {
                                match host { None => { host = Some(id); continue; }, Some(h) => {
                                    let e = &edges[id]; let eh = &edges[h];
                                    let d_e = (XA[dum_of(e, row_of(e, t) as usize)] - g.px).abs(); let d_h = (XA[dum_of(eh, row_of(eh, t) as usize)] - g.px).abs();
                                    if d_e < d_h - 0.01 || ((d_e - d_h).abs() <= 0.01 && e.cols.len() > eh.cols.len()) { host = Some(id); } } }
                            } }
                            let host = host.unwrap(); let eh = &edges[host];
                            let X = XA[dum_of(eh, row_of(eh, t) as usize)];
                            /* Stamm-Ende bei Zielen mit fremden Quellen (Option stemEnd, seit v4.12.0):
                               bisher verließ so eine Kante den Stamm vor ihrer letzten Zeile und lief auf eigener Säule und eigener
                               Spur zum Ziel — sechs Kanten 20→43…68 als sechs parallele Läufe über 1100–1600 px. Jetzt bleibt sie
                               auf dem Stamm; im letzten Kanal teilen alle den Abzweig-Lauf (Netz J, gesperrt für fremde Einmündungen)
                               bis zu einem SLOT an ihrem Ziel: die Zielspalte selbst, wenn dort keine Säule von oben kommt, sonst
                               stammseitig daneben (jenseits der Einzelsprung-Slots). Dort fallen sie auf den Sammel-Trunk des Ziels
                               ab (J über dem Trunk) und münden zielrein ein. Fremde Zuläufe des Ziels kreuzen den Lauf nur (markiert)
                               — der Sammel-Trunk berührt weder Lauf noch Stamm, keine Fehllesung (R15).
                               Eine Kante je Block darf stattdessen auf der Stamm-Säule selbst ankommen, wenn der Stamm in diesem
                               Kanal endet (alle Mitglieder in ihrer letzten Zeile) und kein reines Ziel gerade unter dem Stamm steht.
                               Passt weder Slot noch Säule, verlässt die Kante den Stamm wie bisher; der Block wird an ihr geteilt. */
                            if is_s && o.stemEnd {
                                let is_end = |id: usize| { let e = &edges[id]; row_of(e, t) as usize == e.cols.len() - 2 };
                                let ends: Vec<usize> = run.iter().copied().filter(|&id| is_end(id) && !pure_t(&edges[id])).collect();
                                if !ends.is_empty() {
                                    const OFF: f64 = RT_TS; const CLEAR: f64 = 6.0;
                                    let all_end = run.iter().all(|&id| is_end(id));
                                    let run_dums: Vec<usize> = run.iter().map(|&id| { let e = &edges[id]; dum_of(e, row_of(e, t) as usize) }).collect();
                                    let mut plan: Vec<(usize, Option<f64>)> = Vec::new();
                                    let mut fail: Vec<usize> = Vec::new(); let mut planned: Vec<f64> = Vec::new();
                                    for &id in &ends { let e = &edges[id];
                                        let tx = bx(G_in, e.nb).x; let right = X > tx; let sgn = if right { 1.0 } else { -1.0 };
                                        let k = e.cols[e.cols.len() - 1].k;
                                        let n0 = single_in.get(&e.nb).map_or(0, |xs| xs.iter().filter(|&&x| (x - tx).abs() >= 0.5 && (x >= tx) == right).count())
                                               + slot_n.get(&(e.nb, right)).copied().unwrap_or(0);
                                        let has_single = single_in.get(&e.nb).map_or(false, |xs| !xs.is_empty());
                                        let tei = Ent.entOfV[C.graph.vOf[e.nb]]; let row = &rows_s[k]; let ip = pos_in[tei];
                                        let mut found: Option<f64> = None;
                                        for mult in -1i32..4 {
                                            if mult < 0 && has_single { continue; }                    // Einzelsprung-Zulauf kann die Zielspalte nehmen
                                            let xo = if mult < 0 { tx } else { tx + sgn * OFF * ((n0 + mult as usize) as f64 + 1.0) };
                                            if (X - xo) * sgn < OFF { break; }                          // Stamm klar jenseits des Slots
                                            if right { if ip + 1 < row.len() { let p = row[ip + 1]; if xo > XA[p] - hw_of(p) - CLEAR { break; } } }
                                            else if ip > 0 { let p = row[ip - 1]; if xo < XA[p] + hw_of(p) + CLEAR { break; } }
                                            /* fremde Säule (Dummy, Knoten-Stub) der Zeile darüber unter Markerabstand; Rahmenwände sind keine Linien */
                                            if k > 0 && rows_s[k - 1].iter().any(|&ei| !run_dums.contains(&ei) && (Ent.ents[ei].kind == "d" || Ent.ents[ei].kind == "v") && (XA[ei] - xo).abs() < OFF) { continue; }
                                            if planned.iter().chain(slot_xs.get(&k).into_iter().flatten()).any(|&x| (x - xo).abs() < OFF) { continue; }
                                            found = Some(xo); break;
                                        }
                                        match found { Some(xo) => { plan.push((id, Some(xo))); planned.push(xo); } None => fail.push(id) }
                                    }
                                    /* eine Kante auf der Stamm-Säule — aber nicht, wenn schon ein Mitglied mit reinem Ziel gerade auf ihr
                                       ankommt: die Säule liefe am Trunk-Ende der zweiten Kante vorbei weiter zum reinen Ziel (R15;
                                       GruppenphasenPT300, GenT1_1000: die Reparatur rückte die Säule ab und zerriss den geteilten Lauf, R9) */
                                    let straight = run.iter().any(|&id| { let e = &edges[id]; pure_t(e) && (bx(G_in, e.nb).x - X).abs() <= 0.05 });
                                    if all_end && !straight && !fail.is_empty() {
                                        let mut best = fail[0];
                                        for &id in &fail { if (bx(G_in, edges[id].nb).x - X).abs() < (bx(G_in, edges[best].nb).x - X).abs() - 0.01 { best = id; } }
                                        fail.retain(|&id| id != best); plan.push((best, None));
                                    }
                                    if !fail.is_empty() {                                      // Block an den verlassenden Kanten teilen
                                        let mut cur: Vec<usize> = Vec::new();
                                        for &id in run { if fail.contains(&id) { if cur.len() >= 2 { runs.push(std::mem::take(&mut cur)); } else { cur.clear(); } } else { cur.push(id); } }
                                        if cur.len() >= 2 { runs.push(cur); }
                                        continue;
                                    }
                                    for &(id, sl) in &plan { let e = &edges[id];
                                        match sl { Some(xo) => { let tx = bx(G_in, e.nb).x; let k = e.cols[e.cols.len() - 1].k;
                                                       end_slot.insert(id, xo); *slot_n.entry((e.nb, X > tx)).or_insert(0) += 1; slot_xs.entry(k).or_default().push(xo); }
                                                   None => { end_direct.insert(id); } } }
                                }
                            }
                            /* Ziel-Stamm-Anfang: Mitglieder, die hier in ihrer ersten Zeile
                               stehen (reine Quellen), hängen ihre Stubs an EINEN Verteil-Trunk */
                            if !is_s { let firsts: Vec<usize> = run.iter().copied().filter(|&id| row_of(&edges[id], t) == 1).collect();
                                if firsts.len() >= 2 { let sh = if firsts.contains(&host) { host } else { firsts[0] };
                                    for &id in &firsts { if id != sh { ts_host.insert(edges[id].na, edges[sh].na); } } } }
                            for &id in run { let e = &edges[id];
                                let j = row_of(e, t) as usize;
                                if is_s { stem_row.insert((e.id, j)); stem_x.insert(dum_of(e, j), X); stem_host.insert((e.id, j), host); }
                                else    { tgt_row.insert((e.id, j));  tgt_x.insert(dum_of(e, j), X);  tgt_host.insert((e.id, j), host); }
                                /* Quell-Stamm-Ende: Kante erreicht ihr (reines) Ziel aus der letzten
                                   Zeile — alle, die hier nach derselben Seite abgehen, teilen EINEN
                                   Sammel-Lauf vom Stamm bis zum fernsten Ziel (Schlüssel wie der Abzweig-Lauf) */
                                if is_s && j == e.cols.len() - 2 { let tx = bx(G_in, e.nb).x;
                                    if (tx - X).abs() > 0.05 && !end_direct.contains(&e.id) { stem_c.insert(e.id, format!("J{}:{}:{}{}", key, e.cols[j].k + 1, host, if tx > X { 'R' } else { 'L' })); } }
                            }
                            if let Some(tr) = tr.as_mut() {
                                let kk: i64 = if is_s { edges[list[0]].cols[0].k as i64 + t } else { let e0 = &edges[run[0]]; e0.cols[e0.cols.len() - 1].k as i64 - t };
                                tr.push(json!({"t": if is_s {"stem"} else {"tstem"}, "end":key, "k":kk, "host":host, "ids":run, "x":X }));
                            }
                            if is_s { n_stem += 1; } else { n_tstem += 1; }
                            next.push(Grp { mem: run.clone(), px: X, host: Some(host) });
                        }
                    }
                    groups = next; t += 1;
                }
            }
        }
        /* Spaltenfolgen erst nach der Gruppenbildung umsetzen (Wirts-x oben aus XA) */
        for e in edges.iter_mut() { for j in 1..e.cols.len() - 1 { let d = Ent.chains[e.eCls][j - 1];
            if stem_row.contains(&(e.id, j)) { e.cols[j].x = stem_x[&d]; }
            else if tgt_row.contains(&(e.id, j)) { e.cols[j].x = tgt_x[&d]; } } }
        /* Geteilte Quer-Läufe je Kanal i→i+1 (aus den endgültigen Spalten):
           · Zutritt zum Ziel-Stamm oder Versatz eines Ziel-Blocks: Schlüssel K + Ziel, Zeile, Block, Seite;
           · Abzweig vom Quell-Stamm oder Versatz eines Quell-Blocks: Schlüssel J + Quelle, Zeile, Block, Seite.
           Je Seite ein Lauf, damit der Stamm den Lauf nie kreuzt (T-Stück). */
        for e in &edges {
            let mut i = 1;
            while i + 2 < e.cols.len() {
                let x_t = e.cols[i].x; let x_b = e.cols[i + 1].x;
                if (x_t - x_b).abs() <= 0.05 { i += 1; continue; }
                let s_i = stem_row.contains(&(e.id, i)); let t_n = tgt_row.contains(&(e.id, i + 1));
                /* Schlüssel mit der EBENE der unteren Zeile: Kanten verschiedener Quell-Ebenen teilen denselben Kanal */
                let k_l = e.cols[i + 1].k;
                let key: Option<String> = if t_n && !s_i { Some(format!("K{}:{}:{}{}", e.nb, k_l, tgt_host[&(e.id, i + 1)], if x_t > x_b { 'R' } else { 'L' })) }
                    else if s_i { Some(format!("J{}:{}:{}{}", e.na, k_l, stem_host[&(e.id, i)], if x_b > x_t { 'R' } else { 'L' })) }
                    else { None };
                if let Some(key) = key { stem_b.insert((e.id, i), key); }
                i += 1;
            }
        }
        log(&mut lg, format!("  Quell-Stamm: {} · Ziel-Stamm: {} geteilte Zeilen-Blöcke", n_stem, n_tstem));
        if std::env::var("SW_TRACE_STEM").is_ok() { for e in &edges { if e.cols.len() > 2 { eprintln!("stem e{} {}->{} cols {:?} stem_rows {:?} stem_b {:?} stem_c {:?}", e.id, e.na, e.nb, e.cols.iter().map(|c| (c.k, c.x)).collect::<Vec<_>>(), (1..e.cols.len()-1).filter(|&j| stem_row.contains(&(e.id, j))).collect::<Vec<_>>(), (1..e.cols.len()-1).filter_map(|j| stem_b.get(&(e.id, j)).cloned()).collect::<Vec<_>>(), stem_c.get(&e.id)); } } }
    }

    /* Fächer-Verschmelzung (Option fanMerge, Default aus): Quellen derselben
       Ebene, deren GESAMTER Fächer aus Einzelsprüngen besteht und die exakt
       dieselbe Zielmenge trifft, teilen sich EINEN Verteil-Trunk;
       die Stubs der übrigen Quellen münden als T-Stück ein (M1-Punkt).
       Wirt = Quelle mit kleinstem x; Gäste geben ihre Ankunfts-Slots auf.
       Bis 3.14.1 nur bei ≥2 Zielen; seit 3.15.0 auch bei EINEM Ziel (
       38/39→16 und 71…82→16 lagen als getrennte Netze auf zwei
       Spuren, die Fluss-Bildung führt nur zusammen, was sich kreuzt — links- und
       rechtsseitige Zuläufe nie). Lesbarkeit: die Linie behauptet S × {Ziel}, alles vorhanden. */
    let mut fm_host: HashMap<usize, usize> = HashMap::new();           // Gast-na -> Wirts-na
    let mut fm_guest_edge: HashSet<usize> = HashSet::new();            // Kanten-Ids der Gäste
    if o.fanMerge {
        let mut by_src: JsMap<usize, Vec<usize>> = JsMap::new();
        for e in &edges { by_src.entry_or_insert_with(e.na, Vec::new).push(e.id); }
        let mut grp: JsMap<String, Vec<usize>> = JsMap::new();
        for (&na, list) in by_src.iter() {
            if list.iter().any(|&id| edges[id].cols.len() != 2) { continue; }   // nur reine Einzelsprung-Fächer
            let mut tgts: Vec<usize> = { let mut s: JsSet<usize> = JsSet::new(); for &id in list { s.add(edges[id].nb); } s.iter().copied().collect() };
            tgts.sort();
            if tgts.is_empty() { continue; }
            let key = format!("{}|{}", edges[list[0]].cols[0].k, tgts.iter().map(|t| t.to_string()).collect::<Vec<_>>().join(","));
            grp.entry_or_insert_with(key, Vec::new).push(na);
        }
        for nas0 in grp.values() {
            if nas0.len() < 2 { continue; }
            let mut nas = nas0.clone();
            nas.sort_by(|&p, &q| fcmp(bx(G_in, p).x, bx(G_in, q).x).then(p.cmp(&q)));
            let host = nas[0];
            for &na in &nas[1..] { fm_host.insert(na, host); for &id in by_src.get(&na).unwrap() { fm_guest_edge.insert(id); } }
            if let Some(t) = tr.as_mut() { t.push(json!({"t":"fanMerge","host":host,"guests":nas[1..].to_vec()})); }
        }
    }
    let fm_na_eff = |na: usize| -> usize { if let Some(&h) = fm_host.get(&na) { h } else if let Some(&h) = ts_host.get(&na) { h } else { na } };

    /* Ankunfts-Slots — allgemeine Regel: kein Lauf darf einen fremden Lauf
       berühren. Die Zielspalte nutzen nur Kanten, deren Quelle exakt über
       dem Ziel steht, oder ein konkurrenzloser einzelner Zulauf; alle
       anderen Einzelsprünge bekommen eigene Slots neben dem Ziel und münden
       über den Sammel-Balken ein (M1). */
    let mut arr_of: HashMap<usize, f64> = HashMap::new();
    let mut detour: HashMap<usize, f64> = HashMap::new();            // Ankunfts-Umweg (seit v4.9.0): e.id -> Slot-x jenseits des Ziels
    {
        let hw = |ei: usize| hw_of(ei);
        let mut rows2: Vec<Vec<usize>> = vec![Vec::new(); L];          // rowFor(k): lazy im JS, Inhalt deterministisch
        for (ei, en) in Ent.ents.iter().enumerate() { rows2[en.lay].push(ei); }
        for r in rows2.iter_mut() { r.sort_by(|&a, &b| fcmp(XA[a], XA[b])); }
        const CLEAR: f64 = 6.0; const OFF: f64 = RT_TS;    // Slot-Abstand = Spurabstand (R5)
        let mut slot_rows: Vec<SlotRow> = Vec::new();        // vergebene Slots je Zielzeile (für Nachlauf)
        let mut by_tgt: JsMap<usize, Vec<usize>> = JsMap::new();
        /* Stub-x der Quellen direkter Zuläufe je Zielzeile (seit v3.5.0): ihre Senkrechte läuft durch
           den Kanal bis zum Sammel-Trunk — ein Slot daneben (gleiches Ziel, also nicht R13) berührte sie
           mit seinem Verteil-Lauf und läse sich als Verbindung der fremden Quelle (R15) */
        let mut direct_x: JsMap<usize, Vec<f64>> = JsMap::new();
        for e in &edges { if e.cols.len() != 2 { continue; }
            if fm_guest_edge.contains(&e.id) { continue; }               // Gäste: keine eigenen Slots
            by_tgt.entry_or_insert_with(e.nb, Vec::new).push(e.id); }
        /* Mehrebenen-Kanten belegen die Zielspalte ebenfalls (ihre Ankunft
           läuft auf dem x ihres letzten Dummies ein) — sie zählen als Konkurrenz */
        let mut mh_arr: JsMap<usize, Vec<f64>> = JsMap::new();
        for e in &edges { if e.cols.len() < 3 { continue; }
            mh_arr.entry_or_insert_with(e.nb, Vec::new).push(end_slot.get(&e.id).copied().unwrap_or(e.cols[e.cols.len() - 2].x)); }   // stemEnd: Ankunft am Slot
        /* Quellen, deren GESAMTER Fächer dasselbe Ziel hat, brauchen keinen Slot */
        let mut fan_tgts: JsMap<usize, JsSet<usize>> = JsMap::new();
        for e in &edges { fan_tgts.entry_or_insert_with(e.na, JsSet::new).add(e.tCls); }
        let pure_fan = |e: &Edge| fan_tgts.get(&e.na).unwrap().len() == 1;
        for (&nb, list) in by_tgt.iter() {
            let tx = bx(G_in, nb).x;
            let b = C.graph.vOf[nb]; let tei = Ent.entOfV[b]; let k = Ras.rank[b];
            let aligned: Vec<usize> = list.iter().copied().filter(|&id| (bx(G_in, edges[id].na).x - tx).abs() < 0.5).collect();
            let side_all: Vec<usize> = list.iter().copied().filter(|&id| (bx(G_in, edges[id].na).x - tx).abs() >= 0.5).collect();
            let mh_at_tx = mh_arr.get(&nb).map_or(false, |xs| xs.iter().any(|&x| (x - tx).abs() < 0.5));
            /* fremde Säule exakt auf der Zielspalte? Dann fiele eine direkte
               Ankunft mit deren Senkrechter zusammen (M2) — kein Bypass. */
            let dum_at_tx = k > 0 && rows2[k - 1].iter().any(|&ei| Ent.ents[ei].kind == "d" && (XA[ei] - tx).abs() < 0.5);
            let node_at_tx = k > 0 && rows2[k - 1].iter().any(|&ei| { let en = &Ent.ents[ei];
                if en.kind != "v" { return false; }
                C.graph.verts[en.v.unwrap()].iter().any(|&n2| {
                    if (bx(G_in, n2).x - tx).abs() >= 0.5 { return false; }
                    match fan_tgts.get(&n2) { Some(t) => !(t.len() == 1 && t.has(&b)), None => false } }) });
            let direct: Vec<usize> = if (dum_at_tx && !mh_at_tx) || node_at_tx { vec![] } else { side_all.iter().copied().filter(|&id| pure_fan(&edges[id])).collect() };
            let side: Vec<usize> = side_all.iter().copied().filter(|id| !direct.contains(id)).collect();
            /* konkurrenzloser einzelner Zulauf nimmt die Zielspalte — aber nur,
               wenn dort keine fremde Säule steht */
            if side.is_empty() || (aligned.is_empty() && direct.is_empty() && !mh_at_tx && !node_at_tx && !dum_at_tx && side.len() == 1) { continue; }
            for &id in &direct { direct_x.entry_or_insert_with(k, Vec::new).push(bx(G_in, edges[id].na).x); }
            let row = &rows2[k]; let i: i64 = row.iter().position(|&x| x == tei).map_or(-1, |p| p as i64);
            let mut lo = f64::NEG_INFINITY; let mut hi = f64::INFINITY;
            if i > 0 { let p = row[(i - 1) as usize]; lo = XA[p] + hw(p) + CLEAR; }
            if i + 1 < row.len() as i64 { let p = row[(i + 1) as usize]; hi = XA[p] - hw(p) - CLEAR; }
            let mut Ls: Vec<usize> = side.iter().copied().filter(|&id| bx(G_in, edges[id].na).x < tx).collect();
            Ls.sort_by(|&a, &b| fcmp(bx(G_in, edges[a].na).x, bx(G_in, edges[b].na).x));
            let mut Rs: Vec<usize> = side.iter().copied().filter(|&id| bx(G_in, edges[id].na).x >= tx).collect();
            Rs.sort_by(|&a, &b| fcmp(bx(G_in, edges[a].na).x, bx(G_in, edges[b].na).x));
            let off_l = js_max(1.5, js_min(OFF, if !Ls.is_empty() { (tx - lo) / (Ls.len() as f64 + 1.0) } else { OFF }));
            let off_r = js_max(1.5, js_min(OFF, if !Rs.is_empty() { (hi - tx) / (Rs.len() as f64 + 1.0) } else { OFF }));
            for (j, &id) in Ls.iter().enumerate() { arr_of.insert(id, tx - ((Ls.len() - j) as f64) * off_l); slot_rows.push(SlotRow { k, ids: vec![id], lo, hi, tx }); }
            for (j, &id) in Rs.iter().enumerate() { arr_of.insert(id, tx + ((j + 1) as f64) * off_r); slot_rows.push(SlotRow { k, ids: vec![id], lo, hi, tx }); }
            if let Some(t) = tr.as_mut() {
                let col = if !aligned.is_empty() { "eine Quelle steht senkrecht über dem Ziel und nimmt die Zielspalte".to_string() }
                    else if !direct.is_empty() { "ein reiner Fächer (alle Kanten der Quelle zielen hierher) läuft direkt auf der Zielspalte ein".to_string() }
                    else if mh_at_tx { "eine Mehrebenen-Kante kommt auf der Zielspalte an".to_string() }
                    else if node_at_tx { "auf der Zielspalte steht der Stub eines Quellknotens mit fremdem Ziel (Berührung wäre R13)".to_string() }
                    else if dum_at_tx { "auf der Zielspalte läuft eine fremde Dummy-Säule durch (Berührung wäre R13)".to_string() }
                    else { format!("{} seitliche Zuläufe konkurrieren um die Zielspalte", side.len()) };
                for &id in &side { t.push(json!({"t":"slot","id":id,"k":k,"x":arr_of.get(&id),"tx":tx,
                    "why": format!("{}Zielspalte nicht frei: {}", if pure_fan(&edges[id]) { "" } else { "der Verteil-Balken der Quelle trägt auch fremde Ziele — endete er auf der Zielspalte, läse sich der ganze Fächer als angeschlossen; " }, col)})); }
            }
        }
        /* Senkrechte fremder Kanten, die näher als ein Markerdurchmesser
           beieinander liegen, erzeugen überlappende Kreuzungsmarker am selben
           Trunk (R5). Beweglich sind nur die Slots; fest sind alle übrigen
           Säulen, die denselben Kanal durchlaufen. Vorwärts-Schwenk je Zielzeile. */
        let mut fixed_by_row: JsMap<usize, Vec<f64>> = JsMap::new();
        let mut rows_used: JsSet<usize> = JsSet::new(); for s in &slot_rows { rows_used.add(s.k); }
        for &k in rows_used.iter() {
            /* Knoten-Spalten hält schon der Korridor fern — fest sind hier nur durchlaufende Dummy-Säulen */
            for kk in [k as i64 - 1, k as i64] { if kk >= 0 {
                for &ei in &rows2[kk as usize] { if Ent.ents[ei].kind == "d" { fixed_by_row.entry_or_insert_with(k, Vec::new).push(XA[ei]); } } } }
            for (&nb, xs) in mh_arr.iter() { if Ras.rank[C.graph.vOf[nb]] == k { for &x in xs { fixed_by_row.entry_or_insert_with(k, Vec::new).push(x); } } }
            if let Some(xs) = direct_x.get(&k) { for &x in xs { fixed_by_row.entry_or_insert_with(k, Vec::new).push(x); } }
        }
        let mut by_row: JsMap<usize, Vec<usize>> = JsMap::new();
        for (si, s) in slot_rows.iter().enumerate() { by_row.entry_or_insert_with(s.k, Vec::new).push(si); }
        for (&k, slots) in by_row.iter() {
            let mut fixed: Vec<f64> = fixed_by_row.get(&k).cloned().unwrap_or_default(); fixed.sort_by(|a, b| fcmp(*a, *b));
            let mut items: Vec<(usize, f64)> = slots.iter().map(|&si| (si, arr_of[&slot_rows[si].ids[0]])).collect();
            items.sort_by(|a, b| fcmp(a.1, b.1));
            let clear_r = |mut x: f64| { for &f in &fixed { if x > f - OFF && x < f + OFF { x = f + OFF; } } x };
            let clear_l = |mut x: f64| { for g in (0..fixed.len()).rev() { let f = fixed[g]; if x > f - OFF && x < f + OFF { x = f - OFF; } } x };
            /* Seitentreue: ein Slot bleibt auf der Seite der Zielspalte, von der
               sein Zulauf kommt. Passt er seitentreu nicht, bleibt er stehen. */
            let mut prev = f64::NEG_INFINITY;
            for &(si, it_x) in &items {
                let s = &slot_rows[si];
                let set = |x: f64, prev: &mut f64, arr_of: &mut HashMap<usize, f64>, tr: &mut Trace| {
                    if (x - it_x).abs() > 0.01 { for &id in &s.ids { arr_of.insert(id, x); }
                        if let Some(t) = tr.as_mut() { for &id in &s.ids { t.push(json!({"t":"slotShift","id":id,"k":k,"x0":it_x,"x":x})); } } }
                    *prev = x; };
                let left = it_x < s.tx;
                let nx = clear_r(js_max(it_x, prev + OFF));
                if nx <= s.hi && (!left || nx < s.tx) { set(nx, &mut prev, &mut arr_of, &mut tr); continue; }
                let lx = clear_l(it_x);                 // rechts kein Platz — nach links
                if lx >= s.lo && lx >= prev + OFF && (left || lx > s.tx) { set(lx, &mut prev, &mut arr_of, &mut tr); continue; }
                /* passt nirgends mit vollem Abstand: nie AUF einer fremden Säule
                   stehen bleiben — seitentreu im Korridor die Stelle mit dem größten
                   Abstand zu festen Säulen und dem vorigen Slot; sonst stehen lassen */
                let near = |x: f64| { let mut v = vec![x - prev]; for &f in &fixed { v.push((x - f).abs()); } js_min_arr(&v) };
                if near(it_x) < 1.0 {
                    let a = if left { js_max(s.lo, prev + 1.0) } else { js_max(s.tx + 1.0, prev + 1.0) };
                    let b = if left { s.tx - 1.0 } else { s.hi };
                    let mut best = it_x; let mut bd = near(it_x);
                    let mut x = a; while x <= b { let d = near(x); if d > bd + 1e-9 { bd = d; best = x; } x += 0.5; }
                    if bd >= 1.0 { set(best, &mut prev, &mut arr_of, &mut tr); continue; }
                }
                prev = js_max(prev, it_x);              // passt nirgends — stehen lassen
            }
        }
        /* Gäste der Fächer-Verschmelzung reiten die Ankunft des Wirts mit */
        if !fm_host.is_empty() {
            let mut host_arr: HashMap<(usize, usize), f64> = HashMap::new();
            for e in &edges { if e.cols.len() != 2 || fm_guest_edge.contains(&e.id) { continue; }
                if let Some(&x) = arr_of.get(&e.id) { host_arr.insert((e.na, e.nb), x); } }
            for e in &edges { if !fm_guest_edge.contains(&e.id) { continue; }
                if let Some(&x) = host_arr.get(&(fm_host[&e.na], e.nb)) { arr_of.insert(e.id, x); } }
        }
        /* Ankunfts-Umweg (seit v4.9.0): eine Mehrebenen-Kante kommt auf der
           Säule ihres letzten Dummies (x_t) am Sammel-Trunk ihres Ziels T an. Hat T eine direkte Quelle S (Zeile
           darüber), deren Verteil-Balken x_t überspannt, liegt der Sammel-Trunk von T UNTER dem Balken (Präzedenz (i):
           der direkte Zulauf steigt vom Balken ab) — die Ankunft kreuzt den Balken, und der Sammel-Trunk kreuzt jedes
           Bein von S zwischen x_t und T (Test: 16 Kreuzungen für 1→42 unter dem Fächer von 20). Steht T am Ende des
           Balkens (kein Bein von S jenseits von T), läuft die Kante stattdessen ÜBER dem Balken (eigenes B-Netz) bis
           zu einem Slot jenseits von T, dort hinab auf die Sammel-Spur und von außen in den Stub: keine Kreuzung, zwei
           Knicke mehr. Den Sammel-Trunk über den Balken zu legen ginge nicht: die Säule von T endete am Balken-Ende,
           von dort läse sich der ganze Fächer als Ziel der Kante (R15). Angewandt, wenn ≥ 2 Kreuzungen entfallen und
           der Slot in die Zeilen-Lücke neben T passt. Geteilte Sammel-Läufe (Quell-Stamm) und Gäste der Fächer-
           Verschmelzung bleiben unangetastet. */
        {
            let mut legs_of: HashMap<usize, Vec<f64>> = HashMap::new();       // Quelle -> Beine im ersten Kanal (Ankunfts-x bzw. erste Dummy-Säule)
            for e in &edges { let x = if e.cols.len() == 2 { arr_of.get(&e.id).copied().unwrap_or(bx(G_in, e.nb).x) } else { e.cols[1].x };
                legs_of.entry(e.na).or_default().push(x); }
            let mut direct_src: HashMap<usize, Vec<usize>> = HashMap::new();  // Ziel -> direkte Quellen
            for e in &edges { if e.cols.len() == 2 && !fm_guest_edge.contains(&e.id) { direct_src.entry(e.nb).or_default().push(e.na); } }
            /* belegte Ankunfts-x je Ziel: Slots, gerade Zuläufe reiner Fächer (an der Quell-x), übrige direkte an der
               Zielspalte, Mehrebenen-Säulen — der Umweg-Slot liegt jenseits von allen auf seiner Seite */
            let mut taken: Vec<(usize, f64)> = Vec::new();
            for f in &edges { if fm_guest_edge.contains(&f.id) { continue; }
                let x = if let Some(&x) = arr_of.get(&f.id) { x } else if f.cols.len() == 2 { if pure_fan(f) { bx(G_in, f.na).x } else { bx(G_in, f.nb).x } } else { end_slot.get(&f.id).copied().unwrap_or(f.cols[f.cols.len() - 2].x) };
                taken.push((f.nb, x)); }
            /* nur Ziele mit genau EINER Mehrebenen-Ankunft: zwei Umwege an einem Ziel oder ein Umweg neben einer zweiten
               Mehrebenen-Ankunft verschränkten sich mit Fluss-Bildung und Slot-Nachlauf (Abnahme 4.9.0: 5 × R9 in
               GruppenphasenPT300 SNAPA und Komponenten220x2zg CE_on) */
            let mut mh_cnt: HashMap<usize, usize> = HashMap::new();
            for e in &edges { if e.cols.len() >= 3 && !fm_guest_edge.contains(&e.id) { *mh_cnt.entry(e.nb).or_insert(0) += 1; } }
            let no_detour = std::env::var("SW_NO_DETOUR").is_ok();   // Diagnose
            for e in &edges {
                if no_detour { break; }
                if e.cols.len() < 3 || fm_guest_edge.contains(&e.id) || stem_c.contains_key(&e.id) || end_direct.contains(&e.id) { continue; }
                if mh_cnt.get(&e.nb).copied().unwrap_or(0) != 1 { continue; }
                /* Ziel mit geteiltem Sammel-Lauf (Quell-Stamm, stubs_c): der Lauf über dem Balken mündete per M1 in den geteilten
                   Lauf, die Säule des Umwegs entfiel, Zuläufe verloren ihr Balkenstück (GruppenphasenPT300 SNAPA, 2 × R9) */
                if edges.iter().any(|f| f.nb == e.nb && stem_c.contains_key(&f.id)) { continue; }
                /* direkte Zuläufe reiner Fächer laufen gerade an ihrer Quell-x ein (ohne Slot) — neben so einer Säule verlor der
                   Zulauf nach dem Umweg sein Balkenstück (GruppenphasenPT300 SNAPA: 1262→1263 bei x 810 neben Slot 815,5) */
                if edges.iter().any(|f| f.nb == e.nb && f.id != e.id && f.cols.len() == 2 && !arr_of.contains_key(&f.id) && (bx(G_in, f.na).x - bx(G_in, e.nb).x).abs() >= 0.5 && pure_fan(f)) { continue; }
                let i = e.cols.len() - 2; let x_t = e.cols[i].x; let tx = bx(G_in, e.nb).x;
                if (x_t - tx).abs() < 0.5 { continue; }
                let right = x_t < tx;
                let Some(srcs) = direct_src.get(&e.nb) else { continue };
                let mut gain: i64 = 0; let mut ok = true;
                for &s in srcs {
                    let mut xs: Vec<f64> = legs_of.get(&s).cloned().unwrap_or_default(); xs.push(bx(G_in, s).x);
                    let x1 = xs.iter().copied().fold(f64::INFINITY, f64::min); let x2 = xs.iter().copied().fold(f64::NEG_INFINITY, f64::max);
                    if !(x_t > x1 + 0.5 && x_t < x2 - 0.5) { continue; }
                    if xs.iter().any(|&x| if right { x > tx + 0.5 } else { x < tx - 0.5 }) { ok = false; break; }
                    gain += 1 + xs.iter().filter(|&&x| x > js_min(x_t, tx) + 0.5 && x < js_max(x_t, tx) - 0.5).count() as i64;
                }
                if !ok || gain < 2 { continue; }
                /* Slot jenseits von T: hinter allen Ankünften dieser Seite, innerhalb der Lücke zur Nachbar-Entität */
                let b = C.graph.vOf[e.nb]; let tei = Ent.entOfV[b]; let k = Ras.rank[b];
                let row = &rows2[k]; let ip: i64 = row.iter().position(|&x| x == tei).map_or(-1, |p| p as i64);
                let edge_x = if right { taken.iter().filter(|(nb, x)| *nb == e.nb && *x > tx).map(|(_, x)| *x).fold(tx, f64::max) + OFF }
                             else { taken.iter().filter(|(nb, x)| *nb == e.nb && *x < tx).map(|(_, x)| *x).fold(tx, f64::min) - OFF };
                /* neue Kreuzungen: Säulen der Zeile darüber (Stubs, Dummies) echt zwischen x_t und Slot kreuzen den Lauf über dem
                   Balken (Beine der direkten Quellen beginnen unter ihm und zählen nicht; die eigene Säule steht bei x_t) */
                if k > 0 { let (lo_x, hi_x) = (js_min(x_t, edge_x), js_max(x_t, edge_x));
                    let s_legs: Vec<f64> = srcs.iter().flat_map(|&s| legs_of.get(&s).cloned().unwrap_or_default()).collect();
                    let new_cross = rows2[k - 1].iter().filter(|&&ei| { let x = XA[ei]; x > lo_x + 0.5 && x < hi_x - 0.5
                        && !s_legs.iter().any(|&l| (l - x).abs() < 0.5) && (Ent.ents[ei].kind == "d" || Ent.ents[ei].kind == "v") }).count() as i64;
                    if gain - new_cross < 2 { continue; } }
                let fits = if right { ip < 0 || ip + 1 >= row.len() as i64 || edge_x <= XA[row[(ip + 1) as usize]] - hw(row[(ip + 1) as usize]) - CLEAR }
                           else { ip <= 0 || edge_x >= XA[row[(ip - 1) as usize]] + hw(row[(ip - 1) as usize]) + CLEAR };
                if !fits { continue; }
                taken.push((e.nb, edge_x)); detour.insert(e.id, edge_x);
                if std::env::var("SW_TRACE_DETOUR").is_ok() { eprintln!("detour e{} {}->{} x_t {} tx {} x_out {} gain {} i {}", e.id, e.na, e.nb, x_t, tx, edge_x, gain, i); }
                if let Some(tr) = tr.as_mut() { tr.push(json!({"t":"detour","id":e.id,"xt":x_t,"tx":tx,"x":edge_x,"gain":gain})); }
            }
        }
    }
    if !detour.is_empty() { log(&mut lg, format!("  Ankunfts-Umwege: {}", detour.len())); }

    /* Netze je Kanal sammeln. Ein Netz = ein waagerechter Trunk plus
       senkrechte Beinchen: upLegs steigen zur Kanal-Oberkante, downLegs
       fallen zur Unterkante. Einzelsprünge verbinden Verteil-Trunk und
       Sammel-Trunk direkt am Ziel-x — gleiche Ziele überlagern sich dort
       und münden ineinander (M1). */
    let mut nets: Vec<Net> = Vec::new();
    let mut net_a: JsMap<(usize, usize), usize> = JsMap::new();
    let mut net_c: JsMap<NetKey, usize> = JsMap::new();
    let mut net_b: JsMap<NetKey, usize> = JsMap::new();
    /* geteilte Stamm-Läufe (Quell-Stamm): Abzweig (B) und Sammel-Lauf am
       Stamm-Ende (C) mit gleichem Schlüssel sind EIN Netz */
    let mut net_s: HashMap<String, usize> = HashMap::new();
    fn shared_net(nets: &mut Vec<Net>, net_s: &mut HashMap<String, usize>, k: &str, g: usize) -> usize {
        if let Some(&i) = net_s.get(k) { return i; }
        let mut n = Net::new(g, 'C'); n.stubs_c = Some(vec![]); n.shared = true; n.stem_jog = true;
        nets.push(n); net_s.insert(k.to_string(), nets.len() - 1); nets.len() - 1
    }
    for e in &edges {
        for i in 0..e.cols.len() - 1 {
            let g = e.cols[i].k; let is_src = i == 0; let is_tgt = i + 2 == e.cols.len();
            let x_t = e.cols[i].x; let x_b = e.cols[i + 1].x;
            if is_src {
                let na_eff = fm_na_eff(e.na);                     // Fächer-Verschmelzung: Wirts-Netz
                let key = (na_eff, g);
                if !net_a.has(&key) {
                    let bxx = bx(G_in, na_eff).x;
                    let mut n = Net::new(g, 'A'); n.pins = vec![bxx]; n.up_legs = vec![bxx]; n.stub_x = Some(bxx);
                    n.leg_of = Some(JsMap::new()); let mut st = JsMap::new(); st.set(na_eff, (bxx, Vec::new())); n.stubs_a = Some(st);
                    nets.push(n); net_a.set(key, nets.len() - 1);
                }
                let n = &mut nets[*net_a.get(&key).unwrap()];
                let stubs = n.stubs_a.as_mut().unwrap();
                if !stubs.has(&e.na) { let sx = bx(G_in, e.na).x;   // Gast-Stub als weiteres Beinchen
                    stubs.set(e.na, (sx, Vec::new())); n.pins.push(sx); n.up_legs.push(sx); }
                stubs.get_mut(&e.na).unwrap().1.push(e.id);
                let px = if is_tgt { arr_of.get(&e.id).copied().unwrap_or(x_b) } else { x_b };
                n.pins.push(px); n.edges.push(e.id);
                n.pin_of.set(e.id, px);
                if is_tgt { n.drop_legs.get_or_insert_with(Vec::new).push(px); }     // Abstieg zum Sammel-Trunk (nur Präzedenz)
                if !is_tgt {
                    if !((stem_row.contains(&(e.id, 1)) || tgt_row.contains(&(e.id, 1))) && n.down_legs.iter().any(|&y| (y - x_b).abs() < 0.01)) {
                        n.down_legs.push(x_b); }                                      // Stamm: ein Abstieg für alle
                    n.leg_of.as_mut().unwrap().set(e.id, x_b); }
            }
            if is_tgt {
                /* Sammel-Trunk liegt im Kanal ÜBER dem Ziel — bei Ebenen-Sprüngen (noGhost) ist das nicht der Quell-Kanal */
                let g_c = e.cols[i + 1].k - 1;
                let key = NetKey::Tgt(e.nb, g_c); let tx = bx(G_in, e.nb).x;
                /* stemEnd: geteilter Lauf (Netz J) vom Stamm bis zum Slot am Ziel; das Ziel behält seinen eigenen Sammel-Trunk */
                let slot: Option<f64> = if is_src { None } else { end_slot.get(&e.id).copied() };
                if let Some(xo) = slot {
                    let jk = stem_c[&e.id].clone();
                    let ni = shared_net(&mut nets, &mut net_s, &jk, g_c);
                    let n = &mut nets[ni];
                    if n.kind == 'C' && n.stubs_c.as_ref().map_or(0, |s| s.len()) == 0 { n.kind = 'B'; }
                    n.edges.push(e.id);
                    if !n.down_legs.iter().any(|&y| (y - xo).abs() < 0.01) { n.pins.push(xo); n.down_legs.push(xo); }
                    if !n.up_legs.iter().any(|&y| (y - x_t).abs() < 0.01) { n.pins.push(x_t); n.up_legs.push(x_t); }
                    net_b.set(NetKey::Str(jk), ni);
                }
                let ck: Option<String> = if slot.is_none() && !is_src && !stem_c.is_empty() { stem_c.get(&e.id).cloned() } else { None };
                if let Some(ck) = ck {                           // Quell-Stamm: geteilter Sammel-Lauf, Stubs je Ziel
                    let ni = shared_net(&mut nets, &mut net_s, &ck, g_c);
                    let n = &mut nets[ni];
                    if n.stub_x.is_none() { n.stub_x = Some(tx); }
                    n.stubs_c.as_mut().unwrap().push((tx, e.id)); n.pins.push(tx); n.down_legs.push(tx);
                    net_c.set(NetKey::Str(ck), ni);
                    net_c.set(key.clone(), ni);                   // Ziel-Schlüssel zeigt auf das geteilte Netz
                } else if !net_c.has(&key) {
                    let mut n = Net::new(g_c, 'C'); n.pins = vec![tx]; n.down_legs = vec![tx]; n.stub_x = Some(tx);
                    nets.push(n); net_c.set(key.clone(), nets.len() - 1);
                }
                let n = &mut nets[*net_c.get(&key).unwrap()];
                let arr = if is_src { arr_of.get(&e.id).copied().unwrap_or(x_b) } else { slot.or(detour.get(&e.id).copied()).unwrap_or(x_t) };
                n.pins.push(arr); n.up_legs.push(arr); n.edges.push(e.id);
                n.pin_of.set(e.id, arr);
                if !is_src { if let Some(&xo) = detour.get(&e.id) {       // Ankunfts-Umweg: Lauf über dem Balken bis zum Slot
                    let mut nb = Net::new(g, 'B'); nb.pins = vec![x_t, xo]; nb.up_legs = vec![x_t]; nb.down_legs = vec![xo]; nb.edges = vec![e.id];
                    nets.push(nb); net_b.set(NetKey::EdgeI(e.id, i), nets.len() - 1); } }
            }
            if !is_src && !is_tgt && (x_t - x_b).abs() > 0.05 {
                let bk: Option<String> = if !stem_b.is_empty() { stem_b.get(&(e.id, i)).cloned() } else { None };
                if let Some(bk) = bk {                             // Quell-Stamm: ein Abzweig-Lauf je Block und Seite
                    let key = NetKey::Str(bk.clone());
                    if !net_b.has(&key) {
                        let ni = if bk.starts_with('J') { shared_net(&mut nets, &mut net_s, &bk, g) }
                                 else { let mut n = Net::new(g, 'B'); n.shared = true; n.stem_jog = false; nets.push(n); nets.len() - 1 };
                        net_b.set(key.clone(), ni);
                    }
                    let n = &mut nets[*net_b.get(&key).unwrap()];
                    if n.kind == 'C' && n.stubs_c.as_ref().map_or(0, |s| s.len()) == 0 { n.kind = 'B'; }
                    n.edges.push(e.id);
                    if !n.down_legs.iter().any(|&y| (y - x_b).abs() < 0.01) { n.pins.push(x_b); n.down_legs.push(x_b); }
                    if !n.up_legs.iter().any(|&y| (y - x_t).abs() < 0.01) { n.pins.push(x_t); n.up_legs.push(x_t); }
                } else {
                    let mut n = Net::new(g, 'B'); n.pins = vec![x_t, x_b]; n.up_legs = vec![x_t]; n.down_legs = vec![x_b]; n.edges = vec![e.id];
                    nets.push(n); net_b.set(NetKey::EdgeI(e.id, i), nets.len() - 1);
                }
            }
        }
    }
    // geteilte Sammel-Netze stehen unter mehreren Schlüsseln — Dedupe per Identität, Reihenfolge = erste Nennung
    let net_list: Vec<usize> = { let mut seen = HashSet::new(); let mut v = Vec::new();
        for &i in net_a.values().chain(net_c.values()).chain(net_b.values()) { if seen.insert(i) { v.push(i); } } v };
    for &i in &net_list { let n = &mut nets[i]; n.x1 = js_min_arr(&n.pins); n.x2 = js_max_arr(&n.pins); n.bar = n.x2 - n.x1 > 0.05; }   // auch Mini-Spannen zeichnen
    let mut kons: Vec<Kon> = Vec::new();                                     // Einzelsprung-Verbinder
    for e in &edges {
        if e.cols.len() != 2 { continue; }
        let g = e.cols[0].k; let g_c = e.cols[1].k - 1;
        kons.push(Kon { g, x: arr_of.get(&e.id).copied().unwrap_or(bx(G_in, e.nb).x), a: net_a[&(fm_na_eff(e.na), g)], c: net_c[&NetKey::Tgt(e.nb, g_c)], id: e.id });
    }

    /* Kanal-Ordnung über ALLE Netze gemeinsam (keine starren Zonen):
       Kosten c(a über b) = downLegs von a durch den Trunk von b
       + upLegs von b durch den Trunk von a. Präzedenzen sichern gleiche
       x-Spalten gegen unerlaubte Überlagerung (M2): (i)–(v), s. JS.
       Geordnet wird mit Kostenmatrix und Best-Position-Einfügung bis zum Fixpunkt. */
    let mut ch_extra: Vec<f64> = vec![0.0; L.saturating_sub(1)];
    let mut ch_tracks: Vec<i32> = vec![0; L.saturating_sub(1)];             // Spurzahl je Kanal (y-unabhängig, Option yCompact)
    let mut ch_need: Vec<f64> = vec![NH + 2.0 * RT_STUB; L.saturating_sub(1)];   // Höhenbedarf je Kanal: Stubs + Summe der Spurabstände (seit v3.11.0)
    let (mut diag_lb, mut diag_chain, mut diag_nt) = (0usize, 0usize, 0usize);   // Diagnose Spurvergabe (Log)
    /* {g, list, nT, Spurabstände, Zonen-Lage} je Kanal; Zonen-Lage (nur wenn ein Lauf des Kanals eine Sperrzone
       trifft): je Listenplatz der Mindestabstand zur Reihe darüber und zur Reihe darunter (längste Kette) */
    let mut chans: Vec<(usize, Vec<usize>, usize, Vec<f64>, Option<(Vec<f64>, Vec<f64>)>)> = Vec::new();
    let inside = |n: &Net, x: f64| x > n.x1 + 0.5 && x < n.x2 - 0.5;
    /* Kosten a über b: Abstiege von a durch den Balken von b + Aufstiege von b durch den Balken von a. Seit v4.9.0 zählen
       auch die direkten Abstiege (drop_legs: Verteil-Balken → Sammel-Trunk desselben Kanals) — sie kreuzen jeden Balken
       dazwischen; ohne sie lag ein Fächer über dem Balken einer fremden Quelle und jedes seiner Beine kreuzte ihn
       (Testfall: Fächer von 4 über dem Balken von 20, 6 Kreuzungen statt 1). */
    let c_ab = |a: &Net, b: &Net| -> i64 { a.down_legs.iter().filter(|&&x| inside(b, x)).count() as i64
        + a.drop_legs.as_ref().map_or(0, |d| d.iter().filter(|&&x| inside(b, x)).count() as i64)
        + b.up_legs.iter().filter(|&&x| inside(a, x)).count() as i64 };
    let mut by_chan: JsMap<usize, Vec<usize>> = JsMap::new();
    for &i in &net_list { by_chan.entry_or_insert_with(nets[i].g, Vec::new).push(i); }
    let mut kon_by_chan: JsMap<usize, Vec<usize>> = JsMap::new();
    for (ki, k) in kons.iter().enumerate() { kon_by_chan.entry_or_insert_with(k.g, Vec::new).push(ki); }
    fn add_prec(nets: &mut [Net], a: usize, b: usize) { if a != b { nets[a].prec.get_or_insert_with(JsSet::new).add(b); } }
    for k in &kons { add_prec(&mut nets, k.a, k.c); }                       // (i)
    let chan_keys: Vec<usize> = by_chan.keys().copied().collect();
    for g in chan_keys {
        let mut list: Vec<usize> = by_chan.get(&g).unwrap().clone();
        let ks: Vec<usize> = kon_by_chan.get(&g).cloned().unwrap_or_default();
        for &a in &list { for &b in &list {                                  // (ii)
            if a == b { continue; }
            let (na, nb) = (&nets[a], &nets[b]);
            /* Ankunfts-Umweg: das B-Netz fällt auf den Sammel-Trunk desselben Ziels ab — up_leg von C = down_leg von B
               ist dieselbe Senkrechte, keine Überlagerung; Präzedenz B über C unten */
            if nb.kind == 'B' && nb.edges.len() == 1 && detour.contains_key(&nb.edges[0]) && na.kind == 'C' && na.edges.contains(&nb.edges[0]) { continue; }
            /* stemEnd: ebenso der Slot-Abstieg des geteilten Laufs auf den Sammel-Trunk (Präzedenz J über C unten) */
            if nb.shared && !na.shared && na.kind == 'C' && na.edges.iter().any(|id| end_slot.contains_key(id) && nb.edges.contains(id)) { continue; }
            if na.up_legs.iter().any(|&x| nb.down_legs.iter().any(|&y| (x - y).abs() < 0.5)) { add_prec(&mut nets, a, b); }
            /* direkte Zuläufe steigen vom Verteil-Balken zum Sammel-Trunk ab — ein
               Beinchen von oben auf derselben x-Lage muss darüber enden (R13) */
            else if na.kind == 'A' && nb.drop_legs.is_some() && na.up_legs.iter().any(|&x| nb.drop_legs.as_ref().unwrap().iter().any(|&y| (x - y).abs() < 0.5)) { add_prec(&mut nets, a, b); }
        } }
        for &b in &list {                                                    // Ankunfts-Umweg: B über C
            if nets[b].kind != 'B' || nets[b].edges.len() != 1 || !detour.contains_key(&nets[b].edges[0]) { continue; }
            let id = nets[b].edges[0];
            if let Some(&c) = list.iter().find(|&&c| nets[c].kind == 'C' && nets[c].edges.contains(&id)) { add_prec(&mut nets, b, c); }
        }
        /* stemEnd: der geteilte Lauf liegt ÜBER dem Sammel-Trunk jedes Ziels, auf das er per Slot abfällt, und über dem
           Trunk einer Kante, die auf seiner Stamm-Säule ankommt — sonst läse sich ein fremder Zulauf über den Trunk und
           die Säule in den Lauf hinein (R15) */
        if !end_slot.is_empty() || !end_direct.is_empty() {
            let mut adds: Vec<(usize, usize)> = Vec::new();
            for &a in &list { let na = &nets[a]; if !na.shared || !na.stem_jog || na.edges.is_empty() { continue; }
                let src = edges[na.edges[0]].na;
                for &b in &list { let nb = &nets[b]; if a == b || nb.shared || nb.kind != 'C' { continue; }
                    let hit = nb.edges.iter().any(|&id| {
                        if end_slot.contains_key(&id) { return na.edges.contains(&id); }
                        if !end_direct.contains(&id) || edges[id].na != src { return false; }
                        let xs = edges[id].cols[edges[id].cols.len() - 2].x;
                        na.up_legs.iter().any(|&x| (x - xs).abs() < 0.5) });
                    if hit { adds.push((a, b)); } } }
            for (a, b) in adds { add_prec(&mut nets, a, b); }
        }
        for &a in &list { for &ki in &ks { let k = &kons[ki];                 // (ii')
            if a == k.a || a == k.c { continue; }
            if nets[a].up_legs.iter().any(|&x| (x - k.x).abs() < 0.5) { let ka = k.a; add_prec(&mut nets, a, ka); }
        } }
        for &b in &list { for &ki in &ks { let k = &kons[ki];                 // (iii)
            if b == k.a || b == k.c { continue; }
            if nets[b].down_legs.iter().any(|&x| (x - k.x).abs() < 0.5) { let kc = k.c; add_prec(&mut nets, kc, b); }
        } }
        for &k1 in &ks { for &k2 in &ks {                                     // (iv)
            let (k1, k2) = (&kons[k1], &kons[k2]);
            if k1.id >= k2.id || k1.c == k2.c { continue; }
            if (k1.x - k2.x).abs() < 0.5 { let (c, a) = (k1.c, k2.a); add_prec(&mut nets, c, a); }
        } }
        let pure_for = |n: &Net, t: usize| n.edges.iter().all(|&id| edges[id].tCls == t);
        for &a in &list { for &b in &list {                                  // (v)
            if a == b || nets[a].kind != 'A' || nets[b].kind != 'A' { continue; }
            let mut adds = Vec::new();
            { let (na, nb) = (&nets[a], &nets[b]);
              for (&id, &x) in na.leg_of.as_ref().unwrap().iter() {
                if !nb.leg_of.as_ref().unwrap().values().any(|&y| (x - y).abs() < 0.5) { continue; }
                let t = edges[id].tCls;
                if pure_for(nb, t) && !pure_for(na, t) { adds.push(()); }
              } }
            for _ in adds { add_prec(&mut nets, a, b); }
        } }
        let prec = |nets: &[Net], a: usize, b: usize| nets[a].prec.as_ref().map_or(false, |p| p.has(&b));
        let nn = list.len();
        list.sort_by(|&a, &b| fcmp(nets[a].x1 + nets[a].x2, nets[b].x1 + nets[b].x2));
        for (i, &n) in list.iter().enumerate() { nets[n].ci = i; }           // stabiler Kanal-Index
        let CM: Vec<Vec<i64>> = list.iter().map(|&a| list.iter().map(|&b| if a == b { 0 } else { c_ab(&nets[a], &nets[b]) }).collect()).collect();
        for _guard in 0..nn {                                                // Präzedenzen herstellen
            let mut bad = false;
            'outer: for i in 0..nn { for j in 0..i {
                if prec(&nets, list[i], list[j]) { let v = list.remove(i); list.insert(j, v); bad = true; break 'outer; }
            } }
            if !bad { break; }
        }
        for _round in 0..10 {                                                // Best-Position-Einfügung
            let mut improved = false;
            for vi0 in 0..nn {
                let v = list[vi0];
                let rest: Vec<usize> = list.iter().copied().filter(|&u| u != v).collect();
                let mut lo = 0usize; let mut hi = rest.len();
                for (i, &u) in rest.iter().enumerate() {
                    if prec(&nets, u, v) { lo = lo.max(i + 1); }
                    if prec(&nets, v, u) { hi = hi.min(i); }
                }
                if lo > hi { continue; }
                let cost = |p: usize| -> f64 { let mut s: i64 = 0;
                    for (i, &u) in rest.iter().enumerate() { s += if i < p { CM[nets[u].ci][nets[v].ci] } else { CM[nets[v].ci][nets[u].ci] }; }
                    s as f64 };
                let cur_c = cost(vi0);
                let mut best_p: i64 = -1; let mut best_c = cur_c;
                for p in lo..=hi { let c2 = cost(p); if c2 < best_c - 1e-9 { best_c = c2; best_p = p as i64; } }
                if best_p >= 0 { list.remove(vi0); list.insert(best_p as usize, v); improved = true; }
            }
            if !improved { break; }
        }
        /* Spurvergabe (seit v3.11.0): Links-Kanten-Vergabe mit Zwängen statt „unter alles Frühere".
           Gerichtet (q über n) nur, wo die Reihenfolge zählt — Kreuzungskosten (CM) oder Präzedenz (i)–(v);
           reine x-Überlappung (mit RT_GAPX) verlangt nur VERSCHIEDENE Spuren. Tiefe = längste gerichtete
           Kette; je Netz (nach Tiefe, dann Listenplatz) die kleinste Spur über allen gerichteten Vorgängern,
           die kein überlappendes Netz belegt. Vorher: Spur = 1 + max über alle kollidierenden früheren Netze,
           also auch für ordnungsfreie Überlappungen — H5000_1: 2768 Spuren bei 1726 nötigen, 18 000 px
           Höhe. Kreuzungen unverändert (die Reihenfolge CM-relevanter Paare bleibt), Präzedenzen bleiben. */
        let overlap = |a: usize, b: usize| nets[a].x1 < nets[b].x2 + RT_GAPX && nets[b].x1 < nets[a].x2 + RT_GAPX;
        let directed = |a: usize, b: usize| { let (ca, cb) = (nets[a].ci, nets[b].ci);
            CM[ca][cb] != 0 || CM[cb][ca] != 0 || prec(&nets, a, b) || prec(&nets, b, a) };
        let mut preds: Vec<Vec<usize>> = vec![Vec::new(); nn];                  // Listenplätze der gerichteten Vorgänger
        let mut depth: Vec<usize> = vec![0; nn];
        for i in 0..nn { for p in 0..i { let (q, n) = (list[p], list[i]);
            if overlap(q, n) && directed(q, n) { preds[i].push(p); depth[i] = depth[i].max(depth[p] + 1); } } }
        let mut order: Vec<usize> = (0..nn).collect();
        order.sort_by(|&a, &b| depth[a].cmp(&depth[b]).then(a.cmp(&b)));
        let mut track: Vec<usize> = vec![usize::MAX; nn];
        let mut on_track: Vec<Vec<usize>> = Vec::new();                       // je Spur die Listenplätze
        for &i in &order {
            let lo = preds[i].iter().map(|&p| track[p] + 1).max().unwrap_or(0);
            let mut t = lo;
            while t < on_track.len() && on_track[t].iter().any(|&j| overlap(list[i], list[j])) { t += 1; }
            if t >= on_track.len() { on_track.resize(t + 1, Vec::new()); }
            on_track[t].push(i); track[i] = t;
        }
        for i in 0..nn { nets[list[i]].t = track[i]; }
        if std::env::var("SW_TRACE_TRACKS").map_or(false, |v| v == g.to_string()) {
            for (i, &n) in list.iter().enumerate() { let q = &nets[n];
                eprintln!("net {} kind {} shared {} t {} x {:.0}..{:.0} up {:?} down {:?} drop {:?} edges {:?} prec {:?} depth {}", n, q.kind, q.shared, q.t, q.x1, q.x2, q.up_legs, q.down_legs, q.drop_legs, q.edges.iter().map(|&id| format!("{}->{}", edges[id].na, edges[id].nb)).collect::<Vec<_>>(), q.prec.as_ref().map(|p| p.iter().copied().collect::<Vec<_>>()), depth[i]); } }
        /* Diagnose (Log): untere Schranke aus reiner Überlappung (Links-Kanten-Färbung ohne Zwänge) und
           längste gerichtete Kette — zeigt, was die Spurzahl bindet */
        if lg.is_some() {
            let mut by_x: Vec<usize> = (0..nn).collect(); by_x.sort_by(|&a, &b| fcmp(nets[list[a]].x1, nets[list[b]].x1));
            let mut ends: Vec<f64> = Vec::new();                               // je Farbe das rechte Ende
            for &i in &by_x { let (x1, x2) = (nets[list[i]].x1, nets[list[i]].x2);
                match ends.iter_mut().find(|e| **e + RT_GAPX <= x1) { Some(e) => *e = x2, None => ends.push(x2) } }
            diag_lb += ends.len(); diag_chain += depth.iter().copied().max().map_or(0, |d| d + 1); diag_nt += on_track.len();
        }
        let n_t = if nn > 0 { list.iter().map(|&n| nets[n].t).max().unwrap() + 1 } else { 0 };
        ch_tracks[g] = n_t as i32;
        /* Spurabstände je Nachbarpaar (seit v3.11.0 als Liste; derzeit einheitlich RT_TS — ein kleinerer Abstand
           für Paare ohne x-Überlappung brachte vor den Einmündungen nichts, weil die Netz-Spannen dort fast
           überall überlappen; gemessen Tune800/H5000_1) */
        let gaps: Vec<f64> = vec![RT_TS; n_t.saturating_sub(1)];
        /* Bedarf: Knotenhöhe + beide Stubs; mit mindestens einem Lauf dazu 8 px Spiel (die Spur liegt mittig
           zwischen den Stub-Enden, s. avail unten), plus die Spurabstände */
        ch_need[g] = NH + 2.0 * RT_STUB + js_max(if n_t > 0 { 8.0 } else { 0.0 }, gaps.iter().sum::<f64>());
        /* Spur-Sperrzonen (Option frameClear, seit v4.18.0 je Lauf): ein Lauf mit waagerechter Spanne hält zu den
           Reihen den Abstand der Zonen, die er in x trifft (± frameClear), sonst RT_STUB. Die Spurfolge bleibt: ein
           Lauf liegt mindestens RT_TS unter jedem Lauf einer höheren Spur, den er in x überlappt (wie in der
           Spurvergabe, mit RT_GAPX) — Läufe ohne Überlappung binden einander nicht. `za` = kleinster Abstand zur Reihe
           darüber (längste Kette von oben), `zb` = zur Reihe darunter; der Kanal braucht max(za + zb). Ohne Zonen
           ist das nie mehr als Stubs + Spurabstände. */
        let mut zl: Option<(Vec<f64>, Vec<f64>)> = None;
        if !zone_ch[g].is_empty() && nn > 0 {
            let zd = o.frameClear;
            let mut za = vec![RT_STUB; nn]; let mut zb = vec![RT_STUB; nn];
            let mut hit = false;
            for i in 0..nn { let q = &nets[list[i]]; if !q.bar { continue; }
                for &zi in &zone_ch[g] { let z = &zones[zi];
                    if !(z.x1 - zd < q.x2 && z.x2 + zd > q.x1) { continue; }
                    if z.upper { if z.h > za[i] { za[i] = z.h; hit = true; } } else if z.h > zb[i] { zb[i] = z.h; hit = true; } } }
            if hit {
                let overlap = |a: usize, b: usize| nets[a].x1 < nets[b].x2 + RT_GAPX && nets[b].x1 < nets[a].x2 + RT_GAPX;
                let mut by_t: Vec<usize> = (0..nn).collect();
                by_t.sort_by(|&a, &b| track[a].cmp(&track[b]).then(a.cmp(&b)));
                for (p, &i) in by_t.iter().enumerate() { for &j in &by_t[..p] {
                    if track[j] < track[i] && overlap(list[i], list[j]) && za[j] + RT_TS > za[i] { za[i] = za[j] + RT_TS; } } }
                for (p, &i) in by_t.iter().enumerate().rev() { for &j in &by_t[p + 1..] {
                    if track[j] > track[i] && overlap(list[i], list[j]) && zb[j] + RT_TS > zb[i] { zb[i] = zb[j] + RT_TS; } } }
                let need_z = (0..nn).map(|i| za[i] + zb[i]).fold(0.0, js_max);
                ch_need[g] = js_max(ch_need[g], NH + need_z);
                zl = Some((za, zb));
            }
        }
        chans.push((g, list, n_t, gaps, zl));
    }
    /* Option yCompact (seit v2.13.0): die Spurzahl je Kanal steht jetzt fest
       und hängt nicht von y ab — die Pipeline setzt die Ebenenabstände auf den
       tatsächlichen Bedarf (o.relayout), BEVOR y-Lagen und Segmente entstehen */
    log(&mut lg, format!("  Spurvergabe: {} Spuren (Überlappungs-Schranke {}, gerichtete Ketten {})", diag_nt, diag_lb, diag_chain));
    let relaid: Option<Relaid> = match relayout { Some(f) => f(&ch_need, Xc_in), None => None };
    let (Xc, G): (&Xc, &G) = match &relaid { Some(r) => (&r.Xc, &r.G), None => (Xc_in, G_in) };
    let layer_y: &[f64] = &Xc.layerY;
    if relaid.is_some() { for r in raw.iter_mut() { for pt in r.pts.iter_mut() { pt.y = layer_y[pt.k]; } } }
    let top = |k: usize| layer_y[k] + NH / 2.0;                              // Kanal k: Unterkante Ebene k …
    let bot = |k: usize| layer_y[k] - NH / 2.0;                              // … Oberkante Ebene k+1
    for (g, list, n_t, gaps, zl) in &chans {
        let (g, n_t) = (*g, *n_t);
        let t0 = top(g); let b1 = bot(g + 1);
        let avail = js_max(8.0, b1 - t0 - 2.0 * RT_STUB);
        let total: f64 = gaps.iter().sum();                                  // Bedarf der Spurabstände (seit v3.11.0 je Paar)
        let scale = if total > avail && total > 0.0 { avail / total } else { 1.0 };   // passt es nicht: gleichmäßig stauchen (chExtra meldet)
        let mut off: Vec<f64> = vec![0.0; n_t.max(1)];
        for t in 1..n_t { off[t] = off[t - 1] + gaps[t - 1] * scale; }
        let y0 = t0 + RT_STUB + (avail - total * scale) / 2.0;              // Spurblock mittig im Kanal
        for &n in list { nets[n].y = y0 + off[nets[n].t]; }
        /* Sperrzonen: jeder Lauf bleibt auf seiner Spurhöhe, soweit sie zwischen seinen Schranken liegt, sonst rückt er
           an die Schranke (Klemmen erhält die Abstände überlappender Läufe: Spurhöhen, obere und untere Schranken
           unterscheiden sich je Paar um mindestens RT_TS). Reicht die Kanalhöhe nicht (ohne yCompact im ersten
           Lauf): Lage von oben gepackt und gleichmäßig gestaucht — die Folge bleibt, chExtra meldet das Defizit. */
        let mut z_def = 0.0;
        if let Some((za, zb)) = zl {
            let h = b1 - t0;
            let need_z = (0..list.len()).map(|i| za[i] + zb[i]).fold(0.0, js_max);
            if scale == 1.0 && need_z <= h + 1e-9 {
                for (i, &n) in list.iter().enumerate() { nets[n].y = js_min(js_max(nets[n].y, t0 + za[i]), b1 - zb[i]); }
            } else {
                let need_all = js_max(need_z, 2.0 * RT_STUB + total);
                let s = if need_all > 0.0 { js_min(1.0, h / need_all) } else { 1.0 };
                for (i, &n) in list.iter().enumerate() { nets[n].y = t0 + za[i] * s; }
                z_def = js_max(0.0, need_z - h);
            }
        }
        if let Some(t) = tr.as_mut() { for (i, &n) in list.iter().enumerate() { let nn = &nets[n];
            let n_prec = nn.prec.as_ref().map_or(0, |p| p.len()) + list.iter().filter(|&&q| nets[q].prec.as_ref().map_or(false, |p| p.has(&n))).count();
            let prec_to: Vec<i64> = nn.prec.as_ref().map_or(vec![], |p| p.iter().map(|q| list.iter().position(|x| x == q).map_or(-1, |x| x as i64)).collect());
            t.push(json!({"t":"net","g":g,"kind":nn.kind.to_string(),"track":nn.t,"nT":n_t,"y":nn.y,"pos":i,"nn":list.len(),
                "edges":nn.edges,"stubX":nn.stub_x,"x1":nn.x1,"x2":nn.x2,"nPrec":n_prec,"precTo":prec_to})); } }
        /* fehlender Platz für voll getrennte Spuren — die Pipeline kann damit
           die Ebenen-Abstände nachziehen und neu routen */
        if n_t > 1 { ch_extra[g] = js_max(0.0, total - (b1 - t0 - 2.0 * RT_STUB)); }
        if z_def > ch_extra[g] { ch_extra[g] = z_def; }                      // Sperrzonen: fehlende Höhe für die längste Kette
    }

    /* Segmente emittieren; identische Segmente (geteilte Trunks/Stubs)
       werden dedupliziert, ihre Eigentümer-Mengen vereinigt. */
    let mut arena = SegArena::default();
    let mut seg_keys: HashMap<[u64; 4], usize> = HashMap::new();
    let mut add_seg = |arena: &mut SegArena, x1: f64, y1: f64, x2: f64, y2: f64, eids: &[usize]| -> Option<usize> {
        let (mut x1, mut y1, mut x2, mut y2) = (x1, y1, x2, y2);
        if (x1 - x2).abs() < 0.01 && (y1 - y2).abs() < 0.01 { return None; }
        if x2 < x1 || ((x1 - x2).abs() < 0.01 && y2 < y1) { std::mem::swap(&mut x1, &mut x2); std::mem::swap(&mut y1, &mut y2); }
        let key = [kb(r2(x1)), kb(r2(y1)), kb(r2(x2)), kb(r2(y2))];
        let si = match seg_keys.get(&key) { Some(&s) => s, None => {
            let s = arena.push(Seg { x1, y1, x2, y2, h: (y1 - y2).abs() < 0.01, own: JsSet::new(), dead: Some(false), si: Some(0),
                stem: Some(false), stemJog: Some(false), _tc: None, _nb: None, _sc: None, net: None,
                v: None, kind: None, ce: None, dup: None, k: None, xa: None, xb: None });
            seg_keys.insert(key, s); s } };
        for &id in eids { arena[si].own.add(id); }
        Some(si)
    };
    for (_, &ni) in net_a.iter() {                                            // Verteil: Stubs + Trunk
        let n = &nets[ni];
        for (_, (x, eids)) in n.stubs_a.as_ref().unwrap().iter() { add_seg(&mut arena, *x, top(n.g), *x, n.y, eids); }   // je Quelle EIN Stub
        if n.bar { if let Some(t) = add_seg(&mut arena, n.x1, n.y, n.x2, n.y, &n.edges) { if arena[t].net.is_none() { arena[t].net = Some(ni); } } }
    }
    { let mut seen = HashSet::new();
      for &ni in net_c.values() { if !seen.insert(ni) { continue; }          // Sammel: Trunk + Stub(s)
        let n = &nets[ni];
        match &n.stubs_c { Some(st) => { for &(x, eid) in st { add_seg(&mut arena, x, n.y, x, bot(n.g + 1), &[eid]); } }
                           None => { let sx = n.stub_x.unwrap(); add_seg(&mut arena, sx, n.y, sx, bot(n.g + 1), &n.edges); } }
        if n.bar { if let Some(t) = add_seg(&mut arena, n.x1, n.y, n.x2, n.y, &n.edges) {
            if arena[t].net.is_none() { arena[t].net = Some(ni); }
            if n.stem_jog { arena[t].stemJog = Some(true); } } }                // geteilter Sammel-Lauf: keine fremden Einmündungen
      } }
    /* Quell-Stamm: Senkrechte auf dem Stamm (stem) und Abzweig-Läufe
       (stemJog) markieren — beide nehmen keine fremden Einmündungen an */
    let on_stem = |e: &Edge, j: usize| !stem_row.is_empty() && stem_row.contains(&(e.id, j));
    for e in &edges {
        for i in 0..e.cols.len() - 1 {
            let g = e.cols[i].k; let is_src = i == 0; let is_tgt = i + 2 == e.cols.len();
            let x_t = e.cols[i].x; let x_b = e.cols[i + 1].x;
            let t0 = top(g); let b1 = bot(g + 1);
            if is_src {                                                      // Abstieg vom Verteil-Trunk
                let A = &nets[net_a[&(fm_na_eff(e.na), g)]];
                let dx = if is_tgt { arr_of.get(&e.id).copied().unwrap_or(x_b) } else { x_b };
                let y_to = if is_tgt { nets[net_c[&NetKey::Tgt(e.nb, e.cols[i + 1].k - 1)]].y } else { b1 };
                let sg = add_seg(&mut arena, dx, A.y, dx, y_to, &[e.id]);
                if !is_tgt && on_stem(e, 1) { if let Some(s) = sg { arena[s].stem = Some(true); } }
            } else if is_tgt {                                               // Ankunft am Sammel-Trunk
                let cn_y = nets[net_c[&NetKey::Tgt(e.nb, e.cols[i + 1].k - 1)]].y;
                if let Some(&xo) = end_slot.get(&e.id) {                      // stemEnd: Stamm · geteilter Lauf · Slot-Abstieg
                    let bi = net_b[&NetKey::Str(stem_c[&e.id].clone())]; let (by, bx1, bx2) = (nets[bi].y, nets[bi].x1, nets[bi].x2);
                    let s1 = add_seg(&mut arena, x_t, t0, x_t, by, &[e.id]);
                    let sh = add_seg(&mut arena, bx1, by, bx2, by, &[e.id]);
                    add_seg(&mut arena, xo, by, xo, cn_y, &[e.id]);
                    if let Some(s) = s1 { arena[s].stem = Some(true); }
                    if let Some(s) = sh { arena[s].stemJog = Some(true); if arena[s].net.is_none() { arena[s].net = Some(bi); } }
                } else if let (Some(&xo), Some(&bi)) = (detour.get(&e.id), net_b.get(&NetKey::EdgeI(e.id, i))) {   // Ankunfts-Umweg
                    let by = nets[bi].y;
                    add_seg(&mut arena, x_t, t0, x_t, by, &[e.id]);
                    add_seg(&mut arena, js_min(x_t, xo), by, js_max(x_t, xo), by, &[e.id]);
                    add_seg(&mut arena, xo, by, xo, cn_y, &[e.id]);
                } else {
                    let sg = add_seg(&mut arena, x_t, t0, x_t, cn_y, &[e.id]);
                    if on_stem(e, i) { if let Some(s) = sg { arena[s].stem = Some(true); } }
                }
            } else {
                let bkey = match stem_b.get(&(e.id, i)) { Some(k) if !stem_b.is_empty() => NetKey::Str(k.clone()), _ => NetKey::EdgeI(e.id, i) };
                if let Some(&bi) = net_b.get(&bkey) { let B = &nets[bi];
                    let s1 = add_seg(&mut arena, x_t, t0, x_t, B.y, &[e.id]);
                    /* Abzweig-Lauf: EIN Segment über die ganze Spanne des Netzes, Eigentümer = alle abzweigenden Kanten */
                    let sh = if B.shared { add_seg(&mut arena, B.x1, B.y, B.x2, B.y, &[e.id]) }
                             else { add_seg(&mut arena, js_min(x_t, x_b), B.y, js_max(x_t, x_b), B.y, &[e.id]) };
                    let s3 = add_seg(&mut arena, x_b, B.y, x_b, b1, &[e.id]);
                    if on_stem(e, i) { if let Some(s) = s1 { arena[s].stem = Some(true); } }
                    if on_stem(e, i + 1) { if let Some(s) = s3 { arena[s].stem = Some(true); } }
                    if B.stem_jog { if let Some(s) = sh { arena[s].stemJog = Some(true); } }
                } else { let sg = add_seg(&mut arena, x_t, t0, x_t, b1, &[e.id]);
                    if on_stem(e, i) || on_stem(e, i + 1) { if let Some(s) = sg { arena[s].stem = Some(true); } } }
            }
            if !is_tgt {                                                     // Transit durch die Dummy-Zeile
                let sg = add_seg(&mut arena, x_b, bot(g + 1), x_b, top(g + 1), &[e.id]);
                if on_stem(e, i + 1) { if let Some(s) = sg { arena[s].stem = Some(true); } }
            }
        }
    }
    drop(add_seg);

    let mut ctx = RouteCtx {
        S: (0..arena.len()).collect(), segs: arena, edges, src_stem: o.srcStem,
        G: G.clone(), Xc: Xc.clone(),
        ent_d_lay: Ent.ents.iter().map(|e| if e.kind == "d" { Some(e.lay) } else { None }).collect(),
        ent_of_v: Ent.entOfV.clone(), verts: C.graph.verts.clone(),
        v_of: C.graph.vOf.clone(), real_v: m.E.iter().map(|&[a, b]| (C.graph.vOf[a], C.graph.vOf[b])).collect(),
        rt: RT { segs: vec![], dots: vec![], raw: vec![], crossPts: vec![], m2: vec![], arcs: vec![], nEdges: 0, edgeEnds: vec![], chExtra: vec![],
                 chTracks: None, relaid: None, xDef: vec![], Xadj: vec![], paths: None, poly: None, rep: None, comp: None, G: None, Xc: None },
        marks: Marks::default(),
        n_stem_end: end_slot.len() + end_direct.len(),
    };
    merge_and_finish(&mut ctx, &mut nets, o, Ras, Ent, C, m, Xc, G, &XA, &stem_x, &tgt_x, raw, ch_extra, ch_tracks, relaid.clone(), &zones, &zone_ch, &mut lg, &mut tr);
    let rt = ctx.rt.clone();
    (rt, ctx)
}

/* ═══ Merging (M1, M1 aufwärts, Fluss), Früh-Abbiegen, Stutz, Marken, xDef, RT ═══ */

/// `someColV(x, fn)`: Senkrechte der Säule x (±1 im gerundeten Index), nicht dead, |x1−x|<.5
fn some_col_v(ctx: &RouteCtx, col_v: &HashMap<i64, Vec<usize>>, x: f64, f: impl Fn(usize) -> bool) -> bool {
    let k = js_round(x) as i64;
    for d in -1..=1 { if let Some(lst) = col_v.get(&(k + d)) { for &q in lst {
        let s = &ctx.segs[q];
        if s.dead != Some(true) && (s.x1 - x).abs() < 0.5 && f(q) { return true; }
    } } }
    false
}
/* Einmündung an (x,y) nur, wenn dort keine FREMDE Senkrechte auf
   derselben Säule durchläuft — sonst fiele der Einmündungspunkt mit
   einer Kreuzung zusammen (Marker auf dem Anschluss, R5) */
fn passes(ctx: &RouteCtx, col_v: &HashMap<i64, Vec<usize>>, x: f64, y: f64, own: &JsSet<usize>) -> bool {
    some_col_v(ctx, col_v, x, |q| { let s = &ctx.segs[q]; s.y1 < y - 0.25 && s.y2 > y + 0.25 && RouteCtx::disjoint(&s.own, own) })
}
/* Trunk-Spannweite nach Eigentümer-Verlust — allgemeine Regel: ein
   Quer-Lauf reicht genau von seinem äußersten bis zu seinem äußersten
   ANGESCHLOSSENEN Beinchen. Anschluss = Senkrechte mit gemeinsamem
   Eigentümer, deren Endpunkt auf dem Lauf liegt. Weniger als zwei Anschlüsse → Lauf entfällt. */
fn respan(ctx: &mut RouteCtx, h: usize, list: &[usize]) -> bool {
    let mut xs: Vec<f64> = Vec::new();
    { let hs = &ctx.segs[h];
      for &vi in list { let v = &ctx.segs[vi]; if v.h { continue; }
        if v.x1 < hs.x1 - 0.25 || v.x1 > hs.x2 + 0.25 { continue; }
        if (v.y1 - hs.y1).abs() >= 0.25 && (v.y2 - hs.y1).abs() >= 0.25 { continue; }
        if !v.own.iter().any(|id| hs.own.has(id)) { continue; }
        xs.push(v.x1);
      } }
    if xs.len() < 2 { return false; }
    let hs = &mut ctx.segs[h];
    hs.x1 = js_min_arr(&xs); hs.x2 = js_max_arr(&xs);
    hs.x2 - hs.x1 > 0.05
}
fn respan_all(ctx: &mut RouteCtx, list: Vec<usize>, changed: &HashSet<usize>) -> Vec<usize> {
    let mut out = Vec::with_capacity(list.len());
    for &h in &list {
        if !changed.contains(&h) || respan(ctx, h, &list) { out.push(h); }
        else { ctx.segs[h].dead = Some(true); }
    }
    out
}
/// Eigentümer-Verlust nach einem Merge: `S=S.filter(...)` (routingOrtho.js:1131-1144 / :1195-1208 / :1296-1309)
/// `below`: true = Weg nach dem Treffpunkt (min(y1,y2) ≥ y−.01) entfällt; false = Weg oberhalb (max ≤ y+.01)
fn drop_owners(ctx: &mut RouteCtx, nets: &mut [Net], keep_v: usize, ov: &[usize], y: f64, below: bool, changed: &mut HashSet<usize>) {
    let list = std::mem::take(&mut ctx.S);
    let mut out = Vec::with_capacity(list.len());
    for &s in &list {
        if s == keep_v { out.push(s); continue; }
        let mut keep = true;
        for &eid in ov {
            if !ctx.segs[s].own.has(&eid) { continue; }
            let sg = &ctx.segs[s];
            let hit = if below { js_min(sg.y1, sg.y2) >= y - 0.01 } else { js_max(sg.y1, sg.y2) <= y + 0.01 };
            if hit {
                ctx.segs[s].own.delete(&eid); ctx.un_cache(s);
                if let Some(n) = ctx.segs[s].net { nets[n].pin_of.delete(&eid); }
                if ctx.segs[s].h { changed.insert(s); }
                if ctx.segs[s].own.is_empty() { keep = false; ctx.segs[s].dead = Some(true); }
            }
        }
        if keep { out.push(s); }
    }
    ctx.S = out;
}
/// die eingemündeten Kanten reiten ab hier den Wirts-Weg mit (routingOrtho.js:1150-1156 / :1212-1218 / :1315-1321)
fn ride_host(ctx: &mut RouteCtx, nets: &mut [Net], host: usize, ov: &[usize], os: &JsSet<usize>, x: f64, y: f64, below: bool) {
    if let Some(n) = ctx.segs[host].net { for &id in ov { nets[n].pin_of.set(id, x); } }
    for i in 0..ctx.S.len() { let t = ctx.S[i];
        let sg = &ctx.segs[t];
        let skip = if below { js_min(sg.y1, sg.y2) < y - 0.01 } else { js_max(sg.y1, sg.y2) > y + 0.01 };
        if skip { continue; }
        if !sg.own.iter().any(|id| os.has(id)) { continue; }
        for &id in ov { ctx.segs[t].own.add(id); }
        ctx.un_cache(t);
    }
}

fn merge_and_finish(ctx: &mut RouteCtx, nets: &mut [Net], o: &Params, Ras: &Ras, Ent: &Ent, C: &C, m: &Model, Xc: &Xc, G: &G,
                    XA: &[f64], stem_x: &HashMap<usize, f64>, tgt_x: &HashMap<usize, f64>, raw: Vec<RawPath>,
                    ch_extra: Vec<f64>, ch_tracks: Vec<i32>, relaid: Option<Relaid>,
                    zones: &[crate::geometry::ClearZone], zone_ch: &[Vec<usize>], lg: &mut Log, tr: &mut Trace) {
    let L = Ras.L;
    let layer_y: &[f64] = &Xc.layerY;
    let top = |k: usize| layer_y[k] + NH / 2.0;
    let bot = |k: usize| layer_y[k] - NH / 2.0;

    /* M1-Einmündung unterwegs: Trifft ein Weg auf den Weg einer Kante mit
       demselben Ziel, ist das keine Kreuzung — der senkrechte mündet am
       Treffpunkt in den waagerechten, sein restlicher Weg zum Ziel entfällt. */
    /* Senkrechten-Index je Säule (x1 gerundet): Senkrechte entstehen nur
       bei der Segment-Emission und fallen höchstens weg — dead-Flag statt
       Neubau; x1 ändert sich nie, y2 wird beim Zugriff aktuell gelesen. */
    let mut col_v: HashMap<i64, Vec<usize>> = HashMap::new();
    for &s in &ctx.S { if !ctx.segs[s].h { col_v.entry(js_round(ctx.segs[s].x1) as i64).or_default().push(s); } }
    log(lg, format!("  Segmente: {} · M1-Einmündungen …", ctx.S.len()));
    /* Quer-Läufe einmal nach (y1, S-Reihenfolge) sortiert — der erste Lauf
       mit gültigem Beinchen ist der Gewinner (kleinstes s.y1, bei Gleichstand
       das zuerst gefundene Paar; si = S-Index). */
    for (i, &s) in ctx.S.iter().enumerate() { ctx.segs[s].si = Some(i); }
    let mut hs_m1: Vec<usize> = ctx.S.iter().copied().filter(|&s| ctx.segs[s].h).collect();
    hs_m1.sort_by(|&a, &b| fcmp(ctx.segs[a].y1, ctx.segs[b].y1).then(ctx.segs[a].si.cmp(&ctx.segs[b].si)));
    let mut n_m1 = 0usize;
    while n_m1 < 200 {
        let mut best: Option<(f64, f64, usize, usize)> = None;   // (x, y, v, h)
        for &s in &hs_m1 {
            let sg = &ctx.segs[s];
            if sg.dead == Some(true) || sg.stemJog == Some(true) { continue; }
            let mut bv: Option<usize> = None;
            let k0 = sg.x1.floor() as i64; let k1 = sg.x2.ceil() as i64;
            for k in k0..=k1 { if let Some(lst) = col_v.get(&k) {
                for &v in lst { let vg = &ctx.segs[v];
                    if vg.dead == Some(true) || vg.stem == Some(true) || (bv.is_some() && vg.si >= ctx.segs[bv.unwrap()].si) { continue; }
                    if vg.x1 > sg.x1 + 0.25 && vg.x1 < sg.x2 - 0.25 && sg.y1 > vg.y1 + 0.25 && sg.y1 < vg.y2 - 0.25
                       && RouteCtx::disjoint(&sg.own, &vg.own) && ctx.all_same_tgt(s, v)
                       && ctx.same_nb(s, v) && !passes(ctx, &col_v, vg.x1, sg.y1, &vg.own) { bv = Some(v); }
                }
            } }
            if let Some(bv) = bv { best = Some((ctx.segs[bv].x1, sg.y1, bv, s)); break; }
        }
        let (x, y, v, h) = match best { Some(b) => b, None => break };
        let ov: Vec<usize> = ctx.segs[v].own.iter().copied().collect(); let os: JsSet<usize> = ctx.segs[h].own.clone();
        if let Some(t) = tr.as_mut() { t.push(json!({"t":"m1","ids":ov,"host":os.iter().collect::<Vec<_>>(),"x":x,"y":y})); }
        ctx.segs[v].y2 = y;                                          // am Treffpunkt kappen
        /* Trunks schrumpfen auf die verbleibenden Anschlüsse (respan) */
        let mut changed: HashSet<usize> = HashSet::new();
        drop_owners(ctx, nets, v, &ov, y, true, &mut changed);
        let list = std::mem::take(&mut ctx.S); ctx.S = respan_all(ctx, list, &changed);
        ride_host(ctx, nets, h, &ov, &os, x, y, true);
        n_m1 += 1;
    }

    /* M1 aufwärts (Option m1Up, zweiter Durchlauf von unten nach oben):
       Trifft ein Weg auf den Quer-Lauf von Kanten mit exakt derselben
       QUELLE (Sicht-Quelle na), ist die Berührung ein Fächer, der sich
       erst später teilt — der senkrechte mündet am Treffpunkt ein, sein
       restlicher Weg ZUR QUELLE entfällt. Auswahl von unten: größtes s.y1,
       bei Gleichstand der erste in S. */
    let mut n_up = 0usize;
    if o.m1Up {
        let mut hs_up = hs_m1.clone();
        hs_up.sort_by(|&a, &b| fcmp(ctx.segs[b].y1, ctx.segs[a].y1).then(ctx.segs[a].si.cmp(&ctx.segs[b].si)));
        while n_up < 200 {
            let mut best: Option<(f64, f64, usize, usize)> = None;
            for &s in &hs_up {
                let sg = &ctx.segs[s];
                if sg.dead == Some(true) { continue; }
                let mut bv: Option<usize> = None;
                let k0 = sg.x1.floor() as i64; let k1 = sg.x2.ceil() as i64;
                for k in k0..=k1 { if let Some(lst) = col_v.get(&k) {
                    for &v in lst { let vg = &ctx.segs[v];
                        if vg.dead == Some(true) || vg.stem == Some(true) || (bv.is_some() && vg.si >= ctx.segs[bv.unwrap()].si) { continue; }
                        if vg.x1 > sg.x1 + 0.25 && vg.x1 < sg.x2 - 0.25 && sg.y1 > vg.y1 + 0.25 && sg.y1 < vg.y2 - 0.25
                           && RouteCtx::disjoint(&sg.own, &vg.own) && ctx.all_same_src(s, v)
                           && !passes(ctx, &col_v, vg.x1, sg.y1, &vg.own) { bv = Some(v); }
                    }
                } }
                if let Some(bv) = bv { best = Some((ctx.segs[bv].x1, sg.y1, bv, s)); break; }
            }
            let (x, y, v, h) = match best { Some(b) => b, None => break };
            let ov: Vec<usize> = ctx.segs[v].own.iter().copied().collect(); let os: JsSet<usize> = ctx.segs[h].own.clone();
            if let Some(t) = tr.as_mut() { t.push(json!({"t":"m1up","ids":ov,"host":os.iter().collect::<Vec<_>>(),"x":x,"y":y})); }
            ctx.segs[v].y1 = y;                                      // am Treffpunkt kappen (unterer Teil bleibt)
            let mut changed: HashSet<usize> = HashSet::new();
            drop_owners(ctx, nets, v, &ov, y, false, &mut changed);
            let list = std::mem::take(&mut ctx.S); ctx.S = respan_all(ctx, list, &changed);
            ride_host(ctx, nets, h, &ov, &os, x, y, false);
            n_up += 1;
        }
        /* KEIN Verlänger-Fall (Spiegel der Fluss-Bildung) auf der Quell-Seite (Entscheid 2026-09-01). */
    }

    /* M1-Einmündung durch Verlängern („Fluss-Bildung"): endet eine
       Senkrechte mitten im Kanal (Knick zu einem eigenen Quer-Lauf) und ist
       der NÄCHSTE Quer-Lauf darunter auf derselben Säule einer, der
       ausschließlich Kanten mit demselben Ziel trägt, wird die Senkrechte
       bis dorthin verlängert und mündet ein — ihr eigener restlicher Weg
       entfällt. Nur im selben Kanal, nur bei freiem Zwischenraum. */
    log(lg, format!("  M1-Einmündungen: {}{} · Fluss-Bildung …", n_m1, if o.m1Up { format!(" · aufwärts: {}", n_up) } else { String::new() }));
    let mut n_fl = 0usize;
    {
        /* Indexe einmal statt je Iteration: Quer-Läufe nach y1 (stabil, S-Reihenfolge
           als Zweitschlüssel) und je Säule eine lazy gebaute Kandidatenliste in breiter Bande
           (+1 Toleranz; die Liste bleibt Obermenge, die Bande wird beim Zugriff exakt nachgeprüft). */
        let mut hs_all: Vec<(usize, usize)> = ctx.S.iter().enumerate().filter(|&(_, &s)| ctx.segs[s].h).map(|(i, &s)| (s, i)).collect();
        hs_all.sort_by(|a, b| fcmp(ctx.segs[a.0].y1, ctx.segs[b.0].y1).then(a.1.cmp(&b.1)));
        let hs_all: Vec<usize> = hs_all.into_iter().map(|(s, _)| s).collect();
        let vs_all: Vec<usize> = ctx.S.iter().copied().filter(|&s| !ctx.segs[s].h).collect();
        let mut col_h: HashMap<u64, Vec<usize>> = HashMap::new();
        while n_fl < 200 {
            let mut best: Option<(usize, usize, f64)> = None;
            for &v in &vs_all {
                let vg = &ctx.segs[v];
                if vg.dead == Some(true) { continue; }
                let mut near: Option<usize> = None;                  // nächster Quer-Lauf unterhalb
                let vx = vg.x1;
                if !col_h.contains_key(&kb(vx)) {
                    let l: Vec<usize> = hs_all.iter().copied().filter(|&q| vx > ctx.segs[q].x1 - 1.0 && vx < ctx.segs[q].x2 + 1.0).collect();
                    col_h.insert(kb(vx), l); }
                let lst = col_h.get(&kb(vx)).unwrap();
                let (mut lo, mut hi) = (0usize, lst.len());         // erster mit y1 > v.y2+.25
                while lo < hi { let mid = (lo + hi) >> 1; if ctx.segs[lst[mid]].y1 <= vg.y2 + 0.25 { lo = mid + 1; } else { hi = mid; } }
                while lo < lst.len() { let q = lst[lo]; let qg = &ctx.segs[q];
                    if qg.dead == Some(true) { lo += 1; continue; }
                    if vg.x1 <= qg.x1 - 0.25 || vg.x1 >= qg.x2 + 0.25 { lo += 1; continue; } // breite Bande: End-Berührung zählt mit
                    near = Some(q); break; }
                let nr = match near { Some(n) => n, None => continue };
                let ng = &ctx.segs[nr];
                if !(vg.x1 > ng.x1 + 0.25 && vg.x1 < ng.x2 - 0.25) { continue; }
                /* auch die EIGENE Kante darf einmünden (Einzelsprung: Stub fällt gerade hinunter) */
                if !ctx.all_same_tgt(v, nr) || !ctx.same_nb(v, nr) { continue; }
                if vg.stem == Some(true) || ng.stemJog == Some(true) { continue; }   // Quell-Stamm: keine fremden Anschlüsse
                if passes(ctx, &col_v, vg.x1, ng.y1, &vg.own) { continue; }
                let mut ok = false;                                   // gleicher Kanal?
                let mut g = 0; while g + 1 < L && !ok { if vg.y2 >= top(g) - 0.01 && ng.y1 <= bot(g + 1) + 0.01 { ok = true; } g += 1; }
                if !ok { continue; }
                let blocked = some_col_v(ctx, &col_v, vg.x1, |q| q != v && { let qg = &ctx.segs[q]; qg.y1 < ng.y1 - 0.25 && qg.y2 > vg.y2 + 0.25 } && !ctx.all_same_tgt(v, q));
                if blocked { continue; }
                /* Knick, nicht T-Stück (seit 3.15.0): endet die Senkrechte bereits als Einmündung AUF einem
                   Quer-Lauf (Säule strikt im Inneren), der nach dem Eigentums-Verlust stehen bliebe (fremder
                   Eigentümer), würde die Verlängerung ihn durchstoßen — Kreuzung mit Bögchen zwischen Kanten
                   desselben Ziels (Testfall: 10→7 war nach Schritt 1 in 6→7 eingemündet,
                   Schritt 2 streckte sie bis zum Sammel-Trunk). Kandidaten aus derselben Säulen-Liste, nur die
                   Läufe auf Höhe des Endes (Liste nach y1 sortiert, rückwärts ab `lo`). */
                let pierced = { let mut i = lo; let mut hit = false;
                    while i > 0 { i -= 1; let q = lst[i]; let qg = &ctx.segs[q];
                        if qg.y1 < vg.y2 - 0.25 { break; }
                        if qg.dead == Some(true) || q == nr { continue; }
                        if vg.x1 > qg.x1 + 0.25 && vg.x1 < qg.x2 - 0.25 && qg.own.iter().any(|id| !vg.own.has(id)) { hit = true; break; } }
                    hit };
                if pierced { continue; }
                let d = ng.y1 - vg.y2;
                if best.map_or(true, |b| d < b.2) { best = Some((v, nr, d)); }
            }
            let (v, s, _) = match best { Some(b) => b, None => break };
            let y_old = ctx.segs[v].y2; let ov: Vec<usize> = ctx.segs[v].own.iter().copied().collect(); let os: JsSet<usize> = ctx.segs[s].own.clone();
            let sy = ctx.segs[s].y1; let vx = ctx.segs[v].x1;
            if let Some(t) = tr.as_mut() { t.push(json!({"t":"fluss","ids":ov,"host":os.iter().collect::<Vec<_>>(),"x":vx,"y":sy,"yOld":y_old})); }
            ctx.segs[v].y2 = sy;                                     // bis zum Treffpunkt strecken
            let mut changed: HashSet<usize> = HashSet::new();
            drop_owners(ctx, nets, v, &ov, y_old, true, &mut changed);  // eigener Weg ab der alten Ecke entfällt
            let list = std::mem::take(&mut ctx.S); ctx.S = respan_all(ctx, list, &changed);
            ride_host(ctx, nets, s, &ov, &os, vx, sy, true);
            n_fl += 1;
        }
    }

    /* Früh-Abbiegen (Option earlyTurn, Default aus): kreuzt der speisende
       Quer-Lauf H1 auf dem Weg zu seiner End-Abstiegs-Senkrechten v eine
       fremde Säule mit demselben Sichtziel, deren Fuß auf dem Ziel-Lauf H2
       liegt, biegt v VOR dieser Säule ab (Markerabstand RT_TS) und mündet
       über ein kurzes Querstück auf H2-Höhe am Säulenfuß ein. */
    let mut n_et = 0usize;
    if o.earlyTurn {
        let mut h_by_y: HashMap<i64, Vec<usize>> = HashMap::new();
        for &h in &ctx.S { if ctx.segs[h].h { h_by_y.entry(js_round(ctx.segs[h].y1) as i64).or_default().push(h); } }
        let in_chan = |ya: f64, yb: f64| { for g in 0..L.saturating_sub(1) { if ya >= top(g) - 0.01 && yb <= bot(g + 1) + 0.01 { return true; } } false };
        while n_et < 200 {
            let mut hit: Option<(usize, usize, usize, usize, f64)> = None;   // (v, H1, H2, Vf, xn)
            let h_at_y = |ctx: &RouteCtx, x: f64, y: f64| -> Vec<usize> { let k = js_round(y) as i64; let mut out = Vec::new();
                for d in -1..=1 { if let Some(lst) = h_by_y.get(&(k + d)) { for &h in lst { let hg = &ctx.segs[h];
                    if hg.dead != Some(true) && (hg.y1 - y).abs() < 0.25 && x > hg.x1 - 0.25 && x < hg.x2 + 0.25 { out.push(h); } } } }
                out };
            for &v in &ctx.S {
                let vg = &ctx.segs[v];
                if vg.h || vg.dead == Some(true) || vg.stem == Some(true) { continue; }
                let T = ctx.tc_of(v); if T == CACHE_MIX || ctx.nb_of(v) == CACHE_MIX { continue; }
                if !in_chan(vg.y1, vg.y2) { continue; }
                let mut H1: Option<usize> = None; let mut H2: Option<usize> = None;
                for h in h_at_y(ctx, vg.x1, vg.y1) { if ctx.share_owner(v, h) { H1 = Some(h); break; } }
                for h in h_at_y(ctx, vg.x1, vg.y2) { if ctx.share_owner(v, h) { H2 = Some(h); break; } }
                let (H1, H2) = match (H1, H2) { (Some(a), Some(b)) if a != b => (a, b), _ => continue };
                if ctx.tc_of(H2) != T { continue; }                          // Dock-Lauf muss zielrein sein
                let h1 = &ctx.segs[H1]; let h2 = &ctx.segs[H2];
                /* v muss das Ende von H1 sein — Richtung = Seite, aus der H1 kommt */
                let from_left = (vg.x1 - h1.x2).abs() < 0.25 && h1.x1 < vg.x1 - 0.5;
                let from_right = (vg.x1 - h1.x1).abs() < 0.25 && h1.x2 > vg.x1 + 0.5;
                if from_left == from_right { continue; }
                let dir: f64 = if from_left { -1.0 } else { 1.0 };
                /* nächste von H1 gekreuzte fremde Säule vor v (nur sie zählt) */
                let mut Vf: Option<usize> = None;
                for k in (h1.x1.floor() as i64)..=(h1.x2.ceil() as i64) { if let Some(lst) = col_v.get(&k) {
                    for &q in lst { let qg = &ctx.segs[q];
                        if qg.dead == Some(true) || q == v { continue; }
                        if qg.x1 <= h1.x1 + 0.25 || qg.x1 >= h1.x2 - 0.25 { continue; }
                        if !(qg.y1 < h1.y1 - 0.25 && qg.y2 > h1.y1 + 0.25) { continue; }
                        if !RouteCtx::disjoint(&qg.own, &h1.own) { continue; }
                        if dir < 0.0 { if qg.x1 < vg.x1 - 0.25 && Vf.map_or(true, |f| qg.x1 > ctx.segs[f].x1) { Vf = Some(q); } }
                        else if qg.x1 > vg.x1 + 0.25 && Vf.map_or(true, |f| qg.x1 < ctx.segs[f].x1) { Vf = Some(q); }
                    } } }
                let Vf = match Vf { Some(f) => f, None => continue };
                if ctx.tc_of(Vf) != T || ctx.nb_of(Vf) != ctx.nb_of(v) { continue; }
                let vf = &ctx.segs[Vf];
                if (vf.y2 - h2.y1).abs() >= 0.25 { continue; }               // Fuß auf H2-Höhe …
                if vf.x1 < h2.x1 - 0.25 || vf.x1 > h2.x2 + 0.25 { continue; } // … und auf H2
                let xn = vf.x1 + dir * RT_TS;
                if if dir < 0.0 { xn <= h1.x1 + 0.25 } else { xn >= h1.x2 - 0.25 } { continue; }
                /* jenseits von x_neu kein weiterer Anschluss von H1 */
                let mut blocked = false;
                let mut k = (js_min(xn, vg.x1).floor() as i64) - 1;
                while k <= (js_max(xn, vg.x1).ceil() as i64) + 1 && !blocked {
                    if let Some(lst) = col_v.get(&k) { for &q in lst { let qg = &ctx.segs[q];
                        if qg.dead == Some(true) || q == v || (qg.x1 - xn).abs() < 0.25 { continue; }
                        if if dir < 0.0 { qg.x1 <= xn + 0.25 || qg.x1 > vg.x1 + 0.25 } else { qg.x1 >= xn - 0.25 || qg.x1 < vg.x1 - 0.25 } { continue; }
                        if (qg.y1 - h1.y1).abs() >= 0.25 && (qg.y2 - h1.y1).abs() >= 0.25 { continue; }
                        if qg.own.iter().any(|id| h1.own.has(id)) { blocked = true; break; }
                    } }
                    k += 1;
                }
                if blocked { continue; }
                /* Markerabstand am neuen x zu allen fremden Säulen */
                let mut k = (js_round(xn - RT_TS) as i64) - 1;
                while k <= (js_round(xn + RT_TS) as i64) + 1 && !blocked {
                    if let Some(lst) = col_v.get(&k) { for &q in lst { let qg = &ctx.segs[q];
                        if qg.dead == Some(true) || q == v || (qg.x1 - xn).abs() >= RT_TS { continue; }
                        if qg.y1 < vg.y2 - 0.25 && qg.y2 > vg.y1 + 0.25 && RouteCtx::disjoint(&qg.own, &vg.own) { blocked = true; break; }
                    } }
                    k += 1;
                }
                if blocked { continue; }
                /* neuer Abstieg und Querstück müssen frei sein */
                let ex_l = js_min(xn, vf.x1); let ex_r = js_max(xn, vf.x1);
                for &s2 in &ctx.S {
                    let sg = &ctx.segs[s2];
                    if sg.dead == Some(true) || s2 == H1 || s2 == H2 || s2 == v || s2 == Vf { continue; }
                    if sg.h {
                        if sg.x1 < xn + 0.25 && sg.x2 > xn - 0.25 && sg.y1 > vg.y1 - 0.25 && sg.y1 < vg.y2 + 0.25 { blocked = true; break; }
                        if (sg.y1 - h2.y1).abs() < 0.25 && sg.x1 < ex_r - 0.25 && sg.x2 > ex_l + 0.25 { blocked = true; break; }
                    } else {
                        if (sg.x1 - xn).abs() < 0.5 && sg.y1 < vg.y2 + 0.25 && sg.y2 > vg.y1 - 0.25 { blocked = true; break; }
                        if sg.x1 > ex_l + 0.25 && sg.x1 < ex_r - 0.25 && sg.y1 < h2.y1 - 0.25 && sg.y2 > h2.y1 + 0.25 { blocked = true; break; }
                    }
                }
                if blocked { continue; }
                hit = Some((v, H1, H2, Vf, xn));
                break;
            }
            let (v, H1, H2, Vf, xn) = match hit { Some(h) => h, None => break };
            let (vy1, vy2, vx1, own) = { let vg = &ctx.segs[v]; (vg.y1, vg.y2, vg.x1, vg.own.clone()) };
            if let Some(t) = tr.as_mut() { t.push(json!({"t":"earlyTurn","ids":own.iter().collect::<Vec<_>>(),"x0":vx1,"x":xn,"y1":vy1,"y2":vy2,"vf":ctx.segs[Vf].x1})); }
            ctx.segs[v].dead = Some(true);
            ctx.S.retain(|&s| s != v);
            let mk = |x1: f64, y1: f64, x2: f64, y2: f64, si: usize, own: JsSet<usize>| Seg { x1, y1, x2, y2, h: (y1 - y2).abs() < 0.01,
                own, dead: Some(false), si: Some(si), _tc: None, _nb: None, _sc: None, stem: Some(false), stemJog: Some(false), net: None,
                v: None, kind: None, ce: None, dup: None, k: None, xa: None, xb: None };
            let s_len = ctx.S.len();
            let v2 = ctx.segs.push(mk(xn, vy1, xn, vy2, s_len, own.clone()));
            ctx.S.push(v2);
            col_v.entry(js_round(xn) as i64).or_default().push(v2);
            let (h2x1, h2x2, h2y1, vfx) = { let h2 = &ctx.segs[H2]; (h2.x1, h2.x2, h2.y1, ctx.segs[Vf].x1) };
            if xn < h2x1 - 0.25 || xn > h2x2 + 0.25 {                       // Querstück bis zum Säulenfuß
                let s_len = ctx.S.len();
                let ext = ctx.segs.push(mk(js_min(xn, vfx), h2y1, js_max(xn, vfx), h2y1, s_len, own.clone()));
                ctx.S.push(ext);
                h_by_y.entry(js_round(h2y1) as i64).or_default().push(ext);
            }
            let list = ctx.S.clone(); respan(ctx, H1, &list);               // H1 endet am neuen Abstieg
            n_et += 1;
        }
        log(lg, format!("  Früh-Abbiegen: {}", n_et));
    }

    /* Stutz-Pass: Quer-Läufe enden am äußersten Anschluss. Nach Merges und
       Einmündungen können Lauf-Enden übrig bleiben, deren Beinchen anderswo
       eingemündet sind — sie ragen ins Leere (R9-Fragment). Ein Lauf mit
       weniger als zwei Anschlüssen entfällt ganz. */
    {
        let list = std::mem::take(&mut ctx.S);
        let mut out: Vec<usize> = Vec::with_capacity(list.len());
        /* Kandidaten über Indizes statt Läufe über die ganze Liste (seit v3.5.1, Ergebnis unverändert):
           Senkrechte bleiben im Pass fest; Waagerechte werden nur gekürzt, ihre Ausgangs-Intervalle sind
           also Obermengen. Geprüft wird wie zuvor mit den aktuellen Koordinaten, in Listen-Reihenfolge. */
        let vcell = CellIndex::new(32.0, 0.5, list.iter().enumerate().filter(|(_, &v)| !ctx.segs[v].h)
            .map(|(i, &v)| { let g = &ctx.segs[v]; (g.x1, g.y1, g.y2, i) }));
        let hix = IvIndex::new(list.iter().enumerate().filter(|(_, &h)| ctx.segs[h].h)
            .map(|(i, &h)| { let g = &ctx.segs[h]; (g.y1, g.x1, g.x2, i) }));
        let (mut bv, mut bh): (Vec<usize>, Vec<usize>) = (Vec::new(), Vec::new());
        for &h in &list {
            if !ctx.segs[h].h { out.push(h); continue; }
            let mut conns: Vec<f64> = Vec::new();
            { let hg = &ctx.segs[h];
              bv.clear(); vcell.query(hg.y1, hg.x1 - 0.5, hg.x2 + 0.5, &mut bv); bv.sort_unstable();
              bh.clear(); hix.query(hg.y1, 0.5, hg.x1, hg.x2, 0.5, &mut bh); bh.sort_unstable(); bh.dedup();
              for &v in bv.iter().map(|&i| &list[i]) { let vg = &ctx.segs[v]; if vg.h { continue; }
                if vg.x1 < hg.x1 - 0.25 || vg.x1 > hg.x2 + 0.25 { continue; }
                let end_on = (vg.y1 - hg.y1).abs() < 0.25 || (vg.y2 - hg.y1).abs() < 0.25;
                let thru = vg.y1 < hg.y1 - 0.25 && vg.y2 > hg.y1 + 0.25;
                let h_end = (vg.x1 - hg.x1).abs() < 0.25 || (vg.x1 - hg.x2).abs() < 0.25;
                if end_on || (thru && h_end) { conns.push(vg.x1); }
              }
              for &h2 in bh.iter().map(|&i| &list[i]) { let g2 = &ctx.segs[h2]; if !g2.h || h2 == h { continue; }   // kollineare Fortsetzung
                if (g2.y1 - hg.y1).abs() >= 0.25 { continue; }
                if g2.x1 > hg.x2 + 0.25 || g2.x2 < hg.x1 - 0.25 { continue; }
                conns.push(js_max(hg.x1, g2.x1)); conns.push(js_min(hg.x2, g2.x2));
              } }
            if conns.len() < 2 { continue; }                                 // hängender Stumpf
            let lo = js_min_arr(&conns); let hi = js_max_arr(&conns);
            let hg = &mut ctx.segs[h];
            if lo > hg.x1 + 0.25 { hg.x1 = lo; }
            if hi < hg.x2 - 0.25 { hg.x2 = hi; }
            if hg.x2 - hg.x1 > 0.05 { out.push(h); }
        }
        ctx.S = out;
    }

    /* Gegenüber-Angleich (Option joinAlign, seit v4.4.0): zwei Quer-Läufe, die von links und von
       rechts an derselben Säule einmünden (oder aus ihr abzweigen), liegen nach der Spurvergabe auf
       verschiedenen Spuren — dort überlappten sie sich noch bis zur Zielspalte; erst M1/Fluss kürzten
       sie an der gemeinsamen Säule. Hier wird einer der beiden auf die Höhe des anderen gelegt
       (T-Stück + T-Stück → Kreuz), wenn das die Marken nicht ändert: erst der untere nach oben, sonst
       der obere nach unten. Nur verwandte Läufe (ctx.related), nur im selben Kanal, nur Läufe, deren
       fernes Ende ein einzelnes Beinchen ist (Fall A). Bedingungen je Zug: auf der neuen Höhe kein
       fremder Quer-Lauf in der Spanne (± RT_GAPX), die Menge der gekreuzten Senkrechten bleibt gleich,
       kein Senkrechten-Ende bis R15_TOL an der neuen Höhe, kein Lauf-Ende bis Markerabstand in der
       Spanne, das Beinchen trifft beim Strecken/Kürzen weder Quer-Lauf noch Säule, keine dritte
       Einmündung an der Säule zwischen beiden Höhen. Säulenstücke zwischen alter und neuer Höhe
       bekommen die Eigentümer des Laufs (Weg führt jetzt hindurch) bzw. verlieren sie; endet die
       Säule an der alten Höhe, werden sie gestutzt bzw. entfallen. */
    let mut n_ja = 0usize;
    if o.joinAlign && L >= 2 {
        const TC: f64 = crate::rules::R15_TOL; let MINGAP: f64 = 2.0 * MR + 1.0;
        let nch = L - 1;
        let ch_of = |y: f64| -> usize { let g = layer_y.partition_point(|&ly| ly + NH / 2.0 <= y); g.saturating_sub(1).min(nch - 1) };
        let pad = MINGAP + TC;
        let mut hs_ch: Vec<Vec<usize>> = vec![Vec::new(); nch];
        let mut vs_ch: Vec<Vec<usize>> = vec![Vec::new(); nch];
        for &s in &ctx.S { let g = &ctx.segs[s]; if g.dead == Some(true) { continue; }
            if g.h { hs_ch[ch_of(g.y1)].push(s); }
            else { for c in ch_of(g.y1 - pad)..=ch_of(g.y2 + pad) { vs_ch[c].push(s); } } }
        let near = |a: f64, b: f64| (a - b).abs() < 0.25;
        let mut moved: HashSet<usize> = HashSet::new();
        for g in 0..nch {
            if hs_ch[g].len() < 2 { continue; }
            /* Paare: a endet rechts an x, b beginnt links an x (Säule x deckt beide Höhen lückenlos) */
            let mut by_x1: HashMap<i64, Vec<usize>> = HashMap::new();
            for &b in &hs_ch[g] { by_x1.entry(js_round(ctx.segs[b].x1) as i64).or_default().push(b); }
            let mut pairs: Vec<(usize, usize)> = Vec::new();
            for &a in &hs_ch[g] { let ax = ctx.segs[a].x2; let k = js_round(ax) as i64;
                for d in -1..=1 { if let Some(l) = by_x1.get(&(k + d)) { for &b in l {
                    if b == a || !near(ctx.segs[b].x1, ax) { continue; }
                    if near(ctx.segs[a].y1, ctx.segs[b].y1) { continue; }
                    if !ctx.related(a, b) { continue; }
                    /* stemEnd (seit v4.12.0): ein geteilter Stamm-Lauf wird nie auf die Höhe eines fremden Sammel-Trunks
                       gelegt (gleiches Ziel, andere Quelle) — der Trunk läse sich in den Lauf und den Stamm hinein (R15) */
                    if o.stemEnd && (ctx.segs[a].stemJog == Some(true) || ctx.segs[b].stemJog == Some(true)) && !ctx.all_same_src(a, b) { continue; }
                    pairs.push((a, b)); } } } }
            pairs.sort_by(|p, q| fcmp(ctx.segs[p.0].x2, ctx.segs[q.0].x2)
                .then(fcmp(js_min(ctx.segs[p.0].y1, ctx.segs[p.1].y1), js_min(ctx.segs[q.0].y1, ctx.segs[q.1].y1)))
                .then(fcmp(js_max(ctx.segs[p.0].y1, ctx.segs[p.1].y1), js_max(ctx.segs[q.0].y1, ctx.segs[q.1].y1))));
            for (a, b) in pairs {
                if moved.contains(&a) || moved.contains(&b) { continue; }
                if ctx.segs[a].dead == Some(true) || ctx.segs[b].dead == Some(true) { continue; }
                if near(ctx.segs[a].y1, ctx.segs[b].y1) { continue; }
                let xj = ctx.segs[a].x2;
                let (ya, yb) = (ctx.segs[a].y1, ctx.segs[b].y1);
                let (lo_y, hi_y) = (js_min(ya, yb), js_max(ya, yb));
                /* Säule x lückenlos von lo_y bis hi_y */
                { let mut iv: Vec<(f64, f64)> = vs_ch[g].iter().filter(|&&v| ctx.segs[v].dead != Some(true) && near(ctx.segs[v].x1, xj))
                      .map(|&v| (ctx.segs[v].y1, ctx.segs[v].y2)).collect();
                  iv.sort_by(|p, q| fcmp(p.0, q.0));
                  let mut cov = lo_y; let mut ok = false;
                  for (y1, y2) in iv { if y1 > cov + 0.25 { break; } if y2 > cov { cov = y2; } if cov >= hi_y - 0.25 { ok = true; break; } }
                  if !ok { continue; } }
                /* Zug: r auf die Höhe von p — erst der untere (größeres y) nach oben */
                let order = if ya > yb { [(a, b), (b, a)] } else { [(b, a), (a, b)] };
                for (r, p) in order {
                    let y_old = ctx.segs[r].y1; let y_new = ctx.segs[p].y1;
                    let (rx1, rx2) = (ctx.segs[r].x1, ctx.segs[r].x2);
                    let xf = if near(rx2, xj) { rx1 } else { rx2 };
                    let (lo, hi) = (js_min(y_old, y_new), js_max(y_old, y_new));
                    let mut ok = true;
                    /* Beinchen am fernen Ende: genau eine Senkrechte endet dort an y_old, keine läuft durch */
                    let mut leg: Option<usize> = None; let mut n_leg = 0usize;
                    for &v in &vs_ch[g] { let vg = &ctx.segs[v]; if vg.dead == Some(true) || !near(vg.x1, xf) { continue; }
                        if near(vg.y1, y_old) || near(vg.y2, y_old) { n_leg += 1; leg = Some(v); }
                        else if vg.y1 < y_old - 0.25 && vg.y2 > y_old + 0.25 { ok = false; } }
                    let leg = match leg { Some(l) if n_leg == 1 && ok && ctx.share_owner(l, r) => l, _ => continue };
                    let leg_up = near(ctx.segs[leg].y2, y_old);                 // Beinchen kommt von oben (Quelle) → Zufluss
                    let y_far = if leg_up { ctx.segs[leg].y1 } else { ctx.segs[leg].y2 };
                    if leg_up { if y_far >= y_new - TC { continue; } } else if y_far <= y_new + TC { continue; }
                    /* Spur-Sperrzonen (frameClear): der Lauf darf auf der neuen Höhe in keiner Zone liegen, die er in x trifft */
                    if zone_ch[g].iter().any(|&zi| { let z = &zones[zi];
                        z.x1 - o.frameClear < rx2 && z.x2 + o.frameClear > rx1
                            && if z.upper { y_new < top(g) + z.h - 0.01 } else { y_new > bot(g + 1) - z.h + 0.01 } }) { continue; }
                    let extend = if leg_up { y_new > y_old } else { y_new < y_old };
                    let traversed = if leg_up { y_new < y_old } else { y_new > y_old };   // Weg des Laufs führt nach dem Zug durch die Säulenstücke zwischen alter und neuer Höhe
                    /* Quer-Läufe */
                    for &h in &hs_ch[g] { if h == r || h == p { continue; } let hg = &ctx.segs[h]; if hg.dead == Some(true) { continue; }
                        if (hg.y1 - y_new).abs() < TC && hg.x2 > rx1 - RT_GAPX && hg.x1 < rx2 + RT_GAPX { ok = false; break; }
                        if near(hg.y1, y_old) && hg.x2 > rx1 - 0.25 && hg.x1 < rx2 + 0.25 { ok = false; break; }   // kollinearer Kontakt an der alten Höhe
                        for ex in [hg.x1, hg.x2] {
                            if near(ex, xj) { if hg.y1 > lo + 0.25 && hg.y1 < hi - 0.25 { ok = false; } continue; }   // dritte Einmündung dazwischen
                            if ex >= rx1 - MR && ex <= rx2 + MR && (hg.y1 - y_new).abs() < MINGAP { ok = false; }
                            if extend && (ex - xf).abs() < MINGAP && hg.y1 > lo - MINGAP && hg.y1 < hi + MINGAP { ok = false; }
                            if !extend && near(ex, xf) && hg.y1 > lo - 0.25 && hg.y1 < hi + 0.25 { ok = false; } }
                        if extend && hg.x1 < xf + TC && hg.x2 > xf - TC && hg.y1 > lo - TC && hg.y1 < hi + TC { ok = false; }
                        if !ok { break; } }
                    if !ok { continue; }
                    /* Senkrechte */
                    let own_r_set: HashSet<usize> = ctx.segs[r].own.iter().copied().collect();
                    let mut between: Vec<usize> = Vec::new(); let mut beyond = false;
                    for &v in &vs_ch[g] { if v == leg { continue; } let vg = &ctx.segs[v]; if vg.dead == Some(true) { continue; }
                        if near(vg.x1, xj) {
                            if vg.y1 < hi - 0.25 && vg.y2 > lo + 0.25 { between.push(v); }
                            /* Anschluss an der alten Höhe jenseits der Säulenrichtung (z. B. Quell-Stub eines Lauf-Eigentümers,
                               der an der Säulenspalte von oben in den Lauf mündet): ohne Zug durch die Zwischenstücke würde er verwaisen */
                            else if !traversed && (near(vg.y1, y_old) || near(vg.y2, y_old)) && ctx.share_owner(v, r) { ok = false; break; }
                            if y_new < y_old { if vg.y2 > y_old + 0.25 { beyond = true; } } else if vg.y1 < y_old - 0.25 { beyond = true; }
                            continue; }
                        if near(vg.x1, xf) { if vg.y1 < hi + TC && vg.y2 > lo - TC { ok = false; break; } continue; }
                        /* Anschluss an der alten Höhe (T-Stück in den Lauf, z. B. Stub in einen geteilten Lauf) würde verwaisen */
                        if vg.x1 >= rx1 - 0.25 && vg.x1 <= rx2 + 0.25 && (near(vg.y1, y_old) || near(vg.y2, y_old)) { ok = false; break; }
                        if vg.x1 >= rx1 - TC && vg.x1 <= rx2 + TC && vg.y1 < y_new + TC && vg.y2 > y_new - TC {
                            let unchanged = vg.x1 > rx1 + TC && vg.x1 < rx2 - TC && vg.y1 < lo - 0.25 && vg.y2 > hi + 0.25;
                            if !unchanged { ok = false; break; } }
                        if extend && (vg.x1 - xf).abs() < MINGAP && vg.y1 < hi + MINGAP && vg.y2 > lo - MINGAP
                           && RouteCtx::disjoint(&vg.own, &ctx.segs[leg].own) && !ctx.related(v, leg) { ok = false; break; } }
                    if !ok { continue; }
                    /* Nach dem Zug muss an der Säulenspalte eine Senkrechte die neue Höhe berühren — sonst stoßen r und p nur
                       noch Ende an Ende aneinander (Versatz derselben Kante war die ganze „Säule"); die Kompaktierung hält
                       Lauf-Enden nur an Säulen fest, das Ende würde frei (R9, Befund Reissbrett250zg AUTO) */
                    { let mut anchored = false;
                      for &v in &vs_ch[g] { if v == leg { continue; } let vg = &ctx.segs[v]; if vg.dead == Some(true) || !near(vg.x1, xj) { continue; }
                          if between.contains(&v) {
                              let inside = vg.y1 >= lo - 0.25 && vg.y2 <= hi + 0.25;
                              let survives = if traversed { true } else if beyond { vg.own.iter().any(|id| !own_r_set.contains(id)) } else { !inside };
                              if survives { anchored = true; break; }
                          } else if vg.y1 <= y_new + 0.25 && vg.y2 >= y_new - 0.25 { anchored = true; break; } }
                      if !anchored { continue; } }
                    /* anwenden */
                    let own_r: Vec<usize> = ctx.segs[r].own.iter().copied().collect();
                    if let Some(t) = tr.as_mut() { t.push(json!({"t":"joinAlign","ids":own_r,"partner":ctx.segs[p].own.iter().collect::<Vec<_>>(),"x":xj,"xf":xf,"y":y_new,"yOld":y_old})); }
                    { let rg = &mut ctx.segs[r]; rg.y1 = y_new; rg.y2 = y_new; }
                    if leg_up { ctx.segs[leg].y2 = y_new; } else { ctx.segs[leg].y1 = y_new; }
                    /* Zwischenstücke, die über [lo, hi] hinausragen, am Rand teilen (seit v4.5.0): der Besitz des Laufs
                       ändert sich nur innerhalb, das Außenstück behält seine Eigentümer. Vorher verlor die Kante im Zweig
                       „beyond" auch den Besitz am Außenstück (Stamm-Säule oberhalb der neuen Höhe): Tinte durchgehend,
                       Besitz zerfallen — Befund App 12.11.2026 (GenT1_1000 4.4.0 SA 7 Kanten), seitdem R9 c). */
                    if traversed || beyond {
                        for &v in &between {
                            let (vy1, vy2) = (ctx.segs[v].y1, ctx.segs[v].y2);
                            for (oy1, oy2) in [(vy1, lo), (hi, vy2)] {
                                if oy2 - oy1 <= 0.25 { continue; }
                                let mut s = ctx.segs[v].clone(); s.y1 = oy1; s.y2 = oy2; s.si = Some(ctx.S.len());
                                s._tc = None; s._nb = None; s._sc = None;
                                let ni = ctx.segs.push(s); ctx.S.push(ni);
                                for c in 0..nch { if vs_ch[c].contains(&v) { vs_ch[c].push(ni); } }
                            }
                            let vg = &mut ctx.segs[v]; vg.y1 = js_max(vy1, lo); vg.y2 = js_min(vy2, hi); ctx.un_cache(v);
                        }
                    }
                    if traversed {
                        for &v in &between { for &id in &own_r { ctx.segs[v].own.add(id); } ctx.un_cache(v); }
                    } else if beyond {
                        for &v in &between { for id in &own_r { ctx.segs[v].own.delete(id); } ctx.un_cache(v);
                            if ctx.segs[v].own.len() == 0 { ctx.segs[v].dead = Some(true); } }
                    } else {
                        for &v in &between { let vg = &mut ctx.segs[v];
                            if vg.y1 >= lo - 0.25 && vg.y2 <= hi + 0.25 { vg.dead = Some(true); continue; }
                            if y_new < y_old { vg.y2 = y_new; } else { vg.y1 = y_new; }
                            if vg.y2 - vg.y1 < 0.05 { vg.dead = Some(true); } }
                        /* gestutztes Stück deckungsgleich mit einem anderen an der Säule: Eigentümer vereinigen, eins entfällt */
                        for &v in &between { if ctx.segs[v].dead == Some(true) { continue; }
                            let (y1, y2) = (ctx.segs[v].y1, ctx.segs[v].y2);
                            let dup = vs_ch[g].iter().copied().find(|&w| w != v && ctx.segs[w].dead != Some(true) && near(ctx.segs[w].x1, xj) && near(ctx.segs[w].y1, y1) && near(ctx.segs[w].y2, y2));
                            if let Some(w) = dup { let ids: Vec<usize> = ctx.segs[v].own.iter().copied().collect();
                                for id in ids { ctx.segs[w].own.add(id); } ctx.un_cache(w); ctx.segs[v].dead = Some(true); } }
                    }
                    moved.insert(r); n_ja += 1;
                    break;
                }
            }
        }
        if n_ja > 0 { let list = std::mem::take(&mut ctx.S); ctx.S = list.into_iter().filter(|&s| ctx.segs[s].dead != Some(true)).collect(); }
        log(lg, format!("  Gegenüber-Angleich: {}", n_ja));
    }

    let marks = ctx.marks_now();
    log(lg, format!("  Fluss-Bildung: {} · Kreuzungen/Bögchen …", n_fl));

    /* ── Horizontales Platzdefizit (R5) ──
       Senkrechte fremder Kanten unter Markerabstand: die Engstellen werden
       gemeldet; die Pipeline zieht die Spalten dort auseinander und routet
       einmal neu — das Breiten-Gegenstück zur chExtra-Rückkopplung. */
    let mut x_def: Vec<XDef> = Vec::new();
    {
        /* Meldeschwelle: NW/4 (11 px bei NW 44) statt RT_TS (17,5) */
        let XDEF_TOL = NW / 4.0;
        /* je Spalten-PAAR eine Meldung; gemeldet wird am STUFE-8-Anker der Säule */
        let edges = &ctx.edges;
        let anchor = |s: &Seg| -> f64 {
            let mut xs: Vec<f64> = Vec::new();
            for &id in s.own.iter() { let e = match edges.get(id) { Some(e) => e, None => continue };
                for &d in Ent.chains.get(e.eCls).map(|c| c.as_slice()).unwrap_or(&[]) { if (XA[d] - s.x1).abs() < 0.25 { xs.push(Xc.X[d]); } } }
            if xs.is_empty() { for &id in s.own.iter() { let e = match edges.get(id) { Some(e) => e, None => continue };
                if (bx(G, e.na).x - s.x1).abs() < 24.0 { xs.push(Xc.X[Ent.entOfV[C.graph.vOf[e.na]]]); }
                else if (bx(G, e.nb).x - s.x1).abs() < 24.0 { xs.push(Xc.X[Ent.entOfV[C.graph.vOf[e.nb]]]); } } }
            if xs.is_empty() { return s.x1; }
            xs.sort_by(|p, q| fcmp(*p, *q)); xs[xs.len() / 2]
        };
        let mut seen: JsMap<(i64, i64), XDef> = JsMap::new();
        /* Verortung (reine Anzeige): je eine Kante der Säule als Label */
        let lbl_of = |s: &Seg| -> String { for &id in s.own.iter() { if let Some(e) = edges.get(id) { return format!("{}→{}", m.nodes[e.na].name, m.nodes[e.nb].name); } } "?".to_string() };
        /* gleich-zielige Paare: Ausnahme nur bei Verschmelzbarkeit (convergeOK) */
        let cps_of = RouteCtx::cps_by_v(&marks.cross); let dots = &marks.dots; let ends = ctx.run_ends_index();
        let vs: Vec<usize> = ctx.S.iter().copied().filter(|&s| !ctx.segs[s].h).collect();
        /* Kandidaten: Paare mit |Δx| < XDEF_TOL (+1 px) über ein nach x sortiertes Fenster, dann in
           (i, j)-Folge wie die frühere Doppelschleife — seen sieht dieselbe Folge (seit v3.5.1) */
        let mut by_x: Vec<usize> = (0..vs.len()).collect();
        by_x.sort_by(|&p, &q| fcmp(ctx.segs[vs[p]].x1, ctx.segs[vs[q]].x1).then(p.cmp(&q)));
        let mut xpairs: Vec<(usize, usize)> = Vec::new();
        for a in 0..by_x.len() { let mut b = a + 1;
            while b < by_x.len() && ctx.segs[vs[by_x[b]]].x1 - ctx.segs[vs[by_x[a]]].x1 < XDEF_TOL + 1.0 {
                let (p, q) = (by_x[a], by_x[b]); xpairs.push(if p < q { (p, q) } else { (q, p) }); b += 1; } }
        xpairs.sort_unstable();
        for &(i, j) in &xpairs { {
            let (ai, bi) = (vs[i], vs[j]); let (a, b) = (&ctx.segs[ai], &ctx.segs[bi]);
            let dx = (a.x1 - b.x1).abs();
            if dx < 0.5 || dx >= XDEF_TOL { continue; }                     // Koinzidenz (M1/R13) bzw. genug Abstand
            if a.y1 > b.y2 + crate::rules::R15_TOL || b.y1 > a.y2 + crate::rules::R15_TOL { continue; }   // weder y-Überlapp noch Berührung bis Lesetoleranz (v3.10.1)
            if !RouteCtx::disjoint(&a.own, &b.own) { continue; }            // dieselbe Kante
            if ctx.all_same_tgt(ai, bi) && ctx.same_nb(ai, bi) && ctx.converge_ok(ai, bi, &cps_of, dots, &ends) { continue; }   // Konvergenz aufs selbe Ziel (ohne Verbindungsstelle im Überlapp)
            let need = XDEF_TOL - dx;
            if need < 0.5 { continue; }
            let oa = anchor(a); let ob = anchor(b);
            let key = (js_round(js_min(oa, ob) * 2.0) as i64, js_round(js_max(oa, ob) * 2.0) as i64);
            /* Beide Säulen auf dieselbe Entität verankert (Ankunfts-Slot neben dem eigenen Ziel-Trunk, seit v4.4.0):
               der Schub rückt nur Entitäten rechts von x — mit x = Anker bliebe der Knoten stehen und der Korridor
               links von ihm (der den Slot-Abstand bestimmt) so schmal wie zuvor; die Engstelle wäre unauflösbar.
               Darum die geometrische Mitte der beiden Säulen: liegt der Slot links, rückt der Knoten mit. */
            let xd = if (oa - ob).abs() < 0.25 { (a.x1 + b.x1) / 2.0 } else { (oa + ob) / 2.0 };
            if !seen.has(&key) || seen.get(&key).unwrap().need < need {
                seen.set(key, XDef { x: xd, need, xa: js_min(a.x1, b.x1), xb: js_max(a.x1, b.x1),
                    y1: js_max(a.y1, b.y1), y2: js_min(a.y2, b.y2), ea: lbl_of(a), eb: lbl_of(b) });
            }
        } }
        let mut vals: Vec<XDef> = seen.values().cloned().collect(); vals.sort_by(|p, q| fcmp(p.x, q.x));
        x_def.extend(vals);
    }

    log(lg, format!("  Routing-Lauf fertig: {} Segmente, {} Kreuzungen, {} Bögen, {} Engstellen", ctx.S.len(), marks.cross.len(), marks.arcs.len(), x_def.len()));
    let xadj: Vec<f64> = if !stem_x.is_empty() || !tgt_x.is_empty() {
        XA.iter().enumerate().map(|(d, &x)| stem_x.get(&d).copied().or_else(|| tgt_x.get(&d).copied()).unwrap_or(x)).collect() } else { XA.to_vec() };
    let rt = RT {
        segs: ctx.rt_segs(), dots: marks.dots.clone(), raw, crossPts: ctx.rt_cross(&marks), m2: ctx.rt_m2(&marks), arcs: ctx.rt_arcs(&marks),
        nEdges: ctx.edges.len(), edgeEnds: ctx.edges.iter().map(|e| [e.na, e.nb]).collect(),
        chExtra: ch_extra,                                   // Platzdefizit je Kanal (Höhe)
        chTracks: Some(ch_tracks),                           // Spurzahl je Kanal
        relaid: Some(relaid),                                // yCompact: {Xc, G} mit neuen Ebenen (sonst null)
        xDef: x_def,                                         // Engstellen Senkrechter (Breite)
        Xadj: xadj,                                          // begradigte Dummy-Positionen (Stämme)
        paths: None, poly: None, rep: None, comp: None, G: None, Xc: None,
    };
    ctx.rt = rt; ctx.marks = marks;
}

impl RouteCtx {
    /// Kontext aus einem JS-`ctx`-Dump rekonstruieren (compactRouting/repairRouting `.in.json`:
    /// `ctx = {S, G, RT, Xc, Ent, C, …}` ohne Funktionen). Kanten aus `RT.edgeEnds` (+ `C.vOf` für tCls),
    /// `related` über `src_stem` (= `p.srcStem` des Laufs), Marken = `marks_now()` (identisch mit RT.crossPts/m2/arcs/dots,
    /// da RT auf derselben Segmentmenge berechnet wurde).
    pub fn from_dump(S: Vec<Seg>, G: G, Xc: Xc, rt: RT, Ent: &Ent, C: &C, src_stem: bool) -> RouteCtx {
        let mut segs = SegArena::default();
        for s in S { segs.push(s); }
        let n = segs.len();
        let edges: Vec<Edge> = rt.edgeEnds.iter().enumerate().map(|(id, &[na, nb])| Edge { id, na, nb, tCls: C.graph.vOf[nb], eCls: 0, cols: vec![] }).collect();
        let mut ctx = RouteCtx { segs, S: (0..n).collect(), edges, src_stem, G, Xc,
            ent_d_lay: Ent.ents.iter().map(|e| if e.kind == "d" { Some(e.lay) } else { None }).collect(),
            ent_of_v: Ent.entOfV.clone(), verts: C.graph.verts.clone(),
            v_of: C.graph.vOf.clone(), real_v: rt.edgeEnds.iter().map(|&[a, b]| (C.graph.vOf[a], C.graph.vOf[b])).collect(),
            rt, marks: Marks::default(), n_stem_end: 0 };
        ctx.marks = ctx.marks_now();
        ctx
    }
}
