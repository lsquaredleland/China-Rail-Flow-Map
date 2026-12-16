//! The country seam: what the atlas build, the packer and the audit ask of a
//! country's data, and nothing else. `atlas`, `atlaspack` and `audit` pick
//! the country in `main` (today always [`China`]) and pass it down: through
//! `Inputs::country` to everything that reads the recipe's inputs, and as an
//! argument to the pack-only checks and `entries::from_pack`.
//!
//! The data lives in a country crate (China: `crfm-cn`), which knows nothing
//! about this trait; the implementation here only forwards to it. A second
//! country adds its own crate and one `impl Country` beside [`China`].

use crfm_pack::facts::Crossing;
use std::collections::HashMap;

/// A country's rail data, as the pipeline uses it.
pub trait Country: Sync {
    /// The city (gazetteer name) a station belongs to.
    fn city_of(&self, station: &str) -> String;
    /// A city's map point when the gazetteer overrides the median of its
    /// stations.
    fn city_point_override(&self, city: &str) -> Option<[f64; 2]>;
    /// A station's English name, given the cities' English names.
    fn station_en(&self, station: &str, city_en: &HashMap<String, String>) -> String;
    /// A train class's bucket: an index into [`Country::class_buckets`].
    fn class_idx(&self, class: &str) -> usize;
    /// The class buckets in index order (shipped as `class_buckets`).
    fn class_buckets(&self) -> &'static [&'static str];
    /// Cities always offered as origins: (name, English name).
    fn featured_origins(&self) -> &'static [(&'static str, &'static str)];
    /// The origins (zh) that get a starter file, in order.
    fn starter_cities(&self) -> &'static [&'static str];
    /// The train ferry crossing whose water leg the pack flags.
    fn ferry(&self) -> Crossing;
    /// Who publishes the timetables, as `shared.about` names them.
    fn timetable_source(&self) -> &'static str;
    /// The station coordinate table, relative to the data dir.
    fn stations_file(&self) -> &'static str;
    /// The default OSM rail extract, relative to the data dir.
    fn osm_extract(&self) -> &'static str;
}

/// China (`crfm-cn`).
pub struct China;

impl Country for China {
    fn city_of(&self, station: &str) -> String {
        crfm_cn::city_of(station)
    }
    fn city_point_override(&self, city: &str) -> Option<[f64; 2]> {
        crfm_cn::city_point_override(city)
    }
    fn station_en(&self, station: &str, city_en: &HashMap<String, String>) -> String {
        crfm_cn::station_en(station, city_en)
    }
    fn class_idx(&self, class: &str) -> usize {
        crfm_cn::class_idx(class)
    }
    fn class_buckets(&self) -> &'static [&'static str] {
        &crfm_cn::classes::CLASS_BUCKETS
    }
    fn featured_origins(&self) -> &'static [(&'static str, &'static str)] {
        &crfm_cn::FEATURED_ORIGINS
    }
    fn starter_cities(&self) -> &'static [&'static str] {
        &crfm_cn::STARTER_CITIES
    }
    fn ferry(&self) -> Crossing {
        crfm_cn::ferry::QIONGZHOU
    }
    fn timetable_source(&self) -> &'static str {
        crfm_cn::TIMETABLE_SOURCE
    }
    fn stations_file(&self) -> &'static str {
        crfm_cn::files::GTFS_STOPS
    }
    fn osm_extract(&self) -> &'static str {
        crfm_cn::files::OSM_EXTRACT
    }
}
