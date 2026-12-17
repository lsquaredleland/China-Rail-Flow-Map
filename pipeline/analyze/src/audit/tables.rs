//! File-level checks on the pack: every file carries the data format, the
//! files the client loads (the timetable, the tables, the shared file, the
//! flow maps and the national files) decode to
//! their JSON, city points sit inside China,
//! train rows carry the class bucket the client reads, flow rows' class
//! columns add up to their total, and `shared.about` is what the calendar
//! derives.

use serde_json::Value;
use std::path::Path;

use super::json::*;
use super::pack_pass::PackFiles;
use crate::country::Country;
use crfm_pack::facts;
use crfm_pack::flows;
use crfm_pack::geomcodec;
use crfm_pack::national;
use crfm_pack::pack::{self, DATA_FMT};
use crfm_pack::provenance;
use crfm_pack::{tables, timetable};

/// `shared.about` is optional; when present it must be what the calendar
/// derives (`provenance::about_block`). Returns 1 on a mismatch, else 0.
pub fn check_about(shared: &Value, country: &dyn Country) -> i64 {
    let calendar: Vec<String> = arr(&shared["calendar"])
        .iter()
        .filter_map(|d| d.as_str().map(String::from))
        .collect();
    let bad = shared.get("about").is_some_and(|a| {
        Some(a) != provenance::about_block(&calendar, country.timetable_source()).as_ref()
    });
    println!(
        "AUDIT pack about: {} ({} calendar dates)",
        match shared.get("about") {
            None => "none",
            Some(_) if bad => "MISMATCH with the calendar",
            Some(_) => "matches the calendar",
        },
        calendar.len()
    );
    i64::from(bad)
}

/// The files the client loads instead of the JSON decode to exactly the
/// JSON every other check reads: the timetable (`crfm_pack::timetable`,
/// against shared's train table) and the tables (`crfm_pack::tables`,
/// against the timetable). `old` names files a pack must no longer carry.
pub fn check_wire_files(
    dir: &Path,
    shared: &Value,
    sch: &Value,
    out_t: &Value,
    in_t: &Value,
) -> bool {
    let mut ok = true;
    let mut report = |name: &str, same: bool| {
        println!(
            "AUDIT pack {name}: {}",
            if same {
                "PASS (equals its JSON)"
            } else {
                "FAIL (missing or differs from its JSON)"
            }
        );
        ok &= same;
    };
    let tt = "atlas-v2-timetable.bin";
    report(
        tt,
        pack::exists(dir, tt)
            && timetable::decode_timetable(&pack::read_bytes(dir, tt), shared).as_ref() == Ok(sch),
    );
    for (name, t) in [
        ("atlas-v2-out-tables-2.safetensors", out_t),
        ("atlas-v2-in-tables-2.safetensors", in_t),
    ] {
        report(
            name,
            pack::exists(dir, name)
                && tables::decode_tables(&pack::read_bytes(dir, name), sch).as_ref() == Ok(t),
        );
    }
    // Layout crfm-tables-1, replaced by the files above: a pack that still
    // ships it is stale.
    for old in [
        "atlas-v2-out-tables.safetensors",
        "atlas-v2-in-tables.safetensors",
    ] {
        let gone = !pack::exists(dir, old);
        println!(
            "AUDIT pack {old}: {}",
            if gone {
                "absent (replaced)"
            } else {
                "FAIL (still present; replaced by crfm-tables-2)"
            }
        );
        ok &= gone;
    }
    ok
}

/// The compact flow maps (what the client loads) decode to exactly the text
/// of their JSON files (flows.rs).
pub fn check_flow_maps(dir: &Path) -> bool {
    let mut ok = true;
    for (name, json) in [
        ("atlas-v2-out-map.bin", "atlas-v2-out-map.json"),
        ("atlas-v2-in-map.bin", "atlas-v2-in-map.json"),
    ] {
        let same = pack::exists(dir, name)
            && flows::decode_map(&pack::read_bytes(dir, name))
                .is_ok_and(|v| serde_json::to_string(&v).ok() == Some(pack::read_text(dir, json)));
        println!(
            "AUDIT pack {name}: {}",
            if same {
                "PASS (equals its JSON)"
            } else {
                "FAIL (missing or differs from its JSON)"
            }
        );
        ok &= same;
    }
    ok
}

