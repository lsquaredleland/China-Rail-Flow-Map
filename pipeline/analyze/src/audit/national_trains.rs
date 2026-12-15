//! The national trains file (`atlas-v2-national-trains.json`): every train's
//! whole path. Its shape and ids resolve against the shared file; its train
//! set is exactly the trains with a table row; recounting distinct trains
//! per section from the whole paths reproduces the national table; every
//! out-tables row path is the tail of its train's whole path (with its stop
//! positions and chord legs); and stop positions match the schedule.
//! Counts continuity gaps outside chord legs, as for the table rows.

use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};

use super::json::*;
use crate::country::Country;
use crate::geo::*;
use crfm_pack::pack::{self, DATA_FMT};

/// The national trains file's name.
pub const NATIONAL_TRAINS: &str = "atlas-v2-national-trains.json";

/// The national trains file, decoded once for the checks below.
pub struct NatTrains<'a> {
    nt: &'a Value,
    paths: Vec<Vec<i64>>,
    stop_pos: Vec<Vec<i64>>,
    chords: HashMap<usize, Vec<Vec<i64>>>,
    /// Section, throat and extra-piece end points, by path id.
    ends: Vec<Ends>,
    n_sec: usize,
    n_extra: usize,
    train_table: &'a Vec<Value>,
    scheds: &'a Vec<Value>,
}

/// P2.2 national trains (`atlas-v2-national-trains.json`; skipped while a
/// pack has none). Hard checks: shape, `fmt` and id bases against the shared
/// file, every id resolvable; the train set is exactly the trains with an
/// out- or in-tables path; recounting distinct trains per section (and per
/// class) from the whole paths reproduces `atlas-v2-national.json` exactly
/// (when present; a piece listed in `on_sec` counts on its section); every
/// out-tables path is the tail of its train's whole
/// path, with its stop positions and chord legs; stop positions are one per
/// schedule stop after the first, monotone, ending at the path end.
/// Counters: path continuity outside chord legs (as for the table rows),
/// chord legs, and reversals where the head meets the out-tables tail.
#[expect(
    clippy::too_many_arguments,
    reason = "the pack files it reads plus the country and the counters; a parameter struct would not make the one call site clearer"
)]
pub fn audit_national_trains(
    nt: Option<&Value>,
    nat: Option<&Value>,
    shared: &Value,
    out_t: &Value,
    in_t: &Value,
    sch: &Value,
    country: &dyn Country,
    g: &mut BTreeMap<String, i64>,
) -> bool {
    let Some(nt) = nt else {
        println!("AUDIT national trains: no {NATIONAL_TRAINS} in this pack, skipped");
        return true;
    };
    let Some(d) = read_national_trains(shared, nt, sch) else {
        return false;
    };
    let (set_diff, trains, out_p) = train_set_diff(&d, out_t, in_t);
    let (recount_eq, recount_ok) = recount_vs_national(nat, &d, trains, country);
    let TailStats {
        tail_eq,
        tail_bad,
        seam_rev,
        stops_bad,
        stops_total,
        checked,
        gaps,
        gaps_100m,
        chord_legs,
        worst,
    } = check_tails_and_joins(&d, out_t, &out_p);

    println!(
        "AUDIT national trains: {trains} trains ({set_diff} differ from the trains with a table row); {tail_eq} end with their out-tables path ({tail_bad} do not); {stops_total} stop positions, {stops_bad} trains inconsistent (count/order/path end); {} extra pieces; {seam_rev} reversals where the head meets the out-tables path",
        d.n_extra
    );
    println!(
        "AUDIT national trains continuity: {gaps} gaps > 3 km, {gaps_100m} > 0.1 km in {checked} joins outside {chord_legs} chord legs"
    );
    for (gap, what) in worst.iter().take(10) {
        println!("   {gap:>8.1} km  {what}");
    }
    let ok = set_diff == 0 && recount_ok && tail_bad == 0 && stops_bad == 0;
    g.insert("national_trains_trains".into(), trains);
    if recount_eq >= 0 {
        g.insert("national_trains_recount_eq".into(), recount_eq);
    }
    g.insert("national_trains_out_tail_eq".into(), tail_eq);
    g.insert("national_trains_stops_total".into(), stops_total);
    g.insert("national_trains_chord_legs".into(), chord_legs);
    g.insert("national_trains_gaps_gt3km".into(), gaps);
    g.insert("national_trains_gaps_gt100m".into(), gaps_100m);
    println!("AUDIT national trains checks: {}", pass_fail(ok));
    ok
}

