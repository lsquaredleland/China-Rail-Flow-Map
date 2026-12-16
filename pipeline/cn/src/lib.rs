//! Everything specific to China's rail network and 12306 timetables: the city
//! gazetteer (with corrections), English station names, the train-class
//! letters, the Qiongzhou Strait ferry, the featured origins and the dated
//! input file names. Generic pipeline code must not hard-code place names; it
//! takes them through `analyze`'s `Country` seam, which this crate fills.

pub mod classes;
pub mod ferry;
pub mod files;
pub mod gazetteer;
mod names;
pub mod station_en;

pub use classes::class_idx;
pub use gazetteer::{city2, city_of, city_point_override};
pub use station_en::station_en;

/// Cities always offered as origins even when outside the top 100 by outbound
/// trains: (zh, en). Lhasa and Hong Kong are served by few trains but are
/// featured on the map.
pub const FEATURED_ORIGINS: [(&str, &str); 2] = [("拉萨", "Lhasa"), ("香港", "Hong Kong")];

/// The cities that get a starter file (docs/PACK_FORMAT.md "Starter files"):
/// a small file with only that city's opening outbound map, which the site
/// draws before the full data arrives. Origin names (zh). Adding a city is one
/// entry here plus `just starters`.
pub const STARTER_CITIES: [&str; 1] = ["广州"];

/// Who publishes the timetables, as the pack's `shared.about` sentence names
/// them (`crfm_pack::provenance::about_block`).
pub const TIMETABLE_SOURCE: &str = "China Railway (12306)";
