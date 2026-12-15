//! The corridor graph legs resolve over, and the leg resolution caches.

use std::collections::{HashMap, HashSet};

use super::ctx::Ctx;
use crate::geo::{equirect_km_china, LatLon, LonLat};
use crate::legs::{CorridorAdj, VariantCache};

/// The corridor graph shared by all cities.
pub struct Corridor {
    /// Routed track length (km) of each station pair with geometry.
    pub pair_len: HashMap<(String, String), f64>,
    /// Routed pairs only.
    pub adj_pure: CorridorAdj,
    /// Routed pairs plus same-city transfer edges between nearby stations.
    pub adj: CorridorAdj,
}

impl Corridor {
    pub fn build(cx: &Ctx) -> Corridor {
        let path_map = &cx.inp.path_map;
        let station_pt = |name: &str| -> Option<[f64; 2]> { cx.station_pt(name) };

        let pair_len: HashMap<(String, String), f64> = path_map
            .iter()
            .filter(|(_, (_, segs))| segs.iter().any(|s| s.len() >= 2))
            .map(|(k, (_, segs))| {
                let l: f64 = segs
                    .iter()
                    .map(|s| {
                        let c = cx.seg_coords(s);
                        c.windows(2)
                            .map(|w| equirect_km_china(LonLat(w[0]), LonLat(w[1])))
                            .sum::<f64>()
                    })
                    .sum();
                (k.clone(), l)
            })
            .collect();
        let mut adj_pure: CorridorAdj = HashMap::new();
        let mut adj: CorridorAdj = HashMap::new();
        let mut pair_lens: Vec<(&(String, String), &f64)> = pair_len.iter().collect();
        pair_lens.sort_by(|a, b| a.0.cmp(b.0));
        for (k, l) in pair_lens {
            adj_pure
                .entry(k.0.clone())
                .or_default()
                .push((k.1.clone(), Some(k.clone()), *l));
            adj_pure
                .entry(k.1.clone())
                .or_default()
                .push((k.0.clone(), Some(k.clone()), *l));
            adj.entry(k.0.clone())
                .or_default()
                .push((k.1.clone(), Some(k.clone()), *l));
            adj.entry(k.1.clone())
                .or_default()
                .push((k.0.clone(), Some(k.clone()), *l));
        }
        {
            let mut all_stations: HashSet<String> = HashSet::new();
            #[expect(
                clippy::iter_over_hash_type,
                reason = "inserts into a set; order cannot matter"
            )]
            for (a, b) in path_map.keys() {
                all_stations.insert(a.clone());
                all_stations.insert(b.clone());
            }
            let mut by_city: HashMap<String, Vec<String>> = HashMap::new();
            #[expect(
                clippy::iter_over_hash_type,
                reason = "each city's list and the city list are sorted below"
            )]
            for s in &all_stations {
                by_city
                    .entry(cx.inp.country.city_of(s))
                    .or_default()
                    .push(s.clone());
            }
            let mut by_city: Vec<(String, Vec<String>)> = by_city.into_iter().collect();
            by_city.sort();
            for (_, sts) in &mut by_city {
                sts.sort();
                if sts.len() < 2 || sts.len() > 12 {
                    continue;
                }
                for i in 0..sts.len() {
                    for j in (i + 1)..sts.len() {
                        if let (Some(p), Some(q)) = (station_pt(&sts[i]), station_pt(&sts[j])) {
                            let w = equirect_km_china(LatLon(p).to_lonlat(), LatLon(q).to_lonlat())
                                * 2.0
                                + 2.0;
                            if w > 60.0 {
                                continue;
                            }
                            adj.entry(sts[i].clone())
                                .or_default()
                                .push((sts[j].clone(), None, w));
                            adj.entry(sts[j].clone())
                                .or_default()
                                .push((sts[i].clone(), None, w));
                        }
                    }
                }
            }
        }
        Corridor {
            pair_len,
            adj_pure,
            adj,
        }
    }
}

/// Leg resolution caches, filled while the per-city passes resolve legs.
#[derive(Default)]
pub struct LegCaches {
    pub leg_cache: HashMap<(String, String), Option<Vec<Vec<i64>>>>,
    pub variant_cache: VariantCache,
    pub variant_stats: (u64, u64),
}
