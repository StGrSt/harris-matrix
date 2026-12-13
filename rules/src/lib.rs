//! HMA-Regelmodul (Stufe 0 Pilot 2026-12-09, Stufe 1 Perioden/Schranken,
//! Stufe 2 Gleichsetzen/Zeitgleich/Gruppenphasen und Stufe 4 Import-Validierung
//! 2026-12-10).
//!
//! EINE Bibliothek für drei Umgebungen:
//!   * Browser  — WebAssembly (`wasm.rs`, rohe Exporte ohne wasm-bindgen),
//!   * Android  — native Bibliothek über JNI (`android.rs`),
//!   * Server   — als Rust-Crate (`call` bzw. die Funktionen der Module).
//!
//! VERTRAG: jede Funktion rechnet EXAKT wie ihre TypeScript-Vorlage in
//! `web/src/state/utils` — gleiche Ergebnisse, gleiche Reihenfolge (Map/Set
//! von JavaScript behalten die Einfüge-Reihenfolge), gleiche Sonderfälle.
//! Abnahme je Funktion: Vergleichstest TS gegen Rust mit null Abweichungen
//! (`web/scripts/rules-parity.mts`).
//!
//! Schnittstelle: `call(op, eingabe_json) -> Ergebnis-JSON | Fehlertext`.
//! Ids sind Zeichenketten und werden nur auf Gleichheit verglichen. Listen
//! kommen FLACH an (`[von0, nach0, von1, nach1, …]`) — das hält das Einlesen
//! kurz. Bei einem Fehler (ungültige Eingabe) rechnet der Aufrufer mit der
//! TypeScript-Fassung weiter; das Modul rät nie.

pub mod chrono;
pub mod classes;
pub mod graph;
pub mod group_phases;
mod import_json;
pub mod import_validation;
pub mod intern;
pub mod periods;
pub mod same_as;
pub mod same_as_periods;

#[cfg(target_os = "android")]
mod android;
#[cfg(target_arch = "wasm32")]
mod wasm;

