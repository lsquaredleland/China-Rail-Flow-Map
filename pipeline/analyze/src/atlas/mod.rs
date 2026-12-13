//! The atlas build, stage by stage; `bin/atlas.rs` calls the stages in order.
//!
//! The shared front end, which `audit` (the full-run checks) also starts
//! from, so it recounts the same trains over the same corridor graph (what
//! the audit re-derives on its own is listed in its module doc):
//! - `ctx`: the read-only context, the selected origin cities and their
//!   principal points.
//! - `corridor`: the corridor graph legs resolve over, and the leg caches.
//!
//! The atlas stages, in the order they run:
//! - `works`: the per-city outbound and inbound passes.
//! - `walks`: oriented leg walks, throat grids, and the `Model` the later
//!   stages read.
//! - `sections`: each direction's atomic sections and per-city flow rows.
//! - `national`: the national table, the national trains' whole paths, the
//!   per-city counts and the per-train index.
//! - `assemble`: the per-origin output and the shared throat geometry.
//! - `schedules`: every train's full stop list.
//! - `closeup`: station places and the city close-up stations (last).
//!
//! What they fill: `output` (the serialized atlas file) and `interner` (the
//! city, station, train and line tables).

pub mod assemble;
pub mod closeup;
pub mod corridor;
pub mod ctx;
pub mod interner;
pub mod national;
pub mod output;
pub mod schedules;
pub mod sections;
pub mod walks;
pub mod works;
