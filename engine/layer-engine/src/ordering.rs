//! Port von src/ordering.js — Stufe 5+6 (Etappe 4): Ordnung — Warmstart je Lane, dann globale
//! verschränkte Montage. Zustand sind Item-Listen je (Ebene, Container); nur die Reihenfolge
//! innerhalb einer Liste ändert sich, die Zugehörigkeit nie.
//!
//! Phase „lokal":  nur Container-Listen (Lanes, Gruppen, Untergruppen) werden sortiert; Schlüssel
//!                 sehen ausschließlich lane-interne Nachbarn — jede Lane für sich, blind für den
//!                 Rest (GenLayered-Idee). Dient als Warmstart und als Stufe-5-Ansicht; Verfahren
//!                 wählbar (o.method: none · bary · med · gs · gi · sa · ex · cons).
//! Phase „Montage" (Montage 2.0, Details am Block unten): globale Sweeps über ALLE Listen mit
//!                 globalen Nachbarn — Verfahren separat wählbar (o.methodG: matrix = exakte DP bis
//!                 16 Items je Liste, sonst Greedy Insertion · none · bary · med · gs · gi · sa · ex ·
//!                 cons; Default matrix, bei method none ebenfalls none) —, dann Familien-
//!                 Blockordnung (Or-Opt) + Präzedenz-Sweeps + blockkonformes Greedy Switching —
//!                 Blockreihenfolge in allen gemeinsamen Ebenen identisch (starre Rahmen).
//!                 sweeps/saSteps/saT0/post gelten für beide Phasen.
//!
//! Item-Identität (`list[i]!==sorted[x]`) wird über den Wert
//! (t, Index) abgebildet — innerhalb einer Liste ist jedes Item eindeutig. Listen (`lists[k]`) sind
//! je Ebene ein Vec in Map-Einfügefolge (Container → Items), Zugriff über `lidx[k][cont+1]`.
//! Segment-Identität (`s===a`) über den Segment-Index. Der Montage-Teil (ab `init_fam`) ist aus dem
//! bitidentisch geprüften Port rust/montage übernommen.

use crate::entities::lane_mla;
use crate::jscoll::JsMap;
use crate::jsmath::{exp, js_min_arr, js_number_to_string, parse_leading_digits, to_int32, to_uint32};
use crate::sortkeys::{bary_key, median_key};
use crate::types::*;

/// Item einer Liste: `{t:'g', gi}` (Block) oder `{t:'e', ei}` (Entity). `key` lebt nur während
/// einer Sortierung (JS schreibt `it.key` vor jedem `list.sort`) und wird hier separat geführt.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
struct Item { g: bool, b: bool, id: usize }   // b: Dummy-Bündel (Option ordBundle), id = Index in S.bundles
/// je Ebene: (Container, Items) in Map-Einfügefolge
type Lists = Vec<Vec<(i64, Vec<Item>)>>;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Phase { Loc, All }
impl Phase { fn name(self) -> &'static str { match self { Phase::Loc => "loc", Phase::All => "all" } } }

/// `exact` von runMatrix: false (gi) · true (ex) · 'auto' (matrix)
#[derive(Clone, Copy, PartialEq, Eq)]
enum Exact { No, Yes, Auto }

/* Dirty-Buchhaltung der Sweeps: eine Ebene wird in Richtung d nur neu
   gelöst, wenn sie oder eine Nachbarebene sich seit ihrer letzten
   Lösung in d geändert hat; ein Zyklus ohne Änderung ist der Fixpunkt. */
struct Dirty { last_change: Vec<f64>, last_solve: [Vec<f64>; 2], clock: f64 }
impl Dirty {
    fn new(l: usize) -> Dirty { Dirty { last_change: vec![1.0; l], last_solve: [vec![0.0; l], vec![0.0; l]], clock: 2.0 } }
    /// dir>0 → Index 0 (`lastSolve['1']`), dir<0 → Index 1 (`lastSolve['-1']`)
    fn needs(&self, k: usize, d: usize, l: usize) -> bool {
        let t = self.last_solve[d][k];
        self.last_change[k] >= t || (k > 0 && self.last_change[k - 1] >= t) || (k < l - 1 && self.last_change[k + 1] >= t)
    }
    fn solved(&mut self, k: usize, d: usize) { self.last_solve[d][k] = self.clock; self.clock += 1.0; }
    fn changed(&mut self, k: usize) { self.last_change[k] = self.clock; self.clock += 1.0; }
}

const DPMAX: usize = 16;
const EXCAP: usize = 16;
/* Border-Ketten der starren Rahmen als „Wände": kreuzt ein Kanten-Segment
   eine Wand, wechselt die Kante die Rahmenseite — im Bild ein Umweg über
   die volle Rahmenbreite. Wand-Kreuzungen zählen darum gewichtet im
   Optimierungsziel (W_WALL je Inversion); die berichtete Kreuzungszahl
   bleibt die reine Kanten-Zählung. W_WALL = 1: eine Wand zählt wie eine
   Kante — ein grundloser Doppel-Flip kostet 4 (bl+br, hin+zurück) und
   unterbleibt; nötige einmalige Seitenwechsel bleiben billig.
   (Sweep PeriodenTest300: Flips 33→1, Umweg −27 %, R5-Verstöße 4→0.) */
const W_WALL: f64 = 1.0;

struct S<'a, 'l> {
    // Eingaben
    c: &'a Ctr, ents: &'a [Entity], segs: &'a [EntSeg], ent: &'a Ent, rank: &'a [usize],
    // Parameter
    method: String, meth: String, sweeps: usize, sa_steps: usize, sa_t0: f64, chain_each: bool,
    log: Option<&'l mut (dyn FnMut(&str) + 'l)>,
    // abgeleitet
    l: usize, pk: i64, p_u: Vec<i64>, p_v: Vec<i64>, seg_e: Vec<i64>,
    top_of_ent: Vec<i64>,
    comp_cont: Vec<bool>,   // Container ist Komponenten-Container (zählt wie die Rinne: keine lokale Phase)
    pred_e: Vec<Vec<(usize, i64)>>, succ_e: Vec<Vec<(usize, i64)>>,
    edge_segs_by_gap: Vec<Vec<usize>>, wall_segs_by_gap: Vec<Vec<usize>>,
    sibeps: f64, sunum: Vec<f64>, zg_rows_multi: Vec<usize>, zg_cell: bool, zg_of: &'a [i64],
    contained_at: Vec<Vec<Vec<usize>>>, desc_g: Vec<Vec<usize>>, segs_of_ent: Vec<Vec<usize>>,
    lidx: Vec<Vec<i64>>,                       // [k][cont+1] → Index in lists[k], −1 = keine
    /* Rechen-Abkürzungen (seit v3.5.1, Ergebnis bitidentisch): wsegs_of_ent = Wand-Segmente je
       Entität; int_w = alle Gewichte ganzzahlig (wSibOrd aus, W_WALL = 1) — dann sind Kosten-Summen
       in f64 exakt und dürfen umgeordnet bzw. inkrementell gebildet werden; fast_swap = int_w und
       jedes Segment verbindet Nachbarzeilen (monotone Layerung) — Voraussetzung für swap_delta. */
    wsegs_of_ent: Vec<Vec<usize>>, int_w: bool, fast_swap: bool,
    // Zustand
    lists: Lists, order: Vec<Vec<usize>>, pos: Vec<i64>, gw_cache: Vec<f64>,
    fam_of: Vec<(i64, Vec<usize>)>, fam_rank: Vec<i64>, ex_wide: usize,
    // Puffer
    gc_buf: Vec<i32>, gc_cnt: Vec<i32>, gc_bit: Vec<i32>, gc_ru: Vec<usize>, gc_rv: Vec<usize>,
    at_buf: Vec<i64>,                          // chain_place: Zeilenplatz je Entität, sonst −1 (seit v3.5.1 wiederverwendet)
    dp_val: Vec<f64>, dp_pick: Vec<i32>, dp_bit: Vec<usize>, dp_col: Vec<f64>, dp_ok: Vec<u8>,
    /* Diagnose (nur verbose, ohne Wirkung aufs Ergebnis): Teilzeiten der Montage in ms
       [Or-Opt, Präzedenz-Sweeps, Ketten-Züge, GSC], Ketten-Züge gesamt / mit Kosten 0 */
    diag: bool, t_mont: [f64; 4], n_chain: usize, n_chain0: usize,
    /* Dummy-Bündel (Option ordBundle): Mitglieder je Bündel in fester Folge */
    bundles: Vec<Vec<usize>>,
    /* komprimierte Rinnen (nur solange Bündel atomar stehen): je Rinne (Kanten-Segment, Gewicht);
       leer = aus */
    cgap: Vec<Vec<(usize, i64)>>,
    bundle_mode: u8,                           // 0 off · 1 sib · 2 par
}

