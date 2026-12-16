//! The national files as compact varint streams (`crate::varint`): the
//! same content as `atlas-v2-national-index.json`,
//! `atlas-v2-national-entries.json` and `atlas-v2-national-trains.json`,
//! every value exact (the one exception, approved: the extra pieces' track
//! lengths are rounded to whole metres, as in the lengths file). Layout and
//! sizes: `docs/PACK_FORMAT.md` "National files". The client's reader is
//! `web/src/lib/pack/national.ts`.
//!
//! What is coded:
//! - References into the timetable (`atlas-v2-schedules.json`, which
//!   national mode loads anyway): a train's departure and arrival cities and
//!   their minutes are the stop they come from (stored as gaps between stop
//!   indices; the city is the stop station's `city` in the shared station
//!   table, the minute the stop's departure or arrival), with the few that
//!   are not a copy stored as they are.
//! - Route legs (`crate::legs`): a train's path is cut at its stops and
//!   each leg is stored once per pair of stations. The trains file stores
//!   the legs' section and throat ids (stop positions are the running sums
//!   of the leg lengths, not stored); the index stores, per leg and in the
//!   order the train first reaches them, the sections it counts on (the
//!   train's `secs` are the legs' lists joined, each section once).
//! - The entries file stores, per train and in that same order, the tick at
//!   which the train first reaches each of its sections: the first against
//!   the first stop's departure, each next one as the step from the one
//!   before. The reader sorts them into the per-class, per-section lists.
//!
//! Each encoder refuses a file it cannot code exactly and says which value
//! breaks; each decoder bounds every count by the bytes left and refuses
//! anything that is not exactly such a file.

use crate::facts::steps_m;
use crate::legs::{choose_flips, reversed, LegDict};
use crate::varint::{all_read, put_varint, read_streams, write_streams, zigzag};
use serde_json::{json, Value};
use std::collections::HashMap;

pub const INDEX_FORMAT: &str = "crfm-nindex-1";
pub const ENTRIES_FORMAT: &str = "crfm-nentries-1";
pub const TRAINS_FORMAT: &str = "crfm-ntrains-1";

/// Class buckets (`class_buckets` in the shared file).
const N_CLASS: usize = 8;
const DAY_MIN: i64 = 1440;
/// A decoder refuses more sections than this (a corrupt count must not size memory).
const MAX_SECTIONS: usize = 1 << 24;

type R<T> = Result<T, String>;

/* ---------- inputs ---------- */

/// The timetable the files refer to: per train, `[station, arr, dep]` per
/// stop (minutes, -1 = none), from the `schedules` array.
pub struct Timetable(pub Vec<Vec<[i64; 3]>>);

impl Timetable {
    pub fn from_json(schedules: &Value) -> R<Self> {
        let trains = schedules.as_array().ok_or("schedules is not an array")?;
        trains
            .iter()
            .map(|s| {
                s.as_array()
                    .ok_or("a schedule is not an array")?
                    .iter()
                    .map(|r| {
                        let f = |k: usize| {
                            r.get(k)
                                .and_then(Value::as_i64)
                                .ok_or("a stop row is short")
                        };
                        Ok([f(0)?, f(1)?, f(2)?])
                    })
                    .collect()
            })
            .collect::<R<_>>()
            .map(Timetable)
    }
}

/// Per `station_table` row, its `city` (None for a station without one).
pub fn station_cities(shared: &Value) -> R<Vec<Option<i64>>> {
    Ok(shared["station_table"]
        .as_array()
        .ok_or("shared has no station_table")?
        .iter()
        .map(|s| s.get("city").and_then(Value::as_i64))
        .collect())
}

fn arr<'a>(v: &'a Value, what: &str) -> R<&'a [Value]> {
    v.as_array()
        .map(Vec::as_slice)
        .ok_or_else(|| format!("{what} is not an array"))
}

fn ints(v: &Value, what: &str) -> R<Vec<i64>> {
    arr(v, what)?
        .iter()
        .map(|x| {
            x.as_i64()
                .ok_or_else(|| format!("{what} holds a non-integer {x}"))
        })
        .collect()
}

fn int(v: &Value, what: &str) -> R<i64> {
    v.as_i64()
        .ok_or_else(|| format!("{what} is not an integer"))
}

fn uint(v: i64, what: &str) -> R<u64> {
    u64::try_from(v).map_err(|_| format!("{what} is negative ({v})"))
}

fn to_usize(v: i64, what: &str) -> R<usize> {
    usize::try_from(v).map_err(|_| format!("{what} is negative ({v})"))
}

fn len_i(n: usize) -> i64 {
    i64::try_from(n).unwrap_or(i64::MAX)
}

