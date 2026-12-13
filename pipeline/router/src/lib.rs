//! corridor-router as a library: per-train corridor inference on an OSM
//! rail network. See README.md for the module map and the seams.
//!
//! Inputs (seams):
//!   schedule   the `crfm-schedule` crate: `ScheduleSource` -> trains,
//!              stops, times; the sources; `[schedule]` selects one
//!   stations   name -> candidate points (`Stations`)
//!   baseline   optional production geometry (`Baseline`)
//!   graph      OSM extract -> rail graph (`NetworkConfig`)
//!   china      today's station, baseline and file-layout inputs
//! Routing + model:
//!   legs, candidates, bridge, evidence, model, infer, decide, canon, validate
//! Outputs:
//!   output     the writers
//! Policy:
//!   config     every threshold and penalty; classes: the class table
pub mod baseline;
pub mod bridge;
pub mod candidates;
pub mod canon;
pub mod china;
pub mod classes;
pub mod config;
pub mod decide;
pub mod evidence;
pub mod graph;
pub mod infer;
pub mod legs;
pub mod model;
pub mod output;
pub mod stations;
pub mod validate;