/// Decode the file and check its shape, `fmt` and id bases against shared;
/// `None` (after printing why) on a failure.
pub fn read_national_trains<'a>(
    shared: &'a Value,
    nt: &'a Value,
    sch: &'a Value,
) -> Option<NatTrains<'a>> {
    let n_sec = shared["sections"].as_array().unwrap().len();
    let n_thr = shared["throats"].as_array().unwrap().len();
    let extra = arr(&nt["extra"]);
    let mut ends = section_ends(shared, "sections");
    ends.extend(throat_ends(shared));
    ends.extend(poly_ends(extra.iter().map(|s| s.as_str().unwrap())));
    let paths = int_rows(&nt["paths"]);
    let stop_pos = int_rows(&nt["stop_pos"]);
    let chords = pack::chord_map(&nt["chords"]);
    let train_table = shared["train_table"].as_array().unwrap();
    let scheds = sch["schedules"].as_array().unwrap();
    let fmt = nt["fmt"].as_i64();
    let shape_ok = fmt == Some(DATA_FMT)
        && nt["n_sec"].as_u64() == Some(n_sec as u64)
        && nt["n_thr"].as_u64() == Some(n_thr as u64)
        && paths.len() == train_table.len()
        && stop_pos.len() == train_table.len();
    let bad_ids = paths
        .iter()
        .flatten()
        .filter(|&&v| pack::Entry::decode(v).id >= ends.len())
        .count();
    if !shape_ok || bad_ids > 0 {
        println!(
            "AUDIT national trains FAIL: fmt {fmt:?}, n_sec {} / n_thr {} vs shared {n_sec} / {n_thr}, {} paths and {} stop lists for {} trains, {bad_ids} ids out of range",
            nt["n_sec"],
            nt["n_thr"],
            paths.len(),
            stop_pos.len(),
            train_table.len()
        );
        return None;
    }
    Some(NatTrains {
        nt,
        paths,
        stop_pos,
        chords,
        ends,
        n_sec,
        n_extra: extra.len(),
        train_table,
        scheds,
    })
}

/// The train set is exactly the trains with an out- or in-tables path.
/// Returns the number of differing trains, the train count, and the
/// out-tables paths.
pub fn train_set_diff(d: &NatTrains, out_t: &Value, in_t: &Value) -> (usize, i64, Vec<Vec<i64>>) {
    let paths = &d.paths;

    let (out_p, in_p) = (int_rows(&out_t["paths"]), int_rows(&in_t["paths"]));
    let set_diff = (0..paths.len())
        .filter(|&t| {
            let has_row = out_p.get(t).is_some_and(|p| !p.is_empty())
                || in_p.get(t).is_some_and(|p| !p.is_empty());
            paths[t].is_empty() == has_row
        })
        .count();
    let trains = paths.iter().filter(|p| !p.is_empty()).count() as i64;
    (set_diff, trains, out_p)
}

/// A <-> B: recounting distinct trains per section and class from the whole
/// paths reproduces the national table. Returns the sections that agree
/// (-1 without a national file) and whether the check passes.
pub fn recount_vs_national(
    nat: Option<&Value>,
    d: &NatTrains,
    trains: i64,
    country: &dyn Country,
) -> (i64, bool) {
    let (nt, paths, n_sec, train_table) = (d.nt, &d.paths, d.n_sec, d.train_table);

    let classes: Vec<usize> = train_table
        .iter()
        .map(|t| country.class_idx(t["class"].as_str().unwrap()))
        .collect();
    // geometry-only pieces on a section a head covers only part of
    let on_sec: HashMap<usize, usize> = int_rows(&nt["on_sec"])
        .iter()
        .map(|r| (r[0] as usize, r[1] as usize))
        .collect();
    let per_train = paths.iter().map(|p| {
        p.iter()
            .filter_map(|&v| {
                let e = pack::Entry::decode(v);
                if e.is_flow(n_sec) {
                    Some(e.id)
                } else {
                    on_sec.get(&e.id).copied()
                }
            })
            .collect()
    });
    let (cnt, cls_cnt) = distinct_counts(per_train, &classes, n_sec);
    let (mut recount_eq, mut recount_ok) = (-1i64, true);
    if let Some(nat) = nat {
        let total = ints(&nat["total"]);
        let by_class = int_rows(&nat["by_class"]);
        recount_eq = (0..n_sec)
            .filter(|&s| {
                total.get(s) == Some(&cnt[s])
                    && (0..8)
                        .all(|c| by_class.get(c).and_then(|v| v.get(s)) == Some(&cls_cnt[c][s]))
            })
            .count() as i64;
        let nat_trains = nat["trains"].as_i64().unwrap_or(-1);
        recount_ok = recount_eq == n_sec as i64 && nat_trains == trains;
        println!(
            "AUDIT national trains vs national table: {trains} vs {nat_trains} trains; recount equal (total and every class) on {recount_eq} of {n_sec} sections"
        );
    }
    (recount_eq, recount_ok)
}