fn keys_are(v: &Value, want: &[&str], what: &str) -> R<()> {
    let keys: Vec<&str> = v
        .as_object()
        .ok_or_else(|| format!("{what} is not an object"))?
        .keys()
        .map(String::as_str)
        .collect();
    if keys == want {
        Ok(())
    } else {
        Err(format!("{what}: keys {keys:?}, expected {want:?}"))
    }
}

/// A list's ids, ascending, as the JSON stores them: the first, then gaps.
fn delta(v: &[i64]) -> Vec<i64> {
    let mut prev = 0;
    v.iter()
        .map(|&x| {
            let d = x - prev;
            prev = x;
            d
        })
        .collect()
}

fn undelta(v: &[i64]) -> Vec<i64> {
    let mut acc = 0;
    v.iter()
        .map(|&d| {
            acc += d;
            acc
        })
        .collect()
}

/// The national trains file's path legs: per train `t` with a path, its
/// path cut at its stops (`stop_pos[t]`, one per stop after the first; the
/// last at the path's end). None for a train without a path.
fn path_legs(nt: &Value, tt: &Timetable, t: usize) -> R<Option<Vec<Vec<i64>>>> {
    let path = ints(&nt["paths"][t], "a national path")?;
    let sp = ints(&nt["stop_pos"][t], "a national stop_pos")?;
    if path.is_empty() {
        if !sp.is_empty() {
            return Err(format!("train {t}: stop positions without a path"));
        }
        return Ok(None);
    }
    let n = tt.0[t].len();
    if sp.len() + 1 != n || sp.last().copied() != Some(len_i(path.len())) {
        return Err(format!(
            "train {t}: {} stop positions for {n} stops, or the last is not the path's end",
            sp.len()
        ));
    }
    let mut legs = Vec::with_capacity(sp.len());
    let mut prev = 0usize;
    for &p in &sp {
        let p = to_usize(p, "a stop position")?;
        if p < prev || p > path.len() {
            return Err(format!("train {t}: stop positions are not ascending"));
        }
        legs.push(path[prev..p].to_vec());
        prev = p;
    }
    Ok(Some(legs))
}

/* ---------- the national index ---------- */

const INDEX_KEYS: [&str; 12] = [
    "fmt", "n_sec", "n_train", "hour", "dist_km", "dist_mi", "dur", "secs", "dep", "arr",
    "dep_min", "arr_min",
];

/// The index streams, in file order.
#[derive(Clone, Copy)]
enum Ix {
    Hour,
    DistKm,
    DistMi,
    Dur,
    Walk,
    Ref,
    LegLen,
    LegSec,
    EvCount,
    EvGap,
    ExCount,
    ExCity,
    ExMin,
}
const IX_STREAMS: usize = Ix::ExMin as usize + 1;
const BINS: [(&str, Ix); 4] = [
    ("hour", Ix::Hour),
    ("dist_km", Ix::DistKm),
    ("dist_mi", Ix::DistMi),
    ("dur", Ix::Dur),
];

struct W<const N: usize> {
    s: [Vec<u8>; N],
}
impl<const N: usize> W<N> {
    fn new() -> Self {
        W {
            s: std::array::from_fn(|_| Vec::new()),
        }
    }
    fn u(&mut self, s: usize, v: u64) {
        put_varint(&mut self.s[s], v);
    }
    fn z(&mut self, s: usize, v: i64) {
        put_varint(&mut self.s[s], zigzag(v));
    }
}

/// Section lists per leg, keyed by the directed station pair: each list is
/// stored once, a leg refers to it by its index among the pair's lists.
#[derive(Default)]
struct Directed {
    by_pair: HashMap<(i64, i64), Vec<usize>>,
    lists: Vec<Vec<i64>>,
}

/// The sections a leg counts on, in the order it first reaches them: flow
/// section ids, and the section of each geometry-only piece on `on_sec`.
fn leg_sections(leg: &[i64], n_sec: i64, on_sec: &HashMap<i64, i64>) -> Vec<i64> {
    let mut out: Vec<i64> = Vec::new();
    for &v in leg {
        let id = if v < 0 { !v } else { v };
        let s = if id < n_sec {
            Some(id)
        } else {
            on_sec.get(&id).copied()
        };
        if let Some(s) = s {
            if !out.contains(&s) {
                out.push(s);
            }
        }
    }
    out
}

/// The minute of day of a stop's departure (`dep`) or arrival, if it has one.
fn stop_minute(row: &[i64; 3], dep: bool) -> Option<i64> {
    let m = if dep { row[2] } else { row[1] };
    (m >= 0).then(|| m.rem_euclid(DAY_MIN))
}

