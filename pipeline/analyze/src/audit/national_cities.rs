//! The national per-city counts (`atlas-v2-national.json` `cities`) and the
//! per-train index (`atlas-v2-national-index.json`): city rows whose classes
//! sum to `dep` / `arr` and agree with every origin's `outbound` /
//! `inbound`; an index that, with every train selected, reproduces the
//! national and city counts (also per class); and the index's optional event
//! minutes, each a minute of the train's own schedule.

use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;

use super::json::*;
use crate::country::Country;
use crfm_pack::pack::{self, DATA_FMT};

/// The national table's per-city rows.
pub struct CityRows {
    idx: Vec<i64>,
    dep: Vec<i64>,
    arr: Vec<i64>,
    dbc: Vec<Vec<i64>>,
    abc: Vec<Vec<i64>>,
}

/// National per-city counts (`atlas-v2-national.json` `cities`) and the
/// per-train index (`atlas-v2-national-index.json`); skipped while a pack has
/// neither. Hard checks: the class rows sum to `dep` / `arr`; every origin's
/// `outbound` / `inbound` is its city's `dep` / `arr` (all origins); and with
/// every train selected the index sums to `total`, `cities.dep` and
/// `cities.arr`, also per class.
pub fn audit_national_cities(
    dir: &Path,
    nat: Option<&Value>,
    shared: &Value,
    out_map: &Value,
    sch: &Value,
    country: &dyn Country,
    g: &mut BTreeMap<String, i64>,
) -> bool {
    let ix_name = "atlas-v2-national-index.json";
    let Some(nat) = nat else {
        return true;
    };
    if nat.get("cities").is_none() {
        println!("AUDIT national cities: none in this pack, skipped");
        return true;
    }
    let Some((mut ok, cr)) = check_city_rows(shared, out_map, nat, g) else {
        return false;
    };
    if !pack::exists(dir, ix_name) {
        println!("AUDIT national index: no {ix_name} in this pack, skipped");
        return ok;
    }
    let ix = pack::read_json(dir, ix_name);
    let Some(index_ok) = check_national_index(shared, nat, &ix, &cr, sch, country, g) else {
        return false;
    };
    ok &= index_ok;
    println!("AUDIT national cities+index checks: {}", pass_fail(ok));
    ok
}

/// Shape, class sums and origin parity of `cities`; `None` on a shape failure.
pub fn check_city_rows(
    shared: &Value,
    out_map: &Value,
    nat: &Value,
    g: &mut BTreeMap<String, i64>,
) -> Option<(bool, CityRows)> {
    let c = &nat["cities"];
    let (idx, dep, arr) = (ints(&c["idx"]), ints(&c["dep"]), ints(&c["arr"]));
    let (dbc, abc) = (int_rows(&c["dep_by_class"]), int_rows(&c["arr_by_class"]));
    let k = idx.len();
    let n_city = shared["city_table"].as_array().unwrap().len() as i64;
    let mut bad = 0u64;
    let shape = dep.len() == k
        && arr.len() == k
        && dbc.len() == 8
        && abc.len() == 8
        && dbc.iter().chain(abc.iter()).all(|r| r.len() == k)
        && idx.windows(2).all(|w| w[0] < w[1])
        && idx.iter().all(|&i| (0..n_city).contains(&i));
    if !shape {
        println!("AUDIT national cities FAIL: shape ({k} cities)");
        return None;
    }
    for i in 0..k {
        bad += u64::from(dbc.iter().map(|r| r[i]).sum::<i64>() != dep[i]);
        bad += u64::from(abc.iter().map(|r| r[i]).sum::<i64>() != arr[i]);
        bad += u64::from(dep[i] + arr[i] == 0);
    }
    // origin parity
    let by_zh: HashMap<&str, i64> = shared["city_table"]
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
        .map(|(i, c)| (c["zh"].as_str().unwrap(), i as i64))
        .collect();
    let (mut origins, mut parity_bad) = (0u64, 0u64);
    for o in out_map["origins"].as_array().unwrap() {
        origins += 1;
        let hit = by_zh
            .get(o["zh"].as_str().unwrap())
            .and_then(|i| idx.binary_search(i).ok());
        parity_bad += u64::from(
            hit.map(|j| (dep[j], arr[j]))
                != Some((
                    o["outbound"].as_i64().unwrap(),
                    o["inbound"].as_i64().unwrap(),
                )),
        );
    }
    println!(
        "AUDIT national cities: {k} cities; {bad} rows whose classes do not sum or are empty; {parity_bad} of {origins} origins whose outbound/inbound differ from dep/arr"
    );
    let ok = bad == 0 && parity_bad == 0 && origins > 0;
    g.insert("national_cities".into(), k as i64);
    g.insert(
        "national_cities_origin_parity_bad".into(),
        parity_bad as i64,
    );
    Some((
        ok,
        CityRows {
            idx,
            dep,
            arr,
            dbc,
            abc,
        },
    ))
}