/// Operationen — die Nummern sind Vertrag mit `web/src/state/utils/rulesEngine.ts`.
pub const OP_VERSION: u32 = 0;
pub const OP_BUILD_SAME_AS_REP: u32 = 1;
pub const OP_VALIDATE_EDGE: u32 = 2;
pub const OP_FIND_FORWARD_PATH: u32 = 3;
pub const OP_REDUNDANT_EDGE_IDS: u32 = 4;
// Stufe 1: Perioden und Schranken.
pub const OP_BUILD_PERIOD_CHRONOLOGY: u32 = 5;
pub const OP_PERIOD_LINK_CANDIDATE: u32 = 6;
pub const OP_CAN_ADD_SUB_PERIOD: u32 = 7;
pub const OP_INTRINSIC_PERIOD_BOUNDS: u32 = 8;
pub const OP_COMPUTE_PERIOD_BOUNDS: u32 = 9;
pub const OP_CAN_ASSIGN_SU_TO_PERIOD: u32 = 10;
pub const OP_CAN_REMOVE_SU_FROM_PERIOD: u32 = 11;
pub const OP_CAN_REORDER_PERIOD: u32 = 12;
pub const OP_FIND_CASCADE_PERIOD_NODES: u32 = 13;
pub const OP_FIND_PERIOD_VIOLATIONS: u32 = 14;
pub const OP_FIND_LINK_ENCLOSED_SUS: u32 = 15;
pub const OP_FIND_RELATION_PERIOD_CONFLICT: u32 = 16;
pub const OP_BOUND_PERIOD_FOR_SLOT: u32 = 17;
pub const OP_BOUNDS_INTERVAL: u32 = 18;
pub const OP_BOUNDS_FROM_SLOTS: u32 = 19;
pub const OP_IMPLICIT_GROUP_BOUNDS: u32 = 20;
pub const OP_CHECK_GROUP_BOUNDS: u32 = 21;
// Stufe 2: Gleichsetzen, Zeitgleich, Gruppenphasen.
pub const OP_CAN_ADD_SAME_AS_PAIR: u32 = 22;
pub const OP_CHRONOLOGICAL_REACH: u32 = 23;
pub const OP_FIND_SAME_AS_PERIOD_CONFLICTS: u32 = 24;
pub const OP_IMPLIED_PERIOD_ASSIGNMENTS: u32 = 25;
pub const OP_CAN_ADD_CONTEMPORARY_PAIR: u32 = 26;
pub const OP_CONTEMPORARY_EDGE_CONFLICT: u32 = 27;
pub const OP_CONTEMPORARY_BLOCKED_CANDIDATES: u32 = 28;
pub const OP_FIND_GROUP_PHASE_CONFLICT: u32 = 29;
pub const OP_GROUP_PHASE_BLOCKED_CANDIDATES: u32 = 30;
pub const OP_FIND_ENCLOSED_GROUP_CANDIDATES: u32 = 31;
// Stufe 4: Import-Validierung. Eingabe ist hier der rohe Snapshot selbst (JSON-Text).
pub const OP_VALIDATE_PROJECT_SNAPSHOT: u32 = 32;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Der eine Einstieg aller drei Umgebungen.
pub fn call(op: u32, input: &str) -> Result<String, String> {
    match op {
        OP_VERSION => Ok(format!("\"{VERSION}\"")),
        OP_BUILD_SAME_AS_REP => same_as::build_same_as_rep_json(input),
        OP_VALIDATE_EDGE => graph::validate_edge_json(input),
        OP_FIND_FORWARD_PATH => graph::find_forward_path_json(input),
        OP_REDUNDANT_EDGE_IDS => graph::redundant_edge_ids_json(input),
        OP_BUILD_PERIOD_CHRONOLOGY => chrono::build_period_chronology_json(input),
        OP_PERIOD_LINK_CANDIDATE => chrono::period_link_candidate_json(input),
        OP_CAN_ADD_SUB_PERIOD => chrono::can_add_sub_period_json(input),
        OP_INTRINSIC_PERIOD_BOUNDS => periods::intrinsic_period_bounds_json(input),
        OP_COMPUTE_PERIOD_BOUNDS => periods::compute_period_bounds_json(input),
        OP_CAN_ASSIGN_SU_TO_PERIOD => periods::can_assign_json(input),
        OP_CAN_REMOVE_SU_FROM_PERIOD => periods::can_remove_json(input),
        OP_CAN_REORDER_PERIOD => periods::can_reorder_json(input),
        OP_FIND_CASCADE_PERIOD_NODES => periods::find_cascade_json(input),
        OP_FIND_PERIOD_VIOLATIONS => periods::find_period_violations_json(input),
        OP_FIND_LINK_ENCLOSED_SUS => periods::find_link_enclosed_json(input),
        OP_FIND_RELATION_PERIOD_CONFLICT => periods::find_relation_period_conflict_json(input),
        OP_BOUND_PERIOD_FOR_SLOT => periods::bound_period_for_slot_json(input),
        OP_BOUNDS_INTERVAL => periods::bounds_interval_json(input),
        OP_BOUNDS_FROM_SLOTS => periods::bounds_from_slots_json(input),
        OP_IMPLICIT_GROUP_BOUNDS => periods::implicit_group_bounds_json(input),
        OP_CHECK_GROUP_BOUNDS => periods::check_group_bounds_json(input),
        OP_CAN_ADD_SAME_AS_PAIR => classes::can_add_same_as_pair_json(input),
        OP_CHRONOLOGICAL_REACH => classes::chronological_reach_json(input),
        OP_FIND_SAME_AS_PERIOD_CONFLICTS => same_as_periods::find_same_as_period_conflicts_json(input),
        OP_IMPLIED_PERIOD_ASSIGNMENTS => same_as_periods::implied_period_assignments_json(input),
        OP_CAN_ADD_CONTEMPORARY_PAIR => classes::can_add_contemporary_pair_json(input),
        OP_CONTEMPORARY_EDGE_CONFLICT => classes::contemporary_edge_conflict_json(input),
        OP_CONTEMPORARY_BLOCKED_CANDIDATES => classes::contemporary_blocked_candidates_json(input),
        OP_FIND_GROUP_PHASE_CONFLICT => group_phases::find_group_phase_conflict_json(input),
        OP_GROUP_PHASE_BLOCKED_CANDIDATES => group_phases::group_phase_blocked_candidates_json(input),
        OP_FIND_ENCLOSED_GROUP_CANDIDATES => classes::find_enclosed_group_candidates_json(input),
        OP_VALIDATE_PROJECT_SNAPSHOT => import_validation::validate_project_snapshot_json(input),
        _ => Err(format!("unbekannte Operation {op}")),
    }
}

pub(crate) fn bad_input(e: impl std::fmt::Display) -> String {
    format!("Eingabe ungültig: {e}")
}

pub(crate) fn to_json<T: serde::Serialize>(v: &T) -> Result<String, String> {
    serde_json::to_string(v).map_err(|e| format!("Ausgabe: {e}"))
}
