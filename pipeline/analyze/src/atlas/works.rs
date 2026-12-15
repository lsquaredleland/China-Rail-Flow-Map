//! The per-city passes. Takes the context, the selected cities, their points,
//! the corridor graph and the leg caches; produces, per selected city, every
//! train departing from it (`outbound_works`: dep rows, destination stats,
//! leg keys) and every train arriving there (`inbound_works`: arr rows,
//! source stats), and resolves the inbound-only legs into the caches.

use std::collections::{BTreeMap, HashMap, HashSet};

use super::corridor::{Corridor, LegCaches};
use super::ctx::Ctx;
use crate::flows;
use crate::legs::*;
use crate::timetable::*;

#[derive(Default, Clone)]
pub struct DestStats {
    pub total: u64,
    pub fast: u64,
    pub terminating: u64,
    pub times: Vec<i64>,
    pub rail: Vec<f64>,
    pub calls: Vec<CallRaw>,
    pub first: usize,
}

/// One train's call at one destination city (first stop in that city).
#[derive(Clone)]
pub struct CallRaw {
    /// The train's index into `trains`.
    pub ti: usize,
    pub from_station: String,
    pub depart: String,
    pub arr: String,
    pub dep: String,
    pub off: i64,
    pub term: bool,
    pub leg_cnt: usize,
}

/// One train's boarding at one source city, for the inbound view of the
/// city it later arrives at (first stop in the source city).
#[derive(Clone)]
pub struct InCallRaw {
    /// The train's index into `trains`.
    pub ti: usize,
    pub from_station: String,
    pub depart: String,
    pub arr: String,
    pub off: i64,
    pub started: bool,
    pub okey_station: String,
    pub okey_depart: String,
    pub set: u8,
    pub leg_start: usize,
}

/// Per (destination city, source city) inbound stats; mirrors DestStats.
#[derive(Default)]
pub struct InSrcStats {
    pub total: u64,
    pub fast: u64,
    pub originating: u64,
    pub times: Vec<i64>,
    pub rail: Vec<f64>,
    pub calls: Vec<InCallRaw>,
    pub first: usize,
}

pub struct DepRaw {
    pub code: String,
    pub from_station: String,
    pub depart: String,
    pub to_station: String,
    pub to_city: String,
    pub arrive: String,
    pub dur: Option<i64>,
    pub stops_after: u64,
    pub set: u8,
    pub km: f64,
    pub leg_keys: Vec<(String, String, String)>,
    /// Per leg: travelled key.0 -> key.1 (the key is canonical (min, max)).
    pub leg_fwd: Vec<bool>,
    /// Per leg: index of its departing stop in the train's stop list.
    pub leg_stop: Vec<usize>,
    /// Index of the boarding stop in the train's stop list.
    pub board: usize,
    /// The train's index into `trains`.
    pub ti: usize,
}
/// (class bucket, train index into `trains`, leg keys)
pub type TrainLegs = (usize, usize, Vec<(String, String, String)>);
pub struct CityWork {
    pub zh: String,
    pub outbound: u64,
    pub fully_tracked: u64,
    pub legs: Vec<((String, String, String), u64)>,
    pub dests: Vec<(String, DestStats)>,
    pub deps: Vec<DepRaw>,
    pub home_pt: [f64; 2],
    pub train_leg_keys: Vec<TrainLegs>,
}
pub struct InArrRaw {
    pub code: String,
    pub from_station: String,
    pub from_city: String,
    pub depart: String,
    pub arr_station: String,
    pub arrive: String,
    pub dur: Option<i64>,
    pub stops_before: u64,
    pub set: u8,
    pub km: f64,
    pub leg_keys: Vec<(String, String, String)>,
    /// Per leg: travelled key.0 -> key.1 (the key is canonical (min, max)).
    pub leg_fwd: Vec<bool>,
    /// Per leg: index of its departing stop in the train's stop list.
    pub leg_stop: Vec<usize>,
    /// The train's index into `trains`.
    pub ti: usize,
}
pub struct InCityWork {
    pub zh: String,
    pub arrivals: u64,
    pub sources: Vec<(String, InSrcStats)>,
    pub arrs: Vec<InArrRaw>,
    pub home_pt: [f64; 2],
    pub train_leg_keys: Vec<TrainLegs>,
}

