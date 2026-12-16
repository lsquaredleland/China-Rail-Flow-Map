//! The atlas audit, check by check; `bin/audit.rs` runs the two passes and
//! the goldens gate.
//!
//! The pack pass (with `AUDIT_PACK_DIR`) checks the packed v2 files on their
//! own terms and collects the counters `goldens.json` gates on. It reads
//! only the pack, never the builder's code:
//! - `pack_pass`: loads the files once, runs the checks below in order and
//!   collects the counters.
//! - `tables`: formats, the files the client loads (timetable, tables,
//!   flow maps, shared geometry) equal to their JSON, city points, train
//!   classes, flow-row class sums, `shared.about`.
//! - `paths`: per-row path continuity outside chord legs, and call cutoffs.
//! - `schedules`: schedules against the table rows, and the station stops
//!   (`dep_stop_pos`) against the schedules and city calls.
//! - `national`: the national table against the flow rows and an
//!   out-path recount.
//! - `national_trains`: the whole per-train paths against the tables and
//!   the national table.
//! - `national_entries`: the national entry minutes, recomputed and
//!   bracketed by stop times.
//! - `national_cities`: the per-city counts, the per-train index and its
//!   event minutes.
//! - `starters`: the per-city starter files against the pack they come from.
//! - `goldens`: the Chengdu counters and the goldens gate itself.
//! - `json`: the readers the pack checks share.
//!
//! The full run reloads the recipe's inputs and recounts the outbound
//! sections from scratch. What it shares with `atlas`: the read-only context
//! (`Ctx`), the origin cities (`select_cities`), the corridor graph
//! (`Corridor`), the leg resolution caches (`LegCaches`), the station
//! lookups of `atlas::walks` (throat grid, `near_station`, section endpoint
//! stations), and the section chaining (`chains`). These are the inputs both
//! sides must agree on, not the counting under test: a recount over a
//! different city list or corridor graph would disagree for reasons that
//! are not bugs. They used to be copied here, which only meant a bug in them
//! would exist twice.
//!
//! What the full run derives on its own, to check the build:
//! - `outbound`: each city's outbound trains, terminating cities and leg
//!   keys, read from the timetable again (not atlas's `outbound_works`).
//! - `recount`: the per-train distinct edge sets and per-city counts (the
//!   audit's own copy of the counting, not atlas's), the section chains over
//!   them without the atlas's chain cuts, and the `Model` the checks read.
//! - `chain_checks`: the flow lost to chains without geometry, the
//!   per-train dedup recount against the signature flows, the worst chain's
//!   breakdown, and flow balance at junctions.
#![expect(
    clippy::cast_possible_truncation,
    clippy::cast_possible_wrap,
    clippy::cast_sign_loss,
    reason = "the audit reads pack JSON integers as indices and reports counts as i64 goldens; every value is a non-negative index or count far below 2^31, and it never writes the pack"
)]

pub mod chain_checks;
pub mod goldens;
pub mod json;
pub mod national;
pub mod national_cities;
pub mod national_entries;
pub mod national_trains;
pub mod outbound;
pub mod pack_pass;
pub mod paths;
pub mod recount;
pub mod schedules;
pub mod starters;
pub mod tables;
