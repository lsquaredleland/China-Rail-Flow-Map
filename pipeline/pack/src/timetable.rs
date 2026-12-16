//! Layout `crfm-timetable-1`: the timetable (`atlas-v2-schedules.json`,
//! every train's stop list) coded for the wire as `atlas-v2-timetable.bin`.
//!
//! Every value is kept exactly. Most stop values are close to a value the
//! reader already has (the same leg run by another train, a typical dwell, a
//! speed for the train's class), so the file stores each value as its
//! difference from that prediction, in streams of varints that brotli
//! compresses well. The predictions use integers only (no floating point),
//! so every reader computes the same ones.
//!
//! The reader needs the shared file's `train_table` (each train's `code`
//! and class bucket `ci`): the file holds one train per row of it.
//!
//! The layout, the predictions and a worked decode: `docs/PACK_FORMAT.md`
//! ("Timetable"). The client's reader: `web/src/lib/pack/timetable.ts`.

use std::collections::HashMap;

use serde_json::{json, Value};

/// The file's first bytes, and what it is called everywhere else.
pub const FORMAT: &str = "crfm-timetable-1";

/// Minutes in a day: clock times are minutes since midnight, `0..1440`.
const DAY: i64 = 1440;

/// The run-time prediction for a leg no train has run before: this speed
/// in km/h for the train's class bucket (`ci`, `FLOW_CLASSES` order), 100
/// for a bucket past the table. Any value decodes; these keep the
/// differences small.
const SPEED: [i64; 8] = [188, 154, 110, 61, 103, 95, 82, 58];
const SPEED_OTHER: i64 = 100;

/// Largest |km x 10| and largest stored count the predictions accept, so
/// every intermediate value stays far below 2^53 (exact in a JS number).
const KM10_MAX: i64 = 1 << 24;

/// The streams, in file order. `zz` = zigzag (0, -1, 1, -2, ... as 0, 1,
/// 2, 3, ...).
#[derive(Clone, Copy)]
enum S {
    /// Per train: its first stop's station, arr, dep, day, km x 10, km/h (all zz).
    FirstSta,
    FirstArr,
    FirstDep,
    FirstDay,
    FirstKm,
    FirstKmh,
    /// Per stop after the first: station + 1; 0 ends the train.
    Sta,
    /// km x 10 minus the km x 10 last seen on this station pair (either way), zz.
    Km,
    /// km x 10 of a pair not seen before, zz.
    KmNew,
    /// Run minutes minus the last run on this pair by this class, zz.
    Run,
    /// Run minutes minus the last run on this pair by any class, zz.
    RunPair,
    /// Run minutes minus km at the class speed, zz.
    RunSpeed,
    /// Dwell minutes minus the last dwell here (see `dwell_guess`), zz.
    Dwell,
    /// Day minus the day implied by the clock wrapping, zz.
    Day,
    /// km/h minus km over the run, zz.
    Kmh,
}
const N_STREAMS: usize = 15;
const ALL: [S; N_STREAMS] = [
    S::FirstSta,
    S::FirstArr,
    S::FirstDep,
    S::FirstDay,
    S::FirstKm,
    S::FirstKmh,
    S::Sta,
    S::Km,
    S::KmNew,
    S::Run,
    S::RunPair,
    S::RunSpeed,
    S::Dwell,
    S::Day,
    S::Kmh,
];

fn zz(x: i64) -> u64 {
    // The values are far below 2^62 (KM10_MAX), so the shift cannot overflow.
    if x >= 0 {
        x.unsigned_abs() << 1
    } else {
        (x.unsigned_abs() << 1) - 1
    }
}

#[expect(
    clippy::cast_possible_wrap,
    reason = "a varint above 2^62 is refused before it gets here"
)]
fn unzz(u: u64) -> i64 {
    if u & 1 == 0 {
        (u >> 1) as i64
    } else {
        -((u >> 1) as i64) - 1
    }
}

/// Round half up of n / d (d > 0): floor((2n + d) / 2d).
fn rhu(n: i64, d: i64) -> i64 {
    (2 * n + d).div_euclid(2 * d)
}

fn speed(ci: usize) -> i64 {
    SPEED.get(ci).copied().unwrap_or(SPEED_OTHER)
}

/// The run-time guess from distance: km at the class speed, in minutes.
fn run_guess(km10: i64, ci: usize) -> i64 {
    rhu(km10 * 6, speed(ci) * 10)
}

