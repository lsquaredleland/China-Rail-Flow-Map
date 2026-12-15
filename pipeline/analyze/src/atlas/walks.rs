//! Leg walks and throat grids, and the `Model` the later stages read. Takes
//! the per-city works and the leg caches; produces each resolved leg's walk
//! oriented key.0 -> key.1 (`orient_legs`, failing loudly on a pair path
//! stored the wrong way), the station grids that trim throats
//! (`throat_grid`, `near_station`) and the section endpoint station points
//! (`section_station_points`, `nearest_station`). `audit` uses the grid and
//! station helpers too.

use std::collections::{HashMap, HashSet};

use super::corridor::{Corridor, LegCaches};
use super::ctx::Ctx;
use super::works::*;
use crate::geo::*;
use crate::legs::*;
use crate::legwalk::*;
use crate::osm;

pub type StationGrid = HashMap<(i32, i32), Vec<[f64; 2]>>;

/// Leg walks: every resolved leg oriented key.0 -> key.1.
pub fn orient_legs(
    cx: &Ctx,
    works: &[CityWork],
    in_works: &[InCityWork],
    lc: &LegCaches,
) -> HashMap<(String, String, String), LegWalk> {
    let (path_map, coords) = (&cx.inp.path_map, &cx.inp.coords);
    let station_pt = |name: &str| -> Option<[f64; 2]> { cx.station_pt(name) };

    // One-time direction check: base pair paths must already run
    // key.0 -> key.1 (fail loudly otherwise); router, variant (via) and
    // corridor-chain geometry is oriented from coordinates and reported.
    let mut leg_walks: HashMap<(String, String, String), LegWalk> = HashMap::new();
    // kind -> [as stored, reversed, mixed, unchecked (station point missing/untrusted)]
    let mut orient_stats: std::collections::BTreeMap<&str, [u64; 4]> = Default::default();
    let mut bad_pairs: Vec<String> = Vec::new();
    let out_keys = works
        .iter()
        .flat_map(|w| w.deps.iter())
        .flat_map(|d| d.leg_keys.iter());
    let in_keys = in_works
        .iter()
        .flat_map(|w| w.arrs.iter())
        .flat_map(|a| a.leg_keys.iter());
    for key in out_keys.chain(in_keys) {
        if leg_walks.contains_key(key) {
            continue;
        }
        let Some(seqs) = leg_seqs(key, &lc.leg_cache, &lc.variant_cache) else {
            continue;
        };
        let kind = if leg_path(&key.2).is_some() {
            "router"
        } else if !key.2.is_empty() {
            "variant"
        } else if path_map
            .get(&(key.0.clone(), key.1.clone()))
            .is_some_and(|(_, segs)| segs.iter().any(|s| s.len() >= 2))
        {
            "pair"
        } else {
            "chain"
        };
        let st = orient_stats.entry(kind).or_default();
        let oriented = match (station_pt(&key.0), station_pt(&key.1)) {
            (Some(p0), Some(p1)) => Some(orient_leg(seqs, coords, [p0[1], p0[0]], [p1[1], p1[0]])),
            _ => None,
        };
        let stored = || {
            let ends: Vec<[f64; 2]> = seqs
                .iter()
                .flat_map(|s| {
                    let first = s.iter().find_map(|id| coords.get(id));
                    let last = s.iter().rev().find_map(|id| coords.get(id));
                    first.zip(last).map(|(a, b)| [*a, *b])
                })
                .flatten()
                .collect();
            let max_gap = ends
                .chunks(2)
                .collect::<Vec<_>>()
                .windows(2)
                .map(|w| equirect_km_china(LonLat(w[0][1]), LonLat(w[1][0])))
                .chain(seqs.iter().map(|s| seg_hole(s, coords)))
                .fold(0.0, f64::max);
            LegWalk {
                steps: (0..seqs.len()).map(|i| (i, false)).collect(),
                max_gap,
            }
        };
        let walk = match oriented {
            Some((walk, end_gap)) if end_gap <= ORIENT_TRUST_KM => {
                let as_stored = walk.steps.windows(2).all(|w| w[0].0 < w[1].0)
                    && walk.steps.iter().all(|s| !s.1);
                let reversed = walk.steps.windows(2).all(|w| w[0].0 > w[1].0)
                    && walk.steps.iter().all(|s| s.1);
                st[if as_stored {
                    0
                } else if reversed {
                    1
                } else {
                    2
                }] += 1;
                if kind == "pair" && !as_stored {
                    bad_pairs.push(format!("{} -> {} {:?}", key.0, key.1, walk.steps));
                }
                walk
            }
            _ => {
                st[3] += 1;
                stored()
            }
        };
        leg_walks.insert(key.clone(), walk);
    }
    for (kind, st) in &orient_stats {
        println!(
            "leg orientation {kind}: as stored {} reversed {} mixed {} unchecked {}",
            st[0], st[1], st[2], st[3]
        );
    }
    assert!(
        bad_pairs.is_empty(),
        "pair paths not stored key.0 -> key.1: {bad_pairs:?}"
    );
    println!("leg orientation: all checked pair paths run key.0 -> key.1");
    leg_walks
}