/// The per-train index (`atlas-v2-national-index.json`): shape, ranges, and
/// that selecting every train reproduces the national and city counts.
/// `None` on a shape failure.
pub fn check_national_index(
    shared: &Value,
    nat: &Value,
    ix: &Value,
    cr: &CityRows,
    sch: &Value,
    country: &dyn Country,
    g: &mut BTreeMap<String, i64>,
) -> Option<bool> {
    let CityRows {
        idx,
        dep,
        arr,
        dbc,
        abc,
    } = cr;
    let k = idx.len();
    let mut ok = true;

    let tt = shared["train_table"].as_array().unwrap();
    let n_sec = shared["sections"].as_array().unwrap().len();
    let lists = |key: &str| -> Vec<Vec<i64>> {
        // delta-coded ascending ids -> absolute ids
        int_rows(&ix[key])
            .into_iter()
            .map(|r| {
                let mut a = 0;
                r.into_iter()
                    .map(|d| {
                        a += d;
                        a
                    })
                    .collect()
            })
            .collect()
    };
    let (secs, idep, iarr) = (lists("secs"), lists("dep"), lists("arr"));
    let (hour, dkm, dmi, dur) = (
        ints(&ix["hour"]),
        ints(&ix["dist_km"]),
        ints(&ix["dist_mi"]),
        ints(&ix["dur"]),
    );
    let n = tt.len();
    let shaped = ix["fmt"].as_i64() == Some(DATA_FMT)
        && ix["n_train"].as_u64() == Some(n as u64)
        && ix["n_sec"].as_u64() == Some(n_sec as u64)
        && [
            secs.len(),
            idep.len(),
            iarr.len(),
            hour.len(),
            dkm.len(),
            dmi.len(),
            dur.len(),
        ]
        .iter()
        .all(|&l| l == n);
    if !shaped {
        println!("AUDIT national index FAIL: shape for {n} trains / {n_sec} sections");
        return None;
    }
    let range_bad = (0..n)
        .filter(|&t| {
            !(-1..24).contains(&hour[t])
                || !(-1..=30).contains(&dkm[t])
                || !(-1..=40).contains(&dmi[t])
                || !(-1..=24).contains(&dur[t])
                || secs[t].iter().any(|&s| s < 0 || s >= n_sec as i64)
        })
        .count();
    let total = ints(&nat["total"]);
    let by_class = int_rows(&nat["by_class"]);
    let (mut tot, mut cls) = (vec![0i64; n_sec], vec![vec![0i64; n_sec]; 8]);
    let (mut d_cls, mut a_cls) = (vec![vec![0i64; k]; 8], vec![vec![0i64; k]; 8]);
    let mut city_bad = 0u64;
    for t in 0..n {
        let ci = country.class_idx(tt[t]["class"].as_str().unwrap());
        for &s in &secs[t] {
            tot[s as usize] += 1;
            cls[ci][s as usize] += 1;
        }
        for (ids, cls_rows) in [(&idep[t], &mut d_cls), (&iarr[t], &mut a_cls)] {
            for &i in ids {
                match idx.binary_search(&i) {
                    Ok(j) => cls_rows[ci][j] += 1,
                    Err(_) => city_bad += 1,
                }
            }
        }
    }
    let sec_bad = (0..n_sec).filter(|&s| tot[s] != total[s]).count()
        + (0..8)
            .map(|c| (0..n_sec).filter(|&s| cls[c][s] != by_class[c][s]).count())
            .sum::<usize>();
    let dep_bad = (0..8)
        .map(|c| (0..k).filter(|&j| d_cls[c][j] != dbc[c][j]).count())
        .sum::<usize>();
    let arr_bad = (0..8)
        .map(|c| (0..k).filter(|&j| a_cls[c][j] != abc[c][j]).count())
        .sum::<usize>();
    println!(
        "AUDIT national index: {n} trains; {range_bad} rows out of range; selecting every train: {sec_bad} section / {dep_bad} dep / {arr_bad} arr count mismatches (by class), {city_bad} cities outside the city counts"
    );
    ok &= range_bad == 0 && sec_bad == 0 && dep_bad == 0 && arr_bad == 0 && city_bad == 0;
    g.insert("national_index_trains".into(), n as i64);
    if ix.get("dep_min").is_some() || ix.get("arr_min").is_some() {
        ok &= audit_national_event_minutes(ix, &idep, &iarr, idx, (dep, arr), sch, g);
    }
    Some(ok)
}