/// Encode the national index. `nt` is the national trains JSON (the legs'
/// sections come from its paths), `tt` the timetable, `cities` the station
/// table's cities. Errors name the value that cannot be coded.
pub fn encode_index(ix: &Value, nt: &Value, tt: &Timetable, cities: &[Option<i64>]) -> R<Vec<u8>> {
    keys_are(ix, &INDEX_KEYS, "national index")?;
    let fmt = uint(int(&ix["fmt"], "fmt")?, "fmt")?;
    let n_sec = int(&ix["n_sec"], "n_sec")?;
    let n_train = to_usize(int(&ix["n_train"], "n_train")?, "n_train")?;
    if tt.0.len() != n_train || arr(&nt["paths"], "national paths")?.len() != n_train {
        return Err(format!(
            "national index: {n_train} trains, but the timetable or the trains file differs"
        ));
    }
    if int(&nt["n_sec"], "national trains n_sec")? != n_sec {
        return Err("national index: n_sec differs from the national trains file".into());
    }
    let on_sec: HashMap<i64, i64> = arr(&nt["on_sec"], "on_sec")?
        .iter()
        .map(|r| Ok((int(&r[0], "on_sec id")?, int(&r[1], "on_sec section")?)))
        .collect::<R<_>>()?;
    let col = |k: &str| -> R<&[Value]> {
        let a = arr(&ix[k], k)?;
        if a.len() == n_train {
            Ok(a)
        } else {
            Err(format!(
                "national index: {k} has {} rows, not {n_train}",
                a.len()
            ))
        }
    };
    let mut w = W::<IX_STREAMS>::new();
    for (k, s) in BINS {
        for v in col(k)? {
            w.z(s as usize, int(v, k)?);
        }
    }
    let mut dict = Directed::default();
    for t in 0..n_train {
        let sched = &tt.0[t];
        let want = undelta(&ints(&col("secs")?[t], "secs")?);
        // Section lists per leg, then the train's sections in first-reach order.
        let mut order: Vec<i64> = Vec::new();
        match path_legs(nt, tt, t)? {
            None => w.u(Ix::Walk as usize, 0),
            Some(legs) => {
                w.u(Ix::Walk as usize, 1);
                for (i, leg) in legs.iter().enumerate() {
                    let list = leg_sections(leg, n_sec, &on_sec);
                    let key = (sched[i][0], sched[i + 1][0]);
                    let pl = dict.by_pair.entry(key).or_default();
                    let r = match pl.iter().position(|&l| dict.lists[l] == list) {
                        Some(r) => r,
                        None => {
                            pl.push(dict.lists.len());
                            w.u(Ix::LegLen as usize, list.len() as u64);
                            let mut prev = 0;
                            for &s in &list {
                                w.z(Ix::LegSec as usize, s - prev);
                                prev = s;
                            }
                            dict.lists.push(list.clone());
                            pl.len() - 1
                        }
                    };
                    w.u(Ix::Ref as usize, r as u64);
                    for s in list {
                        if !order.contains(&s) {
                            order.push(s);
                        }
                    }
                }
            }
        }
        let mut sorted = order.clone();
        sorted.sort_unstable();
        if sorted != want {
            return Err(format!(
                "national index: train {t}'s secs are not the sections its path legs count on"
            ));
        }
        // Departure and arrival cities with their minutes, as stop references.
        for (k, mk, dep) in [("dep", "dep_min", true), ("arr", "arr_min", false)] {
            let ids = undelta(&ints(&col(k)?[t], k)?);
            let mins = ints(&col(mk)?[t], mk)?;
            if ids.len() != mins.len() {
                return Err(format!(
                    "national index: train {t}'s {k} and {mk} differ in length"
                ));
            }
            let mut used = vec![false; sched.len()];
            let mut refs = Vec::new();
            let mut ex = Vec::new();
            for (&c, &m) in ids.iter().zip(&mins) {
                let hit = (0..sched.len()).find(|&k| {
                    !used[k]
                        && usize::try_from(sched[k][0])
                            .ok()
                            .and_then(|st| cities.get(st).copied().flatten())
                            == Some(c)
                        && stop_minute(&sched[k], dep) == Some(m)
                });
                match hit {
                    Some(k) => {
                        used[k] = true;
                        refs.push(k);
                    }
                    None => ex.push((c, m)),
                }
            }
            refs.sort_unstable();
            w.u(Ix::EvCount as usize, refs.len() as u64);
            let mut next = 0;
            for k in refs {
                w.u(Ix::EvGap as usize, (k - next) as u64);
                next = k + 1;
            }
            w.u(Ix::ExCount as usize, ex.len() as u64);
            for (c, m) in ex {
                w.u(Ix::ExCity as usize, uint(c, "a city id")?);
                w.u(Ix::ExMin as usize, uint(m, "an event minute")?);
            }
        }
    }
    let header = [fmt, uint(n_sec, "n_sec")?, n_train as u64];
    Ok(write_streams(INDEX_FORMAT, &header, &w.s))
}

/// A decoded national index: the JSON value, and per train its sections
/// in first-reach order (what the entries file is aligned with).
pub struct Index {
    pub json: Value,
    pub order: Vec<Vec<usize>>,
}