/// Grid of station points (50 cells per degree), for `near_station`.
#[expect(
    clippy::cast_possible_truncation,
    reason = "quantises degrees to 1/50 degree grid cells; coordinates are small"
)]
pub fn throat_grid(cx: &Ctx, names: &HashSet<String>) -> StationGrid {
    let mut grid: StationGrid = HashMap::new();
    #[expect(
        clippy::iter_over_hash_type,
        reason = "cell order is read only by near_station, an any-within-distance test"
    )]
    for nm in names {
        if let Some(p) = cx.station_pt(nm) {
            let ll = [p[1], p[0]];
            grid.entry(((ll[0] * 50.0).floor() as i32, (ll[1] * 50.0).floor() as i32))
                .or_default()
                .push(ll);
        }
    }
    grid
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "quantises degrees to 1/50 degree grid cells; coordinates are small"
)]
pub fn near_station(station_grid: &StationGrid, pt: &[f64; 2]) -> bool {
    let gx = (pt[0] * 50.0).floor() as i32;
    let gy = (pt[1] * 50.0).floor() as i32;
    for dx in -1..=1 {
        for dy in -1..=1 {
            if let Some(cell) = station_grid.get(&(gx + dx, gy + dy)) {
                for c in cell {
                    if equirect_km_china(LonLat(*pt), LonLat(*c)) < 1.3 {
                        return true;
                    }
                }
            }
        }
    }
    false
}

/// Section endpoint station names (nearest real station point).
pub fn section_station_points(cx: &Ctx) -> HashMap<String, [f64; 2]> {
    let mut station_pts_all: HashMap<String, [f64; 2]> = HashMap::new();
    #[expect(
        clippy::iter_over_hash_type,
        reason = "each station gets the same point whichever pass inserts it"
    )]
    for (a, b) in cx.inp.path_map.keys() {
        for s in [a, b] {
            if let Some(p) = cx.station_pt(s) {
                station_pts_all.insert(s.clone(), [p[1], p[0]]);
            }
        }
    }
    station_pts_all
}

/// The station nearest `pt` (`[lon, lat]`) among `station_pts`, within 5 km
/// (ties to the smaller name), or `""` when none is that close.
pub fn nearest_station(station_pts: &HashMap<String, [f64; 2]>, pt: [f64; 2]) -> String {
    let mut best: Option<(&String, f64)> = None;
    #[expect(
        clippy::iter_over_hash_type,
        reason = "minimum with a total tie-break (distance, then name)"
    )]
    for (nm, sp) in station_pts {
        let d = equirect_km_china(LonLat(pt), LonLat(*sp));
        if d < 5.0 && best.is_none_or(|(bn, bd)| d < bd || (d == bd && nm < bn)) {
            best = Some((nm, d));
        }
    }
    best.map(|(nm, _)| nm.clone()).unwrap_or_default()
}

/// Everything the section, assembly and national phases read once the
/// per-city passes and the leg walks are done.
pub struct Model<'a> {
    pub cx: &'a Ctx<'a>,
    /// OSM way classes (HSR, line names, speed limits) for the sections.
    pub ways: osm::WayClasses,
    pub selected: Vec<String>,
    pub city_pt: HashMap<String, [f64; 2]>,
    pub corr: Corridor,
    pub lc: LegCaches,
    pub out: OutPass,
    pub in_works: Vec<InCityWork>,
    pub leg_walks: HashMap<(String, String, String), LegWalk>,
    pub station_grid: StationGrid,
    pub in_station_grid: StationGrid,
    pub station_pts_all: HashMap<String, [f64; 2]>,
}
