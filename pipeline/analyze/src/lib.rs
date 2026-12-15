//! Shared library for the analyze pipeline binaries (`atlas`, `audit`, ...).
//!
//! Layout, generic first:
//! - `names`, `geo`, `polyline`: text, geometry and codec helpers (`polyline`
//!   and the `geo` coordinate types come from `crfm_core`, the `names::clean`
//!   key from `crfm_schedule`).
//! - `timetable`: the timetable shape and clock arithmetic (the
//!   `crfm-schedule` crate, which also loads the schedule sources).
//! - `legs`: pair paths / router leg paths / overrides -> leg geometry.
//! - `legwalk`: a leg's walk over its track segments, station throats and
//!   one row's path of sections.
//! - `osm`: reading node coordinates and way classes from an OSM XML extract.
//! - `inputs`: the recipe's input files (env-driven paths) loaded in one place.
//! - `chains`: station-chain canonicalization.
//! - `flows`: the static-flow counting rule (per-train edge sets) and the
//!   national per-section table.
//! - `trainpath`: joining a train's path stretches into its whole path.
//! - `entries`: national entry minutes (when each train's animated dot first
//!   reaches each section it counts on).
//! - `provenance`: the build block (`shared.build`) recorded in the pack,
//!   from the inputs this run read (the rest of provenance, and the pack
//!   format itself, is the `crfm-pack` crate).
//! - `model`: output row types.
//! - `atlas`: the atlas build's stages (per-city passes, sections, national,
//!   assembly, schedules, close-ups) and its shared front end (context, origin
//!   cities, principal points, corridor graph, leg caches), which `audit`
//!   uses too.
//! - `audit`: the audit's checks (the pack pass, the full-run recount and
//!   the goldens gate), which `bin/audit.rs` runs.
//! - `country`: the country seam (`Country`, and `China`, which forwards to
//!   the `crfm-cn` crate: gazetteer, English names, train classes, ferry).

pub mod atlas;
pub mod audit;
pub mod chains;
pub mod country;
pub mod entries;
pub mod flows;
pub mod geo;
pub mod inputs;
pub mod legs;
pub mod legwalk;
pub mod model;
pub mod names;
pub mod osm;
pub use crfm_core::polyline;
pub mod provenance;
pub mod timetable;
pub mod trainpath;
