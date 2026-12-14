//! The goldens gate (`goldens.json`): the counters the checks collect are
//! compared with the committed values, an `exact` counter must not change
//! and a `max` counter must not rise; `--update-goldens` rebases the file.
//! Also the Chengdu counters, a fixed origin's headline numbers that only
//! the goldens pin.

use serde_json::Value;
use std::collections::BTreeMap;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};

use super::json::*;

/// Chengdu goldens (PIPELINE.md section 7 shape).
pub fn chengdu_counters(
    shared: &Value,
    out_map: &Value,
    in_map: &Value,
    g: &mut BTreeMap<String, i64>,
) {
    let n = |v: &Value| arr(v).len() as i64;
    let zh = origin_names(out_map);

    let cities: Vec<String> = arr(&shared["city_table"])
        .iter()
        .map(|c| c["zh"].as_str().unwrap().to_string())
        .collect();
    if let Some(ci) = zh.iter().position(|z| z == "成都") {
        let (om, im) = (&out_map["origins"][ci], &in_map["origins"][ci]);
        let widest = |f: &Value| arr(f).iter().map(|r| int(&r[1])).max().unwrap_or(0);
        let cq = |rows: &Value| -> Vec<i64> {
            arr(rows)
                .iter()
                .find(|r| cities[int(&r[0]) as usize] == "重庆")
                .map(|r| arr(r).iter().map(int).collect())
                .unwrap_or_default()
        };
        let (dq, sq) = (cq(&om["dests"]), cq(&im["srcs"]));
        for (k, v) in [
            ("out", int(&om["outbound"])),
            ("dests", n(&om["dests"])),
            ("widest_out", widest(&om["flows"])),
            ("fully_tracked", int(&om["fully_tracked"])),
            ("chords", n(&om["chords"])),
            ("in", int(&om["inbound"])),
            ("srcs", n(&im["srcs"])),
            ("widest_in", widest(&im["in_flows"])),
            ("cq_out", dq.get(1).copied().unwrap_or(-1)),
            ("cq_out_term", dq.get(3).copied().unwrap_or(-1)),
            ("cq_out_fastest", dq.get(4).copied().unwrap_or(-1)),
            ("cq_in", sq.get(1).copied().unwrap_or(-1)),
            ("cq_in_orig", sq.get(3).copied().unwrap_or(-1)),
            ("cq_in_fastest", sq.get(4).copied().unwrap_or(-1)),
        ] {
            g.insert(format!("chengdu_{k}"), v);
        }
    }
}

/// Gate the pack counters against goldens.json: {"exact": {k: v}, "max":
/// {k: v}}. An exact counter must match; a max counter must not rise.
/// `--update-goldens` rewrites the file with the current values (keys
/// keep their class; new keys go to "max"). Returns false on a breach.
pub fn gate_goldens(path: &Path, cur: &BTreeMap<String, i64>, update: bool, partial: bool) -> bool {
    let text = fs::read_to_string(path).ok();
    if text.is_none() && !update {
        println!(
            "AUDIT goldens FAIL: {} not found (create it with --update-goldens)",
            path.display()
        );
        return false;
    }
    let old: Value = text
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_else(|| serde_json::json!({ "exact": {}, "max": {} }));
    if update {
        let mut out = old.clone();
        for (k, v) in cur {
            let class = if old["exact"].get(k).is_some() {
                "exact"
            } else {
                "max"
            };
            out[class][k] = serde_json::json!(v);
        }
        fs::write(path, serde_json::to_string_pretty(&out).unwrap() + "\n").unwrap();
        println!("AUDIT goldens: updated {}", path.display());
        return true;
    }
    let mut ok = true;
    for class in ["exact", "max"] {
        for (k, want) in old[class].as_object().into_iter().flatten() {
            let want = want.as_i64().unwrap();
            if partial && !cur.contains_key(k) {
                println!("AUDIT goldens skipped {k} (not computed with --pack-only)");
                continue;
            }
            let breach = match cur.get(k) {
                None => true,
                Some(&got) => (class == "exact" && got != want) || (class == "max" && got > want),
            };
            if breach {
                ok = false;
                println!(
                    "AUDIT goldens BREACH {class} {k}: golden {want}, now {:?}",
                    cur.get(k)
                );
            } else if cur[k] != want {
                println!(
                    "AUDIT goldens improved {k}: {want} -> {} (rebase with --update-goldens)",
                    cur[k]
                );
            }
        }
    }
    println!("AUDIT goldens gate: {}", pass_fail(ok));
    ok
}

/// Gate `counters` against `--goldens <path>` (default ./goldens.json);
/// `--update-goldens` rebases instead. `partial`: the legacy counters were
/// not computed (`--pack-only`), so golden keys missing here are skipped.
pub fn run_goldens_gate(counters: &BTreeMap<String, i64>, partial: bool) -> bool {
    let args: Vec<String> = env::args().collect();
    let goldens = args
        .windows(2)
        .find(|w| w[0] == "--goldens")
        .map_or_else(|| PathBuf::from("goldens.json"), |w| PathBuf::from(&w[1]));
    gate_goldens(
        &goldens,
        counters,
        args.iter().any(|a| a == "--update-goldens"),
        partial,
    )
}
