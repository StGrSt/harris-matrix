//! HMA — Layout-Engine und Prüfbericht in EINEM Modul für den Browser.
//!
//! Seit 2026-12-13 gibt es keinen Server mehr: die Engine `layer-engine` und die
//! Prüfregeln (`audit.rs`, bis dahin `backend/src/audit.rs`) laufen als
//! WebAssembly im Web Worker der App. Ein Einstieg, wie beim Regelmodul:
//!
//!   call(op, eingabe_json, fortschritt) -> ergebnis_json
//!
//! | op | Eingabe                | Ergebnis                                             |
//! |----|------------------------|------------------------------------------------------|
//! | 0  | —                      | `{ "module", "engine" }` (Versionen)                 |
//! | 1  | —                      | Geometrie-Konstanten der Engine                      |
//! | 2  | `{ project, params }`  | `{ "engine", "warnings", "result" }` oder `{ "rejected": { problems, warnings } }` |
//! | 3  | Prüf-Anfrage           | Prüfbericht (Codes + Parameter, keine Texte)         |
//!
//! Operation 2 verhält sich wie früher `POST /api/layout`: erst
//! `validate_project` (fatale Befunde ⇒ `rejected`, die übrigen als
//! `warnings`), dann der Lauf; `result` ist das Ergebnis-JSON der Engine 1:1
//! (regulär · `{fatal}` · `{error}`). Abbruch gibt es hier nicht — die App
//! beendet den Worker.

pub mod audit;

#[cfg(target_arch = "wasm32")]
mod wasm;

use std::io::Write;
use std::sync::atomic::AtomicBool;

use serde::Deserialize;
use serde_json::{json, Value};

pub const OP_VERSION: u32 = 0;
pub const OP_CONSTANTS: u32 = 1;
pub const OP_LAYOUT: u32 = 2;
pub const OP_AUDIT: u32 = 3;

/// Version der eingebundenen Engine.
pub fn library_version() -> &'static str {
    layer_engine::VERSION
}

#[derive(Deserialize)]
struct LayoutRequest {
    project: Value,
    #[serde(default)]
    params: Value,
}

/// Der eine Einstieg. `Err` = Eingabe nicht verwertbar (Text für die Fehlermeldung).
pub fn call(op: u32, input: &str, progress: &mut dyn FnMut(&str)) -> Result<Vec<u8>, String> {
    match op {
        OP_VERSION => Ok(json!({ "module": env!("CARGO_PKG_VERSION"), "engine": library_version() })
            .to_string()
            .into_bytes()),
        OP_CONSTANTS => Ok(layer_engine::constants_json().to_string().into_bytes()),
        OP_LAYOUT => layout(input, progress),
        OP_AUDIT => {
            let req: audit::AuditRequest =
                serde_json::from_str(input).map_err(|e| format!("Ungültige Prüf-Anfrage: {e}"))?;
            if req.edges.iter().any(|e| e.p.len() % 2 != 0) {
                return Err("Ungültige Prüf-Anfrage: Punktliste mit ungerader Länge".to_string());
            }
            let never = AtomicBool::new(false);
            match audit::audit(&req, &never) {
                Ok(report) => serde_json::to_vec(&report).map_err(|e| format!("Serialisierung: {e}")),
                Err(audit::Cancelled) => Err("abgebrochen".to_string()),
            }
        }
        _ => Err(format!("Unbekannte Operation {op}")),
    }
}

fn layout(input: &str, progress: &mut dyn FnMut(&str)) -> Result<Vec<u8>, String> {
    let raw: Value = serde_json::from_str(input).map_err(|e| format!("Kein gültiges JSON: {e}"))?;
    let req: LayoutRequest =
        serde_json::from_value(raw).map_err(|e| format!("Erwartet {{ project, params }}: {e}"))?;
    let params_value = if req.params.is_null() { json!({}) } else { req.params };
    let mut params: layer_engine::Params =
        serde_json::from_value(params_value).map_err(|e| format!("Ungültige Parameter: {e}"))?;
    // `verbose` schreibt auf stderr und ersetzt den Fortschritts-Callback — nie von außen.
    params.verbose = false;

    // Schwere je Befund kommt aus der Library: `fatal` ⇒ der Lauf würde mit Fatal/Error enden;
    // `dropped`/`note` ⇒ die Engine rechnet und verwirft bzw. meldet nur.
    let validation = layer_engine::validate_project(&req.project);
    let (blocking, warnings): (Vec<_>, Vec<_>) =
        validation.problems.iter().partition(|p| p.severity == layer_engine::Severity::Fatal);
    let warnings = serde_json::to_value(&warnings).unwrap_or(Value::Null);
    if !validation.runnable {
        return Ok(json!({
            "rejected": {
                "problems": serde_json::to_value(&blocking).unwrap_or(Value::Null),
                "warnings": warnings,
            }
        })
        .to_string()
        .into_bytes());
    }

    let outcome = layer_engine::run(&req.project, &params, Some(progress), None);
    drop(req.project);
    let result = outcome.to_json();
    drop(outcome);
    // Das Ergebnis kann sehr groß sein (H5000: über 100 MB) — direkt in den
    // Ausgabe-Puffer schreiben statt Text an Text zu hängen.
    let mut out: Vec<u8> = Vec::new();
    let _ = write!(
        out,
        "{{\"engine\":{},\"warnings\":{},\"result\":",
        Value::String(library_version().to_string()),
        warnings
    );
    serde_json::to_writer(&mut out, &result).map_err(|e| format!("Serialisierung: {e}"))?;
    out.push(b'}');
    Ok(out)
}