/// The shared file the client loads (`atlas-v2-shared.safetensors`, compact
/// geometry) and the network file beside it decode together to exactly the JSON shared file every other check reads,
/// down to the JSON text (geomcodec.rs).
pub fn check_shared_geometry(dir: &Path, shared: &Value) -> bool {
    let name = "atlas-v2-shared.safetensors";
    let net = "atlas-v2-network.safetensors";
    let result = if pack::exists(dir, name) && pack::exists(dir, net) {
        geomcodec::decode_shared(&pack::read_bytes(dir, name)).and_then(|split| {
            let v = geomcodec::join_network(&split, &pack::read_bytes(dir, net))?;
            // join_network drops the extent, so check it against the lines.
            if split != geomcodec::split_network(shared)? {
                return Err("the network's count or extent is off".into());
            }
            let same = serde_json::to_string(&v).ok() == serde_json::to_string(shared).ok();
            if same {
                Ok(())
            } else {
                Err("differs from its JSON".into())
            }
        })
    } else {
        Err("missing".into())
    };
    match &result {
        Ok(()) => println!("AUDIT pack {name} + {net}: PASS (equal their JSON)"),
        Err(e) => println!("AUDIT pack {name} + {net}: FAIL ({e})"),
    }
    result.is_ok()
}

/// The compact national files (what the client loads, `national.rs`)
/// decode to exactly the text of their JSON files, the trains' `extra_cum`
/// in whole metres. Skipped while the pack has no national trains file.
pub fn check_national_compact(dir: &Path, shared: &Value, sch: &Value) -> bool {
    if !pack::exists(dir, "atlas-v2-national-trains.json") {
        println!("AUDIT pack national compact files: no national trains, skipped");
        return true;
    }
    let read = |bin: &str| -> Result<Vec<u8>, String> {
        if pack::exists(dir, bin) {
            Ok(pack::read_bytes(dir, bin))
        } else {
            Err(format!("{bin} missing"))
        }
    };
    let same = |v: &Value, json: &str| -> Result<(), String> {
        if serde_json::to_string(v).ok() == Some(pack::read_text(dir, json)) {
            Ok(())
        } else {
            Err(format!("differs from {json}"))
        }
    };
    let result = (|| -> Result<(), String> {
        let tt = national::Timetable::from_json(&sch["schedules"])?;
        let cities = national::station_cities(shared)?;
        let ci: Vec<usize> = arr(&shared["train_table"])
            .iter()
            .map(|r| {
                r["ci"]
                    .as_u64()
                    .and_then(|c| usize::try_from(c).ok())
                    .ok_or("a train without ci")
            })
            .collect::<Result<_, _>>()?;
        let ix = national::decode_index(&read("atlas-v2-national-index.bin")?, &tt, &cities)?;
        same(&ix.json, "atlas-v2-national-index.json")?;
        let en =
            national::decode_entries(&read("atlas-v2-national-entries.bin")?, &ix.order, &tt, &ci)?;
        same(&en, "atlas-v2-national-entries.json")?;
        let nt = national::decode_trains(&read("atlas-v2-national-trains.bin")?, &tt)?;
        let want =
            national::round_extra_cum(&pack::read_json(dir, "atlas-v2-national-trains.json"))?;
        if nt == want {
            Ok(())
        } else {
            Err("atlas-v2-national-trains.bin differs from its JSON".into())
        }
    })();
    match &result {
        Ok(()) => println!(
            "AUDIT pack national compact files: PASS (index, entries and trains equal their JSON)"
        ),
        Err(e) => println!("AUDIT pack national compact files: FAIL ({e})"),
    }
    result.is_ok()
}

/// Every table and map file carries `fmt: DATA_FMT`.
pub fn check_formats(
    shared: &Value,
    out_map: &Value,
    in_map: &Value,
    out_t: &Value,
    in_t: &Value,
) -> bool {
    let mut ok = true;

    for (name, t) in [("out-tables", &out_t), ("in-tables", &in_t)] {
        let fmt = t.get("fmt").and_then(Value::as_i64);
        println!("AUDIT pack {name} fmt: {fmt:?}");
        ok &= fmt == Some(DATA_FMT);
    }
    for (name, m) in [
        ("shared", &shared),
        ("out-map", &out_map),
        ("in-map", &in_map),
    ] {
        let fmt = m.get("fmt").and_then(Value::as_i64);
        println!("AUDIT pack {name} fmt: {fmt:?}");
        ok &= fmt == Some(DATA_FMT);
    }
    ok
}

/// The first-paint split (docs/PACK_FORMAT.md): shared carries no throats
/// and no track lengths; the lengths file (`fmt: DATA_FMT`) carries the
/// `throats`, one `sec_step_m` per section and one `thr_step_m` per throat.
pub fn check_split(shared: &Value, lengths: &Value) -> bool {
    let moved_out = ["throats", "sec_cum", "thr_cum", "sec_step_m", "thr_step_m"]
        .iter()
        .all(|k| shared.get(*k).is_none());
    let n = |v: &Value| v.as_array().map(Vec::len);
    let ok = moved_out
        && lengths.get("fmt").and_then(Value::as_i64) == Some(DATA_FMT)
        && n(&lengths["throats"]).is_some()
        && n(&lengths["sec_step_m"]).is_some()
        && n(&lengths["sec_step_m"]) == n(&shared["sections"])
        && n(&lengths["thr_step_m"]) == n(&lengths["throats"]);
    println!(
        "AUDIT pack split (lengths file with the throats): {}",
        pass_fail(ok)
    );
    ok
}