/// `ordering(m, C, Ras, Ent, Lns, oIn)` — ordering.js:22-953. `log` = `o.log` (verbose).
pub fn ordering<'l>(m: &Model, c: &C, ras: &Ras, ent: &Ent, lns: &Lns, o_in: &Params, log: Option<&'l mut (dyn FnMut(&str) + 'l)>) -> Ord {
    let mut o = o_in.clone();
    /* Unbekannte Verfahrensnamen (z. B. 'auto' aus einer App) fallen auf den
       Default zurück und werden gemeldet — bis v2.2.0 lief die Phase dann
       stillschweigend gar nicht (runMethod traf keinen Zweig). */
    const KNOWN: [&str; 8] = ["none", "bary", "med", "gs", "gi", "sa", "ex", "cons"];
    let mut notes: Vec<String> = Vec::new();
    if !KNOWN.contains(&o.method.as_str()) {
        notes.push(format!("Ordnung: unbekanntes Verfahren method='{}' — 'bary' verwendet", o.method));
        o.method = "bary".into();
    }
    if let Some(mg) = o.methodG.clone() {
        if !KNOWN.contains(&mg.as_str()) && mg != "matrix" {
            notes.push(format!("Ordnung: unbekanntes Verfahren methodG='{}' — Default ({}) verwendet", mg,
                if o.method == "none" { "none" } else { "matrix" }));
            o.methodG = None;
        }
    }
    // `o.methodG || (...)`: leerer String ist falsy — nach der Prüfung oben kann er nicht mehr auftreten
    let method_g: String = match &o.methodG {
        Some(s) if !s.is_empty() => s.clone(),
        _ => if o.method == "none" { "none".into() } else { "matrix".into() },
    };
    /* Ketten-Züge der Montage (seit v2.4.0): 'each' = in jeder Montage-Runde
       (Stand v2.3.x, gründlich), 'last' = einmal nach der Runden-Schleife
       (schneller, die Schleife endet wie bis v2.2.1 meist nach 2 Runden) */
    if o.chainMoves != "each" && o.chainMoves != "last" {
        notes.push(format!("Ordnung: unbekannter Wert chainMoves='{}' — 'each' verwendet", o.chainMoves));
        o.chainMoves = "each".into();
    }
    let chain_each = o.chainMoves != "last";
    let l = ras.L;
    let ne = ent.NE;
    let eg = &lns.eg;
    let ents = &ent.ents;
    let segs = &ent.segs;
    /* Port-Ränge (entities.js): pos·portK + Port je Segment-Ende, damit zwei
       Ketten aus derselben Zeitgleich-Klasse gegen die Box-Reihenfolge ihrer
       Mitglieder als Kreuzung zählen; Einzelknoten-Klassen: portK = 1 */
    let pk: i64 = if ent.portK != 0 { ent.portK as i64 } else { 1 };
    let p_u: Vec<i64> = ent.portU.iter().map(|&x| x as i64).collect();
    let p_v: Vec<i64> = ent.portV.iter().map(|&x| x as i64).collect();
    let seg_e: Vec<i64> = segs.iter().map(|s| s.e.map_or(-1, |e| e as i64)).collect();
    let mut lays_of: Vec<Vec<usize>> = (0..l).map(|_| Vec::new()).collect();
    for (ei, e) in ents.iter().enumerate() { lays_of[e.lay].push(ei); }
    let in_layer = |gi: i64, k: usize| -> bool {
        gi >= 0 && match &ent.gBorder[gi as usize] { Some(b) => b.a <= k && b.b >= k, None => false }
    };
    let top_root = |gi: i64| -> i64 { top_in_comp(eg, gi) };   // Lane/Top-Container unterhalb des Komponenten-Containers
    /* Scope der lokalen Phase: Lane/Top-Container; Knoten direkt im Komponenten-Container (und dessen Wände)
       zählen wie die Rinne (−1) — der Komponenten-Container ist kein Lane-Scope */
    let top_of_ent: Vec<i64> = ents.iter().map(|e| {
        let g = if e.kind == "bl" || e.kind == "br" { e.g.map_or(-1, |g| g as i64) } else { e.owner };
        let t = if g >= 0 { top_root(g) } else { -1 };
        if t >= 0 && eg[t as usize].comp { -1 } else { t }
    }).collect();
    /* Kanten-Nachbarn (Index-Schutz für nicht-monotone Vorgabe-Layerung) */
    let gaps = std::cmp::max(1, l as i64 - 1) as usize;
    let mut pred_e: Vec<Vec<(usize, i64)>> = (0..ne).map(|_| Vec::new()).collect();
    let mut succ_e: Vec<Vec<(usize, i64)>> = (0..ne).map(|_| Vec::new()).collect();
    let mut edge_segs_by_gap: Vec<Vec<usize>> = (0..gaps).map(|_| Vec::new()).collect();
    let mut wall_segs_by_gap: Vec<Vec<usize>> = (0..gaps).map(|_| Vec::new()).collect();
    let mut segs_of_ent: Vec<Vec<usize>> = (0..ne).map(|_| Vec::new()).collect();
    for (si, s) in segs.iter().enumerate() {
        if !s.edge { continue; }
        if s.lay >= 0 && (s.lay as usize) < gaps { edge_segs_by_gap[s.lay as usize].push(si); }
        succ_e[s.u].push((s.v, seg_e[si]));
        pred_e[s.v].push((s.u, seg_e[si]));
    }
    for (si, s) in segs.iter().enumerate() {
        if s.edge { continue; }
        if s.lay >= 0 && (s.lay as usize) < gaps { wall_segs_by_gap[s.lay as usize].push(si); }
    }
    for (si, s) in segs.iter().enumerate() {
        if s.edge { segs_of_ent[s.u].push(si); segs_of_ent[s.v].push(si); }
    }
    let mut wsegs_of_ent: Vec<Vec<usize>> = (0..ne).map(|_| Vec::new()).collect();
    for (si, s) in segs.iter().enumerate() {
        if !s.edge { wsegs_of_ent[s.u].push(si); wsegs_of_ent[s.v].push(si); }
    }
    let mono = segs.iter().all(|s| s.lay >= 0 && ents[s.u].lay as i64 == s.lay && ents[s.v].lay as i64 == s.lay + 1);

    /* Item-Listen je Ebene: Container → feste Item-Menge */
    let ng = eg.len();
    let mut lists: Lists = (0..l).map(|_| Vec::new()).collect();
    let mut lidx: Vec<Vec<i64>> = (0..l).map(|_| vec![-1i64; ng + 1]).collect();
    for k in 0..l {
        let mut seen: Vec<bool> = vec![false; ng];
        for &ei in &lays_of[k] {
            let e = &ents[ei];
            if e.kind == "bl" || e.kind == "br" {
                let g = e.g.expect("bl/br ohne g");
                if seen[g] { continue; }
                seen[g] = true;
                let par = if eg[g].parent >= 0 && in_layer(eg[g].parent, k) { eg[g].parent } else { -1 };
                let li = list_or_new(&mut lists[k], &mut lidx[k], par);
                lists[k][li].1.push(Item { g: true, b: false, id: g });
            } else {
                let cc = if e.owner >= 0 && in_layer(e.owner, k) { e.owner } else { -1 };
                let li = list_or_new(&mut lists[k], &mut lidx[k], cc);
                lists[k][li].1.push(Item { g: false, b: false, id: ei });
            }
        }
        list_or_new(&mut lists[k], &mut lidx[k], -1);
    }

    /* Kreuzungszählung; Phase „lokal" zählt nur lane-interne Paare.
       Gewichtet (wt): Segmentpaare von Geschwister-Kanten — gleiche Quelle
       oder gleiches Ziel — zählen nur ε. Solche Kreuzungen sind Artefakte
       der getrennten Dummy-Ketten; das Routing merged sie später ohnehin.
       Entschieden wird gewichtet, berichtet wird die echte Zahl. */
    /* In der Ordnung per Vorgabe AUS (wSibOrd, ohne UI; Alt-Befund zur
       Kreuzungsmatrix-Montage 2026-08-15: schädlich). Mit SIBEPS = 1 läuft
       die schnelle Fenwick-Zählung; gewichtet wird in Stufe 7. */
    let sibeps = if o.wSibOrd { 0.01 } else { 1.0 };
    let int_w = sibeps == 1.0 && W_WALL == 1.0;

    /* Constrained: echte Knoten einer Liste in SU-Nummern-Ordnung */
    let sunum: Vec<f64> = c.graph.verts.iter().map(|mem| {
        let xs: Vec<f64> = mem.iter().map(|&n| parse_leading_digits(&m.nodes[n].name)).collect();
        js_min_arr(&xs)
    }).collect();

    let zg_rows_multi: Vec<usize> = ras.zgRows.as_ref().map_or(Vec::new(), |zr| zr.iter().filter(|z| z.classes.len() > 1).map(|z| z.k).collect());
    // `C.zgMode==='cell' && C.zgOf` — zgOf ist stets ein Array (truthy)
    let zg_cell = c.zgMode == "cell";

    /* Greedy Insertion / Exakt (OSCM-DP) je Liste gegen die fixierte
       Nachbarebene; Blöcke zählen mit den Kanten ihres Inhalts. */
    let mut contained_at: Vec<Vec<Vec<usize>>> = (0..l).map(|_| (0..ng).map(|_| Vec::new()).collect()).collect();
    for k in 0..l {
        for &ei in &lays_of[k] {
            let e = &ents[ei];
            if e.kind == "bl" || e.kind == "br" { continue; }
            let mut g = e.owner;
            while g >= 0 {
                if !in_layer(g, k) { break; }
                contained_at[k][g as usize].push(ei);
                g = eg[g as usize].parent;
            }
        }
    }
    let mut desc_g: Vec<Vec<usize>> = (0..ng).map(|_| Vec::new()).collect(); // Gruppe → Nachfahren inkl. selbst
    for gi in 0..ng { let mut x = gi as i64; while x >= 0 { desc_g[x as usize].push(gi); x = eg[x as usize].parent; } }

    let mut s = S {
        c: &c.graph, ents, segs, ent, rank: &ras.rank,
        method: o.method.clone(), meth: o.method.clone(), sweeps: o.sweeps, sa_steps: o.saSteps, sa_t0: o.saT0, chain_each,
        log,
        l, pk, p_u, p_v, seg_e, top_of_ent, comp_cont: eg.iter().map(|g| g.comp).collect(), pred_e, succ_e, edge_segs_by_gap, wall_segs_by_gap,
        sibeps, sunum, zg_rows_multi, zg_cell, zg_of: &c.zgOf, contained_at, desc_g, segs_of_ent, lidx,
        wsegs_of_ent, int_w, fast_swap: int_w && mono,
        lists, order: (0..l).map(|_| Vec::new()).collect(), pos: vec![0; ne], gw_cache: vec![f64::NAN; gaps],
        fam_of: Vec::new(), fam_rank: vec![-1; ng], ex_wide: 0,
        gc_buf: Vec::new(), gc_cnt: Vec::new(), gc_bit: Vec::new(), gc_ru: Vec::new(), gc_rv: Vec::new(),
        at_buf: vec![-1i64; ne],
        dp_val: vec![0.0; 1 << DPMAX], dp_pick: vec![-1; 1 << DPMAX], dp_bit: vec![0; 1 << DPMAX],
        dp_col: vec![0.0; DPMAX * DPMAX], dp_ok: vec![0; 1 << DPMAX],
        diag: o.verbose, t_mont: [0.0; 4], n_chain: 0, n_chain0: 0,
        bundles: Vec::new(), cgap: Vec::new(), bundle_mode: 0,
    };
    for i in 0..DPMAX { s.dp_bit[1 << i] = i; }

    /* Startordnung: Grobgraph (MLA) setzt die Lane-Reihenfolge */
    let m0 = lane_mla(c, eg, &ent.vGrp);
    {
        let key0 = |ei: usize| -> f64 {
            let e = &ents[ei];
            if e.kind == "v" { return m0.posOfV[e.v.unwrap()] as f64 * 1e4 + ei as f64 * 1e-3; }
            if e.kind == "d" {
                let [a, b] = c.graph.vE[e.e.unwrap()];
                return (m0.posOfV[a] + m0.posOfV[b]) as f64 / 2.0 * 1e4 + ei as f64 * 1e-3;
            }
            let t = top_root(e.g.unwrap() as i64);
            // posOfTop(topRoot(g)): topRoot ist stets ein Top-Container → Wert ≥ 0
            m0.posOfTop[t as usize] as f64 * 1e4 + ei as f64 * 1e-3
        };
        for k in 0..l {
            for li in 0..s.lists[k].len() {
                let mut keyed: Vec<(Item, f64)> = s.lists[k][li].1.iter().map(|&it| {
                    let key = if !it.g { key0(it.id) } else {
                        let ga = &ent.gAll[it.id];
                        if !ga.is_empty() {
                            let mut sum: i64 = 0;
                            for &v in ga.iter() { sum += m0.posOfV[v] as i64; } // ganzzahlige Summe
                            sum as f64 / ga.len() as f64 * 1e4
                        } else { 0.0 }
                    };
                    (it, key)
                }).collect();
                keyed.sort_by(|a, b| a.1.partial_cmp(&b.1).expect("key0: NaN"));
                s.lists[k][li].1 = keyed.into_iter().map(|x| x.0).collect();
            }
        }
        s.sync_all();
    }
    let order0: Vec<Vec<usize>> = s.order.clone();
    let cross_init = s.total_cross();

    /* Phase „lokal" (Warmstart + Stufe-5-Ansicht) → globale Sweeps →
       Blockordnung + Präzedenz-Sweeps im Wechsel bis Fixpunkt.
       Schutz: der Kandidat „nur lokal + Blockordnung" wird mitbewertet —
       die Montage darf das lokale Ergebnis nie verschlechtern. */
    s.log_msg(format!(" Phase lokal ({}) …", o.method));
    if o.method != "none" { let mm = o.method.clone(); s.run_method(Phase::Loc, &mm); }
    let snap_local = s.snap();
    let order_local: Vec<Vec<usize>> = s.order.clone();
    let cross_local = s.total_cross();
    s.log_msg(format!(" Phase lokal fertig: {} Kreuzungen · Phase global ({}) …", cross_local, method_g));
    if method_g != "none" { s.run_method(Phase::All, &method_g); }
    if o.post { s.run_gs(Phase::All); }
    let tc = s.total_cross();
    s.log_msg(format!(" Phase global fertig: {} Kreuzungen · Montage (Blockordnung) …", tc));
    if s.diag { let m = s.diag_lists(); s.log_msg(m); }
    /* Option ordBundle (seit v3.6.0, Default 'off'): benachbarte Dummies, die nach Phase global
       nebeneinander laufen, führt die Montage als ein Item ('sib': Kanten mit gleicher Quelle
       oder gleichem Ziel; 'par': zusätzlich Dummies, deren Vorgänger und Nachfolger gleich oder
       direkt benachbart sind). Die Zeilen enthalten weiter alle Dummies (assemble löst Bündel
       auf), Kosten und Kreuzungen sind die des vollen Graphen; nur die Listen der Zeilen-Löser
       werden kürzer. Am Ende der Montage werden die Bündel aufgelöst. */
    /* Gebildet werden die Bündel erst nach der ersten Montage-Runde (refine): nach Phase global ist
       die Ordnung noch grob, Bündel schrieben sie fest (GenT1_400: +24 % / +48 % Kreuzungen). */
    match o.ordBundle.as_str() {
        "off" => {}
        "sib" => s.bundle_mode = 1,
        "par" => s.bundle_mode = 2,
        bm => notes.push(format!("Ordnung: unbekannter Wert ordBundle='{}' — 'off' verwendet", bm)),
    }

    /* ── Montage 2.0: globale verschränkte Ordnung ─────────────────────────
       Statt „oberste Liste ordnen, Lane-Inhalte starr" wird der ganze Graph
       gemeinsam geordnet. Drei Bausteine:

       1) Globale Matrix-Sweeps über ALLE Listen (Lane-Inhalte, Untergruppen,
          oberste Liste) mit globalen Nachbarn — jede Lane sieht Brücken,
          Rinnen-Dummies und die anderen Lanes; nichts ist starr.
       2) Familien-Blockordnung: je Container eine explizite Reihenfolge
          seiner Kind-Blöcke (famOf/famRank). Sie wird per Or-Opt verbessert:
          ein Block probiert jede Position seiner Familie, angewendet in
          allen gemeinsamen Ebenen zugleich (nur Block-Items rotieren, lose
          Items bleiben stehen), bewertet exakt auf den betroffenen Rinnen.
       3) Präzedenz-Sweeps: jede Ebenen-Liste wird komplett neu geordnet —
          exakte DP bis 16 Items mit der Blockordnung als Präzedenz, darüber
          Skelett-Insertion (Blöcke in Familienordnung, lose Items an die
          beste Lücke). Die Blockordnung bleibt dabei in allen Ebenen
          identisch (starre Rahmen). */

    /* Familien: Container → dort vorkommende Kind-Blöcke (Map-Einfügefolge = erstes Vorkommen) */
    {
        let mut fam_of: Vec<(i64, Vec<usize>)> = Vec::new();
        let mut fam_idx: JsMap<i64, usize> = JsMap::new();
        for k in 0..l {
            for (cont, list) in &s.lists[k] {
                for it in list {
                    if it.g {
                        let fi = match fam_idx.get(cont) { Some(&fi) => fi, None => { fam_of.push((*cont, Vec::new())); fam_idx.set(*cont, fam_of.len() - 1); fam_of.len() - 1 } };
                        if !fam_of[fi].1.contains(&it.id) { fam_of[fi].1.push(it.id); }
                    }
                }
            }
        }
        s.fam_of = fam_of;
    }

    s.init_fam();
    /* Zwei Verfeinerungs-Trajektorien: ohne und mit GSC in der Schleife —
       GSC selbst ist monoton, verschiebt aber die Zugfolge von Or-Opt und
       DP-Sweeps; je nach Graph gewinnt mal die eine, mal die andere. */
    let pre_ref = s.snap();
    let c_a = s.refine(false);
    let snap_a = s.snap();
    s.restore(&pre_ref);
    let c_b = s.refine(true);
    if c_a < c_b { s.restore(&snap_a); }
    s.run_gsc();                                 // monoton — nie schlechter
    let cross_new_w = s.total_cross_w();
    let snap_new = s.snap();
    s.restore(&snap_local);
    s.init_fam();
    if cross_new_w <= s.total_cross_w() { s.restore(&snap_new); }
    if s.diag {
        let t = s.t_mont; let (nc, nc0) = (s.n_chain, s.n_chain0);
        s.log_msg(format!(" Diagnose Montage: Or-Opt {:.0} ms · Präzedenz-Sweeps {:.0} ms · Ketten-Züge {:.0} ms ({} Ketten, davon {} mit Kosten 0) · GSC {:.0} ms",
            t[0], t[1], t[2], nc, nc0, t[3]));
    }
    s.zg_group_rows();                          // Zeitgleich-Klassen je Zeile beieinander (zg 'cell')
    let mut cross_gap = vec![0i64; gaps];
    for g in 0..l.saturating_sub(1) { cross_gap[g] = s.gap_cross_phase(g, Phase::All, false) as i64; }
    let cross = s.total_cross();
    Ord {
        order: s.order.clone(), order0, orderLocal: order_local,
        pos: s.pos.iter().map(|&p| p as i32).collect(), cross,
        crossInit: cross_init, crossLocal: cross_local, crossGap: cross_gap, exWide: s.ex_wide,
        topOfEnt: s.top_of_ent.clone(), notes,
    }
}

/// `if(!lists[k].has(c)) lists[k].set(c,[])` → Index der Liste
fn list_or_new(row: &mut Vec<(i64, Vec<Item>)>, lidx: &mut [i64], cont: i64) -> usize {
    let slot = (cont + 1) as usize;
    if lidx[slot] < 0 { row.push((cont, Vec::new())); lidx[slot] = (row.len() - 1) as i64; }
    lidx[slot] as usize
}

/// `(rand()*n)|0`
fn rand_idx(r: f64, n: usize) -> usize { to_int32(r * n as f64) as usize }
/// LCG aus runSA: `rnd=(rnd*1664525+1013904223)>>>0` — das Produkt ist < 2^53, also in f64 exakt;
/// `>>>0` über to_uint32.
fn next_rand(rnd: &mut f64) -> f64 { *rnd = to_uint32(*rnd * 1664525.0 + 1013904223.0) as f64; *rnd / 4294967296.0 }

impl<'a, 'l> S<'a, 'l> {
    fn log_msg(&mut self, msg: String) { if let Some(l) = self.log.as_mut() { l(&msg); } }