/// The km/h guess: km over the run (0 for a run of 0 minutes).
fn kmh_guess(km10: i64, run: i64) -> i64 {
    if run > 0 {
        rhu(km10 * 6, run)
    } else {
        0
    }
}

/// The day guess: the previous stop's day, plus one for each clock wrap
/// (the previous stop's dwell crossing midnight, the run crossing it).
fn day_guess(prev_day: i64, prev_arr: i64, prev_dep: i64, arr: i64) -> i64 {
    prev_day + i64::from(arr < prev_dep) + i64::from(prev_dep < prev_arr)
}

/// The dwell memory: the last dwell of this class at this station (as a
/// terminus or not), else of any class, else 0 at a terminus and 2 elsewhere.
#[derive(Default)]
struct Dwells {
    by_class: HashMap<(i64, usize, bool), i64>,
    any: HashMap<(i64, bool), i64>,
}

impl Dwells {
    fn guess(&self, sta: i64, ci: usize, last: bool) -> i64 {
        self.by_class
            .get(&(sta, ci, last))
            .or_else(|| self.any.get(&(sta, last)))
            .copied()
            .unwrap_or(if last { 0 } else { 2 })
    }
    fn keep(&mut self, sta: i64, ci: usize, last: bool, dw: i64) {
        self.by_class.insert((sta, ci, last), dw);
        self.any.insert((sta, last), dw);
    }
}

/// The leg memories: the km and run of the last train on each station pair.
#[derive(Default)]
struct Legs {
    km: HashMap<(i64, i64), i64>,
    run_class: HashMap<(i64, i64, usize), i64>,
    run: HashMap<(i64, i64), i64>,
}

/// One train of the shared `train_table`: what the file needs of it.
struct Train {
    code: Vec<u16>,
    ci: usize,
}

/// The order trains are coded in (similar trains next to each other): by
/// code letters, then code number, then table index. A code of capital
/// letters A-Z then 1 to 9 digits splits into the two; any other code is
/// all letters with number 0. Letters compare as UTF-16 code units.
fn code_order(trains: &[Train]) -> Vec<usize> {
    let key = |t: &Train| -> (Vec<u16>, u32) {
        let c = &t.code;
        let p = c
            .iter()
            .position(|&u| !(u16::from(b'A')..=u16::from(b'Z')).contains(&u))
            .unwrap_or(c.len());
        let digits = &c[p..];
        if (1..=9).contains(&digits.len())
            && digits
                .iter()
                .all(|&u| (u16::from(b'0')..=u16::from(b'9')).contains(&u))
        {
            let n = digits
                .iter()
                .fold(0u32, |n, &u| n * 10 + u32::from(u - u16::from(b'0')));
            (c[..p].to_vec(), n)
        } else {
            (c.clone(), 0)
        }
    };
    let keys: Vec<_> = trains.iter().map(key).collect();
    let mut order: Vec<usize> = (0..trains.len()).collect();
    order.sort_by(|&a, &b| {
        keys[a]
            .0
            .cmp(&keys[b].0)
            .then(keys[a].1.cmp(&keys[b].1))
            .then(a.cmp(&b))
    });
    order
}

fn trains_of(shared: &Value) -> Result<Vec<Train>, String> {
    let tt = shared["train_table"]
        .as_array()
        .ok_or("shared has no train_table")?;
    tt.iter()
        .enumerate()
        .map(|(i, t)| {
            let code = t["code"]
                .as_str()
                .ok_or_else(|| format!("train_table[{i}] has no code"))?;
            let ci = t["ci"]
                .as_u64()
                .and_then(|c| usize::try_from(c).ok())
                .filter(|&c| c <= 255)
                .ok_or_else(|| format!("train_table[{i}] has no class bucket (ci 0..=255)"))?;
            Ok(Train {
                code: code.encode_utf16().collect(),
                ci,
            })
        })
        .collect()
}

/* ---------- encode ---------- */

fn put(out: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        out.push(u8::try_from(v & 0x7f).unwrap_or(0) | 0x80);
        v >>= 7;
    }
    out.push(u8::try_from(v).unwrap_or(0));
}

/// One stop: station, arr, dep, day, km x 10, km/h.
type Stop = [i64; 6];