/// Rebuild the national index JSON from its compact file, the timetable it
/// refers to and the station table's cities.
pub fn decode_index(bytes: &[u8], tt: &Timetable, cities: &[Option<i64>]) -> R<Index> {
    let (h, mut c) = read_streams(bytes, INDEX_FORMAT, 3, IX_STREAMS)?;
    let e = |m: String| format!("{INDEX_FORMAT}: {m}");
    let (fmt, n_sec) = (h[0], h[1]);
    let n_train = usize::try_from(h[2]).map_err(|_| e("too many trains".into()))?;
    if n_train != tt.0.len() {
        return Err(e(format!(
            "{n_train} trains, the timetable has {}",
            tt.0.len()
        )));
    }
    let mut bins: Vec<Vec<i64>> = Vec::new();
    for (_, s) in BINS {
        bins.push(
            (0..n_train)
                .map(|_| c[s as usize].z())
                .collect::<R<_>>()
                .map_err(e)?,
        );
    }
    let mut lists: Vec<Vec<usize>> = Vec::new();
    let mut by_pair: HashMap<(i64, i64), Vec<usize>> = HashMap::new();
    let (mut secs, mut deps, mut arrs, mut dmins, mut amins) =
        (Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new());
    let mut orders = Vec::with_capacity(n_train);
    let mut seen = vec![
        false;
        usize::try_from(n_sec)
            .ok()
            .filter(|&n| n <= MAX_SECTIONS)
            .ok_or_else(|| e("n_sec".into()))?
    ];
    for (t, sched) in tt.0.iter().enumerate() {
        let mut order: Vec<usize> = Vec::new();
        match c[Ix::Walk as usize].u().map_err(e)? {
            0 => {}
            1 => {
                for i in 0..sched.len().saturating_sub(1) {
                    let key = (sched[i][0], sched[i + 1][0]);
                    let r = c[Ix::Ref as usize].n().map_err(e)?;
                    let pl = by_pair.entry(key).or_default();
                    let l = if r == pl.len() {
                        let max = c[Ix::LegSec as usize].left();
                        let n = c[Ix::LegLen as usize]
                            .count(max, "a leg's length")
                            .map_err(e)?;
                        let mut list = Vec::with_capacity(n);
                        let mut prev = 0i64;
                        for _ in 0..n {
                            prev += c[Ix::LegSec as usize].z().map_err(e)?;
                            let s = usize::try_from(prev)
                                .ok()
                                .filter(|&s| s < seen.len())
                                .ok_or_else(|| e(format!("section {prev} out of range")))?;
                            list.push(s);
                        }
                        pl.push(lists.len());
                        lists.push(list);
                        lists.len() - 1
                    } else {
                        *pl.get(r).ok_or_else(|| {
                            e(format!("train {t}: leg reference {r} out of range"))
                        })?
                    };
                    for &s in &lists[l] {
                        if !seen[s] {
                            seen[s] = true;
                            order.push(s);
                        }
                    }
                }
            }
            x => return Err(e(format!("train {t}: walk flag {x}"))),
        }
        for &s in &order {
            seen[s] = false;
        }
        let mut sorted: Vec<i64> = order.iter().map(|&s| len_i(s)).collect();
        sorted.sort_unstable();
        secs.push(json!(delta(&sorted)));
        orders.push(order);
        for dep in [true, false] {
            let n = c[Ix::EvCount as usize]
                .count(sched.len(), "an event count")
                .map_err(e)?;
            let mut ev: Vec<(i64, i64)> = Vec::with_capacity(n);
            let mut next = 0usize;
            for _ in 0..n {
                let k = next
                    .checked_add(c[Ix::EvGap as usize].n().map_err(e)?)
                    .filter(|&k| k < sched.len())
                    .ok_or_else(|| e(format!("train {t}: a stop reference past its last stop")))?;
                next = k + 1;
                let city = usize::try_from(sched[k][0])
                    .ok()
                    .and_then(|st| cities.get(st).copied().flatten())
                    .ok_or_else(|| e(format!("train {t}: stop {k}'s station has no city")))?;
                let m = stop_minute(&sched[k], dep)
                    .ok_or_else(|| e(format!("train {t}: stop {k} has no such time")))?;
                ev.push((city, m));
            }
            let left = c[Ix::ExCity as usize].left();
            let nx = c[Ix::ExCount as usize]
                .count(left, "an exception count")
                .map_err(e)?;
            for _ in 0..nx {
                ev.push((
                    c[Ix::ExCity as usize].i().map_err(e)?,
                    c[Ix::ExMin as usize].i().map_err(e)?,
                ));
            }
            ev.sort_unstable();
            if ev.windows(2).any(|p| p[0].0 == p[1].0) {
                return Err(e(format!("train {t}: a city twice")));
            }
            let (ids, mins): (Vec<i64>, Vec<i64>) = ev.into_iter().unzip();
            if dep {
                deps.push(json!(delta(&ids)));
                dmins.push(json!(mins));
            } else {
                arrs.push(json!(delta(&ids)));
                amins.push(json!(mins));
            }
        }
    }
    all_read(INDEX_FORMAT, &c)?;
    let json = json!({
        "fmt": fmt, "n_sec": n_sec, "n_train": n_train,
        "hour": bins[0], "dist_km": bins[1], "dist_mi": bins[2], "dur": bins[3],
        "secs": secs, "dep": deps, "arr": arrs, "dep_min": dmins, "arr_min": amins,
    });
    Ok(Index {
        json,
        order: orders,
    })
}

