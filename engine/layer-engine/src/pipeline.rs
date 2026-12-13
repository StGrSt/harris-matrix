//! Port von src/pipeline.js — Gesamtlauf `runPipeline(project, params, prev, from)`.
//!
//! Etappen: 0 Modell/Hülle/Zerlegung · 1 Raster/Entities · 2 Ordnung · 3 Feinordnung ·
//! 4 x-Koordinaten · 5 Geometrie/Routing · 6 Regelprüfung. Inkrementell: `prev` = Ergebnis
//! des letzten Laufs, `from` = erste neu zu rechnende Etappe; ohne prev/from läuft alles.
//! Die Laufzeit (`stats.ms`) misst nur den neu gerechneten Teil.
use crate::constants::*;
use crate::jsmath::{js_max, js_number_to_string, js_round};
use crate::routing_ortho::{route_ortho, RouteCtx, RT_STUB};
use crate::types::*;
use crate::{adopt, chainpass, decompose, dummyroute, entities, zgnear, geometry, hull, model, ordering, raster, refine,
            routing_compact, routing_poly, routing_repair, rules, validate, xcoords, xcoords_bk};
use serde_json::Value;
use std::time::Instant;

pub type Log<'a> = Option<&'a mut dyn FnMut(&str)>;

/// `runPipeline(project, params, prev, from)`; `log` ersetzt `p.log` (bei `p.verbose` ohne
/// eigenes Log: Fortschritt auf stderr mit ms-Zeitstempel wie im JS).
pub fn run_pipeline(project: &Value, params: &Params, prev: Option<&PipelineResult>, from: usize,
                    mut log_fn: Log<'_>) -> PipelineOutcome {
    let t0 = Instant::now();
    let p = params.clone();
    /* verbose: Fortschritt auf der Konsole, Zeitstempel = ms seit Start. */
    let mut verbose_sink = |msg: &str| { eprintln!("[{:>6} ms] {}", t0.elapsed().as_millis(), msg); };
    let mut log: Option<&mut dyn FnMut(&str)> = match (&mut log_fn, p.verbose) {
        (Some(f), _) => Some(&mut **f),
        (None, true) => Some(&mut verbose_sink),
        _ => None,
    };
    macro_rules! lg { ($($t:tt)*) => { if let Some(f) = log.as_mut() { f(&format!($($t)*)); } } }
    /* Stufen mit Lebensdauer-gebundenem Log (ordering/refine): block-lokaler Weiterleiter */
    macro_rules! with_log { (|$l:ident| $e:expr) => {{
        let mut __sub = |s: &str| { if let Some(f) = log.as_mut() { f(s) } };
        let $l: Option<&mut dyn FnMut(&str)> = Some(&mut __sub);
        $e }} }

    let lv = match prev { Some(_) => from, None => 0 };
    let mut m: Option<Model> = prev.map(|r| r.m.clone());
    let mut c: Option<C> = prev.map(|r| r.C.clone());
    let mut gp: Option<GP> = prev.map(|r| r.GP.clone());
    let mut h: Option<H> = prev.map(|r| r.H.clone());
    let mut d: Option<D> = prev.map(|r| r.D.clone());
    let mut lns: Option<Lns> = prev.map(|r| r.Lns.clone());
    let mut ras: Option<Ras> = prev.map(|r| r.Ras.clone());
    let mut ent: Option<Ent> = prev.map(|r| r.Ent.clone());
    let mut ord: Option<Ord> = prev.map(|r| r.Ord.clone());
    let mut fin: Option<Fin> = prev.map(|r| r.Fin.clone());
    let mut fin3: Option<Fin> = prev.map(|r| r.Fin3.clone());
    let mut xc: Option<Xc> = prev.map(|r| r.Xc.clone());
    let mut xc4: Option<Xc> = prev.map(|r| r.Xc4.clone());
    let mut g: Option<G> = prev.map(|r| r.G.clone());
    let mut rt: Option<RT> = prev.and_then(|r| r.RT.clone());
    /* Etappe 5 verändert Xc (xDef-Runden, Kompaktierung): Wiedereinstieg ab 5 startet auf dem
       Etappe-4-Stand Xc4, damit das Ergebnis dem Volllauf gleicht; ebenso verändert Etappe 4
       (chainPass) Fin — Wiedereinstieg ab 4 startet auf dem Etappe-3-Stand Fin3 */
    if lv == 5 { if let Some(x) = xc4.clone() { xc = Some(x); } }
    if lv == 4 { if let Some(f) = fin3.clone() { fin = Some(f); } }

    if lv <= 0 {
        let mut mm = model::build_model(project);
        let cc = validate::validate_and_contract(&mm, &p);          // p.zg: 'contract' | 'cell' | 'cellEach' | 'auto'
        lg!("Modell: {} SUs, {} Kanten → {} Knoten, {} Kanten ({}), {} Probleme",
            mm.N, mm.E.len(), cc.graph.V, cc.graph.vE.len(), cc.zgMode, cc.problems.len());
        if !cc.graph.acyclic {
            let problems = cc.problems.clone();
            return PipelineOutcome::Fatal(PipelineFatal { m: mm, C: cc, fatal: "Zyklus in der Stratigrafie".into(), problems });
        }
        /* Gruppenphasen: Zwangskanten der Phasenfolge für Hülle und Raster, implizite Mitglieder,
           Prüfung der Zeitgleich-Paare (hull.js) */
        let ctr = cc.ctr.as_ref().unwrap_or(&cc.graph);
        let gpp = hull::group_phase_rule(&mm, ctr);
        if gpp.nv > 0 { lg!("Gruppenphasen: {}, {} implizite Mitglieder, {} Zwangskanten, {} Meldungen",
                            gpp.phases.len(), gpp.nImplicit, gpp.xE.len(), gpp.problems.len()); }
        let mut hh = hull::hull_rule(&mm, ctr, Some(&gpp));            // Etappe 1 (zg 'cell': kontrahierte Sicht)
        if let Some(ct) = cc.ctr.as_ref() { hh = hull::hull_expand(&hh, ct, &cc.graph); }
        /* Zeitlosgruppen automatisch (Option zeitlosAuto, seit v4.6.0): nach der Hülle undatierte Knoten je Komponente
           und Container eine Gruppe — vor der Zerlegung, damit sie Lanes/Container bekommen */
        if p.zeitlosAuto { let nz = crate::zeitlos::auto_groups(&mut mm, &hh, &cc.graph); lg!("Zeitlosgruppen (auto): {}", nz); }
        let mut dd = decompose::decompose(&mm, ctr);                    // Etappe 3 (rasterunabhängig; zg 'cell': kontrahiert)
        if let Some(ct) = cc.ctr.as_ref() { dd = decompose::decompose_expand(&mm, &dd, ct, &cc.graph); }
        let ll = decompose::build_lanes(&mm, &cc, &dd, Some(&gpp), &p);
        lg!("Hülle/Zerlegung: {} Hüllkonflikte, {}", hh.conflicts.len(), serde_json::to_string(&dd.stats).unwrap());
        if !mm.compOf.is_empty() {
            let nc = mm.compOf.iter().copied().max().map_or(0, |x| x + 1);
            let mut sizes = vec![0usize; nc]; for &ci in &mm.compOf { sizes[ci] += 1; }
            lg!("Komponenten: {} ({}){}", nc, sizes.iter().map(|s| s.to_string()).collect::<Vec<_>>().join(", "),
                if p.comps { "" } else { " — comps aus, gemeinsam platziert" });
        }
        m = Some(mm); c = Some(cc); gp = Some(gpp); h = Some(hh); d = Some(dd); lns = Some(ll);
    }
    let mut m = m.expect("m"); let c = c.expect("C"); let gp = gp.expect("GP");
    let mut h = h.expect("H"); let d = d.expect("D"); let lns = lns.expect("Lns");
    if lv <= 1 {
        /* Grundzustand ohne verknüpfte Subphasen (Hülle H0): das Raster erkennt daran Zeitkonflikte,
           die erst durch Verknüpfung oder Schranken entstehen, und weist diese zurück statt sie zu zeichnen */
        fn hull0(m: &mut Model, c: &C, gp: &GP) -> Option<H> {
            if !m.periods.iter().any(|q| q.linkClasses.iter().any(|cl| !cl.is_empty())) { return None; }
            let saved: Vec<(Vec<Vec<usize>>, Vec<(i64, usize)>)> = m.periods.iter()
                .map(|q| (q.linkClasses.clone(), q.phases.iter().map(|f| (f.link, f.rep)).collect())).collect();
            for q in m.periods.iter_mut() { q.linkClasses = vec![]; for (fi, f) in q.phases.iter_mut().enumerate() { f.link = -1; f.rep = fi; } }
            let ctr = c.ctr.as_ref().unwrap_or(&c.graph);
            let mut h0 = hull::hull_rule(m, ctr, Some(gp));
            if let Some(ct) = c.ctr.as_ref() { h0 = hull::hull_expand(&h0, ct, &c.graph); }
            for (i, q) in m.periods.iter_mut().enumerate() {
                q.linkClasses = saved[i].0.clone();
                for (fi, f) in q.phases.iter_mut().enumerate() { let (l, r) = saved[i].1[fi]; f.link = l; f.rep = r; }
            }
            Some(h0)
        }
        let h0 = hull0(&mut m, &c, &gp);
        let mut rr = raster::global_raster(&m, &c, &h, &p, Some(&gp), h0.as_ref());   // Etappe 2
        /* verknüpfte Subphasen, die das Raster zurückweist (Zeitkonflikt durch entfallene
           Zwischenzellen): Verknüpfung lösen, Hülle und Raster neu */
        let mut it = 0;
        while !rr.rejectLinks.is_empty() && it < 20 {
            for r in rr.rejectLinks.clone() {
                let fis = m.periods[r.pi].linkClasses[r.ci].clone();
                if fis.is_empty() { continue; }
                let names: Vec<String> = fis.iter().map(|&f| m.periods[r.pi].phases[f].name.clone()).collect();
                m.notes.push(format!("Verknüpfung {} verworfen: {}", names.join(" = "), r.why));
                let per = &mut m.periods[r.pi];
                for &f in &fis { per.phases[f].link = -1; per.phases[f].rep = f; }
                per.linkClasses[r.ci] = vec![];
            }
            let ctr = c.ctr.as_ref().unwrap_or(&c.graph);
            h = hull::hull_rule(&m, ctr, Some(&gp));
            if let Some(ct) = c.ctr.as_ref() { h = hull::hull_expand(&h, ct, &c.graph); }
            let h0 = hull0(&mut m, &c, &gp);
            rr = raster::global_raster(&m, &c, &h, &p, Some(&gp), h0.as_ref());
            it += 1;
        }
        /* Datierungsschranken, die eine nicht zugeordnete SU in eine Einheit zwingen: Zuordnung in
           die Hülle übernehmen (Bänder, Regeln) */
        if !rr.adopt.is_empty() {
            let mut hn = h.clone();
            /* auch Verfeinerungen (Periode/Mutter → Klassen-Phase einer Verknüpfung,
               phasenerhaltend seit v2.12.1) */
            for (v, u) in rr.adopt.iter() {
                let same = match hn.eff[*v].as_ref() { Some(e) => e.p == u.p && e.f == u.f, None => false };
                if !same {
                    if !hn.implicit[*v] { hn.nImplicit += 1; }
                    hn.eff[*v] = Some(u.clone()); hn.implicit[*v] = true;
                }
            }
            h = hn;
        }
        let ee = entities::build_entities(&m, &c, &rr, &lns, &p);      // Etappe 4 (p.ghostInGroup)
        lg!("Raster: {} Ebenen · Entities: {} ({} Dummies, {} Ränder)", rr.L, ee.NE,
            ee.ents.iter().filter(|e| e.kind == "d").count(),
            ee.ents.iter().filter(|e| e.kind == "bl" || e.kind == "br").count());
        ras = Some(rr); ent = Some(ee);
    }
    let ras = ras.expect("Ras"); let mut ent = ent.expect("Ent");
    if lv <= 2 {
        /* methodG null = abgeleitet: 'matrix', bei method 'none' ebenfalls 'none' (src/ordering.js) */
        let mg = p.methodG.clone().unwrap_or_else(|| if p.method == "none" { "none".into() } else { "matrix".into() });
        lg!("Ordnung (lokal {}, global {}, {} Sweeps) …", p.method, mg, p.sweeps);
        let oo = with_log!(|l| ordering::ordering(&m, &c, &ras, &ent, &lns, &p, l));
        lg!("Ordnung fertig: {} Kreuzungen (lokal {})", oo.cross, oo.crossLocal);
        ord = Some(oo);
    }
    let ord = ord.expect("Ord");
    if lv <= 3 {
        lg!("Feinordnung ({}) …", p.fine);
        let mut ff = with_log!(|l| refine::refine_order(&c, &ras, &ent, &ord, &lns, &p, l));
        lg!("Feinordnung fertig: {} Kreuzungen, {} Züge", ff.cross, ff.moves);
        /* Späte Brücken-Adoption (seit v3.14.0, adopt.rs): Brücken-Knoten mit Mehrheits-Lane in ihre Lane,
           wenn die eigenen Kreuzungen sinken — nur die Zeile des Knotens ändert sich */
        { let n = adopt::adopt_bridges(&m, &c, &ras, &mut ent, &lns, &d, &mut ff); lg!("Späte Adoption: {} Brücken in ihre Lane, {} Kreuzungen", n, ff.cross); }
        /* Klassennähe (seit v4.11.0, zgnear.rs): Zeitgleich-Klassen rücken zusammen, soweit die Kreuzungszahl nicht steigt */
        { let z = zgnear::zg_near(&c, &ras, &ent, &mut ff); lg!("Klassennähe: {} Klassen, {} Züge, {} Kreuzungen", z.classes, z.moves, ff.cross); }
        fin = Some(ff);
    }
    let mut fin = fin.expect("Fin");
    if lv <= 4 {
        fin3 = Some(fin.clone());
        /* Ketten-Tausch (Option chainSwap, seit v4.16.0, chainswap.rs): auf der fertigen Ordnung, unmittelbar vor dem
           LETZTEN x-Lauf — Geschwister-Ketten, die sich am Ende ihres gemeinsamen Laufs kreuzen, tauschen die Plätze */
        macro_rules! swap_chains { () => { if p.chainSwap { let n = crate::chainswap::chain_swap(&ent, &mut fin); if n > 0 { lg!("Ketten-Tausch: {} Paare getauscht, {} Kreuzungen", n, fin.cross); } } }; }
        if !p.chainPass && !p.dummyRoute { swap_chains!(); }
        lg!("x-Koordinaten ({}) …", p.xmeth);
        let mut xx = if p.xmeth == "bk" { with_log!(|l| xcoords_bk::xcoords_bk(&m, &c, &ras, &ent, &fin, &lns, &p, l)) }   // braucht src/xcoordsBK.js
                     else { xcoords::xcoords(&m, &c, &ras, &ent, &fin, &lns, &p) };
        /* Ketten-Glättung (seit v3.12.0): freie Ausflüge der Dummy-Ketten auf die gerade Linie zurück */
        { let n = xcoords::straighten_chains(&c, &ent, &fin, &lns, &mut xx.X); let ns = xcoords::group_block_snap(&c, &ent, &fin, &lns, &mut xx.X);
              /* Quellen-Angleich (Option srcAlign, seit v4.15.0): nur im LETZTEN x-Lauf */
              let na = if p.srcAlign && !p.chainPass && !p.dummyRoute { xcoords::align_sources(&c, &ent, &fin, &mut xx.X) } else { 0 }; if na > 0 { lg!("Quellen-Angleich: {} Quellen gerückt", na); }
              let w = xcoords::fit_walls_sel(&c, &ent, &fin, &mut xx.X, None);
              xcoords::apply_min_widths(&ent, &lns, &mut xx.X); xcoords::frames_from_walls(&ent, &xx.X, &mut xx.gX, &mut xx.gW);
              lg!("Ketten-Glättung: {} Glieder begradigt, Block-Snap: {} Gruppen{}", n, ns, if w { ", Wände nachgezogen" } else { "" }); }
        /* Option chainPass: Rinnen-Ketten nach dem Bündel-Maß der Zeichnung umlegen
           (src/chainpass.js, braucht x), dann x neu */
        if p.chainPass {
            lg!("Ketten-Nachlauf …");
            fin = chainpass::chain_pass(&c, &ras, &ent, &lns, &fin, &xx, &p);
            if !p.dummyRoute { swap_chains!(); }
            lg!("Ketten-Nachlauf fertig: {} · x-Koordinaten neu …", serde_json::to_string(&fin.chain).unwrap());
            xx = if p.xmeth == "bk" { with_log!(|l| xcoords_bk::xcoords_bk(&m, &c, &ras, &ent, &fin, &lns, &p, l)) }
                 else { xcoords::xcoords(&m, &c, &ras, &ent, &fin, &lns, &p) };
            { let n = xcoords::straighten_chains(&c, &ent, &fin, &lns, &mut xx.X); let ns = xcoords::group_block_snap(&c, &ent, &fin, &lns, &mut xx.X);
              /* Quellen-Angleich (Option srcAlign, seit v4.15.0): nur im LETZTEN x-Lauf */
              let na = if p.srcAlign && !p.dummyRoute { xcoords::align_sources(&c, &ent, &fin, &mut xx.X) } else { 0 }; if na > 0 { lg!("Quellen-Angleich: {} Quellen gerückt", na); }
              let w = xcoords::fit_walls_sel(&c, &ent, &fin, &mut xx.X, None);
              xcoords::apply_min_widths(&ent, &lns, &mut xx.X); xcoords::frames_from_walls(&ent, &xx.X, &mut xx.gX, &mut xx.gW);
              lg!("Ketten-Glättung: {} Glieder begradigt, Block-Snap: {} Gruppen{}", n, ns, if w { ", Wände nachgezogen" } else { "" }); }
        }
        /* Option dummyRoute (seit v4.11.0): alle Mehrebenen-Kanten neu durch die Zwischenzeilen legen — kürzester Weg
           nach Kreuzungen (Trunk-Modell) + Knicken auf den x dieses Stands (dummyroute.rs), dann x neu */
        if p.dummyRoute {
            lg!("Dummy-Neusetzung …");
            let (f2, st) = dummyroute::dummy_route(&c, &ras, &ent, &lns, &fin, &xx);
            fin = f2;
            swap_chains!();
            lg!("Dummy-Neusetzung fertig: {} Ketten, {} neu gelegt, {} Runden, Maß {} → {}, Kreuzungen {} · x-Koordinaten neu …",
                st.edges, st.moved, st.rounds, st.costBefore, st.costAfter, fin.cross);
            xx = if p.xmeth == "bk" { with_log!(|l| xcoords_bk::xcoords_bk(&m, &c, &ras, &ent, &fin, &lns, &p, l)) }
                 else { xcoords::xcoords(&m, &c, &ras, &ent, &fin, &lns, &p) };
            { let n = xcoords::straighten_chains(&c, &ent, &fin, &lns, &mut xx.X); let ns = xcoords::group_block_snap(&c, &ent, &fin, &lns, &mut xx.X);
              /* Quellen-Angleich (Option srcAlign, seit v4.15.0): nur im LETZTEN x-Lauf */
              let na = if p.srcAlign { xcoords::align_sources(&c, &ent, &fin, &mut xx.X) } else { 0 }; if na > 0 { lg!("Quellen-Angleich: {} Quellen gerückt", na); }
              let w = xcoords::fit_walls_sel(&c, &ent, &fin, &mut xx.X, None);
              xcoords::apply_min_widths(&ent, &lns, &mut xx.X); xcoords::frames_from_walls(&ent, &xx.X, &mut xx.gX, &mut xx.gW);
              lg!("Ketten-Glättung: {} Glieder begradigt, Block-Snap: {} Gruppen{}", n, ns, if w { ", Wände nachgezogen" } else { "" }); }
        }
        lg!("x-Koordinaten fertig");
        xc4 = Some(xx.clone()); xc = Some(xx);
    }
    let mut xc = xc.expect("Xc"); let fin3 = fin3.expect("Fin3"); let xc4 = xc4.expect("Xc4");
    let mut stem_end_stats: Option<StemEndStats> = None;
    let mut gap_stats: Option<GapClose> = None;
    if lv <= 5 {
        lg!("Geometrie + Routing ({}) …", p.route);
        /* Stamm-Ende (Option stemEnd, seit v4.12.0): das Routing läuft mit Stamm-Ende; hat es Kanten gebündelt, läuft es
           einmal ohne gegen. Es gilt die Fassung mit weniger Routing-Verstößen (R2/R3/R5/R9/R13/R15), dann die mit dem
           kleineren Zeichnungsmaß (Kreuzungspunkte des Routings + Knicke, `drawing_bends`), bei Gleichstand die gebündelte —
           gemessen wird an der fertigen Zeichnung, nicht an einem Modell. */
        let p_all = p.clone(); let xc_start = xc.clone();
        let variants: Vec<bool> = if p_all.stemEnd && p_all.srcStem && p_all.route == "m1" && !p_all.noGhost { vec![true, false] } else { vec![p_all.stemEnd] };
        let mut cands: Vec<(G, Xc, Option<RT>)> = Vec::new();
        let mut gaps: Vec<Option<GapClose>> = Vec::new();
        for &se_on in &variants {
        let p = { let mut q = p_all.clone(); q.stemEnd = se_on; q };
        let mut xc = xc_start.clone();
        let mut gg = geometry::geometry(&m, &c, &ras, &ent, &fin, &xc, &lns, &p);
        /* route 'm1': gemergtes orthogonales Routing ersetzt die Pfade der
           Geometrie; route 'line': gerade Kanal-Segmente, konstruktiv (src/routingPoly.js) —
           chExtra-Rückkopplung exakt, xDef bleibt dort leer; gleiches RT-Format */
        let route_m1 = p.route == "m1"; let route_line = p.route == "line";
        /* Option yCompact (nur m1, seit v2.13.0): Etappe 4 reserviert Höhe vorab nach Kreuzungszahl
           je Kanal (GAPY + bis 5·GAPY). Das Routing kennt nach der Spurzuweisung den genauen Bedarf —
           Spurzahl je Kanal (y-unabhängig) mal Spurabstand plus Stubs, mindestens GAPY (+BXTRA am
           Zellwechsel) und die Beschriftungs-Reserven (layerNeeds) — und ruft relayout auf, BEVOR es
           y-Lagen und Segmente erzeugt: kein zusätzlicher Routing-Lauf. Ordnung, x und Kreuzungen bleiben. */
        let relayout_log = std::cell::RefCell::new(Vec::<String>::new());
        let relayout = |ch_need: &[f64], xc_in: &Xc| -> Option<Relaid> {
            let need = geometry::layer_needs(&m, &ras, &ent, &lns, &p);
            let mut ly = xc_in.layerY.clone();
            for k in 1..ly.len() {
                /* seit v3.11.0: Höhenbedarf je Kanal aus dem Routing (Stubs + Summe der Spurabstände, RT_TS nur
                   zwischen x-überlappenden Nachbarspuren, sonst RT_TMIN) statt Spurzahl × RT_TS */
                let ch = ch_need.get(k - 1).copied().unwrap_or(NH + 2.0 * RT_STUB);
                /* Boden seit v3.11.0: Knotenhöhe + beide Stubs (52 px) statt GAPY (64) — ein Kanal ohne oder mit
                   einem Lauf braucht nicht mehr; BXTRA an Zellgrenzen bleibt */
                let floor = NH + 2.0 * RT_STUB + if ras.cellOfLayer[k] != ras.cellOfLayer[k - 1] { BXTRA } else { 0.0 };
                ly[k] = ly[k - 1] + js_max(need[k], js_max(floor, ch));
            }
            if !ly.iter().enumerate().any(|(k, y)| (y - xc_in.layerY[k]).abs() > 0.01) { return None; }
            relayout_log.borrow_mut().push(format!("y-Kompaktierung: Höhe {} → {} px",
                js_number_to_string(js_round(xc_in.layerY[ly.len() - 1])), js_number_to_string(js_round(ly[ly.len() - 1]))));
            let xn = Xc { layerY: ly, ..xc_in.clone() };
            let gn = geometry::geometry(&m, &c, &ras, &ent, &fin, &xn, &lns, &p);
            Some(Relaid { Xc: xn, G: gn })
        };
        let use_relayout = p.yCompact && route_m1;
        let mut ctx: Option<RouteCtx> = None;
        /* `route`: ein Routing-Lauf; nimmt R.relaid (y-Kompaktierung) in Xc/G auf */
        macro_rules! route {
            () => {{
                if route_m1 {
                    let mut trace_buf: Option<Vec<serde_json::Value>> = if std::env::var("SW_TRACE_ROUTE").is_ok() { Some(Vec::new()) } else { None };   // Diagnose: Routing-Trace nach stderr
                    let (r, cx) = with_log!(|l| route_ortho(&m, &c, &ras, &ent, &xc, &gg, &p,
                                              if use_relayout { Some(&relayout) } else { None }, l, trace_buf.as_mut()));
                    if let Some(tb) = &trace_buf { for v in tb { eprintln!("TRACE {}", v); } }
                    for s in relayout_log.borrow_mut().drain(..) { lg!("{}", s); }
                    if let Some(Some(rl)) = &r.relaid { xc = rl.Xc.clone(); gg = rl.G.clone(); }
                    ctx = Some(cx);
                    Some(r)
                } else if route_line {
                    let r = routing_poly::route_poly(&m, &c, &ras, &ent, &xc, &gg, &p);
                    if let Some(Some(rl)) = &r.relaid { xc = rl.Xc.clone(); gg = rl.G.clone(); }
                    Some(r)
                } else { None }
            }};
        }
        let mut rtx: Option<RT> = route!();
        if let Some(r) = rtx.as_ref() {
            lg!("Routing 1: {} Segmente, {} Kreuzungen, chExtra {} Kanäle, xDef {}", r.segs.len(), r.crossPts.len(),
                r.chExtra.iter().filter(|&&e| e > 0.0).count(), r.xDef.len());
        }
        /* Kanäle, deren Spuren nicht auf Markerabstand (R5) auseinanderpassen: Ebenen-Abstände um das
           gemeldete Defizit nachziehen und einmal neu routen — die Spurzahl je Kanal hängt nicht von y
           ab, eine Rückkopplung ist daher exakt */
        if rtx.as_ref().map(|r| r.chExtra.iter().any(|&e| e > 0.0)).unwrap_or(false) {
            let r = rtx.as_ref().unwrap();
            let mut ly = xc.layerY.clone();
            let mut acc = 0.0;
            for k in 1..ly.len() { acc += r.chExtra.get(k - 1).copied().unwrap_or(0.0); ly[k] += acc; }
            xc = Xc { layerY: ly, ..xc.clone() };
            gg = geometry::geometry(&m, &c, &ras, &ent, &fin, &xc, &lns, &p);
            lg!("Routing 2 (Kanalhöhen +{} px) …", js_number_to_string(js_round(acc)));
            rtx = route!();
            let r = rtx.as_ref().unwrap();
            lg!("Routing 2: {} Kreuzungen, xDef {}", r.crossPts.len(), r.xDef.len());
        }
        /* Engstellen in der Breite (Senkrechte unter Markerabstand, R5): alle Spalten rechts jeder
           Engstelle um deren Defizit verschieben — monoton, Reihenfolge und Kreuzungszahl bleiben
           erhalten — dann neu routen. Heuristisch, darum bis zu p.xDefRounds Runden (Default 3)
           bzw. bis nichts mehr gemeldet wird. */
        /* Option compact (nur m1): statt der xDef-Runden die Kompaktierung des fertigen Routings
           (src/routingCompact.js) — Abstände als Bedingungen, Reihenfolge fix, kein neues Routing */
        if p.compact && rtx.is_some() && ctx.is_some() {
            lg!("Kompaktierung …");
            let r = with_log!(|l| routing_compact::compact_routing(ctx.as_mut().unwrap(), &p, l));
            gg = r.G.clone().expect("RT.G"); xc = r.Xc.clone().expect("RT.Xc");   // kompaktierte Kopien (Original bleibt für prev/from)
            lg!("Kompaktierung fertig: {}", serde_json::to_string(&r.comp).unwrap());
            rtx = Some(r);
        }
        let xdr = if p.compact && rtx.as_ref().map(|r| r.comp.is_some()).unwrap_or(false) { 0 }
                  else { p.xDefRounds.unwrap_or(3) };
        let mut round = 0;
        while round < xdr && rtx.as_ref().map(|r| !r.xDef.is_empty()).unwrap_or(false) {
            let def = rtx.as_ref().unwrap().xDef.clone();
            let mut x2 = xc.X.clone();
            for i in 0..x2.len() {
                let mut s = 0.0;
                for dd in &def { if xc.X[i] > dd.x { s += dd.need; } }
                x2[i] += s;
            }
            let mut g_x = xc.gX.clone(); let mut g_w = xc.gW.clone();
            for gi in 0..lns.eg.len() {
                let b = match ent.gBorder[gi].as_ref() { Some(b) => b, None => continue };
                let mut x1 = f64::INFINITY; let mut xr = f64::NEG_INFINITY;
                for &ei in &b.bl { x1 = js_min_f(x1, x2[ei]); }
                for &ei in &b.br { xr = js_max(xr, x2[ei]); }
                g_x[gi] = (x1 + xr) / 2.0; g_w[gi] = xr - x1;
            }
            xc = Xc { X: x2, gX: g_x, gW: g_w, ..xc.clone() };
            gg = geometry::geometry(&m, &c, &ras, &ent, &fin, &xc, &lns, &p);
            lg!("Routing xDef-Runde {} ({} Engstellen) …", round + 1, def.len());
            rtx = route!();
            let r = rtx.as_ref().unwrap();
            lg!("Routing xDef-Runde {}: {} Kreuzungen, xDef {}", round + 1, r.crossPts.len(), r.xDef.len());
            round += 1;
        }
        /* Reparatur-Nachpass (Option repair, nur m1): punktuelle R5-Patches auf der finalen Geometrie —
           einzelne Säulen werden im Fenster um die Stelle umgelegt, kein weiterer Voll-Lauf */
        if p.repair.truthy() && rtx.is_some() && ctx.is_some() {
            lg!("Reparatur-Nachpass …");
            rtx = Some(with_log!(|l| routing_repair::repair_routing(ctx.as_mut().unwrap(), &p.repair, l)));
        }
        /* Lücken-Schluss (Option gapClose, seit v4.13.0, nur m1 mit compact): die vom Routing verlassenen Dummy-Plätze
           der x-Zuweisung schließen — schrumpfender Durchlauf der Kompaktierung auf der fertigen Zeichnung, mit Wächter */
        let mut gap: Option<GapClose> = None;
        if p.gapClose && p.compact && route_m1 && ctx.is_some() && rtx.as_ref().map_or(false, |r| r.comp.is_some()) {
            lg!("Lücken-Schluss …");
            let (r, gs) = with_log!(|l| routing_compact::close_gaps(ctx.as_mut().unwrap(), &p, &lns, l));
            if gs.as_ref().map_or(false, |x| x.kept) { gg = r.G.clone().expect("RT.G"); xc = r.Xc.clone().expect("RT.Xc"); }
            rtx = Some(r); gap = gs;
        }
        gaps.push(gap);
        let used = ctx.as_ref().map_or(false, |cx| cx.n_stem_end > 0);
        cands.push((gg, xc, rtx));
        if !(se_on && used) { break; }                       // nichts gebündelt (oder Gegenlauf fertig)
        lg!("Stamm-Ende: {} Kanten gebündelt — Gegenlauf ohne …", ctx.as_ref().map_or(0, |cx| cx.n_stem_end));
        }
        let mut pick = 0usize;
        if cands.len() == 2 {
            let mut ev: Vec<(usize, usize, usize)> = Vec::new();        // (Routing-Verstöße, Kreuzungspunkte, Knicke)
            for (gc, _, rc) in &cands {
                let gf = if !gc.rects.is_empty() { geometry::fit_frames(&m, gc, rc.as_ref(), &lns) } else { gc.clone() };
                let routed = rc.as_ref().map(|r| Routed { RT: r.clone(), crossRef: fin.cross });
                let (v, _) = rules::split_warnings(rules::check_rules(&m, &c, &ras, &ent, &gf, &lns, &h, &p_all, routed.as_ref()));
                let rv = v.iter().filter(|x| matches!(x.rule, 2 | 3 | 5 | 9 | 13 | 15)).count();
                let (cp, bd) = rc.as_ref().map_or((0, 0), |r| (r.crossPts.len(), drawing_bends(r)));
                ev.push((rv, cp, bd));
            }
            let key = |e: &(usize, usize, usize)| (e.0, e.1 + e.2);
            if key(&ev[1]) < key(&ev[0]) { pick = 1; }
            lg!("Stamm-Ende: mit {} Verstöße / Maß {} ({} + {}), ohne {} / {} ({} + {}) — {}", ev[0].0, ev[0].1 + ev[0].2, ev[0].1, ev[0].2,
                ev[1].0, ev[1].1 + ev[1].2, ev[1].1, ev[1].2, if pick == 0 { "gebündelt" } else { "ohne Stamm-Ende" });
            stem_end_stats = Some(StemEndStats { kept: pick == 0, violOn: ev[0].0, violOff: ev[1].0,
                crossPtsOn: ev[0].1, crossPtsOff: ev[1].1, bendsOn: ev[0].2, bendsOff: ev[1].2 });
        }
        gap_stats = gaps.swap_remove(pick);
        let (gg, xb, rtx) = cands.swap_remove(pick);
        xc = xb;
        g = Some(gg); rt = rtx;
    }
    let mut g = g.expect("G");
    /* Rahmen auf ihren Inhalt verkleinern (seit v3.1.1, geometry.js): Ghost-Lagen aus Etappe 4, die
       das Routing per Stamm verlassen hat, ließen leere Streifen im Rahmen zurück */
    if !g.rects.is_empty() { g = geometry::fit_frames(&m, &g, rt.as_ref(), &lns); }
    /* Bänder schließen (Option bandClose, seit v4.17.0): benachbarte Perioden/Phasen/Subphasen grenzen mit der Fuge bandGap
       aneinander, wenn dazwischen nur Kanten liegen; die Fuge meidet die waagerechten Läufe des fertigen Routings */
    if p.bandClose {
        let (gn, n) = geometry::close_bands(&m, &g, rt.as_ref(), &p);
        if n > 0 { lg!("Bänder geschlossen: {} Grenzen", n); g = gn; }
    }
    lg!("Regelprüfung …");
    let routed = rt.as_ref().map(|r| Routed { RT: r.clone(), crossRef: fin.cross });
    let (viol, warnings) = rules::split_warnings(rules::check_rules(&m, &c, &ras, &ent, &g, &lns, &h, &p, routed.as_ref()));   // Etappe 6
    lg!("Regelprüfung fertig: {} Verstöße, {} Warnungen", viol.len(), warnings.len());
    let ms = t0.elapsed().as_secs_f64() * 1000.0;
    let mut problems = c.problems.clone();
    problems.extend(gp.problems.iter().cloned());
    problems.extend(h.conflicts.iter().cloned());
    problems.extend(ras.problems.iter().cloned());
    if let Some(lm) = ras.layMeta.clone() { problems.push(lm); }
    problems.extend(d.notes.iter().cloned());
    problems.extend(ord.notes.iter().cloned());
    let stats = Stats {
        V: c.graph.V, E: c.graph.vE.len(), L: ras.L, cross: ord.cross,
        crossFine: fin.cross, fineMoves: fin.moves,
        chain: fin.chain.clone(),                        // nur mit chainPass
        dummy: fin.dummy.clone(),                        // nur mit dummyRoute
        crossLocal: ord.crossLocal, layMeta: ras.layMeta.clone(),
        zeitK: ras.problems.len(), hullConf: h.conflicts.len(),
        nImplicit: h.nImplicit, dec: d.stats.clone(),
        dummies: ent.ents.iter().filter(|e| e.kind == "d").count(),
        borders: ent.ents.iter().filter(|e| e.kind == "bl" || e.kind == "br").count(),
        bands: g.bands.len(), rects: g.rects.len(),
        gpBands: g.gpBands.len(), gpImplicit: gp.nImplicit,
        gpZg: gp.contemporary.pairs.len(),               // angenommene Zeitgleich-Paare (NICHT gezeichnet)
        zg: c.zgClasses.len(),
        crossPts: rt.as_ref().map(|r| r.crossPts.len()).unwrap_or(g.crossPts.len()),
        merges: rt.as_ref().map(|r| r.dots.len()), m2: rt.as_ref().map(|r| r.m2.len()),
        bends: rt.as_ref().map(drawing_bends), stemEnd: stem_end_stats, gapClose: gap_stats,
        viol: viol.len(), warnings: warnings.len(), ms,
    };
    PipelineOutcome::Ok(std::boxed::Box::new(PipelineResult { m, C: c, GP: gp, H: h, Ras: ras, D: d, Lns: lns, Ent: ent, Ord: ord,
        Fin: fin, Fin3: fin3, Xc: xc, Xc4: xc4, G: g, RT: rt, viol, warnings, problems, stats }))
}