fn stop_of(t: usize, k: usize, r: &Value) -> Result<Stop, String> {
    let at = || format!("schedules[{t}][{k}]");
    let r = r
        .as_array()
        .ok_or_else(|| format!("{}: not a list", at()))?;
    if r.len() != 6 {
        return Err(format!("{}: {} fields, need 6", at(), r.len()));
    }
    let int = |i: usize| {
        r[i].as_i64()
            .filter(|_| r[i].is_i64())
            .ok_or_else(|| format!("{}: field {i} is not an integer", at()))
    };
    let km = r[4]
        .as_f64()
        .filter(|_| r[4].is_f64())
        .ok_or_else(|| format!("{}: km is not a decimal number", at()))?;
    let km10 = (km * 10.0).round();
    #[expect(
        clippy::cast_possible_truncation,
        reason = "checked against KM10_MAX and for an exact round trip just below"
    )]
    let km10i = km10 as i64;
    #[expect(
        clippy::cast_precision_loss,
        reason = "|km10i| <= KM10_MAX = 2^24 when this is reached, exact in an f64"
    )]
    if km10.abs() > 1e15 || km10i.abs() > KM10_MAX || km10i as f64 / 10.0 != km {
        return Err(format!("{}: km {km} is not a whole number of tenths", at()));
    }
    let s = [int(0)?, int(1)?, int(2)?, int(3)?, km10i, int(5)?];
    if s[0] < 0 {
        return Err(format!("{}: negative station", at()));
    }
    // Every time but the first stop's arrival must be a clock minute: the
    // reader rebuilds them as clock minutes.
    if !(0..DAY).contains(&s[2]) || (k > 0 && !(0..DAY).contains(&s[1])) {
        return Err(format!("{}: a time is not in 0..1440", at()));
    }
    if s[3].abs() > KM10_MAX || s[5].abs() > KM10_MAX || s[1] < -KM10_MAX {
        return Err(format!("{}: a value is out of range", at()));
    }
    Ok(s)
}

/// Encode the timetable (`{extra_stations, schedules}`) against the shared
/// file's `train_table`. Refuses (Err) a timetable this layout cannot hold
/// exactly: `extra_stations` not empty, a train count other than the train
/// table's, a train without stops, a time outside the clock, a km that is not
/// in tenths.
pub fn encode_timetable(timetable: &Value, shared: &Value) -> Result<Vec<u8>, String> {
    if timetable["extra_stations"]
        .as_array()
        .is_none_or(|a| !a.is_empty())
    {
        return Err(format!("{FORMAT}: extra_stations must be an empty list"));
    }
    let sched = timetable["schedules"]
        .as_array()
        .ok_or(format!("{FORMAT}: no schedules"))?;
    let trains = trains_of(shared)?;
    if sched.len() != trains.len() {
        return Err(format!(
            "{FORMAT}: {} schedules for {} trains",
            sched.len(),
            trains.len()
        ));
    }
    let mut st: Vec<Vec<u8>> = vec![Vec::new(); N_STREAMS];
    let mut counts = [0u64; N_STREAMS];
    let mut emit = |s: S, v: u64| {
        put(&mut st[s as usize], v);
        counts[s as usize] += 1;
    };
    let (mut legs, mut dwells) = (Legs::default(), Dwells::default());
    for t in code_order(&trains) {
        let ci = trains[t].ci;
        let rows = sched[t]
            .as_array()
            .filter(|r| !r.is_empty())
            .ok_or_else(|| format!("{FORMAT}: train {t} has no stops"))?;
        let stops: Vec<Stop> = rows
            .iter()
            .enumerate()
            .map(|(k, r)| stop_of(t, k, r))
            .collect::<Result<_, _>>()?;
        let f = stops[0];
        emit(S::FirstSta, zz(f[0]));
        emit(S::FirstArr, zz(f[1]));
        emit(S::FirstDep, zz(f[2]));
        emit(S::FirstDay, zz(f[3]));
        emit(S::FirstKm, zz(f[4]));
        emit(S::FirstKmh, zz(f[5]));
        for (k, x) in stops.iter().enumerate().skip(1) {
            let (p, (a, b)) = (stops[k - 1], (stops[k - 1][0], x[0]));
            let last = k + 1 == stops.len();
            emit(S::Sta, x[0].unsigned_abs() + 1);
            let km = x[4];
            match legs.km.get(&(a, b)).or_else(|| legs.km.get(&(b, a))) {
                Some(&m) => emit(S::Km, zz(km - m)),
                None => emit(S::KmNew, zz(km)),
            }
            legs.km.insert((a, b), km);
            let run = (x[1] - p[2]).rem_euclid(DAY);
            if let Some(&m) = legs.run_class.get(&(a, b, ci)) {
                emit(S::Run, zz(run - m));
            } else if let Some(&m) = legs.run.get(&(a, b)) {
                emit(S::RunPair, zz(run - m));
            } else {
                emit(S::RunSpeed, zz(run - run_guess(km, ci)));
            }
            legs.run_class.insert((a, b, ci), run);
            legs.run.insert((a, b), run);
            let dw = (x[2] - x[1]).rem_euclid(DAY);
            emit(S::Dwell, zz(dw - dwells.guess(b, ci, last)));
            dwells.keep(b, ci, last, dw);
            emit(S::Day, zz(x[3] - day_guess(p[3], p[1], p[2], x[1])));
            emit(S::Kmh, zz(x[5] - kmh_guess(km, run)));
        }
        emit(S::Sta, 0);
    }
    let mut out = FORMAT.as_bytes().to_vec();
    put(&mut out, trains.len() as u64);
    for (s, bytes) in ALL.iter().map(|&s| (s, &st[s as usize])) {
        put(&mut out, counts[s as usize]);
        put(&mut out, bytes.len() as u64);
        out.extend_from_slice(bytes);
    }
    Ok(out)
}

