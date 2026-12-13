//! Öffentliche Rust-API (Vertrag, Semver).
//!
//! - [`run`]: Volllauf mit Fortschritts-Callback (`FnMut(&str)`) und Abbruch-Flag (`AtomicBool`),
//!   Ergebnis als [`Outcome`] (Ok · Fatal · Error · Cancelled) — nie eine Panik nach außen.
//! - [`run_json`]: dasselbe mit JSON-Strings als Eingabe (Projekt, Parameter).
//! - [`crate::validate_project::validate_project`]: Projektprüfung ohne Layout.
//! - [`crate::pipeline::run_pipeline`]: der rohe Gesamtlauf (ohne Abbruch, inkrementell möglich).
use crate::constants::*;
use crate::pipeline::run_pipeline;
use crate::routing_ortho::{RT_GAPX, RT_STUB, RT_TS};
use crate::routing_poly::RT_HMAX;
use crate::types::*;
use serde_json::Value;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, Ordering};
#[allow(unused_imports)]
use serde_json as _;

/// Version der Library.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Render-/Routing-Konstanten (px) als JSON.
pub fn constants_json() -> Value {
    serde_json::json!({ "NW": NW, "NH": NH, "GAPY": GAPY, "PAD": PAD, "GX": GX, "DW": DW, "PADG": PADG, "LPAD": LPAD,
            "BXTRA": BXTRA, "GPIN": GPIN, "ZGAP": ZGAP, "MR": MR,
            "RT_STUB": RT_STUB, "RT_TS": RT_TS, "RT_GAPX": RT_GAPX, "RT_HMAX": RT_HMAX })
}

/// Antwort eines Laufs. Genau eine der vier Formen
/// (regulär · `{"fatal":…}` · `{"error":…}` · `{"cancelled":true}`).
#[derive(Debug)]
pub enum Outcome {
    /// Reguläres Ergebnis.
    Ok(std::boxed::Box<PipelineResult>),
    /// Zyklus in der Stratigrafie — Modell und Kontraktion sind enthalten, kein Layout.
    Fatal(PipelineFatal),
    /// Ungültige Eingabe (JSON, Parameter) oder interner Fehler.
    Error(String),
    /// Abbruch über das Flag (am nächsten Fortschrittspunkt).
    Cancelled,
}

/// Panik-Nutzlast für den kooperativen Abbruch (wird in [`run`] gefangen).
pub(crate) struct Cancelled;

/// Stiller Panik-Hook für den Abbruch (einmalig); alle anderen Paniken melden wie gewohnt.
pub(crate) fn install_hook() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        let prev = std::panic::take_hook();
        std::panic::set_hook(std::boxed::Box::new(move |info| {
            if info.payload().downcast_ref::<Cancelled>().is_none() { prev(info); }
        }));
    });
}

/// Projekt-JSON normalisieren (Export-Objekt mit Feld `project` → Projekt).
pub fn project_root(project: &Value) -> &Value { project.get("project").unwrap_or(project) }

/// Volllauf. `project`: Projekt-JSON (Wurzel oder Export mit Feld `project`); `params`: Parameter
/// (fehlende Felder = Default, `Params::default()`); `progress`: erhält die Fortschrittsmeldungen
/// (Texte wie `p.log` der JS-Version) synchron auf dem aufrufenden Thread; `cancel`: wird an jedem
/// Fortschrittspunkt gelesen, `true` ⇒ [`Outcome::Cancelled`]. Kein globaler Zustand; beliebig viele
/// Läufe parallel in verschiedenen Threads.
pub fn run(project: &Value, params: &Params, progress: Option<&mut dyn FnMut(&str)>,
           cancel: Option<&AtomicBool>) -> Outcome {
    let pred = cancel.map(|f| move || f.load(Ordering::Relaxed));
    run_with(project, params, progress, pred.as_ref().map(|p| p as &dyn Fn() -> bool))
}

/// Wie [`run`], Abbruch als beliebiges Prädikat (`true` ⇒ abbrechen); Basis von [`run`].
pub fn run_with(project: &Value, params: &Params, progress: Option<&mut dyn FnMut(&str)>,
                is_cancelled: Option<&dyn Fn() -> bool>) -> Outcome {
    run_from(project, params, None, 0, progress, is_cancelled)
}

/// Kern von [`run_with`]: `run_pipeline` mit Wiedereinstieg, Fortschritt, Abbruch und Panik-Fang.
fn run_from(project: &Value, params: &Params, prev: Option<&PipelineResult>, from: usize,
            mut progress: Option<&mut dyn FnMut(&str)>, is_cancelled: Option<&dyn Fn() -> bool>) -> Outcome {
    install_hook();
    let project = project_root(project);
    let want = is_cancelled.is_some() || progress.is_some();
    let res = catch_unwind(AssertUnwindSafe(|| {
        let mut forward = |msg: &str| {
            if let Some(f) = is_cancelled { if f() { std::panic::panic_any(Cancelled); } }
            if let Some(p) = progress.as_mut() { p(msg); }
        };
        run_pipeline(project, params, prev, from, if want { Some(&mut forward) } else { None })
    }));
    match res {
        Ok(PipelineOutcome::Ok(r)) => Outcome::Ok(r),
        Ok(PipelineOutcome::Fatal(f)) => Outcome::Fatal(f),
        Err(p) if p.downcast_ref::<Cancelled>().is_some() => Outcome::Cancelled,
        Err(p) => Outcome::Error(format!("Panik: {}", p.downcast_ref::<&str>().map(|s| s.to_string())
                                 .or_else(|| p.downcast_ref::<String>().cloned()).unwrap_or_default())),
    }
}

/// Wie [`run`], Eingaben als JSON-Text. `params_json` leer ⇒ Defaults.
pub fn run_json(project_json: &str, params_json: &str, progress: Option<&mut dyn FnMut(&str)>,
                cancel: Option<&AtomicBool>) -> Outcome {
    let project: Value = match serde_json::from_str(project_json) { Ok(v) => v, Err(e) => return Outcome::Error(format!("Projekt-JSON: {e}")) };
    let params: Params = if params_json.trim().is_empty() { Params::default() }
        else { match serde_json::from_str(params_json) { Ok(p) => p, Err(e) => return Outcome::Error(format!("Parameter-JSON: {e}")) } };
    run(&project, &params, progress, cancel)
}

impl Outcome {
    /// JSON-Form (regulär mit `constants` · fatal · error · cancelled).
    pub fn to_json(&self) -> Value {
        match self {
            Outcome::Ok(r) => { let mut v = serde_json::to_value(&**r).unwrap_or(Value::Null);
                if let Value::Object(o) = &mut v { o.insert("constants".into(), constants_json()); } v }
            Outcome::Fatal(f) => { let mut v = serde_json::to_value(f).unwrap_or(Value::Null);
                if let Value::Object(o) = &mut v { o.insert("constants".into(), constants_json()); } v }
            Outcome::Error(e) => serde_json::json!({ "error": e }),
            Outcome::Cancelled => serde_json::json!({ "cancelled": true }),
        }
    }
}
