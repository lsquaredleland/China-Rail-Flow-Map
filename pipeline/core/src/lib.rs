//! The small helpers the pipeline crates share, one copy each.
//!
//! - `geo`: the `LatLon` / `LonLat` coordinate newtypes.
//! - `polyline`: the Google polyline codec at 1e5 and 1e4.

pub mod geo;
pub mod polyline;