    // ── Grundfunktionen ────────────────────────────────────────────────
    #[inline] fn in_layer(&self, gi: i64, k: usize) -> bool {
        gi >= 0 && match &self.ent.gBorder[gi as usize] { Some(b) => b.a <= k && b.b >= k, None => false }
    }
    #[inline] fn list_at(&self, k: usize, cont: i64) -> Option<usize> {
        let i = self.lidx[k][(cont + 1) as usize]; if i < 0 { None } else { Some(i as usize) }
    }
    #[inline] fn border(&self, gi: usize) -> &GBorder { self.ent.gBorder[gi].as_ref().expect("Block ohne gBorder") }
    fn assemble(&self, k: usize) -> Vec<usize> { let mut flat = Vec::new(); self.emit(k, -1, &mut flat); flat }
    fn emit(&self, k: usize, cc: i64, flat: &mut Vec<usize>) {
        if let Some(li) = self.list_at(k, cc) {
            for it in &self.lists[k][li].1 {
                if it.b { flat.extend_from_slice(&self.bundles[it.id]); }
                else if !it.g { flat.push(it.id); }
                else { let b = self.border(it.id); flat.push(b.bl[k - b.a]); self.emit(k, it.id as i64, flat); flat.push(b.br[k - b.a]); }
            }
        }
    }
    /* Rinnen-Cache für gapW: die gewichtete Zählung einer Rinne hängt nur
       von den Positionen ihrer beiden Zeilen ab, und Positionen ändern sich
       ausschließlich über syncRow — dort werden die beiden angrenzenden
       Rinnen ungültig (NaN). Ergebnis identisch, nur die Wiederholungen
       (Or-Opt bewertet jede Platzierung über alle Rinnen) entfallen. */
    fn sync_row(&mut self, k: usize) {
        let flat = self.assemble(k);
        for (i, &ei) in flat.iter().enumerate() { self.pos[ei] = i as i64; }
        self.order[k] = flat;
        if k > 0 { self.gw_cache[k - 1] = f64::NAN; }
        if k < self.l - 1 { self.gw_cache[k] = f64::NAN; }
    }
    fn sync_all(&mut self) { for k in 0..self.l { self.sync_row(k); } }
    #[inline] fn r_u(&self, si: usize) -> i64 { let s = &self.segs[si]; self.pos[s.u] * self.pk + if self.seg_e[si] >= 0 { self.p_u[self.seg_e[si] as usize] } else { 0 } }
    #[inline] fn r_v(&self, si: usize) -> i64 { let s = &self.segs[si]; self.pos[s.v] * self.pk + if self.seg_e[si] >= 0 { self.p_v[self.seg_e[si] as usize] } else { 0 } }
    #[inline] fn intra_seg(&self, si: usize) -> bool { let s = &self.segs[si]; self.top_of_ent[s.u] >= 0 && self.top_of_ent[s.u] == self.top_of_ent[s.v] }
    /* Geschwister nur bei Einzelknoten-Klasse: bei Zeitgleich-Klassen kommen
       die Kanten von verschiedenen Knoten und werden nie gemergt. */
    #[inline] fn singl(&self, x: usize) -> bool { self.c.verts[x].len() == 1 }
    #[inline] fn w_pair(&self, a: i64, b: i64) -> f64 {
        if a < 0 || b < 0 { return W_WALL; }                       // Wand beteiligt (e = -1)
        let aa = self.c.vE[a as usize]; let bb = self.c.vE[b as usize];
        if (aa[0] == bb[0] && self.singl(aa[0])) || (aa[1] == bb[1] && self.singl(aa[1])) { self.sibeps } else { 1.0 }
    }
    /* Wand-Inversionen einer Rinne (Kanten-Segment × Border-Kette) */
    fn gap_wall_cross(&self, g: usize, phase: Phase) -> i64 {
        let walls = &self.wall_segs_by_gap[g];
        if walls.is_empty() { return 0; }
        let es = &self.edge_segs_by_gap[g];
        let mut t = 0i64;
        for &w in walls {
            if phase == Phase::Loc && !self.intra_seg(w) { continue; }
            let (wu, wv) = (self.r_u(w), self.r_v(w));
            for &s in es {
                if phase == Phase::Loc && (!self.intra_seg(s) || self.top_of_ent[self.segs[s].u] != self.top_of_ent[self.segs[w].u]) { continue; }
                if (self.r_u(s) - wu) * (self.r_v(s) - wv) < 0 { t += 1; }
            }
        }
        t
    }
    fn gap_cross_phase(&self, g: usize, phase: Phase, wt: bool) -> f64 {
        let raw = &self.edge_segs_by_gap[g];
        let filtered: Vec<usize>;
        let list: &[usize] = if phase == Phase::Loc { filtered = raw.iter().copied().filter(|&s| self.intra_seg(s)).collect(); &filtered } else { raw };
        let mut t = 0.0f64;
        for i in 0..list.len() {
            let (ui, vi) = (self.r_u(list[i]), self.r_v(list[i]));
            for j in i + 1..list.len() {
                if phase == Phase::Loc && self.top_of_ent[self.segs[list[i]].u] != self.top_of_ent[self.segs[list[j]].u] { continue; }
                if (ui - self.r_u(list[j])) * (vi - self.r_v(list[j])) < 0 {
                    t += if wt { self.w_pair(self.seg_e[list[i]], self.seg_e[list[j]]) } else { 1.0 };
                }
            }
        }
        t
    }
    /* Schnelle ungewichtete Zählung je Rinne: Inversionen per Fenwick-Baum,
       O(m log m) statt O(m²) — bei SIBEPS = 1 identisch zur Paar-Schleife. */
    /* Allokationsfrei: Segmente per Counting-Sort nach pos[u] gruppiert,
       Fenwick-Baum direkt über pos[v] (Zeilenlänge, keine Kompression);
       Puffer werden wiederverwendet. Gezählt werden exakt die Paare mit
       pos[u1]<pos[u2] und pos[v1]>pos[v2] — wie zuvor. */
    fn gap_cross_fast(&mut self, g: usize) -> i64 {
        let n = self.edge_segs_by_gap[g].len();
        if n < 2 { return 0; }
        /* Ränge statt Positionen (Port-Auflösung PK; PK = 1 ⇒ wie zuvor) */
        let nu = (self.order[g].len() as i64 * self.pk) as usize;
        let nv = (self.order[g + 1].len() as i64 * self.pk) as usize;
        if self.gc_buf.len() < n { self.gc_buf = vec![0; n]; }
        if self.gc_cnt.len() < nu + 2 { self.gc_cnt = vec![0; nu + 2]; } else { for x in &mut self.gc_cnt[..nu + 2] { *x = 0; } }
        if self.gc_bit.len() < nv + 1 { self.gc_bit = vec![0; nv + 1]; } else { for x in &mut self.gc_bit[..nv + 1] { *x = 0; } }
        if self.gc_ru.len() < n { self.gc_ru.resize(n, 0); self.gc_rv.resize(n, 0); }
        /* Nicht-monotone Vorgabe-Layerung (lay 'giv' ohne layRepair): Aufwärtskanten liefern Segmente,
           deren Enden nicht auf den Zeilen g/g+1 stehen — ihr Rang kann die Zeilenlänge übersteigen.
           Das JS schrieb dann stillschweigend außerhalb des Typed Arrays (ignoriert); hier werden solche
           Segmente von der Zählung ausgenommen (Rang usize::MAX). PORT-RISK: in diesem Sonderfall nicht
           bitidentisch zum JS, das undefinierte Zwischenwerte weiterrechnete. */
        for i in 0..n { let si = self.edge_segs_by_gap[g][i];
            let (ru, rv) = (self.r_u(si), self.r_v(si));
            if ru < 0 || rv < 0 || ru as usize >= nu || rv as usize >= nv { self.gc_ru[i] = usize::MAX; self.gc_rv[i] = usize::MAX; }
            else { self.gc_ru[i] = ru as usize; self.gc_rv[i] = rv as usize; } }
        for i in 0..n { if self.gc_ru[i] != usize::MAX { self.gc_cnt[self.gc_ru[i] + 1] += 1; } }
        for i in 1..=nu { self.gc_cnt[i] += self.gc_cnt[i - 1]; }        // Gruppenanfang je u-Rang
        for i in 0..n { if self.gc_ru[i] == usize::MAX { continue; } let cidx = self.gc_ru[i]; let p = self.gc_cnt[cidx] as usize; self.gc_buf[p] = i as i32; self.gc_cnt[cidx] += 1; } // danach: Gruppenende je u-Rang
        let mut t: i64 = 0; let mut placed: i64 = 0; let mut s = 0usize;
        for u in 0..nu {
            let e = self.gc_cnt[u] as usize;
            if e == s { continue; }
            for x in s..e {
                let mut q: i64 = 0;
                let mut i = self.gc_rv[self.gc_buf[x] as usize] + 1;
                while i > 0 { q += self.gc_bit[i] as i64; i -= i & i.wrapping_neg(); }
                t += placed - q;
            }
            for x in s..e {
                let mut i = self.gc_rv[self.gc_buf[x] as usize] + 1;
                while i <= nv { self.gc_bit[i] += 1; i += i & i.wrapping_neg(); }
            }
            placed += (e - s) as i64; s = e;
        }
        t
    }
    /* Optimierungsziel je Rinne: Kreuzungen (gewichtet) + Wände; berichtet
       wird weiterhin die reine Kreuzungszahl (totalCross) */
    fn gap_w0(&mut self, g: usize) -> f64 {
        if !self.cgap.is_empty() {
            return (self.gap_cross_cmp(g) + self.gap_wall_cross_cmp(g)) as f64;
        }
        if self.sibeps == 1.0 && self.fast_swap {
            /* Wand-Kreuzungen per Sortier-Zählung statt Paarschleife (seit v3.6.1, exakt dieselbe Zahl) */
            let mut pts: Vec<(i64, i64, bool, i64)> = Vec::with_capacity(self.wall_segs_by_gap[g].len() + self.edge_segs_by_gap[g].len());
            if !self.wall_segs_by_gap[g].is_empty() {
                for &s in &self.edge_segs_by_gap[g] { pts.push((self.r_u(s), self.r_v(s), false, 1)); }
                for &w in &self.wall_segs_by_gap[g] { pts.push((self.r_u(w), self.r_v(w), true, 1)); }
            }
            let wc = Self::inv_w(&mut pts, 0, 1, 0);
            return self.gap_cross_fast(g) as f64 + W_WALL * wc as f64;
        }
        if self.sibeps == 1.0 { self.gap_cross_fast(g) as f64 + W_WALL * self.gap_wall_cross(g, Phase::All) as f64 }
        else { self.gap_cross_phase(g, Phase::All, true) + W_WALL * self.gap_wall_cross(g, Phase::All) as f64 }
    }
    fn gap_w(&mut self, g: usize) -> f64 {
        let c = self.gw_cache[g];
        if c.is_nan() { let c = self.gap_w0(g); self.gw_cache[g] = c; c } else { c }
    }
    fn total_cross(&mut self) -> i64 { let mut t = 0; for g in 0..self.l.saturating_sub(1) { t += self.gap_cross_fast(g); } t }
    fn total_cross_w(&mut self) -> f64 { let mut t = 0.0; for g in 0..self.l.saturating_sub(1) { t += self.gap_w(g); } t }
    fn gap_loc_w(&self, g: usize) -> f64 {
        /* Ganzzahlige Gewichte (seit v3.6.1): lane-interne Paare (Kante×Kante, Kante×Wand) je Lane per
           Sortier-Zählung statt Paarschleifen — gezählt werden dieselben Paare (beide intra, gleiche
           Lane am oberen Ende), Summe ganzzahlig und damit exakt gleich */
        if self.int_w && self.fast_swap {
            let mut by: std::collections::BTreeMap<i64, Vec<(i64, i64, bool, i64)>> = std::collections::BTreeMap::new();
            for &s in &self.edge_segs_by_gap[g] { if self.intra_seg(s) { by.entry(self.top_of_ent[self.segs[s].u]).or_default().push((self.r_u(s), self.r_v(s), false, 1)); } }
            for &w in &self.wall_segs_by_gap[g] { if self.intra_seg(w) { by.entry(self.top_of_ent[self.segs[w].u]).or_default().push((self.r_u(w), self.r_v(w), true, 1)); } }
            let mut t = 0i64;
            for (_, mut pts) in by { t += Self::inv_w(&mut pts, 1, W_WALL as i64, 0); }
            return t as f64;
        }
        self.gap_cross_phase(g, Phase::Loc, true) + W_WALL * self.gap_wall_cross(g, Phase::Loc) as f64
    }
    fn total_cross_intra_w(&self) -> f64 { let mut t = 0.0; for g in 0..self.l.saturating_sub(1) { t += self.gap_loc_w(g); } t }
    fn score(&mut self, phase: Phase) -> f64 { if phase == Phase::Loc { self.total_cross_intra_w() } else { self.total_cross_w() } }
    fn local_cross_w(&mut self, k: usize, phase: Phase) -> f64 {
        if phase == Phase::All {
            (if k > 0 { self.gap_w(k - 1) } else { 0.0 }) + (if k < self.l - 1 { self.gap_w(k) } else { 0.0 })
        } else {
            (if k > 0 { self.gap_loc_w(k - 1) } else { 0.0 }) + (if k < self.l - 1 { self.gap_loc_w(k) } else { 0.0 })
        }
    }
    #[inline] fn elig(&self, cont: i64, phase: Phase) -> bool { match phase { Phase::All => true, Phase::Loc => cont != -1 && !self.comp_cont[cont as usize] } }
    fn snap(&self) -> Lists { self.lists.clone() }
    fn restore(&mut self, s: &Lists) { self.lists = s.clone(); self.sync_all(); }

    // ── Schlüssel / Sortier-Sweeps ─────────────────────────────────────
    /* Schlüssel: Phase „lokal" sieht nur Nachbarn derselben Lane */
    fn key_fn(&self, ei: usize, pred: bool, phase: Phase) -> f64 {
        let ns = if pred { &self.pred_e[ei] } else { &self.succ_e[ei] };
        let ps: Vec<f64> = if phase == Phase::Loc {
            let t = self.top_of_ent[ei];
            if t >= 0 { ns.iter().filter(|(u, _)| self.top_of_ent[*u] == t).map(|(u, _)| self.pos[*u] as f64).collect() } else { Vec::new() }
        } else { ns.iter().map(|(u, _)| self.pos[*u] as f64).collect() };
        let kk = if self.meth == "med" { median_key(&ps) } else { bary_key(&ps) };
        if kk < 0.0 { self.pos[ei] as f64 } else { kk }
    }
    fn block_key(&self, gi: usize, k: usize, pred: bool, phase: Phase) -> f64 {
        let mut s = 0.0f64; let mut n = 0i64;
        if let Some(li) = self.list_at(k, gi as i64) {
            for it in &self.lists[k][li].1 {
                if !it.g { s += self.key_fn(it.id, pred, phase); n += 1; }
                else { let ck = self.block_key(it.id, k, pred, phase); s += ck; n += 1; } // ck ist nie null
            }
        }
        if n != 0 { return s / n as f64; }
        let b = self.border(gi);
        self.pos[b.bl[k - b.a]] as f64
    }
    fn enforce_su(&self, list: &mut Vec<Item>) {
        let idx: Vec<usize> = list.iter().enumerate().filter(|(_, it)| !it.g && self.ents[it.id].kind == "v").map(|(i, _)| i).collect();
        let mut sorted: Vec<Item> = idx.iter().map(|&i| list[i]).collect();
        // PORT-RISK: SUNUM kann Infinity sein (überlange Ziffernfolge) → JS-Komparator NaN; hier Equal
        sorted.sort_by(|a, b| {
            let sa = self.sunum[self.ents[a.id].v.unwrap()]; let sb = self.sunum[self.ents[b.id].v.unwrap()];
            sa.partial_cmp(&sb).unwrap_or(std::cmp::Ordering::Equal)
        });
        for (x, &i) in idx.iter().enumerate() { list[i] = sorted[x]; }
    }
    /* bary / med / cons: Sweeps mit Listen-Sortierung */
    fn sort_pass(&mut self, pred: bool, phase: Phase) {
        let ks: Vec<usize> = if pred { (0..self.l).collect() } else { (0..self.l).rev().collect() };
        for k in ks {
            for li in 0..self.lists[k].len() {
                let cont = self.lists[k][li].0;
                if !self.elig(cont, phase) { continue; }
                let mut keyed: Vec<(Item, f64)> = self.lists[k][li].1.iter().map(|&it| {
                    (it, if !it.g { self.key_fn(it.id, pred, phase) } else { self.block_key(it.id, k, pred, phase) })
                }).collect();
                keyed.sort_by(|a, b| a.1.partial_cmp(&b.1).expect("sortPass: NaN-Schlüssel"));
                let mut nl: Vec<Item> = keyed.into_iter().map(|x| x.0).collect();
                if self.meth == "cons" { self.enforce_su(&mut nl); }
                self.lists[k][li].1 = nl;
            }
            self.sync_row(k);
        }
    }
    fn run_sort(&mut self, phase: Phase) {
        let mut best = self.snap(); let mut best_c = self.score(phase);
        for it in 0..self.sweeps {
            for &pred in &[true, false] {
                self.sort_pass(pred, phase);
                let c = self.score(phase);
                if c < best_c { best_c = c; best = self.snap(); }
            }
            let msg = format!("  Sortier-Sweep {}/{} ({}): best {}", it + 1, self.sweeps, phase.name(), js_number_to_string(best_c));
            self.log_msg(msg);
        }
        self.restore(&best);
    }
    /* Greedy Switching: benachbarte Items einer Liste tauschen */
    fn run_gs(&mut self, phase: Phase) {
        let mut guard = 0; let mut moved = true;
        while moved && guard < 30 {
            moved = false;
            for k in 0..self.l {
                for li in 0..self.lists[k].len() {
                    let cont = self.lists[k][li].0; let n = self.lists[k][li].1.len();
                    if !self.elig(cont, phase) || n < 2 { continue; }
                    for i in 0..n - 1 {
                        if phase == Phase::All && self.fast_swap {
                            if self.swap_delta(k, li, i) < 0 { self.lists[k][li].1.swap(i, i + 1); self.sync_row(k); moved = true; }
                            continue;
                        }
                        let before = self.local_cross_w(k, phase);
                        self.lists[k][li].1.swap(i, i + 1); self.sync_row(k);
                        if self.local_cross_w(k, phase) < before { moved = true; }
                        else { self.lists[k][li].1.swap(i, i + 1); self.sync_row(k); }
                    }
                }
            }
            guard += 1;
        }
    }

    /* Änderung des Optimierungsziels (Phase All) beim Tausch der benachbarten Items i, i+1 einer
       Liste in Zeile k — statt Tausch, Zeilen-Neuaufbau und Neuzählung beider Rinnen (seit v3.5.1).
       Nur Segment-Paare (a aus Item A, b aus Item B) an Zeile k ändern ihren Kreuzungsstatus: alle
       Ränge von A liegen vor denen von B, danach dahinter; die Reihenfolge zu allen übrigen Einträgen
       bleibt. Paar kreuzt vorher ⇔ o(a) > o(b), nachher ⇔ o(a) < o(b) (o = Rang am anderen Ende).
       Gewichte wie gap_w: Kante×Kante 1, Kante×Wand W_WALL (= 1), Wand×Wand 0. Nur bei fast_swap. */
    fn item_ents(&self, k: usize, it: Item) -> Vec<usize> {
        if it.b { return self.bundles[it.id].clone(); }
        if !it.g { return vec![it.id]; }
        let b = self.border(it.id); let mut v = vec![b.bl[k - b.a]]; self.emit(k, it.id as i64, &mut v); v.push(b.br[k - b.a]); v
    }
    fn swap_delta(&self, k: usize, li: usize, i: usize) -> i64 {
        let (a, b) = (self.lists[k][li].1[i], self.lists[k][li].1[i + 1]);
        let (ea, eb) = (self.item_ents(k, a), self.item_ents(k, b));
        let mut d = 0i64;
        for g in [k as i64 - 1, k as i64] {
            if g < 0 || g + 1 >= self.l as i64 { continue; }
            let up = g == k as i64;                                  // Zeile k = oberes Ende der Rinne
            let other = |si: usize, e: usize| -> Option<i64> { let s = &self.segs[si];
                if s.lay != g { return None; }
                if up { if s.u == e { Some(self.r_v(si)) } else { None } } else if s.v == e { Some(self.r_u(si)) } else { None } };
            let collect = |es: &[usize]| -> (Vec<i64>, Vec<i64>) { let (mut ed, mut wa) = (Vec::new(), Vec::new());
                for &e in es { for &si in &self.segs_of_ent[e] { if let Some(o) = other(si, e) { ed.push(o); } }
                               for &si in &self.wsegs_of_ent[e] { if let Some(o) = other(si, e) { wa.push(o); } } }
                (ed, wa) };
            let (ae, aw) = collect(&ea); let (mut be, mut bw) = collect(&eb);
            if (ae.is_empty() && aw.is_empty()) || (be.is_empty() && bw.is_empty()) { continue; }
            be.sort_unstable(); bw.sort_unstable();
            /* Σ_b ([o_a < o_b] − [o_a > o_b]) = #(o_b > o_a) − #(o_b < o_a) */
            let net = |sorted: &[i64], o: i64| -> i64 {
                let lt = sorted.partition_point(|&x| x < o) as i64; let le = sorted.partition_point(|&x| x <= o) as i64;
                (sorted.len() as i64 - le) - lt };
            for &o in &ae { d += net(&be, o) + net(&bw, o); }               // Kante×Kante, Kante×Wand
            for &o in &aw { d += net(&be, o); }                              // Wand×Kante
        }
        d
    }

    // ── Nachbarn / Kostenmatrix / OSCM-DP ──────────────────────────────
    fn item_nbs(&self, it: Item, k: usize, pred: bool, phase: Phase) -> Vec<(i64, i64)> {
        let mut out: Vec<(i64, i64)> = Vec::new();   // [Rang (pos·PK + Port), Kanten-Id]
        let es: &[usize] = if it.b { &self.bundles[it.id] } else if !it.g { std::slice::from_ref(&it.id) } else { &self.contained_at[k][it.id] };
        let (nb, side) = if pred { (&self.pred_e, &self.p_u) } else { (&self.succ_e, &self.p_v) }; // Port am Nachbar-Ende des Segments
        for &ei in es {
            let ns = &nb[ei];
            let t = self.top_of_ent[ei];
            for &(u, e) in ns {
                if phase == Phase::Loc && (t < 0 || self.top_of_ent[u] != t) { continue; }
                out.push((self.pos[u] * self.pk + if e >= 0 { side[e as usize] } else { 0 }, e));
            }
        }
        /* Block-Items tragen auch ihre Wände (bl/br-Ketten aller enthaltenen
           Rahmen, e = -1): so sieht die Kostenmatrix Wand-Kreuzungen und die
           DP vermeidet Rahmenseiten-Wechsel, wo sie nichts sparen. */
        if it.g {
            let k2 = if pred { k as i64 - 1 } else { k as i64 + 1 };
            for &g2 in &self.desc_g[it.id] {
                let b = match &self.ent.gBorder[g2] { Some(b) => b, None => continue };
                if k < b.a || k > b.b || k2 < b.a as i64 || k2 > b.b as i64 { continue; }
                let i = (k2 - b.a as i64) as usize;
                out.push((self.pos[b.bl[i]] * self.pk, -1)); out.push((self.pos[b.br[i]] * self.pk, -1));
            }
        }
        out
    }
    fn cross_mat(&self, nbs: &[Vec<(i64, i64)>]) -> Vec<f64> {
        let n = nbs.len(); let mut c = vec![0.0; n * n];
        /* Ganzzahlige Gewichte (alle Paare wiegen 1): c[u][v] = Zahl der Paare p > q — über sortierte
           Ränge per Zwei-Zeiger-Lauf in O(|u|+|v|) statt O(|u|·|v|); exakt dieselben Werte (seit v3.5.1) */
        if self.int_w {
            let sr: Vec<Vec<i64>> = nbs.iter().map(|l| { let mut r: Vec<i64> = l.iter().map(|x| x.0).collect(); r.sort_unstable(); r }).collect();
            for u in 0..n { for v in 0..n {
                if u == v { continue; }
                let (a, b) = (&sr[u], &sr[v]);
                let mut j = 0usize; let mut cnt: i64 = 0;
                for &p in a { while j < b.len() && b[j] < p { j += 1; } cnt += j as i64; }
                c[u * n + v] = cnt as f64;
            } }
            return c;
        }
        for u in 0..n { for v in 0..n {
            if u == v { continue; }
            let mut cnt = 0.0;
            for &(p, pe) in &nbs[u] { for &(q, qe) in &nbs[v] { if p > q { cnt += self.w_pair(pe, qe); } } }
            c[u * n + v] = cnt;
        } }
        c
    }
    /* OSCM-DP-Kern, O(2ⁿ·n): cost[v][S] = Σ_{u∈S} cM[u][v] per Lowbit-
       Rekursion in einem wiederverwendeten Puffer; optional mit Zulässig-
       keitsprüfung (Blockordnungs-Präzedenz). */
    /* Gleichstand-Regel (seit v2.3.0): unter gleich teuren Anordnungen bleibt
       die Ist-Ordnung — bei Gleichstand gewinnt der größte Index als letztes
       Element (rekursiv: die aktuelle Listenfolge). Bis v2.2.1 gewann der
       kleinste Index, d. h. gleich teure Teilfolgen wurden bei jedem Sweep
       umgekehrt; zusammen mit der Einfüge-Regel (unten) wanderten Dummy-
       Ketten, deren Segmente in dünn besetzten Rinnen nichts kreuzen, an den
       Zeilenanfang und blieben dort geparkt — 5000 px Umweg bei gleicher
       Kreuzungszahl (Befund ZgGross 1175→1187+, 250zg 1212→1220+).
       Umsetzung (seit v2.4.0): v läuft ABSTEIGEND, der erste Kandidat mit
       minimalem Wert gewinnt — das ist derselbe „größte Index" wie zuvor
       (aufsteigend mit ≤), aber die Schranke darf wieder bei Gleichstand
       abbrechen (≥): gleiche Wahl, deutlich weniger Summierarbeit. Sind alle
       Kandidaten unerreichbar (∞), wird wie zuvor der größte zulässige Index
       notiert. bMask: Teilmengen, deren Block-Anteil kein zulässiges Präfix
       der Familienordnung ist (dpOk), sind unerreichbar und werden nur als ∞
       markiert — die Rückverfolgung aus der Vollmenge betritt sie nie. */
    /// allow: (bRank, blockMask, prefixMask) — Präzedenz; None = frei
    fn oscm_core(&mut self, cm: &[f64], n: usize, allow: Option<(&[i64], u32, &[u32])>, b_mask: Option<u32>) -> Vec<usize> {
        let full = 1usize << n;
        for v in 0..n { for u in 0..n { self.dp_col[v * n + u] = cm[u * n + v]; } }
        self.dp_val[0] = 0.0; for x in &mut self.dp_pick[..full] { *x = -1; }
        for s in 1..full {
            if let Some(bm) = b_mask { if bm != 0 && self.dp_ok[s & bm as usize] == 0 { self.dp_val[s] = f64::INFINITY; continue; } }
            let mut best_val = f64::INFINITY; let mut best_v: i64 = -1; let mut first_v: i64 = -1;
            for v in (0..n).rev() {
                if (s >> v) & 1 == 0 { continue; }
                if let Some((br, bm, pm)) = allow { if !(br[v] < 0 || (s as u32 & bm) == pm[v]) { continue; } }
                if first_v < 0 { first_v = v as i64; }
                let mut val = self.dp_val[s ^ (1 << v)];
                if val >= best_val { continue; }       // Restkosten ≥ 0 ⇒ Schranke (Gleichstand: der größere Index hat schon gewonnen)
                let base = v * n;
                let mut r = s ^ (1 << v);
                while r != 0 {
                    val += self.dp_col[base + self.dp_bit[r & r.wrapping_neg()]];
                    if val >= best_val { break; }
                    r &= r - 1;
                }
                if val < best_val { best_val = val; best_v = v as i64; }
            }
            if best_v < 0 { best_v = first_v; }                        // alle ∞: wie bisher der größte zulässige Index
            self.dp_val[s] = best_val; self.dp_pick[s] = best_v as i32; // bestV<0: Teilmenge unter Präzedenz unerreichbar
        }
        let mut out = Vec::with_capacity(n);
        let mut s = full - 1;
        while s > 0 { let v = self.dp_pick[s]; assert!(v >= 0, "DP: unerreichbare Teilmenge in der Rückverfolgung"); out.push(v as usize); s ^= 1 << v; }
        out.reverse();
        out
    }
    fn oscm_idx(&mut self, cm: &[f64], n: usize) -> Vec<usize> { self.oscm_core(cm, n, None, None) }
    /* 2-Opt auf der Matrix: benachbarte Positionen tauschen, solange der
       Paar-Beitrag sinkt — hebt die Greedy-Insertion nahe an die DP heran.
       lock verbietet den Tausch bestimmter Paare (Blockordnung). */
    fn seq2opt(seq: &mut Vec<usize>, cm: &[f64], n: usize, lock: Option<&[Item]>) {
        let mut guard = 0; let mut moved = true;
        while moved && guard < 20 {
            moved = false;
            for i in 0..seq.len().saturating_sub(1) {
                let (a, b) = (seq[i], seq[i + 1]);
                if let Some(l) = lock { if l[a].g && l[b].g { continue; } }
                if cm[b * n + a] < cm[a * n + b] { seq[i] = b; seq[i + 1] = a; moved = true; }
            }
            guard += 1;
        }
    }
    /* Greedy-Einfügen eines Items an die günstigste Lücke. Gleichstand: die
       hinterste Lücke — die Items kommen in Barycenter-Reihenfolge, jedes
       neue hat den größten Schlüssel, Anhängen ist die schlüsseltreue Wahl.
       Bis v2.2.1 gewann die vorderste Lücke: ein Item ohne kreuzende Paare
       landete stets ganz links (Ursache der geparkten Ketten, s. oscmCore). */
    fn insert_at(cm: &[f64], n: usize, seq: &mut Vec<usize>, v: usize, int_w: bool) {
        /* Ganzzahlige Kosten (seit v3.5.1): Lücke p kostet Σ_{q<p} cm[q][v] + Σ_{q≥p} cm[v][q] — beim
           Schritt p → p+1 wechselt nur seq[p] die Seite. Laufende Summe in O(len) statt O(len²);
           exakt (ganzzahlige f64), gleiche Gleichstand-Regel (≤ → hinterste Lücke). */
        if int_w {
            let mut cc = 0.0f64; for &q in seq.iter() { cc += cm[v * n + q]; }
            let mut bp = 0usize; let mut bc = cc;
            for p in 1..=seq.len() { let x = seq[p - 1]; cc += cm[x * n + v] - cm[v * n + x]; if cc <= bc { bc = cc; bp = p; } }
            seq.insert(bp, v);
            return;
        }
        let mut bp = 0; let mut bc = f64::INFINITY;
        for p in 0..=seq.len() {
            let mut cc = 0.0;
            for q in 0..seq.len() { cc += if q < p { cm[seq[q] * n + v] } else { cm[v * n + seq[q]] }; }
            if cc <= bc { bc = cc; bp = p; }
        }
        seq.insert(bp, v);
    }
    /* Einfüge-Regel bei Gleichstand: die hinterste gleich teure Lücke. Die
       Items kommen in Barycenter-Reihenfolge — jedes neue hat den größten
       Schlüssel, Anhängen ist die schlüsseltreue Wahl. Bis v2.2.1 gewann die
       vorderste Lücke: ein Item ohne kreuzende Paare landete stets ganz
       links (Ursache der geparkten Ketten, s. o.). */
    fn insert_idx(cm: &[f64], nbs: &[Vec<(i64, i64)>], int_w: bool) -> Vec<usize> {
        let n = nbs.len();
        /* Bary-Schlüssel ohne Wand-Einträge (e = -1): die eigenen Border-
           Positionen würden einen Block an seinem alten Platz verankern */
        let bk: Vec<f64> = (0..n).map(|i| {
            let ps: Vec<f64> = nbs[i].iter().filter(|x| x.1 != -1).map(|x| x.0 as f64).collect();
            let b = bary_key(&ps); if b < 0.0 { i as f64 } else { b }
        }).collect();
        let mut idx: Vec<usize> = (0..n).collect();
        idx.sort_by(|&a, &b| bk[a].partial_cmp(&bk[b]).expect("insertIdx: NaN").then(a.cmp(&b)));
        let mut seq = Vec::new();
        for &v in &idx { Self::insert_at(cm, n, &mut seq, v, int_w); }
        Self::seq2opt(&mut seq, cm, n, None);
        seq
    }
    fn run_matrix(&mut self, phase: Phase, exact: Exact) {
        let mut best = self.snap(); let mut best_c = self.score(phase);
        let mut dirty = Dirty::new(self.l);
        for it in 0..self.sweeps {
            let mut cyc = false;
            for d in 0..2 {
                let pred = d == 0;
                let ks: Vec<usize> = if pred { (0..self.l).collect() } else { (0..self.l).rev().collect() };
                let mut pass_changed = false;
                for &k in &ks {
                    if !dirty.needs(k, d, self.l) { continue; }
                    let mut row_changed = false;
                    for li in 0..self.lists[k].len() {
                        let cont = self.lists[k][li].0;
                        if !self.elig(cont, phase) || self.lists[k][li].1.len() < 2 { continue; }
                        let list = self.lists[k][li].1.clone();
                        let nbs: Vec<Vec<(i64, i64)>> = list.iter().map(|&it| self.item_nbs(it, k, pred, phase)).collect();
                        let seq: Vec<usize> =
                            if (exact == Exact::Yes && list.len() <= 16) || (exact == Exact::Auto && list.len() <= EXCAP) {
                                let cm = self.cross_mat(&nbs); self.oscm_idx(&cm, list.len())
                            } else if exact == Exact::Yes {                 // zu breit für 2^k — Median
                                self.ex_wide = self.ex_wide.max(list.len());
                                let mut tmp: Vec<(usize, f64)> = (0..list.len()).map(|i| {
                                    let ps: Vec<f64> = nbs[i].iter().filter(|y| y.1 != -1).map(|y| y.0 as f64).collect();
                                    let x = median_key(&ps); (i, if x < 0.0 { i as f64 } else { x })
                                }).collect();
                                tmp.sort_by(|a, b| a.1.partial_cmp(&b.1).expect("ex: NaN").then(a.0.cmp(&b.0)));
                                tmp.into_iter().map(|x| x.0).collect()
                            } else { let cm = self.cross_mat(&nbs); Self::insert_idx(&cm, &nbs, self.int_w) }; // gi — oder auto > 16
                        if seq.iter().enumerate().all(|(i, &v)| v == i) { continue; }
                        self.lists[k][li].1 = seq.iter().map(|&i| list[i]).collect();
                        self.sync_row(k); row_changed = true;
                    }
                    dirty.solved(k, d);
                    if row_changed { dirty.changed(k); pass_changed = true; }
                }
                if pass_changed {
                    cyc = true;
                    let c = self.score(phase);
                    if c < best_c { best_c = c; best = self.snap(); }
                }
            }
            let msg = format!("  Matrix-Sweep {}/{} ({}{}): best {}{}", it + 1, self.sweeps, phase.name(),
                if exact == Exact::Yes { ", exakt" } else { "" }, js_number_to_string(best_c), if cyc { "" } else { " — Fixpunkt" });
            self.log_msg(msg);
            if !cyc { break; }
        }
        self.restore(&best);
    }

    /* Simulated Annealing über die zulässigen Listen */
    fn run_sa(&mut self, phase: Phase) {
        let mut rnd: f64 = 20260812.0;
        let mut elig_lists: Vec<(usize, usize)> = Vec::new();
        for k in 0..self.l { for li in 0..self.lists[k].len() {
            if self.elig(self.lists[k][li].0, phase) && self.lists[k][li].1.len() >= 2 { elig_lists.push((k, li)); }
        } }
        if elig_lists.is_empty() { return; }
        let mut c = self.score(phase); let mut best = self.snap(); let mut best_c = c;
        for s in 0..self.sa_steps {
            let t = self.sa_t0 * (1.0 - s as f64 / self.sa_steps as f64) + 1e-3;
            let (k, li) = elig_lists[rand_idx(next_rand(&mut rnd), elig_lists.len())];
            let n = self.lists[k][li].1.len();
            let i = rand_idx(next_rand(&mut rnd), n); let j = rand_idx(next_rand(&mut rnd), n);
            if i == j { continue; }
            let before = self.local_cross_w(k, phase);
            self.lists[k][li].1.swap(i, j); self.sync_row(k);
            let d = self.local_cross_w(k, phase) - before;
            // `d<=0 || rand()<Math.exp(-d/T)` — rand() wird nur bei d>0 gezogen (Kurzschluss)
            if d <= 0.0 || next_rand(&mut rnd) < exp(-d / t) {
                c += d;
                if c < best_c { best_c = c; best = self.snap(); }
            } else { self.lists[k][li].1.swap(i, j); self.sync_row(k); }
        }
        self.restore(&best);
    }

    /* mm = Verfahren dieser Phase (lokal: o.method, global: methodG);
       'matrix' = Matrix-Sweeps mit exakter DP bis EXCAP Items, sonst Greedy
       Insertion — das bisherige, weiterhin voreingestellte Montage-Verfahren */
    fn run_method(&mut self, phase: Phase, mm: &str) {
        self.meth = mm.to_string();
        match mm {
            "bary" | "med" | "cons" => self.run_sort(phase),
            "gs" => self.run_gs(phase),
            "gi" => self.run_matrix(phase, Exact::No),
            "ex" => self.run_matrix(phase, Exact::Yes),
            "matrix" => self.run_matrix(phase, Exact::Auto),
            "sa" => self.run_sa(phase),
            _ => {}
        }
        self.meth = self.method.clone();
    }

    /* Diagnose (verbose): Listengrößen und Bündel-Potenzial auf dem Stand nach Phase global.
       Benachbarte Dummies einer Liste gelten als Geschwister (sib), wenn ihre Kanten dieselbe
       Quelle oder dasselbe Ziel haben, als parallel (par), wenn ihre Vorgänger- und Nachfolger-
       Einträge in den Nachbarzeilen gleich oder direkt benachbart sind. n' = Listengröße mit je
       einem Item pro Lauf. Σn² nur über Listen > EXCAP (Insertion, O(n²)). */
    fn diag_lists(&self) -> String {
        let one = |v: &Vec<(usize, i64)>| -> Option<usize> { if v.len() == 1 { Some(v[0].0) } else { None } };
        let adj = |a: Option<usize>, b: Option<usize>| -> bool { match (a, b) { (Some(x), Some(y)) => (self.pos[y] - self.pos[x]).abs() <= 1, _ => false } };
        let (mut nl, mut nbig, mut nmax) = (0usize, 0usize, 0usize);
        let (mut sq, mut sq_sib, mut sq_par) = (0f64, 0f64, 0f64);
        let (mut nd, mut d_sib, mut d_par) = (0usize, 0usize, 0usize);
        for k in 0..self.l { for (_, list) in &self.lists[k] {
            let n = list.len(); nl += 1; nmax = nmax.max(n);
            let mut red = [0usize; 2]; let mut run = [1usize; 2];
            for i in 0..n {
                let it = list[i];
                if !it.g && self.ents[it.id].kind == "d" { nd += 1; }
                let pair = if i == 0 { [false, false] } else {
                    let a = list[i - 1];
                    if a.g || it.g || self.ents[a.id].kind != "d" || self.ents[it.id].kind != "d" { [false, false] } else {
                        let (ea, eb) = (self.c.vE[self.ents[a.id].e.unwrap()], self.c.vE[self.ents[it.id].e.unwrap()]);
                        let sib = ea[0] == eb[0] || ea[1] == eb[1];
                        let par = adj(one(&self.pred_e[a.id]), one(&self.pred_e[it.id])) && adj(one(&self.succ_e[a.id]), one(&self.succ_e[it.id]));
                        [sib, sib || par]
                    } };
                for t in 0..2 {
                    if pair[t] { red[t] += 1; run[t] += 1; }
                    else { if run[t] >= 2 { if t == 0 { d_sib += run[t]; } else { d_par += run[t]; } } run[t] = 1; }
                }
            }
            for t in 0..2 { if run[t] >= 2 { if t == 0 { d_sib += run[t]; } else { d_par += run[t]; } } }
            if n > EXCAP { nbig += 1; sq += (n * n) as f64; sq_sib += ((n - red[0]) * (n - red[0])) as f64; sq_par += ((n - red[1]) * (n - red[1])) as f64; }
        } }
        format!(" Diagnose Listen: {} Listen, {} > {} Items, max {} · Dummies {} · in Geschwister-Läufen {} · in Parallel-Läufen (inkl. Geschw.) {} · Σn² (Listen > {}) {:.3e} → sib {:.3e} · par {:.3e}",
            nl, nbig, EXCAP, nmax, nd, d_sib, d_par, EXCAP, sq, sq_sib, sq_par)
    }

    /* Bündel-Kriterium für zwei benachbarte Items einer Liste (wie diag_lists): beide lose
       Dummies; sib = gleiche Quell- oder Zielklasse; par zusätzlich: Vorgänger und Nachfolger
       (je genau einer) stehen gleich oder direkt nebeneinander */
    fn bundle_pair(&self, a: Item, b: Item, par: bool) -> bool {
        if a.g || b.g || a.b || b.b || self.ents[a.id].kind != "d" || self.ents[b.id].kind != "d" { return false; }
        let (ea, eb) = (self.c.vE[self.ents[a.id].e.unwrap()], self.c.vE[self.ents[b.id].e.unwrap()]);
        if ea[0] == eb[0] || ea[1] == eb[1] { return true; }
        if !par { return false; }
        let adj = |x: &Vec<(usize, i64)>, y: &Vec<(usize, i64)>| x.len() == 1 && y.len() == 1 && (self.pos[y[0].0] - self.pos[x[0].0]).abs() <= 1;
        adj(&self.pred_e[a.id], &self.pred_e[b.id]) && adj(&self.succ_e[a.id], &self.succ_e[b.id])
    }
    /// Option ordBundle: maximale Läufe benachbarter bündelbarer Dummies je Liste → ein Item.
    /// Liefert (Bündel, gebündelte Dummies). Die Zeilenfolge (assemble) bleibt unverändert.
    fn form_bundles(&mut self, par: bool) -> (usize, usize) {
        let mut nd = 0;
        for k in 0..self.l { for li in 0..self.lists[k].len() {
            let list = self.lists[k][li].1.clone();
            if list.len() < 2 { continue; }
            let mut out: Vec<Item> = Vec::with_capacity(list.len());
            let mut i = 0;
            while i < list.len() {
                let mut j = i + 1;
                while j < list.len() && self.bundle_pair(list[j - 1], list[j], par) { j += 1; }
                if j - i >= 2 {
                    out.push(Item { g: false, b: true, id: self.bundles.len() });
                    self.bundles.push(list[i..j].iter().map(|it| it.id).collect());
                    nd += j - i;
                } else { out.push(list[i]); }
                i = j;
            }
            self.lists[k][li].1 = out;
        } }
        if self.fast_swap && !self.bundles.is_empty() { self.build_cgap(); }
        (self.bundles.len(), nd)
    }
    /* Komprimierte Rinnen: führen die Segmente der Mitglieder a_i … a_j eines Bündels A (Zeile g)
       auf aufeinanderfolgende Mitglieder b_m … b_m+(j−i) EINES Bündels B (Zeile g+1), liegen sie an
       beiden Enden lückenlos und gleich geordnet (Bündel sind atomar, assemble gibt sie zusammen-
       hängend aus). Untereinander kreuzen sie nicht, jedes fremde Segment kreuzt alle oder keines —
       sie zählen als EIN Segment mit Gewicht (j−i+1). Die Zählung bleibt exakt (ganzzahlig). */
    fn build_cgap(&mut self) {
        let ne = self.ents.len();
        let mut b_of = vec![(usize::MAX, 0usize); ne];
        for (bi, m) in self.bundles.iter().enumerate() { for (i, &d) in m.iter().enumerate() { b_of[d] = (bi, i); } }
        let gaps = self.edge_segs_by_gap.len();
        let mut cg: Vec<Vec<(usize, i64)>> = (0..gaps).map(|_| Vec::new()).collect();
        let mut used = vec![false; self.segs.len()];
        for m in &self.bundles {
            let g = self.ents[m[0]].lay; if g >= gaps { continue; }
            // je Mitglied sein (einziges) abgehendes Kanten-Segment in Rinne g
            let out: Vec<Option<usize>> = m.iter().map(|&a| {
                let v: Vec<usize> = self.segs_of_ent[a].iter().copied().filter(|&si| self.segs[si].u == a && self.segs[si].lay == g as i64).collect();
                if v.len() == 1 { Some(v[0]) } else { None } }).collect();
            let mut i = 0;
            while i < m.len() {
                let si = match out[i] { Some(s) => s, None => { i += 1; continue; } };
                let (bb, bi0) = b_of[self.segs[si].v];
                let mut j = i + 1;
                if bb != usize::MAX {
                    while j < m.len() { match out[j] { Some(sj) => { let (b2, i2) = b_of[self.segs[sj].v]; if b2 == bb && i2 == bi0 + (j - i) { j += 1; } else { break; } } None => break } }
                }
                if j - i >= 2 { cg[g].push((si, (j - i) as i64)); for x in i..j { used[out[x].unwrap()] = true; } }
                i = j;
            }
        }
        for g in 0..gaps { for &si in &self.edge_segs_by_gap[g] { if !used[si] { cg[g].push((si, 1)); } } }
        self.cgap = cg;
    }
    /* Gewichtete Inversionszählung (seit v3.6.1): Punkte (Rang oben, Rang unten, Wand?, Gewicht); ein
       Paar zählt, wenn es sich echt kreuzt (Ränge oben und unten strikt gegenläufig), mit
       w_i·w_j·(ee | ew | ww) je nach Art. Sortierung nach Rang oben, Fenwick-Bäume über den
       komprimierten Rang unten je Art — O(n log n) statt der Paarschleife, exakt dieselbe Summe. */
    fn inv_w(pts: &mut [(i64, i64, bool, i64)], ee: i64, ew: i64, ww: i64) -> i64 {
        let n = pts.len(); if n < 2 { return 0; }
        let mut vs: Vec<i64> = pts.iter().map(|p| p.1).collect(); vs.sort_unstable(); vs.dedup();
        let m = vs.len();
        let mut fe = vec![0i64; m + 1]; let mut fw = vec![0i64; m + 1];
        let (mut te, mut tw) = (0i64, 0i64);                       // eingefügte Gewichte je Art
        pts.sort_unstable_by_key(|p| p.0);
        let pre = |f: &Vec<i64>, mut i: usize| -> i64 { let mut q = 0; while i > 0 { q += f[i]; i -= i & i.wrapping_neg(); } q };
        let mut t = 0i64; let mut s = 0;
        while s < n {
            let mut e = s; while e < n && pts[e].0 == pts[s].0 { e += 1; }
            for x in s..e {
                let r = vs.partition_point(|&v| v <= pts[x].1);      // Zahl der Werte ≤ rv
                let ge = te - pre(&fe, r); let gw = tw - pre(&fw, r); // bereits eingefügt mit größerem Rang unten
                let w = pts[x].3;
                if pts[x].2 { t += w * (ew * ge + ww * gw); } else { t += w * (ee * ge + ew * gw); }
            }
            for x in s..e {
                let mut i = vs.partition_point(|&v| v < pts[x].1) + 1;
                let f = if pts[x].2 { &mut fw } else { &mut fe };
                while i <= m { f[i] += pts[x].3; i += i & i.wrapping_neg(); }
                if pts[x].2 { tw += pts[x].3; } else { te += pts[x].3; }
            }
            s = e;
        }
        t
    }
    /* gap_cross_fast auf komprimierter Rinne (Gewichte): Σ w_a·w_b über kreuzende Paare */
    fn gap_cross_cmp(&self, g: usize) -> i64 {
        let list = &self.cgap[g]; let n = list.len();
        if n < 2 { return 0; }
        let mut r: Vec<(i64, i64, i64)> = list.iter().map(|&(si, w)| (self.r_u(si), self.r_v(si), w)).collect();
        r.sort_unstable_by(|a, b| a.0.cmp(&b.0));
        let nv = (self.order[g + 1].len() as i64 * self.pk) as usize;
        let mut bit = vec![0i64; nv + 2];
        let (mut t, mut placed) = (0i64, 0i64);
        let mut s = 0;
        while s < n {
            let mut e = s; while e < n && r[e].0 == r[s].0 { e += 1; }
            for x in s..e { let mut q = 0i64; let mut i = (r[x].1 + 1) as usize; while i > 0 { q += bit[i]; i -= i & i.wrapping_neg(); } t += r[x].2 * (placed - q); }
            for x in s..e { let mut i = (r[x].1 + 1) as usize; while i <= nv + 1 { bit[i] += r[x].2; i += i & i.wrapping_neg(); } placed += r[x].2; }
            s = e;
        }
        t
    }
    fn gap_wall_cross_cmp(&self, g: usize) -> i64 {
        let walls = &self.wall_segs_by_gap[g];
        if walls.is_empty() { return 0; }
        if self.fast_swap {
            let mut pts: Vec<(i64, i64, bool, i64)> = self.cgap[g].iter().map(|&(s, w)| (self.r_u(s), self.r_v(s), false, w)).collect();
            for &w in walls { pts.push((self.r_u(w), self.r_v(w), true, 1)); }
            return Self::inv_w(&mut pts, 0, 1, 0);
        }
        let mut t = 0i64;
        for &w in walls { let (wu, wv) = (self.r_u(w), self.r_v(w));
            for &(s, ws) in &self.cgap[g] { if (self.r_u(s) - wu) * (self.r_v(s) - wv) < 0 { t += ws; } } }
        t
    }
    /// Bündel wieder in Einzel-Dummies auflösen (Zeilenfolge unverändert)
    fn dissolve_bundles(&mut self) {
        if self.bundles.is_empty() { return; }
        for k in 0..self.l { for li in 0..self.lists[k].len() {
            if !self.lists[k][li].1.iter().any(|it| it.b) { continue; }
            let mut out = Vec::new();
            for &it in &self.lists[k][li].1 {
                if it.b { for &d in &self.bundles[it.id] { out.push(Item { g: false, b: false, id: d }); } } else { out.push(it); }
            }
            self.lists[k][li].1 = out;
        } }
        self.bundles.clear(); self.cgap.clear();
        self.sync_all();
    }

    // ── Familien-Blockordnung ──────────────────────────────────────────
    fn fam_sync(&mut self, fi: usize) { for i in 0..self.fam_of[fi].1.len() { let gi = self.fam_of[fi].1[i]; self.fam_rank[gi] = i as i64; } }
    /* Blockordnung einer Familie in allen Ebenen durchsetzen: nur die
       Block-Items einer Liste werden untereinander sortiert, lose Items
       behalten ihre Plätze. */
    fn apply_fam(&mut self, fi: usize) {
        let cont = self.fam_of[fi].0;
        for k in 0..self.l {
            let li = match self.list_at(k, cont) { Some(li) => li, None => continue };
            let list = &self.lists[k][li].1;
            let idx: Vec<usize> = list.iter().enumerate().filter(|(_, it)| it.g).map(|(i, _)| i).collect();
            if idx.len() < 2 { continue; }
            let mut sorted: Vec<Item> = idx.iter().map(|&i| list[i]).collect();
            sorted.sort_by_key(|it| self.fam_rank[it.id]);
            let mut same = true; for (x, &i) in idx.iter().enumerate() { if list[i] != sorted[x] { same = false; } }
            if same { continue; }
            let list = &mut self.lists[k][li].1;
            for (x, &i) in idx.iter().enumerate() { list[i] = sorted[x]; }
            self.sync_row(k);
        }
    }
    /* Startordnung je Familie: mittlere Position der Gruppen-Klassen */
    fn init_fam(&mut self) {
        for fi in 0..self.fam_of.len() {
            let mut keyed: Vec<(usize, f64)> = self.fam_of[fi].1.iter().map(|&gi| {
                let mut s = 0i64; let mut n = 0i64;
                for &v in self.ent.gAll[gi].iter() { s += self.pos[self.ent.entOfV[v]]; n += 1; }
                (gi, if n != 0 { s as f64 / n as f64 } else { 0.0 }) }).collect();
            keyed.sort_by(|a, b| a.1.partial_cmp(&b.1).expect("initFam: NaN"));
            self.fam_of[fi].1 = keyed.into_iter().map(|x| x.0).collect();
            self.fam_sync(fi); self.apply_fam(fi);
        }
    }
    /* Rinnen, auf die eine Umsortierung der Familie wirken kann */
    fn fam_gaps(&self, fi: usize) -> Vec<usize> {
        let cont = self.fam_of[fi].0; let mut gs: Vec<usize> = Vec::new();
        for k in 0..self.l {
            let li = match self.list_at(k, cont) { Some(li) => li, None => continue };
            let nb = self.lists[k][li].1.iter().filter(|it| it.g).count();
            if nb >= 2 { if k > 0 && !gs.contains(&(k - 1)) { gs.push(k - 1); } if k < self.l - 1 && !gs.contains(&k) { gs.push(k); } }
        }
        gs
    }
    fn sum_gaps_w(&mut self, gs: &[usize]) -> f64 { let mut t = 0.0; for &g in gs { t += self.gap_w(g); } t }
    fn fam_place(&mut self, fi: usize, gi: usize, from: usize, to: usize) {
        self.fam_of[fi].1.remove(from); self.fam_of[fi].1.insert(to, gi);
        self.fam_sync(fi); self.apply_fam(fi);
    }
    /* Or-Opt auf der Familienordnung: exakte, rinnen-lokale Bewertung */
    /* ── Inkrementeller Or-Opt (seit v3.6.1, Ergebnis identisch) ──────────
       Statt jede Zielposition p per fam_place (alle Ebenen umsortieren, Zeilen neu aufbauen, Rinnen
       neu zählen) zu bewerten, wandert der Block schrittweise über seine Familien-Nachbarn. Ein
       Schritt vertauscht zwei in der Familienordnung benachbarte Blöcke X|Y in jeder Ebene, in der
       beide stehen: dort sind sie auch in der Liste benachbart (nur lose Items dazwischen), die
       Zeile wird zu [Y][Mitte][X]. Nur Paare, deren Enden in dieser Zeile beide im vertauschten
       Abschnitt liegen, können ihren Kreuzungsstatus ändern — ihre Kreuzungen werden vorher und
       nachher gezählt (inv_w), die Differenz geht in den Rinnen-Cache. Kosten je Position = Summe wie
       sum_gaps_w; Auswahl und Gleichstandsregel wie fam_or_opt. Voraussetzung fast_swap. */
    /* Zieländerung beim Tausch [X][M][Y] → [Y][M][X] in Zeile k, direkt: nur Paare aus verschiedenen
       Gruppen (X|M, X|Y, M|Y) kehren ihre Reihenfolge in Zeile k um; je Paar (a links, b rechts)
       Δ = sign(o_b − o_a) mit o = Rang am anderen Ende (wie swap_delta). Gewichte Kante×Kante 1,
       Kante×Wand W_WALL, Wand×Wand 0. Liefert (Δ Rinne k−1, Δ Rinne k). */
    fn sect_delta(&self, k: usize, xs: usize, xe: usize, ys: usize, ye: usize) -> (i64, i64) {
        let mut res = (0i64, 0i64);
        for (gi, up) in [(k as i64 - 1, false), (k as i64, true)] {
            if gi < 0 || gi + 1 >= self.l as i64 { continue; }
            let grab = |a: usize, b: usize| -> (Vec<i64>, Vec<i64>) {
                let (mut ed, mut wa) = (Vec::new(), Vec::new());
                if a > b { return (ed, wa); }
                for &e in &self.order[k][a..=b] {
                    for &si in &self.segs_of_ent[e] { let s = &self.segs[si];
                        if s.lay == gi && (if up { s.u == e } else { s.v == e }) { ed.push(if up { self.r_v(si) } else { self.r_u(si) }); } }
                    for &si in &self.wsegs_of_ent[e] { let s = &self.segs[si];
                        if s.lay == gi && (if up { s.u == e } else { s.v == e }) { wa.push(if up { self.r_v(si) } else { self.r_u(si) }); } }
                }
                ed.sort_unstable(); wa.sort_unstable(); (ed, wa)
            };
            let gx = grab(xs, xe); let gm = if ys > 0 { grab(xe + 1, ys - 1) } else { (Vec::new(), Vec::new()) }; let gy = grab(ys, ye);
            /* Σ_{a∈A, b∈B} sign(o_b − o_a), B sortiert */
            let net = |a: &[i64], b: &[i64]| -> i64 { let mut t = 0i64;
                for &o in a { let lt = b.partition_point(|&x| x < o) as i64; let le = b.partition_point(|&x| x <= o) as i64; t += (b.len() as i64 - le) - lt; } t };
            let pair = |a: &(Vec<i64>, Vec<i64>), b: &(Vec<i64>, Vec<i64>)| -> i64 {
                net(&a.0, &b.0) + W_WALL as i64 * (net(&a.0, &b.1) + net(&a.1, &b.0)) };
            let d = pair(&gx, &gm) + pair(&gx, &gy) + pair(&gm, &gy);
            if up { res.1 = d; } else { res.0 = d; }
        }
        res
    }
    /// Blöcke x (links) und y (rechts, Familien-Nachbar) in allen gemeinsamen Ebenen tauschen;
    /// mit `count` Rückgabe der Änderung des Ziels (Rinnen-Cache wird nachgeführt), sonst 0.
    fn fam_swap_step(&mut self, fi: usize, x: usize, y: usize, rows: &JsMap<usize, Vec<usize>>, count: bool) -> i64 {
        let cont = self.fam_of[fi].0;
        let (rx, ry) = (rows.get(&x).unwrap(), rows.get(&y).unwrap());
        let mut both: Vec<usize> = Vec::new();
        let (mut i, mut j) = (0, 0);
        while i < rx.len() && j < ry.len() { if rx[i] == ry[j] { both.push(rx[i]); i += 1; j += 1; } else if rx[i] < ry[j] { i += 1; } else { j += 1; } }
        let mut tot = 0i64;
        for k in both {
            let li = self.list_at(k, cont).unwrap();
            let list = &self.lists[k][li].1;
            let ix = list.iter().position(|it| it.g && it.id == x).unwrap();
            let iy = list.iter().position(|it| it.g && it.id == y).unwrap();
            assert!(ix < iy, "Or-Opt: Blockordnung in Ebene {} verletzt", k);
            let (bx, by) = (self.border(x), self.border(y));
            let (xs, xe) = (self.pos[bx.bl[k - bx.a]] as usize, self.pos[bx.br[k - bx.a]] as usize);
            let (ys, ye) = (self.pos[by.bl[k - by.a]] as usize, self.pos[by.br[k - by.a]] as usize);
            let dd = if count { self.sect_delta(k, xs, xe, ys, ye) } else { (0, 0) };
            self.lists[k][li].1.swap(ix, iy);
            let mut nw: Vec<usize> = Vec::with_capacity(ye - xs + 1);
            nw.extend_from_slice(&self.order[k][ys..=ye]); nw.extend_from_slice(&self.order[k][xe + 1..ys]); nw.extend_from_slice(&self.order[k][xs..=xe]);
            for (o, &e) in nw.iter().enumerate() { self.pos[e] = (xs + o) as i64; }
            self.order[k][xs..=ye].copy_from_slice(&nw);
            if count {
                for (g, d) in [(k as i64 - 1, dd.0), (k as i64, dd.1)] {
                    if g < 0 || g + 1 >= self.l as i64 || d == 0 { continue; }
                    let c = &mut self.gw_cache[g as usize]; if !c.is_nan() { *c += d as f64; }
                    tot += d;
                }
            }
        }
        let fo = &mut self.fam_of[fi].1;
        let (px, py) = (fo.iter().position(|&g| g == x).unwrap(), fo.iter().position(|&g| g == y).unwrap());
        fo.swap(px, py); self.fam_rank[x] = py as i64; self.fam_rank[y] = px as i64;
        tot
    }
    fn fam_or_opt_inc(&mut self) {
        for fi in 0..self.fam_of.len() {
            if self.fam_of[fi].1.len() < 2 { continue; }
            let gaps = self.fam_gaps(fi);
            if gaps.is_empty() { continue; }
            let cont = self.fam_of[fi].0;
            let mut rows: JsMap<usize, Vec<usize>> = JsMap::new();
            for &gi in &self.fam_of[fi].1 { rows.set(gi, Vec::new()); }
            for k in 0..self.l { if let Some(li) = self.list_at(k, cont) {
                for it in &self.lists[k][li].1 { if it.g { if let Some(v) = rows.get_mut(&it.id) { v.push(k); } } } } }
            /* Nach restore (Trajektorie B, bester Stand) können Listen und Familienordnung auseinander
               liegen: fam_of wird nicht mitgesichert. fam_or_opt glich das bei der ersten Probe-
               Platzierung über apply_fam an — Ausgangswert des ersten Blocks ist darum der Stand
               VOR dem Angleichen, alle Positionskosten danach (wie dort). */
            let mut first: Option<f64> = Some(self.sum_gaps_w(&gaps));
            self.apply_fam(fi);
            let mut guard = 0; let mut moved = true;
            while moved && guard < 10 {
                moved = false;
                let gis = self.fam_of[fi].1.clone();
                for &gi in &gis {
                    let cur = self.fam_of[fi].1.iter().position(|&x| x == gi).unwrap();
                    let base = self.sum_gaps_w(&gaps);
                    let start = first.take().unwrap_or(base);
                    let saved: Vec<f64> = gaps.iter().map(|&g| self.gw_cache[g]).collect();
                    let n = self.fam_of[fi].1.len();
                    let mut cost = vec![0.0f64; n];
                    let mut acc = 0i64;
                    for p in (0..cur).rev() {                          // nach links
                        let x = self.fam_of[fi].1[p];
                        acc += self.fam_swap_step(fi, x, gi, &rows, true); cost[p] = base + acc as f64;
                    }
                    for p in 0..cur { let y = self.fam_of[fi].1[p + 1]; self.fam_swap_step(fi, gi, y, &rows, false); }
                    acc = 0;
                    for p in cur + 1..n {                              // nach rechts
                        let y = self.fam_of[fi].1[p];
                        acc += self.fam_swap_step(fi, gi, y, &rows, true); cost[p] = base + acc as f64;
                    }
                    for p in (cur + 1..n).rev() { let x = self.fam_of[fi].1[p - 1]; self.fam_swap_step(fi, x, gi, &rows, false); }
                    for (q, &g) in gaps.iter().enumerate() { self.gw_cache[g] = saved[q]; }
                    let mut best_c = start; let mut best_p = cur;
                    for p in 0..n { if p == cur { continue; } if cost[p] < best_c - 1e-9 { best_c = cost[p]; best_p = p; } }
                    if best_p != cur { self.fam_place(fi, gi, cur, best_p); moved = true; }
                }
                guard += 1;
            }
        }
    }
    fn fam_or_opt(&mut self) {
        if self.fast_swap { return self.fam_or_opt_inc(); }
        for fi in 0..self.fam_of.len() {
            if self.fam_of[fi].1.len() < 2 { continue; }
            let gaps = self.fam_gaps(fi);
            if gaps.is_empty() { continue; }
            let mut guard = 0; let mut moved = true;
            while moved && guard < 10 {
                moved = false;
                let gis = self.fam_of[fi].1.clone();
                for &gi in &gis {
                    let cur = self.fam_of[fi].1.iter().position(|&x| x == gi).unwrap();
                    let mut best_c = self.sum_gaps_w(&gaps); let mut best_p = cur;
                    let n = self.fam_of[fi].1.len();
                    for p in 0..n {
                        if p == cur { continue; }
                        self.fam_place(fi, gi, cur, p);
                        let c = self.sum_gaps_w(&gaps);
                        if c < best_c - 1e-9 { best_c = c; best_p = p; }
                        self.fam_place(fi, gi, p, cur);
                    }
                    if best_p != cur { self.fam_place(fi, gi, cur, best_p); moved = true; }
                }
                guard += 1;
            }
        }
    }

    /* Exakte DP mit Blockordnung als Präzedenz: eine Teilmenge S ist nur
       zulässig, wenn ihre Block-Teilmenge ein Präfix der Familienordnung
       ist — das letzte Element v von S darf kein Block überholen. */
    fn oscm_idx_prec(&mut self, cm: &[f64], list: &[Item]) -> Vec<usize> {
        let n = list.len();
        let b_rank: Vec<i64> = list.iter().map(|it| if it.g { self.fam_rank[it.id] } else { -1 }).collect();
        let mut block_mask = 0u32; for i in 0..n { if b_rank[i] >= 0 { block_mask |= 1 << i; } }
        let mut prefix_mask = vec![0u32; n];
        for i in 0..n { if b_rank[i] < 0 { continue; }
            let mut mk = 0u32; for j in 0..n { if b_rank[j] >= 0 && b_rank[j] <= b_rank[i] { mk |= 1 << j; } }
            prefix_mask[i] = mk; }
        /* zulässige Block-Anteile: leer oder ein Präfix-Maske (dpOk, danach
           wieder geleert — der Puffer ist geteilt) */
        self.dp_ok[0] = 1; for i in 0..n { if b_rank[i] >= 0 { self.dp_ok[prefix_mask[i] as usize] = 1; } }
        let seq = self.oscm_core(cm, n, Some((&b_rank, block_mask, &prefix_mask)), Some(block_mask));
        self.dp_ok[0] = 0; for i in 0..n { if b_rank[i] >= 0 { self.dp_ok[prefix_mask[i] as usize] = 0; } }
        seq
    }
    /* Skelett-Insertion: Blöcke in Familienordnung, lose Items nacheinander
       (Barycenter-Reihenfolge) an die günstigste Lücke; bei Gleichstand die
       hinterste (schlüsseltreu, s. insertAt). */
    fn insert_idx_prec(&self, cm: &[f64], nbs: &[Vec<(i64, i64)>], list: &[Item]) -> Vec<usize> {
        let n = list.len();
        let mut blocks = Vec::new(); let mut loose = Vec::new();
        for (i, it) in list.iter().enumerate() { if it.g { blocks.push(i) } else { loose.push(i) } }
        blocks.sort_by_key(|&i| self.fam_rank[list[i].id]);
        let mut bk: Vec<(usize, f64)> = loose.iter().map(|&i| {
            let ps: Vec<f64> = nbs[i].iter().map(|x| x.0 as f64).collect();
            let b = bary_key(&ps); (i, if b < 0.0 { i as f64 } else { b }) }).collect();
        bk.sort_by(|a, b| a.1.partial_cmp(&b.1).expect("insertIdxPrec: NaN").then(a.0.cmp(&b.0)));
        let mut seq = blocks.clone();
        for &(v, _) in &bk { Self::insert_at(cm, n, &mut seq, v, self.int_w); }
        Self::seq2opt(&mut seq, cm, n, Some(list));
        seq
    }
    /* Greedy Switching unter Blockordnung: wie runGS über alle Listen, aber
       Block-Block-Tausche sind tabu (sie änderten die Familienordnung).
       Bewertet beide Rinnen einer Ebene zugleich — die einseitigen
       DP-Sweeps sehen solche Züge nicht. */
    fn run_gsc(&mut self) {
        let mut guard = 0; let mut moved = true;
        while moved && guard < 30 {
            moved = false;
            for k in 0..self.l {
                for li in 0..self.lists[k].len() {
                    let n = self.lists[k][li].1.len(); if n < 2 { continue; }
                    for i in 0..n - 1 {
                        { let l = &self.lists[k][li].1; if l[i].g && l[i + 1].g { continue; } }
                        if self.fast_swap {
                            if self.swap_delta(k, li, i) < 0 { self.lists[k][li].1.swap(i, i + 1); self.sync_row(k); moved = true; }
                            continue;
                        }
                        let before = self.local_cross_w(k, Phase::All);
                        self.lists[k][li].1.swap(i, i + 1); self.sync_row(k);
                        if self.local_cross_w(k, Phase::All) < before { moved = true; }
                        else { self.lists[k][li].1.swap(i, i + 1); self.sync_row(k); }
                    }
                }
            }
            guard += 1;
        }
    }
    /* Sweeps unter Blockordnungs-Präzedenz; behalten wird der beste Stand */
    fn run_constrained(&mut self, rounds: usize) -> f64 {
        let mut best = self.snap(); let mut best_c = self.total_cross_w();
        let mut dirty = Dirty::new(self.l);
        for it in 0..rounds {
            let mut cyc = false;
            for d in 0..2 {
                let pred = d == 0;
                let ks: Vec<usize> = if pred { (0..self.l).collect() } else { (0..self.l).rev().collect() };
                let mut pass_changed = false;
                for &k in &ks {
                    if !dirty.needs(k, d, self.l) { continue; }
                    let mut row_changed = false;
                    for li in 0..self.lists[k].len() {
                        if self.lists[k][li].1.len() < 2 { continue; }
                        let list = self.lists[k][li].1.clone();
                        let nbs: Vec<Vec<(i64, i64)>> = list.iter().map(|&it| self.item_nbs(it, k, pred, Phase::All)).collect();
                        let cm = self.cross_mat(&nbs);
                        let seq = if list.len() <= EXCAP { self.oscm_idx_prec(&cm, &list) } else { self.insert_idx_prec(&cm, &nbs, &list) };
                        if seq.iter().enumerate().all(|(i, &v)| v == i) { continue; }
                        self.lists[k][li].1 = seq.iter().map(|&i| list[i]).collect();
                        self.sync_row(k); row_changed = true;
                    }
                    dirty.solved(k, d);
                    if row_changed { dirty.changed(k); pass_changed = true; }
                }
                if pass_changed {
                    cyc = true;
                    let c = self.total_cross_w();
                    if c < best_c { best_c = c; best = self.snap(); }
                }
            }
            let msg = format!("    Präzedenz-Sweep {}/{}: best {}{}", it + 1, rounds, js_number_to_string(best_c), if cyc { "" } else { " — Fixpunkt" });
            self.log_msg(msg);
            if !cyc { break; }
        }
        self.restore(&best);
        best_c
    }

    /* Ketten-Züge (seit v2.3.0): eine Dummy-Kette wird als Ganzes neu
       eingefädelt. Die Zeilen-Löser bewegen je Zeile alle Items gegen EINE
       Nachbarzeile und sehen eine Kette nur segmentweise — steht sie als
       Ganzes woanders billiger, hält jeder einzelne Dummy den anderen fest
       (Zeilen-lokale Senke; Befund ZgGross 1317→1328: 25 Kreuzungen an der
       geparkten Stelle, 1 unter dem Ziel). Je Kette: von oben nach unten
       jeder Dummy an die günstigste Stelle seiner Liste (Kosten = Kreuzungen
       seiner beiden Segmente mit allen anderen, Wände W_WALL, Nachbar-Dummies
       wie sie gerade stehen; Gleichstand: bleibt), dann von unten nach oben;
       angenommen nur, wenn das Gesamtziel sinkt, sonst zurück. Container
       (Lane-Zugehörigkeit) und Blockordnung bleiben unberührt. */
    fn seg_cost(&self, d: usize) -> f64 {
        let mut t = 0.0;
        for &a in &self.segs_of_ent[d] {
            let g = self.segs[a].lay; if g < 0 || g as usize >= self.edge_segs_by_gap.len() { continue; }
            let g = g as usize; let (au, av) = (self.r_u(a), self.r_v(a));
            for &s in &self.edge_segs_by_gap[g] { if s == a { continue; }
                if (au - self.r_u(s)) * (av - self.r_v(s)) < 0 { t += self.w_pair(self.seg_e[a], self.seg_e[s]); } }
            for &w in &self.wall_segs_by_gap[g] { if (au - self.r_u(w)) * (av - self.r_v(w)) < 0 { t += W_WALL; } }
        }
        t
    }
    fn chain_place(&mut self, d: usize) {
        let k = self.ents[d].lay; let owner = self.ents[d].owner;
        let cont = if owner >= 0 && self.in_layer(owner, k) { owner } else { -1 };
        let li = match self.list_at(k, cont) { Some(li) => li, None => return };
        // gebündelte Dummies (ordBundle) stehen nicht einzeln in der Liste → bleiben
        let i0 = match self.lists[k][li].1.iter().position(|it| !it.g && !it.b && it.id == d) { Some(i) => i, None => return };
        if self.lists[k][li].1.len() < 2 { return; }
        let it = self.lists[k][li].1[i0];
        let mut best_p = i0; let mut best_c = self.seg_cost(d);
        self.lists[k][li].1.remove(i0);
        /* Kandidaten ohne Zeilen-Neuaufbau (seit v2.4.0, Ergebnis wie
           Einsetzen + syncRow + segCost je Lücke): segCost hängt in Zeile k
           nur davon ab, VOR oder HINTER welchen Einträgen d steht — die
           übrigen behalten ihre Folge. Je Eintrag x der Zeile ohne d: Gewicht
           der Kreuzungen, falls d davor (bef) bzw. dahinter (aft) steht;
           Paare mit demselben Ende d (nur Port-Rang) sind konstant (c0). */
        let flat = self.assemble(k); let n = flat.len();
        /* Puffer statt Neuanlage über alle Entitäten je Aufruf; am Ende werden nur die Einträge
           dieser Zeile auf −1 zurückgesetzt (seit v3.5.1, Ergebnis unverändert) */
        let mut at = std::mem::take(&mut self.at_buf); for (i, &x) in flat.iter().enumerate() { at[x] = i as i64; }
        let mut bef = vec![0.0f64; n]; let mut aft = vec![0.0f64; n]; let mut c0 = 0.0f64;
        {
            // fo: Vorzeichen-Faktor der festen Nachbarzeile; d vor x ⇒ Rang(d) < Rang(x): Kreuzung, wenn fo > 0
            let mut side = |x: usize, fo: i64, w: f64| { if fo == 0 { return; } let i = at[x]; if i < 0 { return; } if fo > 0 { bef[i as usize] += w; } else { aft[i as usize] += w; } };
            for &a in &self.segs_of_ent[d] {
                let g = self.segs[a].lay; if g < 0 || g as usize >= self.edge_segs_by_gap.len() { continue; }
                let g = g as usize; let sa = &self.segs[a]; let ae = self.seg_e[a];
                let dn = sa.v == d;                        // d unteres Ende (Rinne k−1), sonst oberes (Rinne k)
                for &s in &self.edge_segs_by_gap[g] { if s == a { continue; } let ss = &self.segs[s]; let se = self.seg_e[s];
                    if dn { let fu = self.r_u(a) - self.r_u(s);
                        if ss.v == d { if fu * (self.p_v[ae as usize] - self.p_v[se as usize]) < 0 { c0 += self.w_pair(ae, se); } }
                        else { side(ss.v, fu, self.w_pair(ae, se)); } }
                    else { let fv = self.r_v(a) - self.r_v(s);
                        if ss.u == d { if (self.p_u[ae as usize] - self.p_u[se as usize]) * fv < 0 { c0 += self.w_pair(ae, se); } }
                        else { side(ss.u, fv, self.w_pair(ae, se)); } } }
                for &w in &self.wall_segs_by_gap[g] { let sw = &self.segs[w];
                    if dn { side(sw.v, self.r_u(a) - self.r_u(w), W_WALL); } else { side(sw.u, self.r_v(a) - self.r_v(w), W_WALL); } }
            }
        }
        let mut pre_a = vec![0.0f64; n + 1]; let mut pre_b = vec![0.0f64; n + 1];
        for i in 0..n { pre_a[i + 1] = pre_a[i] + aft[i]; pre_b[i + 1] = pre_b[i] + bef[i]; }
        let first_of = |t: Item| -> usize { if t.b { self.bundles[t.id][0] } else if !t.g { t.id } else { let b = self.border(t.id); b.bl[k - b.a] } };
        let last_of = |t: Item| -> usize { if t.b { *self.bundles[t.id].last().unwrap() } else if !t.g { t.id } else { let b = self.border(t.id); b.br[k - b.a] } };
        let list = &self.lists[k][li].1; let ln = list.len();
        for p in 0..=ln {
            if p == i0 { continue; }
            let q = if p < ln { at[first_of(list[p])] as usize } else { at[last_of(list[ln - 1])] as usize + 1 };
            let c = c0 + pre_a[q] + (pre_b[n] - pre_b[q]);
            if c < best_c - 1e-9 { best_c = c; best_p = p; }
        }
        for &x in &flat { at[x] = -1; }
        self.at_buf = at;
        self.lists[k][li].1.insert(best_p, it); self.sync_row(k);
    }
    /* chain_place mit Rinnen-Buchhaltung (seit v3.6.1, Ergebnis identisch; nur fast_swap): dieselben
       Kandidatenkosten, aber je Rinne getrennt (Segment unten → Rinne k−1, oben → Rinne k). Ein
       einzelner umgesetzter Dummy ändert nur Paare mit seinen Segmenten — die Änderung des Ziels je
       Rinne ist die Kostendifferenz Ziel- gegen Ausgangsplatz. Der Rinnen-Cache wird damit nachgeführt
       statt verworfen; die Zeile wird ohne Cache-Verwerfen neu aufgebaut. */
    fn sync_row_keep(&mut self, k: usize) {
        let flat = self.assemble(k);
        for (i, &ei) in flat.iter().enumerate() { self.pos[ei] = i as i64; }
        self.order[k] = flat;
    }
    fn chain_place_inc(&mut self, d: usize) {
        let k = self.ents[d].lay; let owner = self.ents[d].owner;
        let cont = if owner >= 0 && self.in_layer(owner, k) { owner } else { -1 };
        let li = match self.list_at(k, cont) { Some(li) => li, None => return };
        let i0 = match self.lists[k][li].1.iter().position(|it| !it.g && !it.b && it.id == d) { Some(i) => i, None => return };
        if self.lists[k][li].1.len() < 2 { return; }
        let it = self.lists[k][li].1[i0];
        self.lists[k][li].1.remove(i0);
        /* Zeile ohne d = order[k] ohne d (assemble der Liste ohne d liefert genau das) */
        let flat: Vec<usize> = self.order[k].iter().copied().filter(|&x| x != d).collect(); let n = flat.len();
        let mut at = std::mem::take(&mut self.at_buf); for (i, &x) in flat.iter().enumerate() { at[x] = i as i64; }
        // [0] = Rinne k−1 (d unteres Ende), [1] = Rinne k (d oberes Ende)
        let mut bef = [vec![0i64; n], vec![0i64; n]]; let mut aft = [vec![0i64; n], vec![0i64; n]]; let mut c0 = [0i64; 2];
        let ww = W_WALL as i64;
        for &a in &self.segs_of_ent[d] {
            let g = self.segs[a].lay; if g < 0 || g as usize >= self.edge_segs_by_gap.len() { continue; }
            let g = g as usize; let sa = &self.segs[a]; let ae = self.seg_e[a];
            let dn = sa.v == d; let gi = if dn { 0 } else { 1 };
            let side = |x: usize, fo: i64, w: i64, bef: &mut [Vec<i64>; 2], aft: &mut [Vec<i64>; 2]| { if fo == 0 { return; } let i = at[x]; if i < 0 { return; } if fo > 0 { bef[gi][i as usize] += w; } else { aft[gi][i as usize] += w; } };
            for &s in &self.edge_segs_by_gap[g] { if s == a { continue; } let ss = &self.segs[s]; let se = self.seg_e[s];
                if dn { let fu = self.r_u(a) - self.r_u(s);
                    if ss.v == d { if fu * (self.p_v[ae as usize] - self.p_v[se as usize]) < 0 { c0[gi] += 1; } }
                    else { side(ss.v, fu, 1, &mut bef, &mut aft); } }
                else { let fv = self.r_v(a) - self.r_v(s);
                    if ss.u == d { if (self.p_u[ae as usize] - self.p_u[se as usize]) * fv < 0 { c0[gi] += 1; } }
                    else { side(ss.u, fv, 1, &mut bef, &mut aft); } } }
            for &w in &self.wall_segs_by_gap[g] { let sw = &self.segs[w];
                if dn { side(sw.v, self.r_u(a) - self.r_u(w), ww, &mut bef, &mut aft); } else { side(sw.u, self.r_v(a) - self.r_v(w), ww, &mut bef, &mut aft); } }
        }
        let mut pa = [vec![0i64; n + 1], vec![0i64; n + 1]]; let mut pb = [vec![0i64; n + 1], vec![0i64; n + 1]];
        for t in 0..2 { for i in 0..n { pa[t][i + 1] = pa[t][i] + aft[t][i]; pb[t][i + 1] = pb[t][i] + bef[t][i]; } }
        let first_of = |t: Item| -> usize { if t.b { self.bundles[t.id][0] } else if !t.g { t.id } else { let b = self.border(t.id); b.bl[k - b.a] } };
        let last_of = |t: Item| -> usize { if t.b { *self.bundles[t.id].last().unwrap() } else if !t.g { t.id } else { let b = self.border(t.id); b.br[k - b.a] } };
        let list = &self.lists[k][li].1; let ln = list.len();
        let q_of = |p: usize| -> usize { if p < ln { at[first_of(list[p])] as usize } else { at[last_of(list[ln - 1])] as usize + 1 } };
        let cg = |t: usize, q: usize| -> i64 { c0[t] + pa[t][q] + (pb[t][n] - pb[t][q]) };
        let q0 = q_of(i0);
        let (base0, base1) = (cg(0, q0), cg(1, q0));
        let mut best_c = (base0 + base1) as f64; let mut best_p = i0;
        for p in 0..=ln {
            if p == i0 { continue; }
            let q = q_of(p); let c = (cg(0, q) + cg(1, q)) as f64;
            if c < best_c - 1e-9 { best_c = c; best_p = p; }
        }
        let qb = q_of(best_p); let (d0, d1) = (cg(0, qb) - base0, cg(1, qb) - base1);
        for &x in &flat { at[x] = -1; }
        self.at_buf = at;
        self.lists[k][li].1.insert(best_p, it);
        if best_p != i0 {
            self.sync_row_keep(k);
            for (g, dd) in [(k as i64 - 1, d0), (k as i64, d1)] {
                if g < 0 || g + 1 >= self.l as i64 || dd == 0 { continue; }
                let c = &mut self.gw_cache[g as usize]; if !c.is_nan() { *c += dd as f64; }
            }
        }
    }
    fn run_chains(&mut self) -> usize {
        if self.fast_swap { return self.run_chains_inc(); }
        let mut acc = 0;
        for ei in 0..self.c.vE.len() {
            let ch = self.ent.chains[ei].clone(); if ch.is_empty() { continue; }
            /* Kette ohne jede Kreuzung (seit v3.5.2, Ergebnis unverändert): chain_place findet für
               keinen Dummy eine billigere Stelle (Kosten 0, Annahme nur bei < 0), die Kette bliebe
               stehen und würde zurückgesetzt — Zug entfällt */
            let zero = ch.iter().all(|&d| self.seg_cost(d) == 0.0);
            if self.diag { self.n_chain += 1; if zero { self.n_chain0 += 1; } }
            if zero { continue; }
            let before = self.total_cross_w();
            let bak: Vec<(usize, usize, Vec<Item>)> = ch.iter().map(|&d| {
                let k = self.ents[d].lay; let owner = self.ents[d].owner;
                let cont = if owner >= 0 && self.in_layer(owner, k) { owner } else { -1 };
                let li = self.list_at(k, cont).expect("Ketten-Zug: Liste fehlt");
                (k, li, self.lists[k][li].1.clone()) }).collect();
            for &d in &ch { self.chain_place(d); }
            for &d in ch.iter().rev() { self.chain_place(d); }
            if self.total_cross_w() < before - 1e-9 { acc += 1; continue; }
            for (k, li, copy) in bak { self.lists[k][li].1 = copy; self.sync_row(k); }
        }
        acc
    }
    /* run_chains mit nachgeführtem Rinnen-Cache: Rücknahme stellt Listen, Zeilen und die Cache-Werte
       der berührten Rinnen wieder her (statt sie zu verwerfen und neu zu zählen) */
    fn run_chains_inc(&mut self) -> usize {
        let mut acc = 0;
        for ei in 0..self.c.vE.len() {
            let ch = self.ent.chains[ei].clone(); if ch.is_empty() { continue; }
            let zero = ch.iter().all(|&d| self.seg_cost(d) == 0.0);
            if self.diag { self.n_chain += 1; if zero { self.n_chain0 += 1; } }
            if zero { continue; }
            let before = self.total_cross_w();
            let bak: Vec<(usize, usize, Vec<Item>)> = ch.iter().map(|&d| {
                let k = self.ents[d].lay; let owner = self.ents[d].owner;
                let cont = if owner >= 0 && self.in_layer(owner, k) { owner } else { -1 };
                let li = self.list_at(k, cont).expect("Ketten-Zug: Liste fehlt");
                (k, li, self.lists[k][li].1.clone()) }).collect();
            let mut gs: Vec<usize> = Vec::new();
            for (k, _, _) in &bak { if *k > 0 { gs.push(k - 1); } if k + 1 < self.l { gs.push(*k); } }
            gs.sort_unstable(); gs.dedup();
            let saved: Vec<f64> = gs.iter().map(|&g| self.gw_cache[g]).collect();
            for &d in &ch { self.chain_place_inc(d); }
            for &d in ch.iter().rev() { self.chain_place_inc(d); }
            if self.total_cross_w() < before - 1e-9 { acc += 1; continue; }
            for (k, li, copy) in bak { self.lists[k][li].1 = copy; self.sync_row_keep(k); }
            for (q, &g) in gs.iter().enumerate() { self.gw_cache[g] = saved[q]; }
        }
        acc
    }
    fn refine(&mut self, with_gs: bool) -> f64 {
        let mut bw = self.total_cross_w(); let mut bs = self.snap();
        for r in 0..4 {
            let msg = format!("  Montage-Runde {}/4 ({} GSC): Or-Opt …", r + 1, if with_gs { "mit" } else { "ohne" });
            self.log_msg(msg);
            let t = std::time::Instant::now();
            self.fam_or_opt();
            self.t_mont[0] += t.elapsed().as_secs_f64() * 1000.0;
            let t = std::time::Instant::now();
            self.run_constrained(2);
            self.t_mont[1] += t.elapsed().as_secs_f64() * 1000.0;
            if self.chain_each {
                let t = std::time::Instant::now();
                let nc = self.run_chains();
                self.t_mont[2] += t.elapsed().as_secs_f64() * 1000.0;
                if nc > 0 { self.log_msg(format!("  Ketten-Züge: {} Ketten umgelegt", nc)); }
            }
            let t = std::time::Instant::now();
            if with_gs { self.run_gsc(); }
            self.t_mont[3] += t.elapsed().as_secs_f64() * 1000.0;
            /* Option ordBundle: Bündel nach der ersten Runde bilden (Zeilenfolge unverändert) */
            if r == 0 && self.bundle_mode > 0 {
                let (nb, nd) = self.form_bundles(self.bundle_mode == 2);
                self.log_msg(format!("  Dummy-Bündel ({}): {} Bündel aus {} Dummies", if self.bundle_mode == 2 { "par" } else { "sib" }, nb, nd));
            }
            let c = self.total_cross_w();
            let msg = format!("  Montage-Runde {}: {} (best {})", r + 1, js_number_to_string(c), js_number_to_string(bw));
            self.log_msg(msg);
            if c < bw - 1e-9 { bw = c; bs = self.snap(); } else { break; }
        }
        self.cgap.clear();                       // bs kann ohne Bündel sein: komprimierte Zählung aus
        self.restore(&bs);
        self.dissolve_bundles();
        if self.chain_each { return bw; }
        /* chainMoves 'last': Ketten-Züge einmal auf dem besten Stand; beide
           Schritte sind monoton (nur Verbesserungen werden angenommen) */
        let t = std::time::Instant::now();
        let nc = self.run_chains();
        self.t_mont[2] += t.elapsed().as_secs_f64() * 1000.0;
        if nc > 0 { self.log_msg(format!("  Ketten-Züge (nach der Montage): {} Ketten umgelegt", nc)); }
        let t = std::time::Instant::now();
        if with_gs { self.run_gsc(); }
        self.t_mont[3] += t.elapsed().as_secs_f64() * 1000.0;
        self.total_cross_w()
    }

    /* Zeitgleich-Zeilen (zg 'cell'): teilen sich zwei Klassen eine Zeile,
       dürfen sie sich nicht verschränken — die Mitglieder jeder Klasse
       stehen beieinander (Halo/Verbinder je Klasse, R10). Die Sweeps
       kennen die Klassen nicht, darum ein Nachpass am Ende (nur dort: ein
       Pass schon nach der lokalen Phase verändert den Warmstart und damit
       die ganze Montage — ZgGross/lp Breite +33 %) je betroffener Zeile:
       Items mit Klassen-Inhalt (echter Knoten; Block, der auf dieser Zeile
       Mitglieder enthält) behalten ihre Plätze als Slot-Menge und werden
       nach Klassen-Mittelposition gruppiert, innerhalb der Klasse nach
       bisheriger Position; Dummies und Wände bleiben stehen. Blöcke
       wechseln dabei nie ihre Reihenfolge untereinander (starre Rahmen) —
       würde die Gruppierung das verlangen, werden nur die losen Knoten
       umgesetzt. Klassen über verschiedene Lanes hinweg bleiben ggf.
       verschränkt (Meldung R10). */
    #[inline] fn zg_of_v(&self, v: usize) -> i64 { if self.zg_cell { self.zg_of[self.c.verts[v][0]] } else { -1 } }
    fn zg_class_of_item(&self, it: Item, k: usize) -> Vec<i64> {
        if !it.g { let e = &self.ents[it.id]; return if e.kind == "v" { vec![self.zg_of_v(e.v.unwrap())] } else { vec![] }; }
        let mut cs = Vec::new();
        for &v in self.ent.gAll[it.id].iter() { if self.rank[v] == k { let c = self.zg_of_v(v); if c >= 0 { cs.push(c); } } }
        cs
    }
    fn zg_group_rows(&mut self) {
        let rows = self.zg_rows_multi.clone();
        for k in rows {
            /* Klassen-Rang über die ganze Zeile: Mittelposition, bei Gleichstand
               kleinste Position, dann Klassenindex — eindeutig, sonst bliebe die
               Verschränkung bei gleichem Mittel bestehen */
            let mut sum: JsMap<i64, i64> = JsMap::new(); let mut cnt: JsMap<i64, i64> = JsMap::new(); let mut mn: JsMap<i64, i64> = JsMap::new();
            for &ei in &self.order[k] { let e = &self.ents[ei]; if e.kind != "v" { continue; }
                let c = self.zg_of_v(e.v.unwrap()); if c < 0 { continue; }
                *sum.entry_or_insert_with(c, || 0) += self.pos[ei]; *cnt.entry_or_insert_with(c, || 0) += 1;
                let cur = mn.get(&c).copied().unwrap_or(i64::MAX); let p = self.pos[ei]; mn.set(c, if p < cur { p } else { cur }); }
            let mut cls: Vec<i64> = cnt.keys().copied().collect();
            cls.sort_by(|&a, &b| {
                let ma = sum[&a] as f64 / cnt[&a] as f64; let mb = sum[&b] as f64 / cnt[&b] as f64;
                ma.partial_cmp(&mb).expect("zg: NaN").then(mn[&a].cmp(&mn[&b])).then(a.cmp(&b)) });
            let rank_of = |c: i64| cls.iter().position(|&x| x == c).unwrap() as i64;
            let mut changed = false;
            for li in 0..self.lists[k].len() {
                let list = self.lists[k][li].1.clone();
                let mut idx = Vec::new(); let mut keyed: Vec<(Item, f64, i64)> = Vec::new();
                for (i, &it) in list.iter().enumerate() {
                    let cs: Vec<i64> = self.zg_class_of_item(it, k).into_iter().filter(|&c| c >= 0).collect();
                    if cs.is_empty() { continue; }
                    let p = if !it.g { self.pos[it.id] } else { let b = self.border(it.id); self.pos[b.bl[k - b.a]] };
                    let mut rs = 0i64; for &c in &cs { rs += rank_of(c); }   // ganzzahlige Summe
                    let km = rs as f64 / cs.len() as f64;
                    idx.push(i); keyed.push((it, km, p));
                }
                if idx.len() < 2 { continue; }
                let mut sorted = keyed.clone();
                sorted.sort_by(|a, b| a.1.partial_cmp(&b.1).expect("zg: NaN").then(a.2.cmp(&b.2)));
                /* Blockreihenfolge unantastbar: bei Verletzung nur lose Knoten umsetzen.
                   Seit v4.0.1 wird die Block-Folge der GANZEN Liste verglichen, nicht nur die der
                   Klassen-Blöcke: ein Klassen-Block, der den Slot eines losen Knotens übernimmt, darf
                   dabei keinen klassenfremden Block überspringen — sonst kreuzen seine Wandketten auf
                   dieser einen Ebene alle Nachbarrahmen (Testprojekt, Ebene 50: Lane
                   Obj. 25 über fünf Blöcke → 117×R4, 6×R11). */
                let out = &mut self.lists[k][li].1;
                let blocks_before: Vec<usize> = out.iter().filter(|x| x.g).map(|x| x.id).collect();
                let mut trial = out.clone();
                for (x, &i) in idx.iter().enumerate() { trial[i] = sorted[x].0; }
                let blocks_after: Vec<usize> = trial.iter().filter(|x| x.g).map(|x| x.id).collect();
                if blocks_before != blocks_after {
                    let mut e_idx = Vec::new(); let mut e_keyed = Vec::new();
                    for (j, x) in keyed.iter().enumerate() { if !x.0.g { e_idx.push(idx[j]); e_keyed.push(*x); } }
                    let mut e_sorted = e_keyed.clone();
                    e_sorted.sort_by(|a, b| a.1.partial_cmp(&b.1).expect("zg: NaN").then(a.2.cmp(&b.2)));
                    for (x, &i) in e_idx.iter().enumerate() { if out[i] != e_sorted[x].0 { out[i] = e_sorted[x].0; changed = true; } }
                    continue;
                }
                for (x, &i) in idx.iter().enumerate() { if out[i] != sorted[x].0 { out[i] = sorted[x].0; changed = true; } }
            }
            if changed { self.sync_row(k); }
        }
    }
}