/* ---------- the national entries ---------- */

const ENTRIES_KEYS: [&str; 5] = ["fmt", "n_sec", "trains", "ticks_per_min", "by_class"];

/// A wrapped step between two ticks of a day of `day` ticks: in `[-day/2, day/2)`.
const fn wrap(d: i64, day: i64) -> i64 {
    let d = d.rem_euclid(day);
    if d >= day / 2 {
        d - day
    } else {
        d
    }
}

/// The prediction of a train's first tick: its first stop's departure.
fn first_tick(sched: &[[i64; 3]], tpm: i64) -> i64 {
    sched
        .first()
        .and_then(|r| stop_minute(r, true))
        .map_or(0, |m| m * tpm)
}

/// Encode the national entries. `ticks[t]` = train `t`'s `(section, tick)`
/// in first-reach order (the pipeline's entries), `order` the index's
/// per-train section order (`decode_index`), `ci` each train's class bucket.
pub fn encode_entries(
    en: &Value,
    ticks: &[Vec<(usize, i64)>],
    order: &[Vec<usize>],
    tt: &Timetable,
    ci: &[usize],
) -> R<Vec<u8>> {
    keys_are(en, &ENTRIES_KEYS, "national entries")?;
    let fmt = uint(int(&en["fmt"], "fmt")?, "fmt")?;
    let n_sec = uint(int(&en["n_sec"], "n_sec")?, "n_sec")?;
    let trains = uint(int(&en["trains"], "trains")?, "trains")?;
    let tpm = int(&en["ticks_per_min"], "ticks_per_min")?;
    if tpm <= 0 {
        return Err("national entries: ticks_per_min must be positive".into());
    }
    let day = DAY_MIN * tpm;
    let n_train = order.len();
    if ticks.len() != n_train || tt.0.len() != n_train || ci.len() != n_train {
        return Err("national entries: the trains, the index, the timetable and the classes differ in count".into());
    }
    let mut w = W::<2>::new();
    for t in 0..n_train {
        let secs: Vec<usize> = ticks[t].iter().map(|&(s, _)| s).collect();
        if secs != order[t] {
            return Err(format!(
                "national entries: train {t}'s sections are not in the index's order"
            ));
        }
        let mut prev = None;
        for &(_, k) in &ticks[t] {
            if !(0..day).contains(&k) {
                return Err(format!(
                    "national entries: train {t}: tick {k} outside the day"
                ));
            }
            match prev {
                None => w.z(0, wrap(k - first_tick(&tt.0[t], tpm), day)),
                Some(p) => w.z(1, wrap(k - p, day)),
            }
            prev = Some(k);
        }
    }
    let header = [fmt, n_sec, trains, uint(tpm, "ticks_per_min")?];
    Ok(write_streams(ENTRIES_FORMAT, &header, &w.s))
}

/// Rebuild the national entries JSON from its compact file, the index's
/// per-train section order, the timetable and each train's class bucket.
pub fn decode_entries(
    bytes: &[u8],
    order: &[Vec<usize>],
    tt: &Timetable,
    ci: &[usize],
) -> R<Value> {
    let (h, mut c) = read_streams(bytes, ENTRIES_FORMAT, 4, 2)?;
    let e = |m: String| format!("{ENTRIES_FORMAT}: {m}");
    let n_sec = usize::try_from(h[1])
        .ok()
        .filter(|&n| n <= MAX_SECTIONS)
        .ok_or_else(|| e("n_sec".into()))?;
    let tpm = i64::try_from(h[3])
        .ok()
        .filter(|&x| x > 0 && x <= 600)
        .ok_or_else(|| e("ticks_per_min".into()))?;
    let day = DAY_MIN * tpm;
    if order.len() != tt.0.len() || ci.len() != order.len() {
        return Err(e(
            "the index, the timetable and the classes differ in count".into(),
        ));
    }
    let mut by_class = vec![vec![Vec::<i64>::new(); n_sec]; N_CLASS];
    for (t, secs) in order.iter().enumerate() {
        let cls = *ci
            .get(t)
            .filter(|&&x| x < N_CLASS)
            .ok_or_else(|| e(format!("train {t}: no class bucket")))?;
        let mut prev = None;
        for &s in secs {
            let k = match prev {
                None => first_tick(&tt.0[t], tpm) + c[0].z().map_err(e)?,
                Some(p) => p + c[1].z().map_err(e)?,
            }
            .rem_euclid(day);
            by_class[cls]
                .get_mut(s)
                .ok_or_else(|| e(format!("section {s} out of range")))?
                .push(k);
            prev = Some(k);
        }
    }
    all_read(ENTRIES_FORMAT, &c)?;
    for row in &mut by_class {
        for l in row {
            l.sort_unstable();
        }
    }
    Ok(
        json!({ "fmt": h[0], "n_sec": n_sec, "trains": h[2], "ticks_per_min": tpm, "by_class": by_class }),
    )
}

