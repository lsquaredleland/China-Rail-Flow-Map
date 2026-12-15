//! Per-row path continuity and call cutoffs over the out and in tables:
//! consecutive oriented entries of a train row join up (outside chord legs,
//! with gaps counted in tiers), and each origin's call cutoffs (`sec_cnt`)
//! never fall as calls move away from the city and never exceed the row's
//! flow-section count.

use serde_json::Value;
use std::collections::{HashMap, HashSet};

use super::json::*;
use super::pack_pass::PackFiles;
use crate::geo::*;
use crfm_pack::pack;

/// What the path-continuity and cutoff checks count.
pub struct PathStats {
    pub throats: usize,
    pub chord_legs: u64,
    pub gaps: u64,
    pub gaps_100m: u64,
    pub throat_gaps: u64,
    pub jump_out: i64,
    pub jump_in: i64,
    pub non_mono: usize,
    pub sec_cnt_over: u64,
}

/// Oriented per-train path continuity outside chord legs, and monotone call
/// cutoffs, over the out and in tables.
pub fn check_paths_and_cutoffs(f: &PackFiles) -> PathStats {
    let (shared, out_map, in_map) = (&f.shared, &f.out_map, &f.in_map);
    let (out_t, in_t) = (&f.out_t, &f.in_t);

    // O1: path entries >= the section count are throats (`throats[v - n]`),
    // so the end lists run sections then throats and index by entry id
    let throat_ends = throat_ends(shared);
    let (n_out, n_in) = (
        arr(&shared["sections"]).len(),
        arr(&in_map["in_sections"]).len(),
    );
    let (mut out_ends, mut in_ends) = (
        section_ends(shared, "sections"),
        section_ends(in_map, "in_sections"),
    );
    out_ends.extend(&throat_ends);
    in_ends.extend(&throat_ends);

    let codes: Vec<String> = arr(&shared["train_table"])
        .iter()
        .map(|t| t["code"].as_str().unwrap().to_string())
        .collect();
    let zh = origin_names(out_map);
    // ---- path continuity: exit of oriented section k-1 -> entry of k ----
    let mut worst: Vec<(f64, String)> = Vec::new();
    let (mut checked, mut gaps, mut chord_rows, mut chord_legs) = (0u64, 0u64, 0u64, 0u64);
    // gaps up to 6 km were station-throat trims (B8) until O1's throats
    let mut throat_gaps = 0u64;
    // finer tiers of the same joins: gap > 0.1 km, (0.1, 1], (1, 3]
    let (mut gaps_100m, mut tier_1km, mut tier_3km) = (0u64, 0u64, 0u64);
    let mut throat_refs = 0u64;
    let mut bad_trains: HashSet<(usize, &str, usize)> = HashSet::new();
    let mut sec_cnt_over = 0u64;
    // outbound rows with a > 35 km jump, inside chord legs only / outside
    let (mut jump_in, mut jump_out) = (0i64, 0i64);
    // and outbound rows with a > 20 km jump outside chord legs (report only)
    let mut jump20_out = 0i64;
    for (label, tables, secs_key, chords_key, rows_key, ends, n_secs) in [
        (
            "out",
            out_t,
            "dep_secs",
            "dep_chord_legs",
            "deps",
            &out_ends,
            n_out,
        ),
        (
            "in",
            in_t,
            "arr_secs",
            "arr_chord_legs",
            "arrs",
            &in_ends,
            n_in,
        ),
    ] {
        for (oi, o) in arr(&tables["origins"]).iter().enumerate() {
            let rows = arr(&o[rows_key]);
            let chords = arr(&o[chords_key]);
            for (ri, path) in arr(&o[secs_key]).iter().enumerate() {
                let path: Vec<i64> = arr(path).iter().map(int).collect();
                throat_refs += path
                    .iter()
                    .filter(|&&v| !pack::Entry::decode(v).is_flow(n_secs))
                    .count() as u64;
                let mut exempt: HashSet<usize> = HashSet::new();
                let cl = arr(&chords[ri]);
                if !cl.is_empty() {
                    chord_rows += 1;
                }
                for c in &cl {
                    chord_legs += 1;
                    for k in int(&c[1])..=int(&c[2]) {
                        exempt.insert(k as usize);
                    }
                }
                let (mut j_in, mut j_out, mut j20_out) = (false, false, false);
                for k in 1..path.len() {
                    let gap = equirect_km_china(
                        LonLat(oriented(ends, path[k - 1]).1),
                        LonLat(oriented(ends, path[k]).0),
                    );
                    if exempt.contains(&k) {
                        j_in |= gap > 35.0;
                        continue;
                    }
                    j_out |= gap > 35.0;
                    j20_out |= gap > 20.0;
                    checked += 1;
                    if gap > 0.1 {
                        gaps_100m += 1;
                        if gap <= 1.0 {
                            tier_1km += 1;
                        } else if gap <= 3.0 {
                            tier_3km += 1;
                        }
                    }
                    if gap > 3.0 {
                        gaps += 1;
                        if gap <= 6.0 {
                            throat_gaps += 1;
                        }
                        bad_trains.insert((oi, label, ri));
                        let code = &codes[int(&rows[ri][0]) as usize];
                        worst.push((
                            gap,
                            format!("{} {label} {code} at {k}/{}", zh[oi], path.len()),
                        ));
                    }
                }
                if label == "out" {
                    jump_out += i64::from(j_out);
                    jump20_out += i64::from(j20_out);
                    jump_in += i64::from(j_in && !j_out);
                }
            }
            sec_cnt_over += check_cutoffs(o, label, secs_key, n_secs, &zh[oi], &mut worst);
        }
    }
    let non_mono: Vec<&(f64, String)> = worst.iter().filter(|w| w.0 < 0.0).collect();
    println!(
        "AUDIT pack chord legs: {chord_legs} on {chord_rows} train rows (gaps inside are exempt)"
    );
    println!(
        "AUDIT pack throats: {} pieces, {throat_refs} path entries (out + in rows)",
        throat_ends.len()
    );
    println!(
        "AUDIT pack path continuity: {gaps} gaps > 3 km in {checked} joins outside chord legs ({} train rows); {throat_gaps} of them <= 6 km (station throats), {} > 6 km",
        bad_trains.len(),
        gaps - throat_gaps
    );
    println!(
        "AUDIT pack path continuity tiers: {gaps_100m} joins > 0.1 km: {tier_1km} in (0.1, 1], {tier_3km} in (1, 3], {throat_gaps} in (3, 6], {} > 6 km",
        gaps - throat_gaps
    );
    let mut gap_list: Vec<&(f64, String)> = worst.iter().filter(|w| w.0 >= 0.0).collect();
    gap_list.sort_by(|a, b| b.0.total_cmp(&a.0));
    for (g, what) in gap_list.iter().take(20) {
        println!("   {g:>8.1} km  {what}");
    }
    println!(
        "AUDIT pack sec_cnt: {} trains non-monotone, {sec_cnt_over} cutoffs beyond path length",
        non_mono.len()
    );
    println!("AUDIT pack outbound rows with a > 35 km jump: {jump_out} outside chord legs, {jump_in} only inside");
    println!("AUDIT pack outbound rows with a > 20 km jump: {jump20_out} outside chord legs");
    PathStats {
        throats: throat_ends.len(),
        chord_legs,
        gaps,
        gaps_100m,
        throat_gaps,
        jump_out,
        jump_in,
        non_mono: non_mono.len(),
        sec_cnt_over,
    }
}

