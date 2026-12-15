//! The full run's own reading of the timetable: each selected city's
//! outbound trains, the cities they terminate in and their leg keys, derived
//! again here (not atlas's `outbound_works`), with every leg resolved into
//! the shared leg caches. Prints each city's outbound, destination, leg and
//! fully-tracked counts.

use std::collections::{BTreeMap, HashMap, HashSet};

use crate::atlas::corridor::{Corridor, LegCaches};
use crate::atlas::ctx::Ctx;
use crate::atlas::works::TrainLegs;
use crate::legs::*;

/// One selected city's outbound trains, as the recount needs them.
pub struct CityWork {
    pub zh: String,
    /// Trains leaving the city.
    pub outbound: u64,
    /// Per destination city: the trains that terminate there.
    pub terminating: HashMap<String, u64>,
    /// Per outbound train: its class bucket, train index and leg keys from
    /// the city on.
    pub train_leg_keys: Vec<TrainLegs>,
}

/// Every selected city's work, and the leg end stations (whose throats the
/// recount trims).
pub struct OutboundWorks {
    pub works: Vec<CityWork>,
    pub throat_stations: HashSet<String>,
}

/// Re-derives each selected city's outbound trains and their leg keys from
/// the timetable (independent of atlas.rs's `outbound_works`), resolving
/// every leg into the shared leg caches.
pub fn outbound_works(
    cx: &Ctx,
    selected: &[String],
    corr: &Corridor,
    lc: &mut LegCaches,
) -> OutboundWorks {
    let override_map = &cx.inp.override_map;
    let trains = &cx.inp.trains;
    let path_map = &cx.inp.path_map;
    let train_names = &cx.train_names;
    let train_cities = &cx.train_cities;
    let station_pt = |name: &str| -> Option<[f64; 2]> { cx.station_pt(name) };
    let pair_len = &corr.pair_len;
    let adj_pure = &corr.adj_pure;
    let adj = &corr.adj;
    let leg_cache = &mut lc.leg_cache;
    let variant_cache = &mut lc.variant_cache;
    let variant_stats = &mut lc.variant_stats;

    let mut works: Vec<CityWork> = Vec::new();
    let mut throat_stations: HashSet<String> = HashSet::new();
    for home_city in selected {
        let mut terminating: HashMap<String, u64> = HashMap::new();
        let mut leg_count: BTreeMap<(String, String, String), u64> = BTreeMap::new();
        let mut outbound = 0u64;
        let mut train_legs: Vec<TrainLegs> = Vec::new();
        for (ti, t) in trains.iter().enumerate() {
            let names = &train_names[ti];
            let cities = &train_cities[ti];
            let Some(cd_idx) = cities.iter().position(|c| c == home_city) else {
                continue;
            };
            if cd_idx + 1 >= cities.len() {
                continue;
            }
            outbound += 1;
            let final_city = cities.last().unwrap();
            let mut seen_dest: HashSet<&str> = HashSet::new();
            for c in &cities[cd_idx + 1..] {
                if c == home_city || !seen_dest.insert(c) {
                    continue;
                }
                let e = terminating.entry(c.clone()).or_insert(0);
                if c == final_city {
                    *e += 1;
                }
            }
            let mut legs: Vec<(String, String, String)> = Vec::new();
            for j in cd_idx..(names.len() - 1) {
                let (a, b) = (names[j].clone(), names[j + 1].clone());
                if a == b {
                    continue;
                }
                let key = leg_key3(override_map, t, &a, &b);
                *leg_count.entry(key.clone()).or_insert(0) += 1;
                legs.push(key);
            }
            train_legs.push((cx.inp.country.class_idx(&t.train_class), ti, legs));
        }
        let mut resolved_flags: HashMap<(String, String, String), bool> = HashMap::new();
        for k in leg_count.keys() {
            let r = resolve_leg3(
                k,
                path_map,
                adj_pure,
                adj,
                pair_len,
                &station_pt,
                leg_cache,
                variant_cache,
                variant_stats,
            );
            resolved_flags.insert(k.clone(), r.is_some());
            throat_stations.insert(k.0.clone());
            throat_stations.insert(k.1.clone());
        }
        let mut fully = 0u64;
        for (_, _, legs) in &train_legs {
            if legs
                .iter()
                .all(|k| resolved_flags.get(k).copied().unwrap_or(false))
            {
                fully += 1;
            }
        }
        println!(
            "{}: outbound {} dests {} legs {} fully {}",
            home_city,
            outbound,
            terminating.len(),
            leg_count.len(),
            fully
        );
        works.push(CityWork {
            zh: home_city.clone(),
            outbound,
            terminating,
            train_leg_keys: train_legs,
        });
    }
    OutboundWorks {
        works,
        throat_stations,
    }
}