/* ---------- the national trains ---------- */

const TRAINS_KEYS: [&str; 9] = [
    "fmt",
    "n_sec",
    "n_thr",
    "paths",
    "stop_pos",
    "chords",
    "extra",
    "on_sec",
    "extra_cum",
];
/// The fields stored as JSON text in the `meta` stream.
const TRAINS_META: [&str; 3] = ["chords", "extra", "on_sec"];

#[derive(Clone, Copy)]
enum Tr {
    Meta,
    Walk,
    Ref,
    LegLen,
    LegId,
    Flip,
    CumLen,
    CumStep,
}
const TR_STREAMS: usize = Tr::CumStep as usize + 1;

/// A cumulative km list as whole metres: each value rounded, never the
/// steps (`facts::steps_m`, the lengths file's form), summed back.
fn metres(cum_km: &[f64]) -> Vec<i64> {
    let mut m = 0;
    steps_m(cum_km)
        .into_iter()
        .map(|d| {
            m += d;
            m
        })
        .collect()
}

/// `extra_cum` as the compact file stores it: each value rounded to whole
/// metres. What `decode_trains` returns, so the writer compares the decoded
/// file with the JSON after this (the one approved rounding).
pub fn round_extra_cum(nt: &Value) -> R<Value> {
    let mut v = nt.clone();
    let cum: Vec<Value> = arr(&nt["extra_cum"], "extra_cum")?
        .iter()
        .map(|c| {
            let km: Vec<f64> = arr(c, "an extra_cum list")?
                .iter()
                .map(|x| x.as_f64().ok_or("extra_cum holds a non-number"))
                .collect::<Result<_, _>>()?;
            Ok(json!(metres_km(&metres(&km))))
        })
        .collect::<R<_>>()?;
    v["extra_cum"] = Value::Array(cum);
    Ok(v)
}

#[expect(
    clippy::cast_precision_loss,
    reason = "metres along one polyline, far below 2^53"
)]
fn metres_km(m: &[i64]) -> Vec<f64> {
    m.iter().map(|&x| x as f64 / 1000.0).collect()
}

/// Encode the national trains file against the timetable.
pub fn encode_trains(nt: &Value, tt: &Timetable) -> R<Vec<u8>> {
    keys_are(nt, &TRAINS_KEYS, "national trains")?;
    let fmt = uint(int(&nt["fmt"], "fmt")?, "fmt")?;
    let n_sec = uint(int(&nt["n_sec"], "n_sec")?, "n_sec")?;
    let n_thr = uint(int(&nt["n_thr"], "n_thr")?, "n_thr")?;
    let n_train = arr(&nt["paths"], "paths")?.len();
    if tt.0.len() != n_train || arr(&nt["stop_pos"], "stop_pos")?.len() != n_train {
        return Err("national trains: paths, stop_pos and the timetable differ in count".into());
    }
    let mut w = W::<TR_STREAMS>::new();
    let meta: serde_json::Map<String, Value> = TRAINS_META
        .iter()
        .map(|&k| (k.to_string(), nt[k].clone()))
        .collect();
    w.s[Tr::Meta as usize] = serde_json::to_vec(&meta).map_err(|e| e.to_string())?;
    let mut dict = LegDict::default();
    for t in 0..n_train {
        let Some(legs) = path_legs(nt, tt, t)? else {
            w.u(Tr::Walk as usize, 0);
            continue;
        };
        w.u(Tr::Walk as usize, 1);
        for (i, leg) in legs.iter().enumerate() {
            let (a, b) = (tt.0[t][i][0], tt.0[t][i + 1][0]);
            let r = dict.add(a, b, leg);
            w.u(Tr::Ref as usize, r as u64);
        }
    }
    let (stored, flips) = choose_flips(&dict.legs);
    let mut at = 0;
    for (g, &f) in dict.legs.iter().zip(&flips) {
        w.u(Tr::LegLen as usize, g.len() as u64);
        w.u(Tr::Flip as usize, u64::from(f));
        for &id in &stored[at..at + g.len()] {
            w.z(Tr::LegId as usize, id);
        }
        at += g.len();
    }
    for c in arr(&nt["extra_cum"], "extra_cum")? {
        let km: Vec<f64> = arr(c, "an extra_cum list")?
            .iter()
            .map(|x| x.as_f64().ok_or("extra_cum holds a non-number"))
            .collect::<Result<_, _>>()?;
        let steps = steps_m(&km);
        w.u(Tr::CumLen as usize, steps.len() as u64);
        for d in steps {
            w.z(Tr::CumStep as usize, d);
        }
    }
    Ok(write_streams(TRAINS_FORMAT, &[fmt, n_sec, n_thr], &w.s))
}

