//! The v2 pack format, shared by the programs that write, check and diff it
//! (`atlaspack` and `audit` in `analyze`, `secdiff` here). It knows the pack's
//! bytes and nothing about how the atlas is built or which country it maps.
//!
//! - `pack`: the format version (`DATA_FMT`) and the readers (Brotli or plain
//!   files, the flow-row and table expansion).
//! - `flows`: the out-map and in-map as compact integer streams
//!   (`crfm-flows-1`, writer and reader).
//! - `tables`: the per-train tables coded for the wire (layout
//!   `crfm-tables-2`, a safetensors file; writer and reader).
//! - `timetable`: the timetable coded for the wire (layout
//!   `crfm-timetable-1`; writer and reader).
//! - `provenance`: the build block's hash and pipeline tree, and the
//!   `shared.about` block.
//! - `facts`: geometry facts the client reads instead of deriving (track
//!   lengths on the client's own decoded points, a water crossing's split).
//! - `geomcodec`: the compact track-geometry format of the shared file
//!   (`crfm-geom-1`, range-coded streams; encoder and decoder).
//! - `national`: the national index, entries and trains files as compact
//!   streams (`crfm-nindex-1`, `crfm-nentries-1`, `crfm-ntrains-1`).
//! - `legs`: route legs keyed by station pair, shared by the compact formats.
//! - `varint`: the varint stream container of the compact files.
//! - `packdiff`: the diff of two packs that `secdiff --packs` prints.
//! - `starter`: the per-city starter files (a city's opening map, drawn
//!   before the full files arrive), derived from the pack files alone.

pub mod facts;
pub mod flows;
pub mod geomcodec;
pub mod legs;
pub mod national;
pub mod pack;
pub mod packdiff;
pub mod provenance;
pub mod starter;
pub mod tables;
pub mod timetable;
pub mod varint;
