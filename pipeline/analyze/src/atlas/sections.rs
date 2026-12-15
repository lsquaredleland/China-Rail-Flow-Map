//! The atomic sections of one direction. Takes the `Model` and one
//! direction's per-city leg keys and rows; counts each train once per atomic
//! edge, cuts chains where per-city counts change or a row leaves the track
//! mid-way, and produces the `SectionSet`: the `AtlasSection`s (geometry,
//! HSR flag, OSM lines, speed limit), the directed edge -> section map and
//! each city's packed flow rows.

use std::collections::HashMap;

use super::corridor::LegCaches;
use super::ctx::Ctx;
use super::interner::Interner;
use super::output::*;
use super::walks::*;
use super::works::*;
use crate::chains;
use crate::flows;
use crate::geo::*;
use crate::legs::*;
use crate::legwalk::*;
use crate::osm;
use crate::polyline::*;

fn pack_flow_row(sec_idx: usize, n: usize, cls_counts: &[u32; 8]) -> Vec<usize> {
    let mut row = Vec::with_capacity(10);
    row.push(sec_idx);
    row.push(n);
    let mut last_nz = 0usize;
    for (i, &c) in cls_counts.iter().enumerate() {
        if c > 0 {
            last_nz = i + 1;
        }
    }
    for &c in &cls_counts[..last_nz] {
        row.push(c as usize);
    }
    row
}

/// Whether a chain is high-speed: at least half its edges are HSR (highspeed=yes
/// or maxspeed>=200 ways, or between two HSR nodes on no conventional way).
fn chain_hsr(ways: &osm::WayClasses, chain: &[i64]) -> u8 {
    let osm::WayClasses {
        hsr_edges,
        conv_edges,
        hsr_nodes,
        ..
    } = ways;

    let total = chain.len().saturating_sub(1);
    let hsr_n = chain
        .windows(2)
        .filter(|w| {
            let e = if w[0] < w[1] {
                (w[0], w[1])
            } else {
                (w[1], w[0])
            };
            hsr_edges.contains(&e)
                || (!conv_edges.contains(&e)
                    && hsr_nodes.contains(&w[0])
                    && hsr_nodes.contains(&w[1]))
        })
        .count();
    u8::from(total > 0 && hsr_n * 2 >= total)
}

/// The OSM lines (`WayClasses::lines` indices) a chain runs on, each
/// with at least `LINE_MIN_SHARE` of its named length, largest share
/// first. Unnamed edges count for no line.
fn chain_lines(ways: &osm::WayClasses, coords: &HashMap<i64, [f64; 2]>, chain: &[i64]) -> Vec<u32> {
    const LINE_MIN_SHARE: f64 = 0.2;
    let mut km: HashMap<u32, f64> = HashMap::new();
    for w in chain.windows(2) {
        let Some(&li) = ways.edge_line.get(&osm::edge_key(w[0], w[1])) else {
            continue;
        };
        if let (Some(&p), Some(&q)) = (coords.get(&w[0]), coords.get(&w[1])) {
            *km.entry(li).or_insert(0.0) += equirect_km_china(LonLat(p), LonLat(q));
        }
    }
    let total: f64 = km.values().sum();
    let mut ls: Vec<(u32, f64)> = km
        .into_iter()
        .filter(|&(_, k)| total > 0.0 && k >= LINE_MIN_SHARE * total)
        .collect();
    ls.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
    ls.into_iter().map(|(li, _)| li).collect()
}

/// The chain's signed speed limit: the `maxspeed` covering the most of
/// its length (ties to the higher), or 0 when tags cover under half of it.
fn chain_speed(ways: &osm::WayClasses, coords: &HashMap<i64, [f64; 2]>, chain: &[i64]) -> u16 {
    let (mut total, mut tagged) = (0.0, 0.0);
    let mut km: HashMap<u16, f64> = HashMap::new();
    for w in chain.windows(2) {
        let (Some(&p), Some(&q)) = (coords.get(&w[0]), coords.get(&w[1])) else {
            continue;
        };
        let d = equirect_km_china(LonLat(p), LonLat(q));
        total += d;
        if let Some(&v) = ways.edge_speed.get(&osm::edge_key(w[0], w[1])) {
            tagged += d;
            *km.entry(v).or_insert(0.0) += d;
        }
    }
    if total <= 0.0 || tagged * 2.0 < total {
        return 0;
    }
    km.into_iter()
        .max_by(|a, b| a.1.total_cmp(&b.1).then(a.0.cmp(&b.0)))
        .map_or(0, |(v, _)| v)
}

/// The atomic sections of one direction, with their per-city flow rows.
pub struct SectionSet {
    pub sections: Vec<AtlasSection>,
    /// directed edge -> (section, travelled against the section's stored
    /// point order)
    pub edge_dir_to_sec: HashMap<(i64, i64), (usize, bool)>,
    pub flows_per_city: Vec<Vec<Vec<usize>>>,
    pub total_sec_pts: usize,
    /// edges per section (row_path's partial re-coverage, national heads)
    pub sec_edges: Vec<usize>,
}