/// Cutoffs of one origin: per train, sec_cnt never decreases as calls move
/// away from this city (outbound: later arrival; inbound: later boarding =
/// shorter ride). Pushes each non-monotone train onto `worst` (gap -1) and
/// returns the cutoffs beyond their path's flow-section count.
pub fn check_cutoffs(
    o: &Value,
    label: &str,
    secs_key: &str,
    n_secs: usize,
    city: &str,
    worst: &mut Vec<(f64, String)>,
) -> u64 {
    let mut sec_cnt_over = 0u64;
    let calls_key = if label == "out" { "calls" } else { "in_calls" };
    let mut per: HashMap<i64, Vec<(i64, i64)>> = HashMap::new();
    for cell in &arr(&o[calls_key]) {
        for r in &arr(cell) {
            let (idx, t1, t2, off) = (int(&r[0]), int(&r[1]), int(&r[2]), int(&r[3]));
            let cnt = int(&r[if label == "out" { 5 } else { 6 }]);
            let len = flow_len(&arr(&o[secs_key][idx as usize]), n_secs);
            if cnt > len {
                sec_cnt_over += 1;
            }
            let key = if label == "out" {
                off * 1440 + t1
            } else {
                off * 1440 + t2 - t1
            };
            per.entry(idx).or_default().push((key, cnt));
        }
    }
    #[expect(
        clippy::iter_over_hash_type,
        reason = "each value is sorted on its own; the pushed message is the same for every hit"
    )]
    for v in per.values_mut() {
        v.sort();
        if v.windows(2).any(|w| w[1].1 < w[0].1) {
            worst.push((-1.0, format!("{city} {label} non-monotone sec_cnt")));
        }
    }
    sec_cnt_over
}
