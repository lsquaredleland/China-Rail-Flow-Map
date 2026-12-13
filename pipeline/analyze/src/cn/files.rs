//! China-specific input file names (dated GTFS / OSM dumps; the 12306
//! deliverables' names live with their loader, `crfm_schedule::DELIVERABLES`).

/// Station coordinate table (GTFS `stops.txt`) under the output dir.
pub const GTFS_STOPS: &str = "gtfs-2026-10-21/stops.txt";
/// Default OSM rail extract under the data dir (`CRFM_OSM_PATH` overrides).
pub const OSM_EXTRACT: &str = "osm/china-rail.osm";
