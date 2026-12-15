//! The full run's checks on the recount's section chains: the flow lost to
//! chains without geometry (`dropped_chains`, `flow_lost`, which only this
//! run can count), the per-train dedup recount against each city's
//! signature flows, the worst chain's leg breakdown, and flow balance at
//! junctions (a chain may not carry more than the others meeting it plus
//! the trains ending in that city).

use std::collections::{HashMap, HashSet};

use super::recount::{train_edges, Model};
use crate::legs::leg_seqs;
use crate::osm::edge_key;

/// Undirected edge -> the chain that holds it.
pub type EdgeToChain = HashMap<(i64, i64), usize>;

/// One city's flow per chain: from the count signatures, and recounted
/// train by train over the chains each train's edges touch.
pub struct CityRecount {
    pub sig_flow: HashMap<usize, u64>,
    pub recount: HashMap<usize, u64>,
}

/// Chains whose count signature has city `ci` -> its count there.
fn sig_flow(m: &Model, ci: usize) -> HashMap<usize, u64> {
    let mut sig_flow: HashMap<usize, u64> = HashMap::new();
    for (ch, (sid, _)) in m.sec.section_chains.iter().enumerate() {
        for (c2, n, _) in &m.sec.sig_list[*sid as usize] {
            if *c2 == ci {
                sig_flow.insert(ch, *n);
            }
        }
    }
    sig_flow
}

/// Dropped chains: geometry missing, so their counts are lost from the
/// JSON output. Returns `(dropped_chains, flow_lost)`.
pub fn audit_dropped_chains(m: &Model) -> (usize, u64) {
    let coords = &m.cx.inp.coords;
    let mut dropped_flow = 0u64;
    let mut dropped_chains = 0usize;
    for (sid, chain) in &m.sec.section_chains {
        let raw_n = chain.iter().filter(|id| coords.contains_key(id)).count();
        if raw_n < 2 {
            dropped_chains += 1;
            for (_, n, _) in &m.sec.sig_list[*sid as usize] {
                dropped_flow += n;
            }
        }
    }
    println!("AUDIT dropped chains (no geometry): {dropped_chains} (flow lost {dropped_flow})");
    (dropped_chains, dropped_flow)
}

/// Every chain edge -> its chain.
pub fn edge_to_chain(m: &Model) -> EdgeToChain {
    let mut edge_to_chain: EdgeToChain = HashMap::new();
    for (ch, (_, chain)) in m.sec.section_chains.iter().enumerate() {
        for w in chain.windows(2) {
            edge_to_chain.insert(edge_key(w[0], w[1]), ch);
        }
    }
    edge_to_chain
}

/// Every city's signature flows and per-train dedup recount: a train counts
/// once on each chain any of its (throat-trimmed) edges lies on.
pub fn city_recounts(m: &Model, edge_to_chain: &EdgeToChain) -> Vec<CityRecount> {
    let coords = &m.cx.inp.coords;
    m.out
        .works
        .iter()
        .enumerate()
        .map(|(ci, w)| {
            let mut recount: HashMap<usize, u64> = HashMap::new();
            for (_, _, legs) in &w.train_leg_keys {
                let hit: HashSet<usize> = train_edges(legs, &m.lc, coords, &m.sec.station_grid)
                    .iter()
                    .filter_map(|e| edge_to_chain.get(e).copied())
                    .collect();
                #[expect(clippy::iter_over_hash_type, reason = "integer counts per chain")]
                for ch in hit {
                    *recount.entry(ch).or_insert(0) += 1;
                }
            }
            CityRecount {
                sig_flow: sig_flow(m, ci),
                recount,
            }
        })
        .collect()
}

/// Per-train dedup recount vs signature flows, per city: chains that differ
/// and the largest difference.
pub fn audit_dedup_recount(m: &Model, recounts: &[CityRecount]) {
    let mut total_diff_sections = 0usize;
    for (w, r) in m.out.works.iter().zip(recounts) {
        let mut diffs = 0usize;
        let mut maxd = 0i64;
        let keys: HashSet<usize> = r.sig_flow.keys().chain(r.recount.keys()).copied().collect();
        #[expect(clippy::iter_over_hash_type, reason = "integer count and maximum")]
        for ch in keys {
            let a = r.sig_flow.get(&ch).copied().unwrap_or(0) as i64;
            let b = r.recount.get(&ch).copied().unwrap_or(0) as i64;
            if a != b {
                diffs += 1;
                if (a - b).abs() > maxd {
                    maxd = (a - b).abs();
                }
            }
        }
        total_diff_sections += diffs;
        println!(
            "AUDIT dedup {}: chains differing {}, max |diff| {}",
            w.zh, diffs, maxd
        );
    }
    println!("AUDIT dedup total differing chains: {total_diff_sections}");
}

