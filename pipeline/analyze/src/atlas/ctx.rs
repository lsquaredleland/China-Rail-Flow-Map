//! The read-only context every atlas phase shares, and the two city-level
//! choices made from it: which cities are origins, and each city's point.

use std::collections::{HashMap, HashSet};

use crate::inputs;
use crate::names::clean;

/// Read-only state every phase shares: the loaded inputs plus what is derived
/// from them once (per-train cleaned names and cities).
pub struct Ctx<'a> {
    pub inp: &'a inputs::Inputs,
    pub train_names: Vec<Vec<String>>,
    pub train_cities: Vec<Vec<String>>,
}

impl<'a> Ctx<'a> {
    pub fn new(inp: &'a inputs::Inputs) -> Ctx<'a> {
        let train_names: Vec<Vec<String>> = inp
            .trains
            .iter()
            .map(|t| t.stops.iter().map(|s| clean(&s.name)).collect())
            .collect();
        let train_cities: Vec<Vec<String>> = train_names
            .iter()
            .map(|ns| ns.iter().map(|n| inp.country.city_of(n)).collect())
            .collect();

        Ctx {
            inp,
            train_names,
            train_cities,
        }
    }

    /// A station's point, `[lat, lon]`.
    pub fn station_pt(&self, name: &str) -> Option<[f64; 2]> {
        self.inp.stations.point(name)
    }

    /// The `[lon, lat]` points of a vertex-id segment (ids without a
    /// coordinate are skipped).
    pub fn seg_coords(&self, ids: &[i64]) -> Vec<[f64; 2]> {
        ids.iter()
            .filter_map(|id| self.inp.coords.get(id).copied())
            .collect()
    }
}

/// Rank cities by outbound trains and pick the top 100 plus the featured ones.
///
/// `tiers` also prints the outbound-train tier histogram. The atlas log has
/// it; the audit log does not (it is a log line only, nothing reads it).
pub fn select_cities(cx: &Ctx, tiers: bool) -> Vec<String> {
    let train_cities = &cx.train_cities;
    let en = |c: &str| -> String { cx.inp.en(c) };

    let mut outbound_count: HashMap<String, u64> = HashMap::new();
    for cities in train_cities {
        let mut seen: HashSet<&str> = HashSet::new();
        for (i, c) in cities.iter().enumerate() {
            if i + 1 < cities.len() && seen.insert(c.as_str()) {
                *outbound_count.entry(c.clone()).or_insert(0) += 1;
            }
        }
    }
    let mut ranked: Vec<(String, u64)> = outbound_count.into_iter().collect();
    ranked.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    let top_n = 100usize;
    let mut selected: Vec<String> = ranked.iter().take(top_n).map(|(c, _)| c.clone()).collect();
    for &(zh, en) in cx.inp.country.featured_origins() {
        if !selected.iter().any(|c| c == zh) {
            if let Some((_, n)) = ranked.iter().find(|(c, _)| c == zh) {
                println!(
                    "Adding {en} ({zh}) as a special featured origin city ({n} outbound trains)"
                );
                selected.push(zh.to_string());
            }
        }
    }
    if tiers {
        for th in [300u64, 200, 150, 100, 75, 50, 25, 10] {
            println!(
                "TIER outbound >= {}: {} cities",
                th,
                ranked.iter().filter(|(_, n)| *n >= th).count()
            );
        }
        println!("total cities with >= 1 outbound train: {}", ranked.len());
    }
    println!("TOP {top_n} CITIES BY OUTBOUND TRAINS:");
    for (i, (c, n)) in ranked.iter().take(top_n).enumerate() {
        println!("  {:>2}. {} {} - {}", i + 1, c, en(c), n);
    }
    selected
}

/// Global station stop counts per city -> principal points ([lat, lon]).
pub fn principal_points(cx: &Ctx) -> HashMap<String, [f64; 2]> {
    let trains = &cx.inp.trains;
    let (train_names, train_cities) = (&cx.train_names, &cx.train_cities);
    let station_pt = |name: &str| -> Option<[f64; 2]> { cx.station_pt(name) };

    let mut city_stations: HashMap<String, HashMap<String, (u64, usize)>> = HashMap::new();
    let mut cs_counter = 0usize;
    for (ti, _) in trains.iter().enumerate() {
        for (i, nm) in train_names[ti].iter().enumerate() {
            let e = city_stations
                .entry(train_cities[ti][i].clone())
                .or_default()
                .entry(nm.clone())
                .or_insert_with(|| {
                    let v = cs_counter;
                    cs_counter += 1;
                    (0, v)
                });
            e.0 += 1;
        }
    }
    let mut city_pt: HashMap<String, [f64; 2]> = HashMap::new(); // [lat, lon]
    #[expect(
        clippy::iter_over_hash_type,
        reason = "each pass writes only its own city's entry, from its own sorted station list"
    )]
    for (cty, sts) in &city_stations {
        let mut ordered: Vec<(&String, &(u64, usize))> = sts.iter().collect();
        ordered.sort_by(|a, b| b.1 .0.cmp(&a.1 .0).then(a.1 .1.cmp(&b.1 .1)));
        for (nm, _) in ordered {
            if let Some(p) = station_pt(nm) {
                city_pt.insert(cty.clone(), p);
                break;
            }
        }
        if let Some(p) = cx.inp.country.city_point_override(cty) {
            city_pt.insert(cty.clone(), p);
        }
    }
    city_pt
}