/// The outbound pass's results.
pub struct OutPass {
    pub works: Vec<CityWork>,
    /// dep rows with stations that have no city call: [home city, terminus
    /// city, intermediate city, any]; and the distinct trains behind "any"
    pub skipped_rows: [u64; 4],
    pub skipped_trains: HashSet<String>,
    pub skipped_example: [Option<String>; 3],
    pub throat_stations: HashSet<String>,
}

/// Per-city work: for each selected city, every train departing from it.
pub fn outbound_works(
    cx: &Ctx,
    selected: &[String],
    city_pt: &HashMap<String, [f64; 2]>,
    corr: &Corridor,
    lc: &mut LegCaches,
) -> OutPass {
    let inp = cx.inp;
    let (trains, d1_len) = (&inp.trains, inp.d1_len);
    let (override_map, path_map) = (&inp.override_map, &inp.path_map);
    let (train_names, train_cities) = (&cx.train_names, &cx.train_cities);
    let station_pt = |name: &str| -> Option<[f64; 2]> { cx.station_pt(name) };

    let mut works: Vec<CityWork> = Vec::new();
    // dep rows with stations that have no city call: [home city, terminus
    // city, intermediate city, any]; and the distinct trains behind "any"
    let mut skipped_rows = [0u64; 4];
    let mut skipped_trains: HashSet<String> = HashSet::new();
    let mut skipped_example: [Option<String>; 3] = [None, None, None];
    let mut throat_stations: HashSet<String> = HashSet::new();
    for home_city in selected {
        let mut out_stats: HashMap<String, DestStats> = HashMap::new();
        let mut counter = 0usize;
        let mut leg_count: BTreeMap<(String, String, String), u64> = BTreeMap::new();
        let mut deps: Vec<DepRaw> = Vec::new();
        let mut outbound = 0u64;
        let mut train_legs: Vec<TrainLegs> = Vec::new();
        for (ti, t) in trains.iter().enumerate() {
            let names = &train_names[ti];
            let cities = &train_cities[ti];
            let Some(cd_idx) = flows::departs_from(cities, home_city) else {
                continue;
            };
            outbound += 1;
            let is_fast = ["G", "D", "C", "S"].contains(&t.train_class.as_str());
            let final_city = cities.last().unwrap().clone();
            let mut legs: Vec<(String, String, String)> = Vec::new();
            let (mut leg_fwd, mut leg_stop) = (Vec::new(), Vec::new());
            let mut leg_prefix: Vec<usize> = vec![0; names.len()];
            for k in cd_idx..(names.len() - 1) {
                let (a, b) = (names[k].clone(), names[k + 1].clone());
                if a != b {
                    let key = leg_key3(override_map, t, &a, &b);
                    *leg_count.entry(key.clone()).or_insert(0) += 1;
                    legs.push(key);
                    leg_fwd.push(a < b);
                    leg_stop.push(k);
                }
                leg_prefix[k + 1] = legs.len();
            }
            deps.push(DepRaw {
                code: t.code.clone(),
                from_station: names[cd_idx].clone(),
                depart: t.stops[cd_idx].depart.clone(),
                to_station: names.last().unwrap().clone(),
                to_city: final_city.clone(),
                arrive: t.stops.last().unwrap().arrive.clone(),
                dur: travel_time(&t.stops, cd_idx, t.stops.len() - 1),
                stops_after: (t.stops.len() - 1 - cd_idx) as u64,
                set: if ti < d1_len { 0 } else { 1 },
                km: -1.0,
                leg_keys: legs.clone(),
                leg_fwd,
                leg_stop,
                board: cd_idx,
                ti,
            });
            let mut seen_dest: HashSet<String> = HashSet::new();
            let mut skipped = [false; 3];
            let mut cum_km = 0f64;
            let mut cum_ok = true;
            let mut last_k = cd_idx;
            // j walks cities/names/stops in lockstep; the index is the join.
            for j in (cd_idx + 1)..cities.len() {
                // extend cumulative track distance from stop last_k to stop j
                while last_k < j {
                    let (a, b) = (names[last_k].clone(), names[last_k + 1].clone());
                    if a != b {
                        match leg_km(override_map, &corr.pair_len, t, &a, &b) {
                            Some(l) => cum_km += l,
                            None => cum_ok = false,
                        }
                    }
                    last_k += 1;
                }
                if &cities[j] == home_city || !seen_dest.insert(cities[j].clone()) {
                    // a station with no city call of its own: in the home
                    // city, at the terminus city, or in an intermediate city
                    let class = if &cities[j] == home_city {
                        0
                    } else if j == cities.len() - 1 {
                        1
                    } else {
                        2
                    };
                    skipped[class] = true;
                    skipped_example[class].get_or_insert_with(|| {
                        format!("{} from {}: {}", t.code, home_city, names[j])
                    });
                    continue;
                }
                let dest = cities[j].clone();
                let e = out_stats.entry(dest.clone()).or_insert_with(|| {
                    let v = counter;
                    counter += 1;
                    DestStats {
                        first: v,
                        ..Default::default()
                    }
                });
                e.total += 1;
                if is_fast {
                    e.fast += 1;
                }
                if final_city == dest {
                    e.terminating += 1;
                }
                let tt = travel_time(&t.stops, cd_idx, j);
                if let Some(ttv) = tt {
                    if ttv > 0 && ttv < 6000 {
                        e.times.push(ttv);
                    }
                }
                if cum_ok && cum_km > 0.0 {
                    e.rail.push(cum_km);
                }
                let off = match (mins(&t.stops[cd_idx].depart), tt) {
                    (Some(dm), Some(ttv)) => (dm + ttv) / 1440,
                    _ => 0,
                };
                e.calls.push(CallRaw {
                    ti,
                    from_station: names[cd_idx].clone(),
                    depart: t.stops[cd_idx].depart.clone(),
                    arr: t.stops[j].arrive.clone(),
                    dep: t.stops[j].depart.clone(),
                    off,
                    term: final_city == dest,
                    leg_cnt: leg_prefix[j],
                });
            }
            if cum_ok && cum_km > 0.0 {
                if let Some(d0) = deps.last_mut() {
                    d0.km = cum_km;
                }
            }
            for (n, hit) in skipped_rows.iter_mut().zip(skipped) {
                *n += u64::from(hit);
            }
            if skipped.iter().any(|&x| x) {
                skipped_rows[3] += 1;
                skipped_trains.insert(t.code.clone());
            }
            train_legs.push((inp.country.class_idx(&t.train_class), ti, legs));
        }
        let mut legs_vec: Vec<((String, String, String), u64)> = Vec::new();
        let mut resolved_flags: HashMap<(String, String, String), bool> = HashMap::new();
        for (k, n) in &leg_count {
            let r = resolve_leg3(
                k,
                path_map,
                &corr.adj_pure,
                &corr.adj,
                &corr.pair_len,
                &station_pt,
                &mut lc.leg_cache,
                &mut lc.variant_cache,
                &mut lc.variant_stats,
            );
            resolved_flags.insert(k.clone(), r.is_some());
            legs_vec.push((k.clone(), *n));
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
        deps.sort_by(|x, y| x.depart.cmp(&y.depart).then(x.code.cmp(&y.code)));
        let mut dests: Vec<(String, DestStats)> = out_stats.into_iter().collect();
        dests.sort_by(|a, b| b.1.total.cmp(&a.1.total).then(a.1.first.cmp(&b.1.first)));
        let hp = city_pt.get(home_city).copied().unwrap_or([30.63, 104.13]);
        println!(
            "{}: outbound {} dests {} legs {} fully {}",
            home_city,
            outbound,
            dests.len(),
            legs_vec.len(),
            fully
        );
        works.push(CityWork {
            zh: home_city.clone(),
            outbound,
            fully_tracked: fully,
            legs: legs_vec,
            dests,
            deps,
            home_pt: [hp[1], hp[0]],
            train_leg_keys: train_legs,
        });
    }
    OutPass {
        works,
        skipped_rows,
        skipped_trains,
        skipped_example,
        throat_stations,
    }
}

/// Inbound works: for each selected city, every train arriving there.
/// Mirror of the outbound pass. cd_in = the train's first stop in the city
/// at index >= 1 (a real arrival). Sources = every distinct city boarded
/// before a later arrival in this city; per source, the arrival used is
/// the first home-city stop AFTER boarding, which makes the pair identity
/// srcs[X][P].total == dests[P][X].total exact (checked at assembly).
pub fn inbound_works(
    cx: &Ctx,
    selected: &[String],
    city_pt: &HashMap<String, [f64; 2]>,
    corr: &Corridor,
) -> Vec<InCityWork> {
    let inp = cx.inp;
    let (trains, d1_len) = (&inp.trains, inp.d1_len);
    let override_map = &inp.override_map;
    let (train_names, train_cities) = (&cx.train_names, &cx.train_cities);

    let mut in_works: Vec<InCityWork> = Vec::new();
    for home_city in selected {
        let mut src_stats: HashMap<String, InSrcStats> = HashMap::new();
        let mut counter = 0usize;
        let mut arrs: Vec<InArrRaw> = Vec::new();
        let mut train_leg_keys_in: Vec<TrainLegs> = Vec::new();
        for (ti, t) in trains.iter().enumerate() {
            let names = &train_names[ti];
            let cities = &train_cities[ti];
            let Some(cd_in) = flows::arrives_at(cities, home_city) else {
                continue;
            };
            let is_fast = ["G", "D", "C", "S"].contains(&t.train_class.as_str());
            // prefix track distances from stop 0: cumulative km + bad-leg count
            let mut pref_km: Vec<f64> = vec![0.0; cities.len()];
            let mut pref_bad: Vec<i64> = vec![0; cities.len()];
            for k in 1..cities.len() {
                let (a, b) = (names[k - 1].clone(), names[k].clone());
                pref_bad[k] = pref_bad[k - 1];
                pref_km[k] = pref_km[k - 1];
                if a != b {
                    match leg_km(override_map, &corr.pair_len, t, &a, &b) {
                        Some(l) => pref_km[k] += l,
                        None => pref_bad[k] += 1,
                    }
                }
            }
            let journey_km = if pref_bad[cd_in] == 0 && pref_km[cd_in] > 0.0 {
                pref_km[cd_in]
            } else {
                -1.0
            };
            let mut legs: Vec<(String, String, String)> = Vec::new();
            let (mut leg_fwd, mut leg_stop) = (Vec::new(), Vec::new());
            let mut leg_prefix: Vec<usize> = vec![0; cities.len()];
            for k in 0..cd_in {
                let (a, b) = (names[k].clone(), names[k + 1].clone());
                if a != b {
                    legs.push(leg_key3(override_map, t, &a, &b));
                    leg_fwd.push(a < b);
                    leg_stop.push(k);
                }
                leg_prefix[k + 1] = legs.len();
            }
            for p in leg_prefix.iter_mut().skip(cd_in + 1) {
                *p = legs.len();
            }
            arrs.push(InArrRaw {
                code: t.code.clone(),
                from_station: names[0].clone(),
                from_city: cities[0].clone(),
                depart: t.stops[0].depart.clone(),
                arr_station: names[cd_in].clone(),
                arrive: t.stops[cd_in].arrive.clone(),
                dur: travel_time(&t.stops, 0, cd_in),
                stops_before: cd_in as u64,
                set: if ti < d1_len { 0 } else { 1 },
                km: journey_km,
                leg_keys: legs.clone(),
                leg_fwd,
                leg_stop,
                ti,
            });
            // sources: distinct cities (first index each), home city excluded
            let mut seen_src: HashSet<String> = HashSet::new();
            let mut src_list: Vec<(String, usize)> = Vec::new();
            // k walks cities/names in lockstep; the index is the join.
            #[expect(
                clippy::needless_range_loop,
                reason = "the index is used for more than one slice or for arithmetic; an iterator rewrite reads worse"
            )]
            for k in 0..cities.len() {
                if &cities[k] == home_city {
                    continue;
                }
                if seen_src.insert(cities[k].clone()) {
                    src_list.push((cities[k].clone(), k));
                }
            }
            for (pcity, p_idx) in &src_list {
                let p_idx = *p_idx;
                let Some(arr_j) = (p_idx + 1..cities.len()).find(|&j| &cities[j] == home_city)
                else {
                    continue;
                };
                let e = src_stats.entry(pcity.clone()).or_insert_with(|| {
                    let v = counter;
                    counter += 1;
                    InSrcStats {
                        first: v,
                        ..Default::default()
                    }
                });
                e.total += 1;
                if is_fast {
                    e.fast += 1;
                }
                if p_idx == 0 {
                    e.originating += 1;
                }
                let tt = travel_time(&t.stops, p_idx, arr_j);
                if let Some(ttv) = tt {
                    if ttv > 0 && ttv < 6000 {
                        e.times.push(ttv);
                    }
                }
                if pref_bad[arr_j] - pref_bad[p_idx] == 0 {
                    let d = pref_km[arr_j] - pref_km[p_idx];
                    if d > 0.0 {
                        e.rail.push(d);
                    }
                }
                let off = match (mins(&t.stops[p_idx].depart), tt) {
                    (Some(dm), Some(ttv)) => (dm + ttv) / 1440,
                    _ => 0,
                };
                e.calls.push(InCallRaw {
                    ti,
                    from_station: names[p_idx].clone(),
                    depart: t.stops[p_idx].depart.clone(),
                    arr: t.stops[arr_j].arrive.clone(),
                    off,
                    started: p_idx == 0,
                    okey_station: names[0].clone(),
                    okey_depart: t.stops[0].depart.clone(),
                    set: if ti < d1_len { 0 } else { 1 },
                    leg_start: leg_prefix[p_idx.min(cd_in)],
                });
            }
            train_leg_keys_in.push((inp.country.class_idx(&t.train_class), ti, legs));
        }
        arrs.sort_by(|x, y| x.arrive.cmp(&y.arrive).then(x.code.cmp(&y.code)));
        let mut sources: Vec<(String, InSrcStats)> = src_stats.into_iter().collect();
        sources.sort_by(|a, b| b.1.total.cmp(&a.1.total).then(a.1.first.cmp(&b.1.first)));
        let hp = city_pt.get(home_city).copied().unwrap_or([30.63, 104.13]);
        println!(
            "IN {}: arrivals {} sources {}",
            home_city,
            arrs.len(),
            sources.len()
        );
        in_works.push(InCityWork {
            zh: home_city.clone(),
            arrivals: arrs.len() as u64,
            sources,
            arrs,
            home_pt: [hp[1], hp[0]],
            train_leg_keys: train_leg_keys_in,
        });
    }
    in_works
}