/* ---------- decode ---------- */

/// A cursor over one varint stream.
struct Stream<'a> {
    b: &'a [u8],
    p: usize,
    left: u64,
}

impl Stream<'_> {
    fn u(&mut self) -> Result<u64, String> {
        if self.left == 0 {
            return Err(format!("{FORMAT}: a stream ran out"));
        }
        self.left -= 1;
        let (mut v, mut shift) = (0u64, 0u32);
        loop {
            let byte = *self
                .b
                .get(self.p)
                .ok_or(format!("{FORMAT}: a stream ran out"))?;
            self.p += 1;
            if shift > 56 {
                return Err(format!("{FORMAT}: a varint is too long"));
            }
            v |= u64::from(byte & 0x7f) << shift;
            shift += 7;
            if byte & 0x80 == 0 {
                break;
            }
        }
        if v >= 1 << 53 {
            return Err(format!("{FORMAT}: a value is out of range"));
        }
        Ok(v)
    }
    fn i(&mut self) -> Result<i64, String> {
        self.u().map(unzz)
    }
    fn done(&self) -> bool {
        self.left == 0 && self.p == self.b.len()
    }
}

/// The next value of stream `k`, unzigzagged.
fn rd(st: &mut [Stream], k: S) -> Result<i64, String> {
    st[k as usize].i()
}

fn header_u(bytes: &[u8], p: &mut usize) -> Result<u64, String> {
    let mut s = Stream {
        b: bytes,
        p: *p,
        left: 1,
    };
    let v = s.u()?;
    *p = s.p;
    Ok(v)
}

