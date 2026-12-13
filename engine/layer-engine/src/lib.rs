//! layer-engine — Layout-Engine für Harris-Matrizen (Sugiyama mit Perioden-Bändern, Gruppen-Rahmen,
//! Zeitgleich-Klassen, gemergtes Kantenrouting, Regelprüfung). Rust-Port der JS-Bibliothek v3.1.1,
//! bitidentisch; seit v3.2.0 nur noch Rust.
//!
//! Öffentliche API (Vertrag, Semver): [`run`], [`run_json`], [`run_with`], [`Outcome`],
//! [`validate_project`], [`Params`], [`PipelineResult`]. Interna: je JS-Datei ein
//! Modul.
pub mod jsmath;
pub mod jscoll;
pub mod constants;
pub mod types;
pub mod sortkeys;        // src/sortkeys.js
pub mod model;           // src/model.js
pub mod validate;        // src/validate.js
pub mod hull;            // src/hull.js (hullRule, hullExpand, groupPhaseRule)
pub mod layering;        // src/layering.js
pub mod raster;          // src/raster.js
pub mod decompose;       // src/decompose.js (decompose, decomposeExpand, buildLanes)
pub mod entities;        // src/entities.js (buildEntities, laneMLA)
pub mod ordering;        // src/ordering.js
pub mod refine;          // src/refine.js
pub mod adopt;           // späte Brücken-Adoption (seit v3.14.0, keine JS-Entsprechung)
pub mod xcoords;         // src/xcoords.js
pub mod xcoords_bk;      // src/xcoordsBK.js
pub mod chainpass;       // src/chainpass.js
pub mod dummyroute;      // Dummy-Neusetzung (seit v4.11.0, keine JS-Entsprechung)
pub mod chainswap;       // Ketten-Tausch (seit v4.16.0, keine JS-Entsprechung)
pub mod zgnear;          // Klassennähe (seit v4.11.0, keine JS-Entsprechung)
pub mod geometry;        // src/geometry.js (geometry, labelOpts, layerNeeds, applyMinWidths, fitFrames …)
pub mod routing_ortho;   // src/routingOrtho.js
pub mod routing_poly;    // src/routingPoly.js
pub mod routing_repair;  // src/routingRepair.js
pub mod routing_compact; // src/routingCompact.js
pub mod rules;           // src/rules.js
pub mod zeitlos;         // Zeitlosgruppen (seit v4.6.0, keine JS-Entsprechung)
pub mod spatial;         // Kandidaten-Indizes (seit v3.5.1, keine JS-Entsprechung)
pub mod pipeline;        // src/pipeline.js
pub mod api;             // Rust-API: run/run_json/Outcome
pub mod validate_project; // Projektprüfung ohne Layout
pub use api::{constants_json, run, run_json, run_with, Outcome, VERSION};
pub use validate_project::{validate_project, severity_of, Validation, Problem, Severity};
pub use types::{Params, PipelineResult, PipelineFatal, PipelineOutcome};