/// Decompose the single worst chain overall: which legs contribute, and how
/// many of their trains touch the chain.
pub fn audit_worst_chain(m: &Model, recounts: &[CityRecount]) {
    let coords = &m.cx.inp.coords;
    let works = &m.out.works;
    let section_chains = &m.sec.section_chains;
    let leg_cache = &m.lc.leg_cache;
    let variant_cache = &m.lc.variant_cache;

    let mut best: Option<(usize, usize, i64, u64, u64)> = None; // ci, chain, diff, sig, recount
    for (ci, r) in recounts.iter().enumerate() {
        let mut keys: Vec<usize> = r.sig_flow.keys().chain(r.recount.keys()).copied().collect();
        keys.sort_unstable();
        keys.dedup();
        for ch in keys {
            let a = r.sig_flow.get(&ch).copied().unwrap_or(0);
            let b = r.recount.get(&ch).copied().unwrap_or(0);
            let df = (a as i64 - b as i64).abs();
            // Deterministic selection: largest diff first; tie-break by smallest chain id,
            // then smallest city index. The old choice depended on HashSet iteration order
            // and picked an arbitrary chain on ties.
            let is_better = match best {
                None => true,
                Some((b_ci, b_ch, bd, _, _)) => {
                    df > bd || (df == bd && (ch < b_ch || (ch == b_ch && ci < b_ci)))
                }
            };
            if is_better {
                best = Some((ci, ch, df, a, b));
            }
        }
    }
    let Some((ci, ch, df, a, b)) = best else {
        return;
    };
    let w = &works[ci];
    let chain = &section_chains[ch].1;
    let p0 = coords.get(&chain[0]).copied().unwrap_or([0.0, 0.0]);
    let p1 = coords
        .get(chain.last().unwrap())
        .copied()
        .unwrap_or([0.0, 0.0]);
    println!(
        "WORST chain: origin {} chain {} sig {} recount {} diff {} ends near {} .. {} nodes {}",
        w.zh,
        ch,
        a,
        b,
        df,
        m.nearest_station(p0),
        m.nearest_station(p1),
        chain.len()
    );
    // which legs contribute, and how many of their trains touch the chain in >1 leg
    let chain_edges: HashSet<(i64, i64)> =
        chain.windows(2).map(|w2| edge_key(w2[0], w2[1])).collect();
    let mut legstat: HashMap<(String, String, String), (u64, u64)> = HashMap::new(); // leg -> (trains using leg, trains whose THIS leg touches chain)
    for (_, _, legs) in &w.train_leg_keys {
        let mut counted: HashSet<(String, String, String)> = HashSet::new();
        for key in legs {
            if counted.contains(key) {
                continue;
            }
            let touch = leg_seqs(key, leg_cache, variant_cache).is_some_and(|seqs| {
                seqs.iter().any(|s2| {
                    s2.windows(2)
                        .any(|win| chain_edges.contains(&edge_key(win[0], win[1])))
                })
            });
            let e = legstat.entry(key.clone()).or_insert((0, 0));
            e.0 += 1;
            if touch {
                e.1 += 1;
            }
            counted.insert(key.clone());
        }
    }
    let mut rows: Vec<_> = legstat.into_iter().filter(|(_, (_, t))| *t > 0).collect();
    // Deterministic sort: largest touching-chain first, then largest trains-on-leg,
    // then alphabetical on leg key (k.0, k.1, k.2).
    // The old sort_by_key only compared touching-chain, leaving ties in arbitrary
    // HashMap iteration order.
    rows.sort_by(|a, b| {
        b.1 .1
            .cmp(&a.1 .1)
            .then_with(|| b.1 .0.cmp(&a.1 .0))
            .then_with(|| a.0.cmp(&b.0))
    });
    for (k, (tot, t)) in rows.iter().take(10) {
        println!(
            "   leg {} -> {} trains-on-leg {} touching-chain {}",
            k.0, k.1, tot, t
        );
    }
}

/// Junction balance: a section may not carry more than all other incident
/// sections at a junction plus trains terminating at that junction's city.
pub fn audit_junction_balance(m: &Model, recounts: &[CityRecount]) {
    let coords = &m.cx.inp.coords;
    let works = &m.out.works;
    let section_chains = &m.sec.section_chains;
    let variant_stats = m.lc.variant_stats;
    let n_chains = section_chains.len();

    let mut node_chains: HashMap<i64, Vec<usize>> = HashMap::new();
    for (ch, (_, chain)) in section_chains.iter().enumerate() {
        node_chains.entry(chain[0]).or_default().push(ch);
        node_chains
            .entry(*chain.last().unwrap())
            .or_default()
            .push(ch);
    }
    // Deterministic iteration: sort node_chains by node id so junction flags are evaluated
    // and printed in stable (city, node id) order. The old iteration order over HashMap
    // was arbitrary, causing different subsets of flags to be printed across runs.
    let mut node_chains_sorted: Vec<(i64, &Vec<usize>)> =
        node_chains.iter().map(|(&k, v)| (k, v)).collect();
    node_chains_sorted.sort_unstable_by_key(|&(node, _)| node);

    let mut flags = 0usize;
    for (w, r) in works.iter().zip(recounts) {
        let sig_flow = &r.sig_flow;
        for &(node, chs) in &node_chains_sorted {
            if chs.len() < 2 {
                continue;
            }
            let counts: Vec<u64> = chs
                .iter()
                .map(|ch| sig_flow.get(ch).copied().unwrap_or(0))
                .collect();
            let m_val = *counts.iter().max().unwrap_or(&0);
            if m_val == 0 {
                continue;
            }
            let s: u64 = counts.iter().sum::<u64>() - m_val;
            // termination credit: city of nearest station to this junction
            let credit = match coords.get(&node) {
                Some(pt) => {
                    let nm = m.nearest_station(*pt);
                    if nm.is_empty() {
                        0
                    } else {
                        let cty = m.cx.inp.country.city_of(&nm);
                        if cty == w.zh {
                            w.outbound
                        } else {
                            w.terminating.get(&cty).copied().unwrap_or(0)
                        }
                    }
                }
                None => 0,
            };
            if m_val > s + credit + 2 {
                flags += 1;
                if flags <= 15 {
                    println!(
                        "AUDIT junction flag {}: node {} max {} others {} credit {}",
                        w.zh, node, m_val, s, credit
                    );
                }
            }
        }
    }
    println!(
        "AUDIT variant legs: {} resolved via override tiling, {} fell back to base pair geometry",
        variant_stats.0, variant_stats.1
    );
    println!("AUDIT junction flags total: {flags}");
    println!("AUDIT chains total: {n_chains}");
}