/// Decode a timetable file back to the `{extra_stations, schedules}` value
/// it was written from, against the same shared file. Err on anything that
/// is not exactly such a file.
pub fn decode_timetable(bytes: &[u8], shared: &Value) -> Result<Value, String> {
    if !bytes.starts_with(FORMAT.as_bytes()) {
        return Err(format!("not a {FORMAT} file"));
    }
    let trains = trains_of(shared)?;
    let n_station = shared["station_table"].as_array().map_or(0, Vec::len) as u64;
    let mut p = FORMAT.len();
    if header_u(bytes, &mut p)? != trains.len() as u64 {
        return Err(format!(
            "{FORMAT}: the file is for another train table; rebuild the data pack"
        ));
    }
    let mut st = Vec::with_capacity(N_STREAMS);
    for _ in 0..N_STREAMS {
        let n = header_u(bytes, &mut p)?;
        let len = usize::try_from(header_u(bytes, &mut p)?).map_err(|e| e.to_string())?;
        let end = p
            .checked_add(len)
            .filter(|&e| e <= bytes.len())
            .ok_or(format!("{FORMAT}: truncated"))?;
        st.push(Stream {
            b: &bytes[p..end],
            p: 0,
            left: n,
        });
        p = end;
    }
    if p != bytes.len() {
        return Err(format!("{FORMAT}: bytes after the last stream"));
    }
    let (mut legs, mut dwells) = (Legs::default(), Dwells::default());
    let mut out: Vec<Value> = vec![Value::Null; trains.len()];
    for t in code_order(&trains) {
        let ci = trains[t].ci;
        let f: Stop = [
            rd(&mut st, S::FirstSta)?,
            rd(&mut st, S::FirstArr)?,
            rd(&mut st, S::FirstDep)?,
            rd(&mut st, S::FirstDay)?,
            rd(&mut st, S::FirstKm)?,
            rd(&mut st, S::FirstKmh)?,
        ];
        let mut stops = vec![f];
        // Each leg's station, run and km: the dwell and the km/h need to
        // know whether a stop is the last, so they are read after the walk.
        let mut legs_of = Vec::new();
        loop {
            let sta = st[S::Sta as usize].u()?;
            if sta == 0 {
                break;
            }
            if sta > n_station {
                return Err(format!("{FORMAT}: station {} out of range", sta - 1));
            }
            #[expect(clippy::cast_possible_wrap, reason = "sta <= n_station")]
            let b = (sta - 1) as i64;
            let a = legs_of.last().map_or(f[0], |&(b, _, _)| b);
            let km = match legs.km.get(&(a, b)).or_else(|| legs.km.get(&(b, a))) {
                Some(&m) => m + rd(&mut st, S::Km)?,
                None => rd(&mut st, S::KmNew)?,
            };
            legs.km.insert((a, b), km);
            let run = if let Some(&m) = legs.run_class.get(&(a, b, ci)) {
                m + rd(&mut st, S::Run)?
            } else if let Some(&m) = legs.run.get(&(a, b)) {
                m + rd(&mut st, S::RunPair)?
            } else {
                run_guess(km, ci) + rd(&mut st, S::RunSpeed)?
            };
            legs.run_class.insert((a, b, ci), run);
            legs.run.insert((a, b), run);
            legs_of.push((b, run, km));
        }
        let n = legs_of.len();
        for (i, &(b, run, km)) in legs_of.iter().enumerate() {
            let last = i + 1 == n;
            let p = stops[i];
            let dw = dwells.guess(b, ci, last) + rd(&mut st, S::Dwell)?;
            dwells.keep(b, ci, last, dw);
            let arr = (p[2] + run).rem_euclid(DAY);
            let dep = (arr + dw).rem_euclid(DAY);
            let day = day_guess(p[3], p[1], p[2], arr) + rd(&mut st, S::Day)?;
            let kmh = kmh_guess(km, run) + rd(&mut st, S::Kmh)?;
            stops.push([b, arr, dep, day, km, kmh]);
        }
        out[t] = Value::Array(
            stops
                .iter()
                .map(|x| {
                    #[expect(
                        clippy::cast_precision_loss,
                        reason = "|km x 10| <= 2^24, exact in an f64"
                    )]
                    let km = x[4] as f64 / 10.0;
                    json!([x[0], x[1], x[2], x[3], km, x[5]])
                })
                .collect(),
        );
    }
    if !st.iter().all(Stream::done) {
        return Err(format!("{FORMAT}: a stream has values left over"));
    }
    Ok(json!({ "extra_stations": [], "schedules": out }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shared(codes: &[(&str, u64)], n_station: usize) -> Value {
        json!({
            "train_table": codes.iter().map(|(c, ci)| json!({"code": c, "ci": ci})).collect::<Vec<_>>(),
            "station_table": vec![json!({}); n_station],
        })
    }

    fn round_trip(tt: &Value, sh: &Value) {
        let b = encode_timetable(tt, sh).unwrap();
        assert_eq!(&decode_timetable(&b, sh).unwrap(), tt);
    }

    #[test]
    fn round_trips_loops_rollover_and_odd_values() {
        let sh = shared(
            &[("G2", 0), ("G10", 0), ("K9", 6), ("Y1x", 9), ("D1", 1)],
            30,
        );
        let tt = json!({ "extra_stations": [], "schedules": [
            // G2: a loop that calls at station 3 twice, running past midnight.
            [[3, -1, 1430, 0, 0.0, 0], [4, 5, 7, 1, 49.6, 140], [3, 60, 60, 1, 50.1, 9999]],
            // G10: the same leg as G2 the other way, a stop of 0 minutes and 0 km.
            [[4, -1, 100, 0, 0.0, 0], [3, 120, 120, 0, 49.6, 0], [5, 121, 121, 0, 0.0, 0]],
            // K9: unknown km (-1), a dwell across midnight, a day jump of 2.
            [[10, -1, 1000, 0, 0.0, 0], [11, 1439, 2, 1, -1.0, 0], [12, 30, 30, 2, 12.3, 44]],
            // Y1x: no code number, a class past the speed table, one stop only.
            [[29, 17, 18, 0, 0.0, 0]],
            // D1: a first stop with an arrival time.
            [[0, 5, 9, 0, 0.0, 0], [1, 10, 10, 0, 0.1, 6]]
        ]});
        round_trip(&tt, &sh);
    }

    #[test]
    fn code_order_sorts_letters_then_number_then_index() {
        let t = |c: &str| Train {
            code: c.encode_utf16().collect(),
            ci: 0,
        };
        let trains = [t("G10"), t("G2"), t("D1"), t("G2"), t("G"), t("1234567890")];
        // "1234567890" has 10 digits: all letters (number 0), and "1" < "D".
        assert_eq!(code_order(&trains), vec![5, 2, 4, 1, 3, 0]);
    }

    #[test]
    fn refuses_what_it_cannot_hold() {
        let sh = shared(&[("G1", 0)], 5);
        let bad = |s: Value| {
            encode_timetable(&json!({ "extra_stations": [], "schedules": [s] }), &sh).unwrap_err()
        };
        assert!(bad(json!([])).contains("no stops"));
        assert!(bad(json!([[0, -1, 1440, 0, 0.0, 0]])).contains("0..1440"));
        assert!(bad(json!([[0, -1, 1, 0, 0.0, 0], [1, -1, 1, 0, 0.0, 0]])).contains("0..1440"));
        assert!(bad(json!([[0, -1, 1, 0, 0.05, 0]])).contains("tenths"));
        assert!(bad(json!([[0, -1, 1, 0, 1, 0]])).contains("decimal"));
        assert!(bad(json!([[0, -1, 1.5, 0, 0.0, 0]])).contains("integer"));
        let extra = json!({ "extra_stations": ["x"], "schedules": [[[0, -1, 1, 0, 0.0, 0]]] });
        assert!(encode_timetable(&extra, &sh)
            .unwrap_err()
            .contains("extra_stations"));
        let two = json!({ "extra_stations": [], "schedules": [] });
        assert!(encode_timetable(&two, &sh)
            .unwrap_err()
            .contains("0 schedules for 1"));
    }

    #[test]
    fn malformed_files_fail_cleanly() {
        let sh = shared(&[("G1", 0), ("G2", 0)], 5);
        let tt = json!({ "extra_stations": [], "schedules": [
            [[0, -1, 10, 0, 0.0, 0], [1, 20, 22, 0, 10.0, 60]],
            [[1, -1, 30, 0, 0.0, 0], [0, 40, 40, 0, 10.0, 60]]
        ]});
        let b = encode_timetable(&tt, &sh).unwrap();
        assert!(decode_timetable(b"{\"fmt\":6}", &sh).is_err());
        // Every truncation and every single-byte change either fails or
        // decodes to something (never panics).
        for n in 0..b.len() {
            assert!(decode_timetable(&b[..n], &sh).is_err(), "truncated at {n}");
        }
        for i in FORMAT.len()..b.len() {
            for x in [0u8, 1, 0x7f, 0x80, 0xff] {
                let mut c = b.clone();
                c[i] = x;
                let _ = decode_timetable(&c, &sh);
            }
        }
        let mut longer = b.clone();
        longer.push(0);
        assert!(decode_timetable(&longer, &sh).is_err());
        // Another train table: refused, not misread.
        assert!(decode_timetable(&b, &shared(&[("G1", 0)], 5))
            .unwrap_err()
            .contains("another train table"));
        // A station past the station table: refused.
        assert!(decode_timetable(&b, &shared(&[("G1", 0), ("G2", 0)], 1))
            .unwrap_err()
            .contains("out of range"));
    }

    /// The committed pack: the timetable JSON encodes and decodes back to
    /// itself, and the committed timetable file decodes to it.
    #[test]
    fn committed_pack_round_trips() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../web/public/assets");
        if !crate::pack::exists(&dir, "atlas-v2-schedules.json") {
            return;
        }
        let tt = crate::pack::read_json(&dir, "atlas-v2-schedules.json");
        let sh = crate::pack::read_json(&dir, "atlas-v2-shared.json");
        let b = encode_timetable(&tt, &sh).unwrap();
        assert_eq!(decode_timetable(&b, &sh).unwrap(), tt);
        if crate::pack::exists(&dir, "atlas-v2-timetable.bin") {
            let c = crate::pack::read_bytes(&dir, "atlas-v2-timetable.bin");
            assert_eq!(
                c, b,
                "the committed timetable file is not what the encoder writes"
            );
        }
    }
}