#[inline] fn js_min_f(a: f64, b: f64) -> f64 { crate::jsmath::js_min(a, b) }

/// Knicke der fertigen Zeichnung (seit v4.12.0, `stats.bends`): je Punkt, an dem eine Waagerechte endet, ein Knick (Ecke
/// oder T-Stück) — außer zwei Waagerechte stoßen dort gerade aneinander und keine Senkrechte endet dort (durchgehende
/// Linie); dazu jedes Ende einer Senkrechten im Inneren einer Waagerechten (T-Anschluss). Zusammen mit `stats.crossPts`
/// das Zeichnungsmaß (Kreuzungen des Routings + Knicke).
pub fn drawing_bends(rt: &RT) -> usize {
    use std::collections::HashMap;
    let key = |x: f64, y: f64| ((x * 4.0).round() as i64, (y * 4.0).round() as i64);
    let live: Vec<&Seg> = rt.segs.iter().filter(|s| s.dead != Some(true)).collect();
    let mut h_end: HashMap<(i64, i64), (u8, u8)> = HashMap::new();          // Punkt → (linke Enden, rechte Enden)
    let mut v_end: HashMap<(i64, i64), (f64, f64)> = HashMap::new();
    let mut hs_by_y: HashMap<i64, Vec<(f64, f64)>> = HashMap::new();
    for s in &live {
        if s.h { let e = h_end.entry(key(s.x1, s.y1)).or_insert((0, 0)); e.0 = 1;
                 let e = h_end.entry(key(s.x2, s.y2)).or_insert((0, 0)); e.1 = 1;
                 hs_by_y.entry((s.y1 * 4.0).round() as i64).or_default().push((s.x1, s.x2)); }
        else { v_end.insert(key(s.x1, s.y1), (s.x1, s.y1)); v_end.insert(key(s.x2, s.y2), (s.x2, s.y2)); }
    }
    let mut n = 0usize;
    for (k, &(l, r)) in &h_end { if l + r == 1 || v_end.contains_key(k) { n += 1; } }
    for (k, &(x, y)) in &v_end {
        if h_end.contains_key(k) { continue; }
        if let Some(l) = hs_by_y.get(&((y * 4.0).round() as i64)) { if l.iter().any(|&(x1, x2)| x > x1 + 0.25 && x < x2 - 0.25) { n += 1; } }
    }
    n
}
