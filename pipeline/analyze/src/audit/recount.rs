//! The full run's global atomic sections: the union of every selected
//! city's outbound trains counted once per track edge, in the audit's own
//! copy of the per-edge / per-city counting (`train_edges` and the loop in
//! `global_atomic_sections`, not atlas's), interned into count signatures
//! and chained into sections without the atlas's walk cuts. The `Model`
//! holds them for the chain checks.

use std::collections::{HashMap, HashSet};

use super::outbound::OutboundWorks;
use crate::atlas::corridor::LegCaches;
use crate::atlas::ctx::Ctx;
use crate::atlas::walks::{
    near_station, nearest_station, section_station_points, throat_grid, StationGrid,
};
use crate::chains;
use crate::geo::*;
use crate::legs::leg_seqs;

/// The undirected edges one train's legs cover, each once, leaving out edges
/// whose midpoint lies near a station (throats). The audit's own copy of the
/// per-edge rule; the global sections and the dedup recount both use it.
pub fn train_edges(
    legs: &[(String, String, String)],
    lc: &LegCaches,
    coords: &HashMap<i64, [f64; 2]>,
    station_grid: &StationGrid,
) -> HashSet<(i64, i64)> {
    let mut eset: HashSet<(i64, i64)> = HashSet::new();
    for key in legs {
        let Some(seqs) = leg_seqs(key, &lc.leg_cache, &lc.variant_cache) else {
            continue;
        };
        for s in seqs {
            for win in s.windows(2) {
                let (c1, c2) = match (coords.get(&win[0]), coords.get(&win[1])) {
                    (Some(x), Some(y)) => (*x, *y),
                    _ => continue,
                };
                let mid = [(c1[0] + c2[0]) / 2.0, (c1[1] + c2[1]) / 2.0];
                if near_station(station_grid, &mid) {
                    continue;
                }
                eset.insert(if win[0] < win[1] {
                    (win[0], win[1])
                } else {
                    (win[1], win[0])
                });
            }
        }
    }
    eset
}

/// The recount's sections and the station lookups the checks need.
pub struct GlobalSections {
    pub station_grid: StationGrid,
    pub station_pts_all: HashMap<String, [f64; 2]>,
    pub sig_list: Vec<chains::Sig>,
    pub section_chains: Vec<(u32, Vec<i64>)>,
}

/// Global atomic sections over the union of all selected cities. Prints the
/// edge, signature, section and point counts.
pub fn global_atomic_sections(cx: &Ctx, out: &OutboundWorks, lc: &LegCaches) -> GlobalSections {
    let coords = &cx.inp.coords;
    let station_grid = throat_grid(cx, &out.throat_stations);
    // atomic edge -> per-city DISTINCT train counts (dedup, as production)
    let mut edge_counts: HashMap<(i64, i64), HashMap<usize, u64>> = HashMap::new();
    let mut edge_class_counts: HashMap<(i64, i64), HashMap<usize, [u32; 8]>> = HashMap::new();
    let mut edge_trains = chains::EdgeTrains::new();
    for (ci, w) in out.works.iter().enumerate() {
        for (k, (cidx, _, legs)) in w.train_leg_keys.iter().enumerate() {
            let mark = chains::train_mark(ci, k);
            #[expect(
                clippy::iter_over_hash_type,
                reason = "integer counts and a wrapping (commutative) sum per edge"
            )]
            for e in train_edges(legs, lc, coords, &station_grid) {
                let m = edge_trains.entry(e).or_insert(0);
                *m = m.wrapping_add(mark);
                *edge_counts.entry(e).or_default().entry(ci).or_insert(0) += 1;
                edge_class_counts
                    .entry(e)
                    .or_default()
                    .entry(ci)
                    .or_insert([0; 8])[*cidx] += 1;
            }
        }
    }
    println!("union atomic edges: {}", edge_counts.len());
    // intern count signatures: a global section has constant per-city counts
    let (sig_list, edge_sig) = chains::intern_sigs(&edge_counts, &edge_class_counts);
    println!("distinct signatures: {}", sig_list.len());
    // (no walk cuts: they only split chains of equal counts, which the
    // recounts below do not see)
    let section_chains = chains::build_section_chains(&edge_sig, &edge_trains, &HashSet::new());
    // section endpoint station names (nearest real station point)
    let station_pts_all = section_station_points(cx);
    // Section and point counts of the simplified chains, as the atlas log
    // reports them (the audit encodes no geometry).
    let mut n_sections = 0usize;
    let mut total_sec_pts = 0usize;
    for (_, chain) in &section_chains {
        let raw: Vec<[f64; 2]> = chain
            .iter()
            .filter_map(|id| coords.get(id).copied())
            .collect();
        if raw.len() < 2 {
            continue;
        }
        let simp = dp_keep(&raw, 0.00035);
        let simp: Vec<[f64; 2]> = simp.iter().map(|p| round_pt(*p, 4)).collect();
        if simp.len() < 2 {
            continue;
        }
        total_sec_pts += simp.len();
        n_sections += 1;
    }
    println!("sections: {n_sections} points: {total_sec_pts}");
    GlobalSections {
        station_grid,
        station_pts_all,
        sig_list,
        section_chains,
    }
}

/// Everything the chain checks read.
pub struct Model<'a> {
    pub cx: &'a Ctx<'a>,
    pub out: OutboundWorks,
    pub sec: GlobalSections,
    pub lc: LegCaches,
}

impl<'a> Model<'a> {
    pub fn nearest_station(&self, pt: [f64; 2]) -> String {
        nearest_station(&self.sec.station_pts_all, pt)
    }
}
