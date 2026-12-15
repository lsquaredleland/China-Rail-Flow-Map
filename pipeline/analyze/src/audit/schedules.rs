//! Schedules against the table rows: every out and in row's train has a
//! schedule that agrees with the row (boarding call, stop count, end
//! station), schedule station ids resolve, and each out row's station stops
//! (`dep_stop_pos`) are one per stop after boarding, monotone, ending at the
//! path end, with every city call landing on one of them.

use std::collections::HashMap;

use super::json::*;
use super::pack_pass::PackFiles;

/// Schedules: every row's train has one, consistent with the row.
pub fn check_schedules(f: &PackFiles) -> bool {
    let (shared, out_t, in_t, sch) = (&f.shared, &f.out_t, &f.in_t, &f.sch);

    let scheds = arr(&sch["schedules"]);
    let extra = arr(&sch["extra_stations"]).len();
    let n_st = arr(&shared["station_table"]).len() as i64;
    let mut bad_idx = 0u64;
    for s in &scheds {
        for r in &arr(s) {
            if !(0..n_st).contains(&int(&r[0])) {
                bad_idx += 1;
            }
        }
    }
    let (mut rows_n, mut missing, mut mismatch) = (0u64, 0u64, 0u64);
    for o in &arr(&out_t["origins"]) {
        for d in &arr(&o["deps"]) {
            rows_n += 1;
            let s = scheds.get(int(&d[0]) as usize).map(arr).unwrap_or_default();
            if s.is_empty() {
                missing += 1;
                continue;
            }
            // [t, fs, dep, ts, tc, arr, dur, stops, km]: boarding call at fs/dep,
            // `stops` calls after it, ending at ts
            let p = s
                .iter()
                .position(|r| int(&r[0]) == int(&d[1]) && int(&r[2]) == int(&d[2]));
            let fine = p.is_some_and(|p| (s.len() - 1 - p) as i64 == int(&d[7]))
                && int(&s.last().unwrap()[0]) == int(&d[3]);
            if !fine {
                mismatch += 1;
            }
        }
    }
    for o in &arr(&in_t["origins"]) {
        for a in &arr(&o["arrs"]) {
            rows_n += 1;
            let s = scheds.get(int(&a[0]) as usize).map(arr).unwrap_or_default();
            if s.is_empty() {
                missing += 1;
                continue;
            }
            // [t, fs, fc, dep, ts, arr, dur, stops, km]: first stop fs/dep,
            // arrival here is call index `stops`, at ts/arr
            let k = int(&a[7]) as usize;
            let fine = int(&s[0][0]) == int(&a[1])
                && int(&s[0][2]) == int(&a[3])
                && s.get(k)
                    .is_some_and(|r| int(&r[0]) == int(&a[4]) && int(&r[1]) == int(&a[5]));
            if !fine {
                mismatch += 1;
            }
        }
    }
    println!(
        "AUDIT pack schedules: {} trains, extra_stations {extra}, bad station idx {bad_idx}; {rows_n} dep/arr rows: {missing} without schedule, {mismatch} inconsistent",
        scheds.len()
    );
    extra == 0 && bad_idx == 0 && missing == 0 && mismatch == 0
}

/// What the station-stop checks count.
pub struct StopStats {
    pub total: i64,
    pub bad: i64,
    pub time_back: i64,
    pub rows_extra: i64,
    pub call_miss: i64,
}

/// Station-level stops (`dep_stop_pos`): one position per schedule stop
/// after boarding, monotone, ending at the path end; and every city call is
/// one of those stops (same arrival minute, same position).
pub fn check_dep_stop_pos(f: &PackFiles) -> StopStats {
    let (shared, out_t, sch) = (&f.shared, &f.out_t, &f.sch);
    let scheds = arr(&sch["schedules"]);
    let n_out = arr(&shared["sections"]).len();

    let (mut st_total, mut st_bad, mut st_time_back, mut st_rows_extra) = (0i64, 0i64, 0i64, 0i64);
    let mut call_miss = 0i64;
    for o in &arr(&out_t["origins"]) {
        let pos_all = arr(&o["dep_stop_pos"]);
        // per dep row: (arrival minute in the calls' frame, path position)
        let mut stops_of: Vec<Vec<(i64, i64)>> = Vec::new();
        for (di, d) in arr(&o["deps"]).iter().enumerate() {
            let pos: Vec<i64> = arr(&pos_all[di]).iter().map(int).collect();
            let len = arr(&o["dep_secs"][di]).len() as i64;
            let sch: Vec<Vec<i64>> = scheds
                .get(int(&d[0]) as usize)
                .map(arr)
                .unwrap_or_default()
                .iter()
                .map(|r| arr(r).iter().take(4).map(int).collect())
                .collect();
            st_total += pos.len() as i64;
            let b = sch.len() as i64 - 1 - int(&d[7]);
            let fine = b >= 0
                && pos.len() as i64 == int(&d[7])
                && pos.windows(2).all(|w| w[0] <= w[1])
                && pos.last() == Some(&len);
            if !fine {
                st_bad += 1;
                stops_of.push(Vec::new());
                continue;
            }
            // schedule minutes (origin-day frame) -> the calls' frame
            let rb = &sch[b as usize];
            let mut dep_b = rb[3] * 1440 + rb[2];
            if rb[1] >= 0 && rb[2] < rb[1] {
                dep_b += 1440;
            }
            let rel = |day: i64, m: i64| day * 1440 + m - dep_b + int(&d[2]);
            // calls count flow sections only (O1): a stop's flow position
            let secs_d = arr(&o["dep_secs"][di]);
            let mut times: Vec<i64> = Vec::new();
            let mut row: Vec<(i64, i64)> = Vec::new();
            for (i, p) in pos.iter().enumerate() {
                let r = &sch[b as usize + 1 + i];
                let a = rel(r[3], r[1]);
                times.push(a);
                if r[2] >= 0 && i + 1 < pos.len() {
                    times.push(rel(r[3] + i64::from(r[2] < r[1]), r[2]));
                }
                row.push((a, flow_len(&secs_d[..*p as usize], n_out)));
            }
            if times.windows(2).any(|w| w[1] < w[0]) {
                st_time_back += 1;
            }
            stops_of.push(row);
        }
        let mut n_calls: HashMap<usize, usize> = HashMap::new();
        for cell in &arr(&o["calls"]) {
            for r in &arr(cell) {
                let di = int(&r[0]) as usize;
                *n_calls.entry(di).or_default() += 1;
                let arr_t = int(&r[3]) * 1440 + int(&r[1]);
                if !stops_of[di]
                    .iter()
                    .any(|&(a, p)| a == arr_t && p == int(&r[5]))
                {
                    call_miss += 1;
                }
            }
        }
        for (di, s) in stops_of.iter().enumerate() {
            if s.len() > n_calls.get(&di).copied().unwrap_or(0) {
                st_rows_extra += 1;
            }
        }
    }
    println!(
        "AUDIT pack dep_stop_pos: {st_total} station stops; {st_bad} rows inconsistent (count/order/path end), {st_time_back} with times going back, {call_miss} city calls not matching a stop; {st_rows_extra} dep rows have stations without a city call"
    );
    StopStats {
        total: st_total,
        bad: st_bad,
        time_back: st_time_back,
        rows_extra: st_rows_extra,
        call_miss,
    }
}