/// The index's optional event minutes (`dep_min` / `arr_min`): aligned with
/// `dep` / `arr`, all in 0..1439; per city the events are exactly
/// `cities.dep` / `cities.arr` (so the count with minute <= 1439 is the
/// total); and every minute is a minute of the train's schedule rows:
/// a departure's is a departure minute of a row but the last, an arrival's
/// an arrival minute of a row but the first (mod 1440). Counts the
/// departures / arrivals whose minute is not there (`minute_bad`).
pub fn audit_national_event_minutes(
    ix: &Value,
    idep: &[Vec<i64>],
    iarr: &[Vec<i64>],
    idx: &[i64],
    (dep, arr): (&[i64], &[i64]),
    sch: &Value,
    g: &mut BTreeMap<String, i64>,
) -> bool {
    let mins = |k: &str| -> Option<Vec<Vec<i64>>> {
        ix[k].as_array().map(|a| {
            a.iter()
                .map(|r| {
                    r.as_array()
                        .unwrap()
                        .iter()
                        .map(|x| x.as_i64().unwrap())
                        .collect()
                })
                .collect()
        })
    };
    let (Some(dm), Some(am)) = (mins("dep_min"), mins("arr_min")) else {
        println!("AUDIT national index minutes FAIL: only one of dep_min / arr_min");
        return false;
    };
    let n = idep.len();
    let schedules = sch["schedules"].as_array().unwrap();
    let (mut shape_bad, mut range_bad, mut minute_bad, mut events) = (0u64, 0u64, 0u64, 0i64);
    let mut per_city = [vec![0i64; idx.len()], vec![0i64; idx.len()]];
    if dm.len() != n || am.len() != n || schedules.len() != n {
        println!("AUDIT national index minutes FAIL: shape for {n} trains");
        return false;
    }
    for t in 0..n {
        shape_bad += u64::from(dm[t].len() != idep[t].len() || am[t].len() != iarr[t].len());
        if shape_bad > 0 {
            continue;
        }
        let rows = schedules[t].as_array().unwrap();
        let col = |r: &Value, c: usize| r[c].as_i64().unwrap();
        let tod = |v: i64| (v >= 0).then_some(v.rem_euclid(1440));
        let deps: HashSet<i64> = rows[..rows.len().saturating_sub(1)]
            .iter()
            .filter_map(|r| tod(col(r, 2)))
            .collect();
        let arrs: HashSet<i64> = rows.iter().skip(1).filter_map(|r| tod(col(r, 1))).collect();
        for (k, (ids, ms, set)) in [(&idep[t], &dm[t], &deps), (&iarr[t], &am[t], &arrs)]
            .into_iter()
            .enumerate()
        {
            for (&id, &m) in ids.iter().zip(ms.iter()) {
                events += 1;
                range_bad += u64::from(!(0..1440).contains(&m));
                minute_bad += u64::from(!set.contains(&m));
                if let Ok(j) = idx.binary_search(&id) {
                    per_city[k][j] += 1;
                }
            }
        }
    }
    let city_bad = (0..idx.len())
        .filter(|&j| per_city[0][j] != dep[j] || per_city[1][j] != arr[j])
        .count();
    println!(
        "AUDIT national index minutes: {events} events; {shape_bad} rows misaligned, {range_bad} outside 0..1439, {minute_bad} not a schedule minute of the train; {city_bad} cities whose event count differs from dep/arr"
    );
    g.insert("national_index_events".into(), events);
    g.insert("national_index_minute_bad".into(), minute_bad as i64);
    shape_bad == 0 && range_bad == 0 && minute_bad == 0 && city_bad == 0
}
