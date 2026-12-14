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
//! - `facts`: geometry facts the client reads instead of deriving (track
//!   lengths along each polyline, the ferry crossing).
//! - `entries`: national entry minutes (when each train's animated dot first
//!   reaches each section it counts on).
//! - `pack`, `packdiff`: reading the v2 pack files and diffing two packs.
//! - `provenance`: the build block (`shared.build`) recorded in the pack.
//! - `model`: output row types.
//! - `atlas`: the atlas build's stages (per-city passes, sections, national,
//!   assembly, schedules, close-ups) and its shared front end (context, origin
//!   cities, principal points, corridor graph, leg caches), which `audit`
//!   uses too.
//! - `audit`: the audit's checks (the pack pass, the full-run recount and
//!   the goldens gate), which `bin/audit.rs` runs.
//! - `cn`: China-specific data (gazetteer, corrections, train classes).

pub mod atlas;
pub mod audit;
pub mod chains;
pub mod cn;
pub mod columns;
pub mod entries;
pub mod facts;
pub mod flows;
pub mod geo;
pub mod inputs;
pub mod legs;
pub mod legwalk;
pub mod model;
pub mod names;
pub mod osm;
pub mod pack;
pub mod packdiff;
pub use crfm_core::polyline;
pub mod provenance;
pub mod timetable;
pub mod trainpath;
