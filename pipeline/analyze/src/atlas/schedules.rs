//! Per-train schedules. Takes the `Model` and the interner's train table;
//! produces each train's full stop list as `ScheduleRow`s (station, times,
//! day offset, leg km and km/h), indexed by train_table t, interning every
//! stop's station. Stop lists come from the train export when there is one,
//! else from the 12306 stop-list dumps in data/raw.

use serde::Deserialize;
use std::collections::HashMap;
use std::fs;

use super::interner::Interner;
use super::output::*;
use super::walks::*;
use crate::legs::*;
use crate::names::*;
use crate::timetable::*;

/// One train in data/raw/stops*.jsonl (the 12306 stop-list dump).
#[derive(Deserialize)]
struct RawTrain {
    train_no: String,
    stops: Vec<RawStop>,
}
#[derive(Deserialize)]
struct RawStop {
    station_name: String,
    arrive_time: String,
    start_time: String,
}

/// Per-train schedules, indexed by train_table t, from data/raw.
/// Names are clean()ed before interning, so every stop resolves into
/// station_table (appended after the atlas's own stations).
pub fn schedules_phase(m: &Model, it: &mut Interner) -> Vec<Vec<ScheduleRow>> {
    let cx = m.cx;
    let inp = cx.inp;
    let (trains, d1_len, override_map) = (&inp.trains, inp.d1_len, &inp.override_map);
    let (city_en, data_dir) = (&inp.city_en, &inp.paths.data_dir);
    let (train_names, corr) = (&cx.train_names, &m.corr);

    // A train export's stop lists are its schedules; otherwise the 12306
    // stop-list dumps, keyed (dataset, train_no).
    let mut raw_stops: HashMap<(u8, String), Vec<RawStop>> = HashMap::new();
    if inp.calendar.is_none() {
        for (set, file) in [(0u8, "raw/stops.jsonl"), (1, "raw/stops_cs.jsonl")] {
            for line in fs::read_to_string(data_dir.join(file)).unwrap().lines() {
                let r: RawTrain = serde_json::from_str(line).unwrap();
                raw_stops.insert((set, r.train_no), r.stops);
            }
        }
    }
    let mut schedules: Vec<Vec<ScheduleRow>> = Vec::with_capacity(it.train_table.len());
    let (mut sched_name_mismatch, mut sched_km_unknown) = (0usize, 0usize);
    let train_tis = it.train_ti.clone();
    for &ti in &train_tis {
        let t = &trains[ti];
        let set = if ti < d1_len { 0u8 } else { 1 };
        let own: Vec<RawStop>;
        let stops = if inp.calendar.is_some() {
            own = t
                .stops
                .iter()
                .map(|s| RawStop {
                    station_name: s.name.clone(),
                    arrive_time: s.arrive.clone(),
                    start_time: s.depart.clone(),
                })
                .collect();
            &own
        } else {
            &raw_stops[&(set, t.train_no.clone())]
        };
        let names: Vec<String> = stops.iter().map(|s| clean(&s.station_name)).collect();
        if names != train_names[ti] {
            sched_name_mismatch += 1;
        }
        // day offsets: advance a clock from the origin departure whenever
        // a stop time wraps past midnight (as travel_time does)
        let mut clock: Option<i64> = None;
        let mut advance = |tod: i64| -> i64 {
            let c = match clock {
                None => tod,
                Some(c) => c + (tod - c).rem_euclid(1440),
            };
            clock = Some(c);
            c / 1440
        };
        let mut rows: Vec<ScheduleRow> = Vec::with_capacity(stops.len());
        // the previous stop's departure, in minutes from the first day
        let mut prev_dep: Option<i64> = None;
        for (j, s) in stops.iter().enumerate() {
            let arr = mins(&s.arrive_time);
            let dep = mins(&s.start_time);
            let day = arr.map(&mut advance);
            let day_dep = dep.map(&mut advance);
            let arr_abs = arr.zip(day).map(|(m, d)| d * 1440 + m);
            let dep_abs = dep.zip(day_dep).map(|(m, d)| d * 1440 + m);
            let km = if j == 0 || names[j - 1] == names[j] {
                0.0
            } else {
                match leg_km(override_map, &corr.pair_len, t, &names[j - 1], &names[j]) {
                    Some(l) => (l * 10.0).round() / 10.0,
                    None => {
                        sched_km_unknown += 1;
                        -1.0
                    }
                }
            };
            let st = it.station(&names[j], city_en);
            let kmh = leg_kmh(km, prev_dep, arr_abs);
            prev_dep = dep_abs.or(arr_abs);
            rows.push((
                st,
                arr.unwrap_or(-1),
                dep.unwrap_or(-1),
                day.or(day_dep).unwrap_or(0),
                km,
                kmh,
            ));
        }
        schedules.push(rows);
    }
    println!(
        "schedules: {} trains, {} name mismatches vs timetables, {} legs without km",
        schedules.len(),
        sched_name_mismatch,
        sched_km_unknown
    );
    schedules
}

/// A leg's timetable average speed (km/h, rounded) from its km and the
/// departure / arrival minutes either side; 0 when either is unknown or the
/// result is no train's (over `LEG_KMH_MAX`: a timetable or distance slip).
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    reason = "a leg's minutes are far below 2^52; the rounded km/h is the pack's leg speed"
)]
fn leg_kmh(km: f64, dep: Option<i64>, arr: Option<i64>) -> i64 {
    const LEG_KMH_MAX: f64 = 400.0;
    match (dep, arr) {
        (Some(d), Some(a)) if a > d && km > 0.0 => {
            let v = km * 60.0 / (a - d) as f64;
            if v <= LEG_KMH_MAX {
                v.round() as i64
            } else {
                0
            }
        }
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn leg_kmh_is_the_timetable_average_or_zero() {
        // 1318 km in 4h28 (G1 北京南 → 上海虹桥 nonstop shape)
        assert_eq!(leg_kmh(1318.0, Some(540), Some(808)), 295);
        // across midnight: minutes run from the first day
        assert_eq!(leg_kmh(100.0, Some(1430), Some(1490)), 100);
        assert_eq!(leg_kmh(-1.0, Some(0), Some(60)), 0, "unknown km");
        assert_eq!(leg_kmh(50.0, None, Some(60)), 0, "no departure");
        assert_eq!(leg_kmh(50.0, Some(60), Some(60)), 0, "no time");
        assert_eq!(
            leg_kmh(500.0, Some(0), Some(60)),
            0,
            "faster than any train"
        );
    }
}