/// The lengths file's values (docs/PACK_FORMAT.md, 2026-12-16): per section
/// and throat, one whole-metre step per point, the first 0, none negative
/// (the running sum never falls), and every running sum within half a metre
/// of the length recomputed from the geometry (`facts::cum_km`). Run after
/// `check_split` passed (the lists line up with the polylines).
#[expect(
    clippy::cast_precision_loss,
    reason = "metres along one polyline, far below 2^52"
)]
pub fn check_lengths(shared: &Value, lengths: &Value) -> bool {
    let mut bad = 0usize;
    let mut n = 0usize;
    let mut worst = 0f64;
    let sets = [
        (&shared["sections"], &lengths["sec_step_m"]),
        (&lengths["throats"], &lengths["thr_step_m"]),
    ];
    for (polys, steps) in sets {
        for (p, st) in arr(polys).iter().zip(arr(steps)) {
            let g = p.get("g").unwrap_or(p).as_str().unwrap_or("");
            let exact = facts::cum_km(g);
            let st: Option<Vec<i64>> = arr(&st).iter().map(Value::as_i64).collect();
            let Some(st) = st.filter(|v| v.len() == exact.len() && v.first() == Some(&0)) else {
                bad += 1;
                continue;
            };
            let mut sum = 0i64;
            let mut ok = true;
            for (step, km) in st.iter().zip(&exact) {
                sum += step;
                n += 1;
                let off = (sum as f64 - km * 1000.0).abs();
                worst = worst.max(off);
                ok &= *step >= 0 && off <= 0.5 + 1e-6;
            }
            bad += usize::from(!ok);
        }
    }
    println!(
        "AUDIT pack lengths (whole-metre steps within 0.5 m of the geometry): {n} values, worst {worst:.4} m, {bad} bad polylines: {}",
        pass_fail(bad == 0)
    );
    bad == 0
}

/// Every city point is a real place in China's box (a [0,0] point once
/// stretched the client's fitted extent to the Gulf of Guinea).
pub fn check_city_points(shared: &Value) -> bool {
    let bad_city_pts: Vec<String> = arr(&shared["city_table"])
        .iter()
        .filter(|c| {
            let (lon, lat) = (c["pt"][0].as_f64(), c["pt"][1].as_f64());
            !matches!((lon, lat), (Some(x), Some(y))
                if (70.0..=140.0).contains(&x) && (15.0..=56.0).contains(&y))
        })
        .map(|c| c["zh"].as_str().unwrap_or("?").to_string())
        .collect();
    println!(
        "AUDIT pack city points outside lon 70-140 / lat 15-56: {} {bad_city_pts:?}",
        bad_city_pts.len()
    );
    bad_city_pts.is_empty()
}

/// Every `train_table` row carries `ci` = `Country::class_idx(class)`, the
/// flow-class bucket the client reads instead of classifying itself.
pub fn check_train_classes(shared: &Value, country: &dyn Country) -> bool {
    let rows = arr(&shared["train_table"]);
    let mut mismatched = 0usize;
    for r in &rows {
        let cls = r.get("class").and_then(|c| c.as_str()).unwrap_or("");
        let expected_ci = country.class_idx(cls);
        let actual_ci = r
            .get("ci")
            .and_then(serde_json::Value::as_u64)
            .map(|ci| ci as usize);
        if actual_ci != Some(expected_ci) {
            mismatched += 1;
        }
    }
    println!(
        "AUDIT train classes: {} rows, {} mismatched",
        rows.len(),
        mismatched
    );
    !rows.is_empty() && mismatched == 0
}

/// Flow rows: `[sec, total, g, d, c, s, z, t, k, plain]`; the class columns
/// must add up to the total (a wrong class split under a right total passes
/// every other check).
pub fn check_flow_classes(f: &PackFiles) -> bool {
    let (out_map, in_map) = (&f.out_map, &f.in_map);

    let (mut class_rows, mut class_bad) = (0u64, 0u64);
    for (m, key) in [(&out_map, "flows"), (&in_map, "in_flows")] {
        for o in &arr(&m["origins"]) {
            for r in &arr(&o[key]) {
                let r: Vec<i64> = arr(r).iter().map(int).collect();
                class_rows += 1;
                if r.len() < 2 || r.len() > 10 || r[2..].iter().sum::<i64>() != r[1] {
                    class_bad += 1;
                }
            }
        }
    }
    println!(
        "AUDIT pack flow class columns: {class_rows} rows, {class_bad} where sum(classes) != total"
    );
    class_bad == 0
}
