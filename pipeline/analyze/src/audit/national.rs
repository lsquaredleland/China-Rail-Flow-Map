//! The national table (`atlas-v2-national.json`): its shape and format,
//! classes summing to the total, never below any origin's flow row on the
//! same section, and never below an independent recount of distinct trains
//! from the out-tables' per-train paths.

use serde_json::Value;
use std::collections::BTreeMap;

use super::json::*;
use crate::country::Country;
use crfm_pack::pack::{self, DATA_FMT};

/// The national table's file name.
pub const NATIONAL: &str = "atlas-v2-national.json";

/// P3.1 national table (`atlas-v2-national.json`; skipped while a pack has
/// none). Hard checks: section-parallel shape and `fmt`; classes sum to the
/// total; never below any origin's flow row (total and per class) on the
/// same section; and never below an independent recount from out-tables'
/// per-train `paths` (distinct trains whose path enters the section). The
/// recount is a lower bound, not an equality: the national table also
/// counts track a train runs before its first selected-city departure
/// (from its inbound legs), which no outbound path holds.
pub fn audit_national(
    nat: Option<&Value>,
    shared: &Value,
    out_map: &Value,
    out_t: &Value,
    country: &dyn Country,
    g: &mut BTreeMap<String, i64>,
) -> bool {
    let Some(nat) = nat else {
        println!("AUDIT national: no {NATIONAL} in this pack, skipped");
        return true;
    };
    let n = shared["sections"].as_array().unwrap().len();
    let total = ints(&nat["total"]);
    let by_class: Vec<Vec<i64>> = nat["by_class"]
        .as_array()
        .map(|a| a.iter().map(ints).collect())
        .unwrap_or_default();
    let fmt = nat["fmt"].as_i64();
    if fmt != Some(DATA_FMT)
        || total.len() != n
        || by_class.len() != 8
        || by_class.iter().any(|c| c.len() != n)
    {
        println!(
            "AUDIT national FAIL: fmt {fmt:?}, total {} / by_class {:?} entries for {n} sections",
            total.len(),
            by_class.iter().map(Vec::len).collect::<Vec<_>>()
        );
        return false;
    }
    let class_bad = (0..n)
        .filter(|&s| by_class.iter().map(|c| c[s]).sum::<i64>() != total[s])
        .count();
    let (rows, below) = flow_rows_above_national(out_map, &total, &by_class);
    let (classes, cnt, cls_cnt, path_trains) = out_path_recount(shared, out_t, n, country);

    let short = (0..n)
        .filter(|&s| total[s] < cnt[s] || (0..8).any(|c| by_class[c][s] < cls_cnt[c][s]))
        .count();
    let equal = (0..n).filter(|&s| total[s] == cnt[s]).count();
    let trains = nat["trains"].as_i64().unwrap_or(-1);
    let widest = (0..n)
        .max_by_key(|&s| (total[s], std::cmp::Reverse(s)))
        .unwrap_or(0);
    let most_added = (0..n)
        .max_by_key(|&s| (total[s] - cnt[s], std::cmp::Reverse(s)))
        .unwrap_or(0);
    for (label, s) in [("widest", widest), ("most added", most_added), ("first", 0)] {
        println!(
            "AUDIT national spot check, {label} section {s}: national {} (classes {:?}), out-path recount {} (classes {:?})",
            total[s],
            by_class.iter().map(|c| c[s]).collect::<Vec<_>>(),
            cnt[s],
            cls_cnt.iter().map(|c| c[s]).collect::<Vec<_>>()
        );
    }
    println!(
        "AUDIT national: {trains} trains ({path_trains} with an outbound path) over {n} sections; {class_bad} sections where sum(classes) != total; {below} of {rows} origin flow rows above national; {short} sections below the out-path recount, {equal} equal to it"
    );
    let ok = class_bad == 0
        && below == 0
        && short == 0
        && trains >= path_trains
        && trains <= classes.len() as i64;
    g.insert("national_sections".into(), n as i64);
    g.insert("national_trains".into(), trains);
    g.insert("national_total_sum".into(), total.iter().sum());
    g.insert("national_widest".into(), total[widest]);
    g.insert("national_eq_out_recount".into(), equal as i64);
    println!("AUDIT national checks: {}", pass_fail(ok));
    ok
}

/// Every origin's map flow rows (delta-coded section ids): how many there
/// are and how many exceed the national table (total or any class).
pub fn flow_rows_above_national(
    out_map: &Value,
    total: &[i64],
    by_class: &[Vec<i64>],
) -> (u64, u64) {
    let (mut rows, mut below) = (0u64, 0u64);
    for o in out_map["origins"].as_array().unwrap() {
        let mut sec = 0i64;
        for r in o["flows"].as_array().unwrap() {
            let r = ints(r);
            sec += r[0];
            let s = sec as usize;
            rows += 1;
            if total[s] < r[1] || r[2..].iter().enumerate().any(|(c, &v)| by_class[c][s] < v) {
                below += 1;
            }
        }
    }
    (rows, below)
}

/// Independent recount from the per-train outbound paths: the train classes,
/// distinct trains per section and per class, and the trains with a path.
pub fn out_path_recount(
    shared: &Value,
    out_t: &Value,
    n: usize,
    country: &dyn Country,
) -> (Vec<usize>, Vec<i64>, Vec<Vec<i64>>, i64) {
    let classes = train_classes(shared, country);
    let per_train: Vec<Vec<usize>> = out_t["paths"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| {
            ints(p)
                .into_iter()
                .map(|v| pack::Entry::decode(v).id)
                .filter(|&s| s < n)
                .collect()
        })
        .collect();
    let path_trains = per_train.iter().filter(|s| !s.is_empty()).count() as i64;
    let (cnt, cls_cnt) = distinct_counts(per_train, &classes, n);
    (classes, cnt, cls_cnt, path_trains)
}