/// What the out-tables tail, stop position and continuity checks count.
pub struct TailStats {
    tail_eq: i64,
    tail_bad: i64,
    seam_rev: i64,
    stops_bad: i64,
    stops_total: i64,
    checked: u64,
    gaps: i64,
    gaps_100m: i64,
    chord_legs: i64,
    worst: Vec<(f64, String)>,
}

/// Out-tables tail, stop positions, chord legs and continuity of every whole
/// path.
pub fn check_tails_and_joins(d: &NatTrains, out_t: &Value, out_p: &[Vec<i64>]) -> TailStats {
    let (paths, stop_pos, chords) = (&d.paths, &d.stop_pos, &d.chords);
    let (ends, n_sec, train_table, scheds) = (&d.ends, d.n_sec, d.train_table, d.scheds);
    let is_flow = |v: i64| pack::Entry::decode(v).is_flow(n_sec);

    let (out_sp, out_ch) = (
        int_rows(&out_t["stop_pos"]),
        pack::chord_map(&out_t["chords"]),
    );
    let (mut tail_eq, mut tail_bad, mut seam_rev) = (0i64, 0i64, 0i64);
    let (mut stops_bad, mut stops_total) = (0i64, 0i64);
    let (mut checked, mut gaps, mut gaps_100m, mut chord_legs) = (0u64, 0i64, 0i64, 0i64);
    let mut worst: Vec<(f64, String)> = Vec::new();
    for (t, w) in paths.iter().enumerate() {
        if w.is_empty() {
            continue;
        }
        let sp = &stop_pos[t];
        let o = out_p.get(t).cloned().unwrap_or_default();
        if !o.is_empty() {
            let fine = w.ends_with(&o) && {
                let off = (w.len() - o.len()) as i64;
                let osp = &out_sp[t];
                let tail_sp: Vec<i64> = sp[sp.len().saturating_sub(osp.len())..]
                    .iter()
                    .map(|p| p - off)
                    .collect();
                let tail_legs: Vec<Vec<i64>> = chords
                    .get(&t)
                    .into_iter()
                    .flatten()
                    .filter(|l| l[1] >= off)
                    .map(|l| vec![l[0], l[1] - off, l[2] - off])
                    .collect();
                // the head's last flow section against the tail's first
                let head_last = w[..off as usize].iter().rev().find(|&&v| is_flow(v));
                let tail_first = o.iter().find(|&&v| is_flow(v));
                if let (Some(&a), Some(&b)) = (head_last, tail_first) {
                    seam_rev += i64::from(a == !b);
                }
                sp.len() >= osp.len()
                    && tail_sp == *osp
                    && tail_legs == out_ch.get(&t).cloned().unwrap_or_default()
            };
            if fine {
                tail_eq += 1;
            } else {
                tail_bad += 1;
            }
        }
        let n_stops = scheds.get(t).and_then(Value::as_array).map_or(0, Vec::len);
        stops_total += sp.len() as i64;
        if sp.len() + 1 != n_stops
            || sp.windows(2).any(|x| x[1] < x[0])
            || sp.last() != Some(&(w.len() as i64))
        {
            stops_bad += 1;
        }
        // continuity outside chord legs, as for the table rows
        let mut exempt: HashSet<usize> = HashSet::new();
        for l in chords.get(&t).into_iter().flatten() {
            chord_legs += 1;
            exempt.extend(l[1] as usize..=l[2] as usize);
        }
        for k in 1..w.len() {
            if exempt.contains(&k) {
                continue;
            }
            checked += 1;
            let gap = equirect_km_china(
                LonLat(oriented(ends, w[k - 1]).1),
                LonLat(oriented(ends, w[k]).0),
            );
            gaps_100m += i64::from(gap > 0.1);
            if gap > 3.0 {
                gaps += 1;
                let code = train_table[t]["code"].as_str().unwrap_or("?");
                worst.push((gap, format!("{code} at {k}/{}", w.len())));
            }
        }
    }
    worst.sort_by(|a, b| b.0.total_cmp(&a.0));
    TailStats {
        tail_eq,
        tail_bad,
        seam_rev,
        stops_bad,
        stops_total,
        checked,
        gaps,
        gaps_100m,
        chord_legs,
        worst,
    }
}