/// Rebuild the national trains JSON (`extra_cum` in whole metres, see
/// [`round_extra_cum`]) from its compact file and the timetable.
pub fn decode_trains(bytes: &[u8], tt: &Timetable) -> R<Value> {
    let (h, mut c) = read_streams(bytes, TRAINS_FORMAT, 3, TR_STREAMS)?;
    let e = |m: String| format!("{TRAINS_FORMAT}: {m}");
    let meta: Value =
        serde_json::from_slice(c[Tr::Meta as usize].b).map_err(|x| e(x.to_string()))?;
    keys_are(&meta, &TRAINS_META, "meta").map_err(e)?;
    c[Tr::Meta as usize].p = c[Tr::Meta as usize].b.len();
    let mut dict = LegDict::default();
    let (mut paths, mut stop_pos) = (Vec::new(), Vec::new());
    for (t, sched) in tt.0.iter().enumerate() {
        match c[Tr::Walk as usize].u().map_err(e)? {
            0 => {
                paths.push(json!([]));
                stop_pos.push(json!([]));
            }
            1 => {
                let mut p: Vec<i64> = Vec::new();
                let mut sp = Vec::with_capacity(sched.len());
                for i in 0..sched.len().saturating_sub(1) {
                    let r = c[Tr::Ref as usize].n().map_err(e)?;
                    let mut bad = None;
                    let next = || -> Option<Vec<i64>> {
                        let mut read = || -> R<Vec<i64>> {
                            let max = c[Tr::LegId as usize].left();
                            let n = c[Tr::LegLen as usize].count(max, "a leg's length")?;
                            let g = (0..n)
                                .map(|_| c[Tr::LegId as usize].z())
                                .collect::<R<Vec<i64>>>()?;
                            Ok(match c[Tr::Flip as usize].u()? {
                                0 => g,
                                1 => reversed(&g),
                                x => return Err(format!("flip bit {x}")),
                            })
                        };
                        read().map_err(|m| bad = Some(m)).ok()
                    };
                    let g = dict.get(sched[i][0], sched[i + 1][0], r, next);
                    let g = match (g, bad) {
                        (_, Some(m)) => return Err(e(m)),
                        (None, None) => {
                            return Err(e(format!("train {t}: leg reference {r} out of range")))
                        }
                        (Some(g), None) => g,
                    };
                    p.extend(g);
                    sp.push(len_i(p.len()));
                }
                paths.push(json!(p));
                stop_pos.push(json!(sp));
            }
            x => return Err(e(format!("train {t}: walk flag {x}"))),
        }
    }
    let n_extra = arr(&meta["extra"], "extra").map_err(e)?.len();
    let mut cum = Vec::with_capacity(n_extra);
    for _ in 0..n_extra {
        let left = c[Tr::CumStep as usize].left();
        let n = c[Tr::CumLen as usize]
            .count(left, "a length count")
            .map_err(e)?;
        let mut m = 0i64;
        let steps: Vec<i64> = (0..n)
            .map(|_| {
                m += c[Tr::CumStep as usize].z()?;
                Ok(m)
            })
            .collect::<R<_>>()
            .map_err(e)?;
        cum.push(json!(metres_km(&steps)));
    }
    all_read(TRAINS_FORMAT, &c)?;
    Ok(json!({
        "fmt": h[0], "n_sec": h[1], "n_thr": h[2], "paths": paths, "stop_pos": stop_pos,
        "chords": meta["chords"], "extra": meta["extra"], "on_sec": meta["on_sec"], "extra_cum": cum,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Two trains over stations 0 -> 1 -> 2 and 2 -> 1, a third without a path.
    fn fixture() -> (Value, Value, Timetable, Vec<Option<i64>>) {
        let tt = Timetable(vec![
            vec![[0, -1, 600], [1, 650, 655], [2, 700, -1]],
            vec![[2, -1, 1430], [1, 1475, 1480]],
            vec![[0, -1, 10], [2, 20, -1]],
        ]);
        let cities = vec![Some(5), Some(6), None];
        let nt = json!({
            "fmt": 6, "n_sec": 4, "n_thr": 2,
            "paths": [[0, 4, 1, 2], [!2, !1, !4], []],
            "stop_pos": [[2, 4], [3], []],
            "chords": [], "extra": ["??"], "on_sec": [[6, 3]], "extra_cum": [[0.0, 1.2344]],
        });
        let ix = json!({
            "fmt": 6, "n_sec": 4, "n_train": 3,
            "hour": [10, 23, -1], "dist_km": [1, 0, -1], "dist_mi": [2, 0, -1], "dur": [1, 0, -1],
            "secs": [[0, 1, 1], [1, 1], []],
            "dep": [[5, 1], [7], []], "arr": [[6, 1], [6], []],
            "dep_min": [[600, 655], [1430], []], "arr_min": [[650, 700], [1475], []],
        });
        (ix, nt, tt, cities)
    }

    fn text(v: &Value) -> String {
        serde_json::to_string(v).unwrap()
    }

    #[test]
    fn index_round_trip_is_exact() {
        let (ix, nt, tt, cities) = fixture();
        let b = encode_index(&ix, &nt, &tt, &cities).unwrap();
        let d = decode_index(&b, &tt, &cities).unwrap();
        assert_eq!(text(&d.json), text(&ix));
        assert_eq!(d.order, [vec![0, 1, 2], vec![2, 1], vec![]]);
    }

    #[test]
    fn entries_round_trip_is_exact() {
        let (ix, nt, tt, cities) = fixture();
        let d = decode_index(&encode_index(&ix, &nt, &tt, &cities).unwrap(), &tt, &cities).unwrap();
        let ticks = vec![
            vec![(0, 6010), (1, 6400), (2, 6500)],
            vec![(2, 14399), (1, 5)],
            vec![],
        ];
        let en = json!({ "fmt": 6, "n_sec": 4, "trains": 2, "ticks_per_min": 10, "by_class": [
            [[6010], [5, 6400], [6500, 14399], []], [[], [], [], []], [[], [], [], []], [[], [], [], []],
            [[], [], [], []], [[], [], [], []], [[], [], [], []], [[], [], [], []]] });
        let ci = [0, 0, 1];
        let b = encode_entries(&en, &ticks, &d.order, &tt, &ci).unwrap();
        assert_eq!(
            text(&decode_entries(&b, &d.order, &tt, &ci).unwrap()),
            text(&en)
        );
        let wrong = vec![
            vec![(1, 6400), (0, 6010), (2, 6500)],
            vec![(2, 14399), (1, 5)],
            vec![],
        ];
        assert!(encode_entries(&en, &wrong, &d.order, &tt, &ci).is_err());
        assert!(decode_entries(&b, &d.order, &tt, &[0, 9, 0]).is_err());
    }

    #[test]
    fn trains_round_trip_is_exact_with_metre_lengths() {
        let (_, nt, tt, _) = fixture();
        let b = encode_trains(&nt, &tt).unwrap();
        let back = decode_trains(&b, &tt).unwrap();
        assert_eq!(text(&back), text(&round_extra_cum(&nt).unwrap()));
        assert_eq!(back["extra_cum"], json!([[0.0, 1.234]]));
    }

    #[test]
    fn encoders_refuse_what_they_cannot_code() {
        let (ix, nt, tt, cities) = fixture();
        let mut bad = ix.clone();
        bad["secs"][0] = json!([0, 2]);
        assert!(encode_index(&bad, &nt, &tt, &cities)
            .unwrap_err()
            .contains("secs"));
        let mut bad = nt.clone();
        bad["stop_pos"][0] = json!([2]);
        assert!(encode_trains(&bad, &tt).is_err());
        let mut bad = ix;
        bad["extra"] = json!(1);
        assert!(encode_index(&bad, &nt, &tt, &cities).is_err());
    }

    #[test]
    fn decoders_refuse_other_bytes() {
        let (ix, nt, tt, cities) = fixture();
        let b = encode_index(&ix, &nt, &tt, &cities).unwrap();
        assert!(decode_index(&b[..b.len() - 1], &tt, &cities).is_err());
        let mut longer = b.clone();
        longer.push(0);
        assert!(decode_index(&longer, &tt, &cities).is_err());
        let short = Timetable(tt.0[..2].to_vec());
        assert!(decode_index(&b, &short, &cities).is_err());
        let t = encode_trains(&nt, &tt).unwrap();
        assert!(decode_trains(&t[..t.len() - 1], &tt).is_err());
        assert!(decode_trains(&b, &tt).is_err());
        // Every single-byte corruption fails cleanly or decodes to something else.
        for i in 0..t.len() {
            let mut x = t.clone();
            x[i] ^= 0x55;
            if let Ok(v) = decode_trains(&x, &tt) {
                assert_ne!(text(&v), text(&round_extra_cum(&nt).unwrap()));
            }
        }
        for i in 0..b.len() {
            let mut x = b.clone();
            x[i] ^= 0x55;
            let _ = decode_index(&x, &tt, &cities);
        }
    }
}