/// Atomic edge -> per-city DISTINCT train counts: each train counts at
/// most once per edge, no matter how many of its legs' paths overlap
/// there (adjacent-leg path overlap near stations otherwise inflates
/// short sections between close stations). The rule lives in
/// flows::train_edges, shared with the inbound and national counts.
struct EdgeCounts {
    counts: HashMap<(i64, i64), HashMap<usize, u64>>,
    class_counts: HashMap<(i64, i64), HashMap<usize, [u32; 8]>>,
    trains: chains::EdgeTrains,
}

/// `per_city[ci]` is city `ci`'s trains' leg keys.
fn count_edges<'a>(
    per_city: impl Iterator<Item = &'a Vec<TrainLegs>>,
    lc: &LegCaches,
    coords: &HashMap<i64, [f64; 2]>,
    station_grid: &StationGrid,
) -> EdgeCounts {
    let seqs_of = |k: &(String, String, String)| leg_seqs(k, &lc.leg_cache, &lc.variant_cache);
    let mut edge_counts: HashMap<(i64, i64), HashMap<usize, u64>> = HashMap::new();
    let mut edge_class_counts: HashMap<(i64, i64), HashMap<usize, [u32; 8]>> = HashMap::new();
    let mut edge_trains = chains::EdgeTrains::new();
    for (ci, train_leg_keys) in per_city.enumerate() {
        for (k, (cidx, _, legs)) in train_leg_keys.iter().enumerate() {
            let eset = flows::train_edges(legs, seqs_of, coords, |p| near_station(station_grid, p));
            let mark = chains::train_mark(ci, k);
            #[expect(
                clippy::iter_over_hash_type,
                reason = "integer counts and a wrapping (commutative) sum per edge"
            )]
            for e in eset {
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
    EdgeCounts {
        counts: edge_counts,
        class_counts: edge_class_counts,
        trains: edge_trains,
    }
}

/// Turn the section chains into `AtlasSection`s (interning their endpoint
/// stations) and the per-city packed flow rows.
#[expect(
    clippy::cast_possible_truncation,
    reason = "a section's train count is far below 2^32"
)]
fn build_sections(
    cx: &Ctx,
    ways: &osm::WayClasses,
    section_chains: &[(u32, Vec<i64>)],
    sig_list: &[chains::Sig],
    n_cities: usize,
    station_pts_all: &HashMap<String, [f64; 2]>,
    it: &mut Interner,
) -> SectionSet {
    let (coords, city_en) = (&cx.inp.coords, &cx.inp.city_en);

    // directed edge -> (section, travelled against the section's stored
    // point order); built here, where sec_idx is known (chains with too
    // few points are skipped, so chain and section indices drift).
    let mut edge_dir_to_sec: HashMap<(i64, i64), (usize, bool)> = HashMap::new();
    let mut sections: Vec<AtlasSection> = Vec::new();
    let mut flows_per_city: Vec<Vec<Vec<usize>>> = vec![Vec::new(); n_cities];
    let mut total_sec_pts = 0usize;
    for (sid, chain) in section_chains {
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
        let sec_idx = sections.len();
        for win in chain.windows(2) {
            edge_dir_to_sec.insert((win[0], win[1]), (sec_idx, false));
            edge_dir_to_sec.insert((win[1], win[0]), (sec_idx, true));
        }
        let a_nm = nearest_station(station_pts_all, simp[0]);
        let b_nm = nearest_station(station_pts_all, *simp.last().unwrap());
        let a_i = if a_nm.is_empty() {
            -1
        } else {
            it.station(&a_nm, city_en)
        };
        let b_i = if b_nm.is_empty() {
            -1
        } else {
            it.station(&b_nm, city_en)
        };
        sections.push(AtlasSection {
            a: a_i,
            b: b_i,
            g: polyline_encode(&simp),
            h: chain_hsr(ways, chain),
            l: chain_lines(ways, coords, chain)
                .into_iter()
                .map(|li| it.line(li, &ways.lines))
                .collect(),
            v: chain_speed(ways, coords, chain),
        });
        for (ci, n, cls_counts) in &sig_list[*sid as usize] {
            flows_per_city[*ci].push(pack_flow_row(sec_idx, *n as usize, cls_counts));
        }
    }
    for f in &mut flows_per_city {
        f.sort_by(|a, b| b[1].cmp(&a[1]));
    }
    // edges per section (row_path's partial re-coverage, national heads)
    let mut sec_edges = vec![0usize; sections.len()];
    #[expect(clippy::iter_over_hash_type, reason = "integer counts per section")]
    for &(s, rev) in edge_dir_to_sec.values() {
        sec_edges[s] += usize::from(!rev);
    }
    SectionSet {
        sections,
        edge_dir_to_sec,
        flows_per_city,
        total_sec_pts,
        sec_edges,
    }
}