/// Inbound legs resolve exactly like outbound ones. Legs before the first
/// selected city on a train are never seen outbound, so resolve them here
/// (cached per key, so outbound legs are unaffected). Their stations trim
/// throats in the inbound pass only, which keeps outbound flows unchanged.
/// Returns the stations that trim throats in the inbound pass.
pub fn resolve_inbound_legs(
    cx: &Ctx,
    out: &OutPass,
    in_works: &[InCityWork],
    corr: &Corridor,
    lc: &mut LegCaches,
) -> HashSet<String> {
    let path_map = &cx.inp.path_map;
    let throat_stations = &out.throat_stations;
    let station_pt = |name: &str| -> Option<[f64; 2]> { cx.station_pt(name) };

    let mut in_throat_stations = throat_stations.clone();
    for key in in_works
        .iter()
        .flat_map(|w| w.train_leg_keys.iter())
        .flat_map(|(_, _, legs)| legs.iter())
    {
        in_throat_stations.insert(key.0.clone());
        in_throat_stations.insert(key.1.clone());
        resolve_leg3(
            key,
            path_map,
            &corr.adj_pure,
            &corr.adj,
            &corr.pair_len,
            &station_pt,
            &mut lc.leg_cache,
            &mut lc.variant_cache,
            &mut lc.variant_stats,
        );
    }
    in_throat_stations
}