/// Atomic sections of one direction: outbound, the global sections over
/// the union of all selected cities; inbound, the same machinery indexed
/// by dest city. `per_city[ci]` is city `ci`'s trains' leg keys, `rows`
/// the direction's rows (deps / arrs) for the chain cuts. Both must come
/// from the same direction as `inbound` (out: `works` / deps, in:
/// `in_works` / arrs); nothing checks it.
pub fn sections<'a>(
    m: &Model,
    it: &mut Interner,
    per_city: impl ExactSizeIterator<Item = &'a Vec<TrainLegs>>,
    rows: impl Iterator<Item = (&'a [(String, String, String)], &'a [bool])>,
    inbound: bool,
) -> SectionSet {
    let cx = m.cx;
    let (coords, lc, leg_walks) = (&cx.inp.coords, &m.lc, &m.leg_walks);
    let n_cities = per_city.len();
    let (grid, dir, tag) = if inbound {
        (&m.in_station_grid, "inbound ", "in_")
    } else {
        (&m.station_grid, "", "")
    };
    let ec = count_edges(per_city, lc, coords, grid);
    println!("union {dir}atomic edges: {}", ec.counts.len());
    // intern count signatures: a global section has constant per-city counts
    let (sig_list, edge_sig) = chains::intern_sigs(&ec.counts, &ec.class_counts);
    if !inbound {
        println!("distinct signatures: {}", sig_list.len());
    }

    let walk_geom = |key: &(String, String, String)| {
        leg_seqs(key, &lc.leg_cache, &lc.variant_cache).zip(leg_walks.get(key))
    };
    let cuts = chain_cuts(rows, &walk_geom, &edge_sig);
    if inbound {
        println!("inbound section chain cuts: {}", cuts.len());
    } else {
        println!(
            "section chain cuts (rows leaving equal-signature track mid-way): {}",
            cuts.len()
        );
    }
    let section_chains = chains::build_section_chains(&edge_sig, &ec.trains, &cuts);
    let ss = build_sections(
        cx,
        &m.ways,
        &section_chains,
        &sig_list,
        n_cities,
        &m.station_pts_all,
        it,
    );
    println!(
        "{tag}sections: {} points: {}",
        ss.sections.len(),
        ss.total_sec_pts
    );
    ss
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn pack_flow_row_trims_trailing_zero_classes() {
        assert_eq!(
            pack_flow_row(7, 5, &[2, 0, 3, 0, 0, 0, 0, 0]),
            [7, 5, 2, 0, 3]
        );
        assert_eq!(pack_flow_row(0, 1, &[0; 8]), [0, 1]);
        assert_eq!(
            pack_flow_row(3, 9, &[0, 0, 0, 0, 0, 0, 0, 9]),
            [3, 9, 0, 0, 0, 0, 0, 0, 0, 9]
        );
    }

    /// Nodes 1..=4 along the equator, 0.01 degrees (about 1.1 km) apart.
    fn line_ways() -> (osm::WayClasses, HashMap<i64, [f64; 2]>) {
        let coords = (1..=4i32)
            .map(|i| (i64::from(i), [f64::from(i) * 0.01, 0.0]))
            .collect();
        let ways = osm::WayClasses {
            hsr_edges: HashSet::new(),
            conv_edges: HashSet::new(),
            hsr_nodes: HashSet::new(),
            edge_line: HashMap::new(),
            lines: Vec::new(),
            edge_speed: HashMap::new(),
        };
        (ways, coords)
    }

    #[test]
    fn chain_hsr_needs_half_its_edges_high_speed() {
        let (mut ways, _) = line_ways();
        let chain = [1, 2, 3];
        assert_eq!(chain_hsr(&ways, &chain), 0);
        ways.hsr_edges.insert((1, 2));
        assert_eq!(chain_hsr(&ways, &chain), 1, "one of two edges is half");
        // between two HSR nodes on no conventional way counts too
        let (mut ways, _) = line_ways();
        ways.hsr_nodes.extend([3, 4]);
        assert_eq!(chain_hsr(&ways, &[2, 3, 4]), 1);
        ways.conv_edges.insert((3, 4));
        assert_eq!(chain_hsr(&ways, &[2, 3, 4]), 0);
        assert_eq!(chain_hsr(&ways, &[1]), 0, "no edges");
    }

    #[test]
    fn chain_speed_is_the_longest_tagged_limit_or_zero() {
        let (mut ways, coords) = line_ways();
        let chain = [1, 2, 3, 4];
        ways.edge_speed.insert((1, 2), 160);
        assert_eq!(chain_speed(&ways, &coords, &chain), 0, "a third tagged");
        ways.edge_speed.insert((2, 3), 250);
        ways.edge_speed.insert((3, 4), 250);
        assert_eq!(chain_speed(&ways, &coords, &chain), 250, "longest wins");
    }

    #[test]
    fn chain_lines_keep_shares_of_a_fifth_or_more_largest_first() {
        let (mut ways, coords) = line_ways();
        ways.edge_line.insert((1, 2), 4);
        ways.edge_line.insert((2, 3), 9);
        ways.edge_line.insert((3, 4), 9);
        assert_eq!(chain_lines(&ways, &coords, &[1, 2, 3, 4]), [9, 4]);
        assert!(chain_lines(&ways, &coords, &[1]).is_empty());
    }
}
