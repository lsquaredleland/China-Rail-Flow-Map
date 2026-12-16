//! Layout `crfm-tables-2`: the per-train tables (`atlas-v2-out-tables.json`,
//! `atlas-v2-in-tables.json`) coded for the wire as
//! `atlas-v2-out-tables-2.safetensors` / `atlas-v2-in-tables-2.safetensors`.
//! Every value is kept exactly; the reader needs the timetable
//! (`atlas-v2-schedules.json`, shipped as `crate::timetable`) to rebuild it.
//!
//! The container is safetensors (`u64` header length, JSON header, tensors
//! back to back), written by hand so the bytes are deterministic; any
//! safetensors reader opens it. What is coded:
//!
//! - Columns: every field of the row and call tables is its own tensor
//!   (`deps.train`, `calls.dayOff`, ...); list offsets are stored as list
//!   lengths; each tensor takes the narrowest of U8, I8, U16, I16, I32.
//! - Timetable references: a row or call value that is a copy of a stop's
//!   station or clock time is stored as that stop's index (or not at all
//!   when the row already names the stop) and read back from the
//!   timetable. Fields that carry a rule (day offsets, terminates /
//!   originates, section counts, km, duration, city) are stored as they are.
//! - Route legs: a train's path is cut at its stops into legs, and each leg
//!   is stored once per station pair (the timetable names the two stations):
//!   a later train running the same leg stores only which of the pair's
//!   legs it is. `stop_pos` (out), `dep_off` (out) and `arr_len` (in) are
//!   the running sums of the leg lengths; the few `dep_off` that are not
//!   are stored as exceptions.
//!
//! The tensors, how to rebuild each JSON field and a worked example:
//! `docs/PACK_FORMAT.md` ("Tables"). The client's reader:
//! `web/src/lib/pack/tables.ts`.

use std::collections::HashMap;

use serde_json::{json, Map, Value};

/// What `__metadata__.format` names.
pub const FORMAT: &str = "crfm-tables-2";

/// Width of a dep / arr row (`RawDep` / `RawArr`).
const ROW_W: usize = 9;

/// Per-direction keys and the row and call fields that are stored (the
/// others are timetable lookups).
struct Dir {
    out: bool,
    rows: &'static str,
    mark: &'static str,
    lists: &'static str,
    row_kept: [(usize, &'static str); 5],
    call_kept: [(usize, &'static str); 4],
    call_w: usize,
}

fn dir(pack: &str) -> Result<Dir, String> {
    match pack {
        "out-tables" => Ok(Dir {
            out: true,
            rows: "deps",
            mark: "dep_off",
            lists: "calls",
            row_kept: [
                (0, "train"),
                (4, "toCity"),
                (6, "dur"),
                (7, "stops"),
                (8, "km"),
            ],
            call_kept: [(0, "dep"), (3, "dayOff"), (4, "term"), (5, "secCnt")],
            call_w: 6,
        }),
        "in-tables" => Ok(Dir {
            out: false,
            rows: "arrs",
            mark: "arr_len",
            lists: "in_calls",
            row_kept: [
                (0, "train"),
                (2, "fromCity"),
                (6, "dur"),
                (7, "stops"),
                (8, "km"),
            ],
            call_kept: [(0, "arr"), (3, "dayOff"), (4, "started"), (6, "secCnt")],
            call_w: 7,
        }),
        _ => Err(format!("{FORMAT}: unknown pack {pack}")),
    }
}

type R<T> = Result<T, String>;

fn arr<'a>(v: &'a Value, what: &str) -> R<&'a [Value]> {
    v.as_array()
        .map(Vec::as_slice)
        .ok_or_else(|| format!("{FORMAT}: {what} is not a list"))
}

fn ints(v: &Value, what: &str) -> R<Vec<i64>> {
    arr(v, what)?
        .iter()
        .map(|x| {
            x.as_i64()
                .filter(|_| x.is_i64())
                .ok_or_else(|| format!("{FORMAT}: {what} holds a non-integer"))
        })
        .collect()
}

fn idx(x: i64, n: usize, what: &str) -> R<usize> {
    usize::try_from(x)
        .ok()
        .filter(|&i| i < n)
        .ok_or_else(|| format!("{FORMAT}: {what} {x} out of range"))
}

#[expect(clippy::cast_possible_wrap, reason = "list lengths are far below 2^63")]
fn len_i(n: usize) -> i64 {
    n as i64
}

/// The timetable: per train, its stops as `[station, arr, dep]`.
struct Sched(Vec<Vec<[i64; 3]>>);

impl Sched {
    fn of(timetable: &Value) -> R<Sched> {
        let s = timetable.get("schedules").unwrap_or(timetable);
        let trains = arr(s, "schedules")?;
        let mut out = Vec::with_capacity(trains.len());
        for (t, stops) in trains.iter().enumerate() {
            let mut v = Vec::new();
            for r in arr(stops, "a schedule")? {
                let r = ints(
                    &Value::Array(arr(r, "a stop")?.get(..3).unwrap_or(&[]).to_vec()),
                    "a stop",
                )?;
                if r.len() != 3 {
                    return Err(format!("{FORMAT}: schedules[{t}] has a short stop"));
                }
                v.push([r[0], r[1], r[2]]);
            }
            out.push(v);
        }
        Ok(Sched(out))
    }
    fn stops(&self, t: i64) -> R<&[[i64; 3]]> {
        let t = idx(t, self.0.len(), "train")?;
        Ok(&self.0[t])
    }
    fn stop(&self, t: i64, k: i64) -> R<[i64; 3]> {
        let s = self.stops(t)?;
        Ok(s[idx(k, s.len(), "stop")?])
    }
    fn len(&self, t: i64) -> R<i64> {
        Ok(len_i(self.stops(t)?.len()))
    }
}

/* ---------- the container ---------- */

struct Tensor {
    name: String,
    dtype: &'static str,
    width: usize,
    vals: Vec<i64>,
}

fn size(dtype: &str) -> usize {
    match dtype {
        "U8" | "I8" => 1,
        "U16" | "I16" => 2,
        _ => 4,
    }
}

/// A tensor of `vals` in the narrowest dtype that holds them.
fn tensor(name: &str, width: usize, vals: Vec<i64>) -> R<Tensor> {
    let lo = vals.iter().copied().min().unwrap_or(0);
    let hi = vals.iter().copied().max().unwrap_or(0);
    let dtype = [
        ("U8", 0, 255),
        ("I8", -128, 127),
        ("U16", 0, 65_535),
        ("I16", -32_768, 32_767),
        ("U32", 0, i64::from(u32::MAX)),
        ("I32", i64::from(i32::MIN), i64::from(i32::MAX)),
    ]
    .into_iter()
    .find(|&(_, a, b)| lo >= a && hi <= b)
    .ok_or_else(|| format!("{FORMAT}: {name} does not fit 32 bits"))?
    .0;
    Ok(Tensor {
        name: name.into(),
        dtype,
        width,
        vals,
    })
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "each value fits its tensor's dtype (`tensor` picks it from the range)"
)]
fn write(meta: Value, mut ts: Vec<Tensor>) -> Vec<u8> {
    // Wider tensors first (stable), so every tensor starts aligned.
    ts.sort_by_key(|t| std::cmp::Reverse(size(t.dtype)));
    let mut header = Map::new();
    header.insert("__metadata__".into(), meta);
    let mut body = Vec::new();
    for t in &ts {
        let begin = body.len();
        for &x in &t.vals {
            match t.dtype {
                "U8" => body.push(x as u8),
                "I8" => body.extend((x as i8).to_le_bytes()),
                "U16" => body.extend((x as u16).to_le_bytes()),
                "I16" => body.extend((x as i16).to_le_bytes()),
                "U32" => body.extend((x as u32).to_le_bytes()),
                _ => body.extend((x as i32).to_le_bytes()),
            }
        }
        let shape = if t.width == 1 {
            json!([t.vals.len()])
        } else {
            json!([t.vals.len() / t.width, t.width])
        };
        header.insert(
            t.name.clone(),
            json!({ "dtype": t.dtype, "shape": shape, "data_offsets": [begin, body.len()] }),
        );
    }
    let mut h = serde_json::to_vec(&Value::Object(header)).unwrap_or_default();
    while !(8 + h.len()).is_multiple_of(8) {
        h.push(b' ');
    }
    let mut out = Vec::with_capacity(8 + h.len() + body.len());
    out.extend((h.len() as u64).to_le_bytes());
    out.extend(&h);
    out.extend(body);
    out
}

struct Read {
    meta: Value,
    cols: HashMap<String, Vec<i64>>,
}

impl Read {
    fn col(&self, name: &str) -> R<&[i64]> {
        self.cols
            .get(name)
            .map(Vec::as_slice)
            .ok_or_else(|| format!("{FORMAT}: no tensor {name}"))
    }
}

fn read(bytes: &[u8]) -> R<Read> {
    let hl = bytes
        .get(..8)
        .and_then(|b| <[u8; 8]>::try_from(b).ok())
        .map(u64::from_le_bytes)
        .and_then(|n| usize::try_from(n).ok())
        .ok_or("not a safetensors file")?;
    let body = hl.checked_add(8).ok_or("not a safetensors file")?;
    let header: Value = serde_json::from_slice(bytes.get(8..body).ok_or("not a safetensors file")?)
        .map_err(|_| "not a safetensors file")?;
    let meta = header["__metadata__"].clone();
    if meta["format"] != FORMAT {
        return Err(format!("not a {FORMAT} file"));
    }
    let mut cols = HashMap::new();
    let mut end = 0;
    for (name, t) in header.as_object().ok_or("not a safetensors file")? {
        if name == "__metadata__" {
            continue;
        }
        let dtype = t["dtype"].as_str().unwrap_or("");
        let off = |i: usize| {
            t["data_offsets"][i]
                .as_u64()
                .and_then(|x| usize::try_from(x).ok())
                .and_then(|x| x.checked_add(body))
        };
        let (b, e) = (off(0), off(1));
        let raw = b
            .zip(e)
            .and_then(|(b, e)| bytes.get(b..e))
            .ok_or_else(|| format!("{FORMAT}: {name} is truncated"))?;
        end = end.max(e.unwrap_or(0));
        let n = size(dtype);
        if !raw.len().is_multiple_of(n) {
            return Err(format!("{FORMAT}: {name} is not whole {dtype} values"));
        }
        let vals: Vec<i64> = raw
            .chunks_exact(n)
            .map(|c| match dtype {
                "U8" => Ok(i64::from(c[0])),
                "I8" => Ok(i64::from(c[0].cast_signed())),
                "U16" => Ok(i64::from(u16::from_le_bytes([c[0], c[1]]))),
                "I16" => Ok(i64::from(i16::from_le_bytes([c[0], c[1]]))),
                "U32" => Ok(i64::from(u32::from_le_bytes([c[0], c[1], c[2], c[3]]))),
                "I32" => Ok(i64::from(i32::from_le_bytes([c[0], c[1], c[2], c[3]]))),
                _ => Err(format!("{FORMAT}: {name}: unsupported dtype {dtype}")),
            })
            .collect::<R<_>>()?;
        cols.insert(name.clone(), vals);
    }
    if end != bytes.len() {
        return Err(format!(
            "{FORMAT}: the tensors do not end where the file does"
        ));
    }
    Ok(Read { meta, cols })
}

/// Running sum of lengths: offsets with one more entry.
fn offsets(lens: &[i64]) -> R<Vec<usize>> {
    let mut off = Vec::with_capacity(lens.len() + 1);
    let mut s = 0usize;
    off.push(0);
    for &l in lens {
        s = usize::try_from(l)
            .ok()
            .and_then(|l| s.checked_add(l))
            .ok_or(format!("{FORMAT}: a negative length"))?;
        off.push(s);
    }
    Ok(off)
}

/* ---------- route legs ---------- */

/// A leg walked the other way: reversed, each id flipped (`!id`).
fn reversed(g: &[i64]) -> Vec<i64> {
    g.iter().rev().map(|&x| !x).collect()
}

/// The pair key of a leg from station `a` to station `b`, and whether the
/// leg is stored the way it is walked (`a <= b`) or reversed.
fn pair(a: i64, b: i64) -> ((i64, i64), bool) {
    if a <= b {
        ((a, b), true)
    } else {
        ((b, a), false)
    }
}

/// Where each leg of every train ends: per train, a list of
/// `(from stop, to stop)` schedule indices, in path order.
/// Out: one leg per stop after the boarding stop of the train's longest
/// row (`k` = its `stops`): stops `n - 1 - k ..= n - 1`. In: one leg per
/// row of the train, ending at the row's arrival stop (`stops`), the rows
/// sorted by arrival stop, from stop 0.
fn leg_stops(d: &Dir, s: &Sched, rows: &[(i64, i64)]) -> R<Vec<Vec<(i64, i64)>>> {
    let n_train = s.0.len();
    let mut by_train: Vec<Vec<i64>> = vec![Vec::new(); n_train];
    for &(t, stops) in rows {
        by_train[idx(t, n_train, "train")?].push(stops);
    }
    let mut out = Vec::with_capacity(n_train);
    for (t, mut marks) in by_train.into_iter().enumerate() {
        let n = len_i(s.0[t].len());
        let mut legs = Vec::new();
        if d.out {
            let k = marks.iter().copied().max().unwrap_or(0);
            if k > 0 && (k >= n || k < 0) {
                return Err(format!("{FORMAT}: train {t} has {k} stops of {n}"));
            }
            for i in 0..k {
                legs.push((n - 1 - k + i, n - k + i));
            }
        } else {
            marks.sort_unstable();
            let mut prev = 0;
            for m in marks {
                if !(0..n).contains(&m) {
                    return Err(format!("{FORMAT}: train {t} arrives at stop {m} of {n}"));
                }
                legs.push((prev, m));
                prev = m;
            }
        }
        out.push(legs);
    }
    Ok(out)
}

/// How well `r` is covered by long matches in `stored` (an estimate of
/// what brotli makes of it): the entries in runs of 4 or more that match
/// one of the last 32 places its first 3 entries occur, minus 3 per run.
fn cover(r: &[i64], stored: &[i64], grams: &HashMap<[i64; 3], Vec<usize>>) -> i64 {
    let (mut i, mut covered, mut runs) = (0, 0, 0);
    while i < r.len() {
        let mut best = 0;
        if i + 3 <= r.len() {
            if let Some(at) = grams.get(&[r[i], r[i + 1], r[i + 2]]) {
                for &s in &at[at.len().saturating_sub(32)..] {
                    let mut l = 0;
                    while i + l < r.len() && s + l < stored.len() && stored[s + l] == r[i + l] {
                        l += 1;
                    }
                    best = best.max(l);
                }
            }
        }
        if best >= 4 {
            covered += best;
            runs += 1;
            i += best;
        } else {
            i += 1;
        }
    }
    len_i(covered) - 3 * runs
}

/// The order each new leg is stored in: as is, or reversed when that
/// repeats more of what is already stored (ties: reversed when most of its
/// ids are reversed). Only the writer decides; the reader reads the bits.
fn choose_flips(legs: &[Vec<i64>]) -> (Vec<i64>, Vec<bool>) {
    let mut stored = Vec::new();
    let mut grams: HashMap<[i64; 3], Vec<usize>> = HashMap::new();
    let mut flips = Vec::with_capacity(legs.len());
    for g in legs {
        let rg = reversed(g);
        let (a, b) = (cover(g, &stored, &grams), cover(&rg, &stored, &grams));
        let flip = if a == b {
            g.iter().filter(|&&x| x < 0).count() * 2 > g.len()
        } else {
            b > a
        };
        let start = stored.len();
        stored.extend(if flip { &rg } else { g });
        for p in start..(stored.len().saturating_sub(2)) {
            grams
                .entry([stored[p], stored[p + 1], stored[p + 2]])
                .or_default()
                .push(p);
        }
        flips.push(flip);
    }
    (stored, flips)
}

fn pack_bits(bits: &[bool]) -> Vec<i64> {
    bits.chunks(8)
        .map(|c| {
            c.iter()
                .enumerate()
                .fold(0, |acc, (i, &b)| acc | (i64::from(b) << (7 - i)))
        })
        .collect()
}

/* ---------- encode ---------- */

/// One tables file's rows and calls, read from its JSON.
struct Origin {
    rows: Vec<Vec<i64>>,
    mark: Vec<i64>,
    lists: Vec<Vec<Vec<i64>>>,
}

fn origins_of(v: &Value, d: &Dir) -> R<Vec<Origin>> {
    arr(&v["origins"], "origins")?
        .iter()
        .map(|o| {
            let rows: Vec<Vec<i64>> = arr(&o[d.rows], d.rows)?
                .iter()
                .map(|r| ints(r, d.rows))
                .collect::<R<_>>()?;
            if rows.iter().any(|r| r.len() != ROW_W) {
                return Err(format!("{FORMAT}: a {} row is not {ROW_W} wide", d.rows));
            }
            let mark = ints(&o[d.mark], d.mark)?;
            if mark.len() != rows.len() {
                return Err(format!(
                    "{FORMAT}: {} and {} differ in length",
                    d.mark, d.rows
                ));
            }
            let lists = arr(&o[d.lists], d.lists)?
                .iter()
                .map(|l| {
                    arr(l, d.lists)?
                        .iter()
                        .map(|c| {
                            let c = ints(c, d.lists)?;
                            if c.len() == d.call_w {
                                Ok(c)
                            } else {
                                Err(format!(
                                    "{FORMAT}: a {} call is not {} wide",
                                    d.lists, d.call_w
                                ))
                            }
                        })
                        .collect::<R<Vec<_>>>()
                })
                .collect::<R<_>>()?;
            Ok(Origin { rows, mark, lists })
        })
        .collect()
}

/// The full row: the stored fields of `r` plus its timetable lookups.
fn row_lookup(s: &Sched, d: &Dir, r: &[i64]) -> R<Vec<i64>> {
    let mut out = r.to_vec();
    let (t, stops) = (r[0], r[7]);
    if d.out {
        let n = s.len(t)?;
        let [sta, _, dep] = s.stop(t, n - 1 - stops)?;
        let [to, arr, _] = s.stop(t, n - 1)?;
        (out[1], out[2], out[3], out[5]) = (sta, dep, to, arr);
    } else {
        let [from, _, dep] = s.stop(t, 0)?;
        let [at, arr, _] = s.stop(t, stops)?;
        (out[1], out[3], out[4], out[5]) = (from, dep, at, arr);
    }
    Ok(out)
}

/// The timetable references of call `c` of row `row`: out `(k, 0)`, the
/// stop `k` stops after boarding; in `(kb, ka)`, the arrival stop `ka`
/// stops after the row's (not 0 only for a train that reaches the city
/// twice) and the boarding stop `kb` stops before it.
fn call_refs(s: &Sched, d: &Dir, row: &[i64], c: &[i64]) -> R<(i64, i64)> {
    let t = row[0];
    let n = s.len(t)?;
    let miss = || format!("{FORMAT}: train {t}: call {c:?} is not in the timetable");
    if d.out {
        let kb = n - 1 - row[7];
        let k = (kb + 1..n)
            .find(|&k| s.stop(t, k).is_ok_and(|[_, a, dp]| a == c[1] && dp == c[2]))
            .ok_or_else(miss)?;
        Ok((k - kb, 0))
    } else {
        let ka = row[7];
        let ka2 = (ka..n)
            .find(|&k| s.stop(t, k).is_ok_and(|x| x[1] == c[2]))
            .ok_or_else(miss)?;
        let kb = (0..ka2)
            .find(|&k| {
                s.stop(t, k)
                    .is_ok_and(|[sta, _, dp]| sta == c[5] && dp == c[1])
            })
            .ok_or_else(miss)?;
        Ok((ka2 - kb, ka2 - ka))
    }
}

/// Encode a tables JSON value (`pack` = "out-tables" | "in-tables") against
/// the timetable (`atlas-v2-schedules.json`, or its `schedules` list).
/// Refuses (Err) tables this layout cannot hold exactly; the caller also
/// checks that the file decodes back to `v`.
pub fn encode_tables(v: &Value, pack: &str, timetable: &Value) -> R<Vec<u8>> {
    let d = dir(pack)?;
    let s = Sched::of(timetable)?;
    let n_train = s.0.len();
    let paths: Vec<Vec<i64>> = arr(&v["paths"], "paths")?
        .iter()
        .map(|p| ints(p, "paths"))
        .collect::<R<_>>()?;
    if paths.len() != n_train {
        return Err(format!(
            "{FORMAT}: {} paths for {n_train} trains",
            paths.len()
        ));
    }
    let origins = origins_of(v, &d)?;
    for o in &origins {
        for r in &o.rows {
            if row_lookup(&s, &d, r)? != *r {
                return Err(format!(
                    "{FORMAT}: a {} row is not its timetable: {r:?}",
                    d.rows
                ));
            }
        }
    }
    let all_rows: Vec<(i64, i64)> = origins
        .iter()
        .flat_map(|o| o.rows.iter().map(|r| (r[0], r[7])))
        .collect();
    let legs = leg_stops(&d, &s, &all_rows)?;

    // Cut each path at its stops. Out: at `stop_pos[t]`; in: at the
    // `arr_len` of each row, in arrival order.
    let mut cuts: Vec<Vec<usize>> = vec![Vec::new(); n_train];
    if d.out {
        let sp = arr(&v["stop_pos"], "stop_pos")?;
        if sp.len() != n_train {
            return Err(format!("{FORMAT}: stop_pos is not one list per train"));
        }
        for t in 0..n_train {
            let c = ints(&sp[t], "stop_pos")?;
            if c.len() != legs[t].len() {
                return Err(format!(
                    "{FORMAT}: train {t}: {} stop positions for a longest row of {} stops",
                    c.len(),
                    legs[t].len()
                ));
            }
            cuts[t] = c
                .iter()
                .map(|&x| usize::try_from(x).map_err(|e| e.to_string()))
                .collect::<R<_>>()?;
        }
    } else {
        let mut ends: Vec<Vec<(i64, i64)>> = vec![Vec::new(); n_train];
        for o in &origins {
            for (r, &m) in o.rows.iter().zip(&o.mark) {
                ends[idx(r[0], n_train, "train")?].push((r[7], m));
            }
        }
        for (t, mut e) in ends.into_iter().enumerate() {
            e.sort_unstable();
            if e.windows(2).any(|w| w[1].1 < w[0].1) {
                return Err(format!(
                    "{FORMAT}: train {t}: arr_len falls as the arrival moves on"
                ));
            }
            cuts[t] = e
                .iter()
                .map(|&(_, m)| usize::try_from(m).map_err(|e| e.to_string()))
                .collect::<R<_>>()?;
        }
    }

    // Each leg: the pair's index of its contents (a new one appends).
    let mut by_pair: HashMap<(i64, i64), Vec<Vec<i64>>> = HashMap::new();
    let (mut leg_ref, mut new_legs) = (Vec::new(), Vec::new());
    for t in 0..n_train {
        let p = &paths[t];
        if cuts[t].last().copied().unwrap_or(0) != p.len() {
            return Err(format!(
                "{FORMAT}: train {t}: the legs do not end where its path does"
            ));
        }
        let mut start = 0;
        for (&end, &(ka, kb)) in cuts[t].iter().zip(&legs[t]) {
            let g = p
                .get(start..end)
                .ok_or_else(|| format!("{FORMAT}: train {t}: stop positions go back"))?;
            let (key, fw) = pair(
                s.0[t][usize::try_from(ka).unwrap_or(0)][0],
                s.0[t][usize::try_from(kb).unwrap_or(0)][0],
            );
            let h = if fw { g.to_vec() } else { reversed(g) };
            let list = by_pair.entry(key).or_default();
            let i = list.iter().position(|x| *x == h).unwrap_or(list.len());
            if i == list.len() {
                list.push(h.clone());
                new_legs.push(h);
            }
            leg_ref.push(len_i(i));
            start = end;
        }
    }
    let (leg_secs, flips) = choose_flips(&new_legs);

    let mut ts = vec![
        tensor("leg_ref", 1, leg_ref)?,
        tensor(
            "leg_len",
            1,
            new_legs.iter().map(|g| len_i(g.len())).collect(),
        )?,
        tensor("leg_flip", 1, pack_bits(&flips))?,
        tensor("leg_secs", 1, leg_secs)?,
    ];
    if d.out {
        // dep_off is the boarding stop's position, except where stored.
        let (mut xrow, mut xval) = (Vec::new(), Vec::new());
        let mut r = 0;
        for o in &origins {
            for (row, &off) in o.rows.iter().zip(&o.mark) {
                let t = idx(row[0], n_train, "train")?;
                let j = idx(
                    len_i(cuts[t].len()) - row[7],
                    cuts[t].len() + 1,
                    "boarding stop",
                )?;
                let expect = if j == 0 { 0 } else { len_i(cuts[t][j - 1]) };
                if off != expect {
                    xrow.push(r);
                    xval.push(off);
                }
                r += 1;
            }
        }
        ts.push(tensor("dep_off_row", 1, xrow)?);
        ts.push(tensor("dep_off_val", 1, xval)?);
    }

    let chords = arr(&v["chords"], "chords")?;
    let mut chord_train = Vec::new();
    let mut chord_len = Vec::new();
    let mut chord_legs = Vec::new();
    for c in chords {
        let c = arr(c, "a chord entry")?;
        let legs = arr(c.get(1).unwrap_or(&Value::Null), "chord legs")?;
        chord_train.push(c.first().and_then(Value::as_i64).ok_or("chord train")?);
        chord_len.push(len_i(legs.len()));
        for l in legs {
            let l = ints(l, "a chord leg")?;
            if l.len() != 3 {
                return Err(format!("{FORMAT}: a chord leg is not 3 wide"));
            }
            chord_legs.extend(l);
        }
    }
    ts.push(tensor("chord_train", 1, chord_train)?);
    ts.push(tensor("chord_len", 1, chord_len)?);
    ts.push(tensor("chord_legs", 3, chord_legs)?);

    ts.push(tensor(
        "row_len",
        1,
        origins.iter().map(|o| len_i(o.rows.len())).collect(),
    )?);
    ts.push(tensor(
        "list_len",
        1,
        origins.iter().map(|o| len_i(o.lists.len())).collect(),
    )?);
    let mut row_cols = vec![Vec::new(); d.row_kept.len()];
    let mut call_lens = Vec::new();
    let mut call_cols = vec![Vec::new(); d.call_kept.len()];
    let (mut k1, mut k2) = (Vec::new(), Vec::new());
    for o in &origins {
        for r in &o.rows {
            for (c, &(i, _)) in row_cols.iter_mut().zip(&d.row_kept) {
                c.push(r[i]);
            }
        }
        for l in &o.lists {
            call_lens.push(len_i(l.len()));
            for c in l {
                for (col, &(i, _)) in call_cols.iter_mut().zip(&d.call_kept) {
                    col.push(c[i]);
                }
                let row = &o.rows[idx(c[0], o.rows.len(), "call row")?];
                let (a, b) = call_refs(&s, &d, row, c)?;
                k1.push(a);
                k2.push(b);
            }
        }
    }
    for (c, &(_, name)) in row_cols.into_iter().zip(&d.row_kept) {
        ts.push(tensor(&format!("{}.{name}", d.rows), 1, c)?);
    }
    ts.push(tensor("call_len", 1, call_lens)?);
    for (c, &(_, name)) in call_cols.into_iter().zip(&d.call_kept) {
        ts.push(tensor(&format!("{}.{name}", d.lists), 1, c)?);
    }
    if d.out {
        ts.push(tensor("calls.k", 1, k1)?);
    } else {
        ts.push(tensor("in_calls.kb", 1, k1)?);
        ts.push(tensor("in_calls.ka", 1, k2)?);
    }
    let fmt = v["fmt"].as_i64().ok_or(format!("{FORMAT}: no fmt"))?;
    let meta = json!({
        "format": FORMAT,
        "pack": pack,
        "fmt": fmt.to_string(),
        "doc": "docs/PACK_FORMAT.md",
    });
    Ok(write(meta, ts))
}

/* ---------- decode ---------- */

/// Per train: its path, and the path position where each of its legs ends.
type Paths = (Vec<Vec<i64>>, Vec<Vec<usize>>);

/// The paths of every train from the route legs.
fn paths_from_legs(t: &Read, legs: &[Vec<(i64, i64)>], s: &Sched) -> R<Paths> {
    let lens = t.col("leg_len")?;
    let off = offsets(lens)?;
    let secs = t.col("leg_secs")?;
    let flip = t.col("leg_flip")?;
    if off[lens.len()] != secs.len() || flip.len() != lens.len().div_ceil(8) {
        return Err(format!("{FORMAT}: the leg tensors disagree"));
    }
    let canon: Vec<Vec<i64>> = (0..lens.len())
        .map(|i| {
            let g = &secs[off[i]..off[i + 1]];
            if (flip[i / 8] >> (7 - i % 8)) & 1 == 1 {
                reversed(g)
            } else {
                g.to_vec()
            }
        })
        .collect();
    let refs = t.col("leg_ref")?;
    let mut by_pair: HashMap<(i64, i64), Vec<usize>> = HashMap::new();
    let (mut q, mut next) = (0, 0);
    let mut paths = Vec::with_capacity(legs.len());
    let mut ends = Vec::with_capacity(legs.len());
    for (tr, tl) in legs.iter().enumerate() {
        let mut p = Vec::new();
        let mut e = Vec::with_capacity(tl.len());
        for &(ka, kb) in tl {
            let st = &s.0[tr];
            let (a, b) = (
                st[usize::try_from(ka).unwrap_or(0)][0],
                st[usize::try_from(kb).unwrap_or(0)][0],
            );
            let (key, fw) = pair(a, b);
            let list = by_pair.entry(key).or_default();
            let i = usize::try_from(*refs.get(q).ok_or(format!("{FORMAT}: leg_ref ran out"))?)
                .map_err(|e| e.to_string())?;
            q += 1;
            let leg = if i == list.len() {
                list.push(next);
                next += 1;
                next - 1
            } else {
                *list
                    .get(i)
                    .ok_or(format!("{FORMAT}: a leg reference out of range"))?
            };
            let g = canon
                .get(leg)
                .ok_or(format!("{FORMAT}: more legs than stored"))?;
            if fw {
                p.extend_from_slice(g);
            } else {
                p.extend(reversed(g));
            }
            e.push(p.len());
        }
        paths.push(p);
        ends.push(e);
    }
    if q != refs.len() || next != canon.len() {
        return Err(format!("{FORMAT}: leg references left over"));
    }
    Ok((paths, ends))
}

/// Rebuild the tables JSON value a file was encoded from, against the
/// same timetable. Err on anything that is not exactly such a file.
pub fn decode_tables(bytes: &[u8], timetable: &Value) -> R<Value> {
    let t = read(bytes)?;
    let pack = t.meta["pack"].as_str().ok_or("no pack")?.to_string();
    let d = dir(&pack)?;
    let s = Sched::of(timetable)?;
    let n_train = s.0.len();
    let fmt: i64 = t.meta["fmt"]
        .as_str()
        .and_then(|x| x.parse().ok())
        .ok_or("no fmt")?;

    let row_off = offsets(t.col("row_len")?)?;
    let n_rows = *row_off.last().unwrap_or(&0);
    let row_cols: Vec<&[i64]> = d
        .row_kept
        .iter()
        .map(|&(_, n)| t.col(&format!("{}.{n}", d.rows)))
        .collect::<R<_>>()?;
    if row_cols.iter().any(|c| c.len() != n_rows) {
        return Err(format!("{FORMAT}: the row tensors disagree"));
    }
    let mut rows = Vec::with_capacity(n_rows);
    for r in 0..n_rows {
        let mut row = vec![0; ROW_W];
        for (c, &(i, _)) in row_cols.iter().zip(&d.row_kept) {
            row[i] = c[r];
        }
        rows.push(row_lookup(&s, &d, &row)?);
    }
    let legs = leg_stops(
        &d,
        &s,
        &rows.iter().map(|r| (r[0], r[7])).collect::<Vec<_>>(),
    )?;
    let (paths, ends) = paths_from_legs(&t, &legs, &s)?;

    // dep_off / arr_len: running sums of the leg lengths.
    let mut marks = vec![0; n_rows];
    if d.out {
        for (r, row) in rows.iter().enumerate() {
            let e = &ends[usize::try_from(row[0]).unwrap_or(0)];
            let j = usize::try_from(len_i(e.len()) - row[7]).unwrap_or(0);
            marks[r] = if j == 0 { 0 } else { len_i(e[j - 1]) };
        }
        let (xr, xv) = (t.col("dep_off_row")?, t.col("dep_off_val")?);
        if xr.len() != xv.len() {
            return Err(format!("{FORMAT}: the dep_off exceptions disagree"));
        }
        for (&r, &v) in xr.iter().zip(xv) {
            marks[idx(r, n_rows, "dep_off row")?] = v;
        }
    } else {
        let mut order: Vec<Vec<(i64, usize)>> = vec![Vec::new(); n_train];
        for (r, row) in rows.iter().enumerate() {
            order[usize::try_from(row[0]).unwrap_or(0)].push((row[7], r));
        }
        for (tr, mut o) in order.into_iter().enumerate() {
            o.sort_unstable();
            for (i, &(_, r)) in o.iter().enumerate() {
                marks[r] = len_i(ends[tr][i]);
            }
        }
    }

    let mut out = json!({ "fmt": fmt, "paths": paths });
    if d.out {
        let sp: Vec<Value> = ends.iter().map(|e| json!(e)).collect();
        out["stop_pos"] = Value::Array(sp);
    }
    let chord_off = offsets(t.col("chord_len")?)?;
    let chord_legs = t.col("chord_legs")?;
    let chord_train = t.col("chord_train")?;
    if chord_off.len() != chord_train.len() + 1
        || chord_off[chord_train.len()] * 3 != chord_legs.len()
    {
        return Err(format!("{FORMAT}: the chord tensors disagree"));
    }
    out["chords"] = Value::Array(
        chord_train
            .iter()
            .enumerate()
            .map(|(i, tr)| {
                let l: Vec<Value> = chord_legs[chord_off[i] * 3..chord_off[i + 1] * 3]
                    .chunks(3)
                    .map(|x| json!(x))
                    .collect();
                json!([tr, l])
            })
            .collect(),
    );

    let list_off = offsets(t.col("list_len")?)?;
    let call_off = offsets(t.col("call_len")?)?;
    if list_off.len() != row_off.len() || call_off.len() != list_off.last().unwrap_or(&0) + 1 {
        return Err(format!("{FORMAT}: the list tensors disagree"));
    }
    let n_calls = *call_off.last().unwrap_or(&0);
    let call_cols: Vec<&[i64]> = d
        .call_kept
        .iter()
        .map(|&(_, n)| t.col(&format!("{}.{n}", d.lists)))
        .collect::<R<_>>()?;
    let (k1, k2) = if d.out {
        let k = t.col("calls.k")?;
        (k, k)
    } else {
        (t.col("in_calls.kb")?, t.col("in_calls.ka")?)
    };
    if call_cols
        .iter()
        .chain([&k1, &k2])
        .any(|c| c.len() != n_calls)
    {
        return Err(format!("{FORMAT}: the call tensors disagree"));
    }
    let mut origins = Vec::with_capacity(row_off.len() - 1);
    for o in 0..row_off.len() - 1 {
        let orows = &rows[row_off[o]..row_off[o + 1]];
        let mut lists = Vec::new();
        for l in list_off[o]..list_off[o + 1] {
            let mut calls = Vec::new();
            for q in call_off[l]..call_off[l + 1] {
                let mut c = vec![0; d.call_w];
                for (col, &(i, _)) in call_cols.iter().zip(&d.call_kept) {
                    c[i] = col[q];
                }
                let row = &orows[idx(c[0], orows.len(), "call row")?];
                let tr = row[0];
                if d.out {
                    let [_, a, dp] = s.stop(tr, s.len(tr)? - 1 - row[7] + k1[q])?;
                    (c[1], c[2]) = (a, dp);
                } else {
                    let ka = row[7] + k2[q];
                    let [sta, _, dp] = s.stop(tr, ka - k1[q])?;
                    (c[1], c[2], c[5]) = (dp, s.stop(tr, ka)?[1], sta);
                }
                calls.push(json!(c));
            }
            lists.push(Value::Array(calls));
        }
        origins.push(json!({
            d.rows: orows,
            d.lists: lists,
            d.mark: &marks[row_off[o]..row_off[o + 1]],
        }));
    }
    out["origins"] = Value::Array(origins);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pack::DATA_FMT;
    use safetensors::SafeTensors;

    /// Train 0 stops at stations 10, 11, 12, 13; train 1 at 20, 21; train
    /// 2 (a loop) at 30, 31, 30, 32; train 3 has no row anywhere.
    fn timetable() -> Value {
        json!({ "extra_stations": [], "schedules": [
            [[10, -1, 100, 0, 0.0, 0], [11, 110, 112, 0, 5.0, 30], [12, 120, 121, 0, 5.0, 30], [13, 130, 130, 0, 5.0, 30]],
            [[20, -1, 1400, 0, 0.0, 0], [21, 50, 50, 1, 9.0, 9]],
            [[30, -1, 10, 0, 0.0, 0], [31, 20, 21, 0, 1.0, 6], [30, 30, 31, 0, 1.0, 6], [32, 40, 40, 0, 1.0, 6]],
            [[40, -1, 0, 0, 0.0, 0], [41, 9, 9, 0, 1.0, 6]]
        ]})
    }

    fn out_tables() -> Value {
        json!({
            "fmt": DATA_FMT,
            // Train 2's legs 30->31 and 31->30 are the same track walked
            // both ways: stored once (one pair, one leg, walked reversed).
            "paths": [[3, !4, 20053], [1], [7, 8, !8, !7, 9], []],
            "stop_pos": [[1, 2, 3], [1], [2, 4, 5], []],
            "chords": [[0, [[1, 1, 2]]], [2, [[0, 0, 0], [3, 5, 5]]]],
            "origins": [
                // Boarding train 0 at its stop 1: 2 stops left, its path from position 1.
                { "deps": [[0, 11, 112, 13, 7, 130, 18, 2, 10], [1, 20, 1400, 21, 8, 50, 90, 1, 9], [2, 30, 10, 32, 5, 40, 30, 3, -1]],
                  "calls": [[[0, 120, 121, 0, 0, 1]], [[0, 130, 130, 0, 1, 2], [1, 50, 50, 1, 1, 1]], [[2, 20, 21, 0, 0, 1], [2, 30, 31, 0, 0, 2]]],
                  "dep_off": [1, 0, 0] },
                // Train 0 from stop 0 (its longest row), and a dep_off that is
                // not the boarding stop's position (an exception).
                { "deps": [[0, 10, 100, 13, 7, 130, 30, 3, 15], [2, 31, 21, 32, 5, 40, 19, 2, 2]],
                  "calls": [[[1, 40, 40, 0, 1, 1]]],
                  "dep_off": [0, 3] },
                { "deps": [], "calls": [], "dep_off": [] }
            ]
        })
    }

    fn in_tables() -> Value {
        // Train 0 arrives at stop 2 at one origin and stop 3 at another;
        // train 2 arrives at station 30 at stop 2 (after passing it at 0).
        json!({
            "fmt": DATA_FMT, "paths": [[5, 6, 7], [], [7, 8, !8, !7], []], "chords": [[0, [[1, 1, 2]]]],
            "origins": [
                { "arrs": [[0, 10, 3, 100, 12, 120, 20, 2, 10], [2, 30, 3, 10, 30, 30, 20, 2, 2]],
                  "in_calls": [[[0, 100, 120, 0, 1, 10, 2]], [[0, 112, 120, 0, 0, 11, 1]], [[1, 10, 30, 0, 1, 30, 4]]],
                  "arr_len": [2, 4] },
                { "arrs": [[0, 10, 3, 100, 13, 130, 30, 3, 15]],
                  "in_calls": [[[0, 121, 130, 0, 0, 12, 1]]],
                  "arr_len": [3] }
            ]
        })
    }

    fn round_trip(v: &Value, pack: &str) -> Vec<u8> {
        let b = encode_tables(v, pack, &timetable()).unwrap();
        assert_eq!(&decode_tables(&b, &timetable()).unwrap(), v);
        b
    }

    #[test]
    fn out_tables_round_trip() {
        let b = round_trip(&out_tables(), "out-tables");
        let t = read(&b).unwrap();
        // The loop's second leg is the first walked back: stored once.
        assert_eq!(t.col("leg_len").unwrap(), &[1, 1, 1, 1, 2, 1]);
        assert_eq!(t.col("dep_off_row").unwrap(), &[4]);
    }

    #[test]
    fn in_tables_round_trip() {
        round_trip(&in_tables(), "in-tables");
    }

    #[test]
    fn empty_tables_round_trip() {
        let v = json!({ "fmt": DATA_FMT, "paths": [[], [], [], []], "chords": [], "origins": [] });
        round_trip(&v, "in-tables");
        let mut o = v;
        o["stop_pos"] = json!([[], [], [], []]);
        round_trip(&o, "out-tables");
    }

    #[test]
    fn refuses_what_it_cannot_hold() {
        let tt = timetable();
        let mut v = out_tables();
        v["origins"][0]["calls"][0][0][1] = json!(121);
        assert!(encode_tables(&v, "out-tables", &tt)
            .unwrap_err()
            .contains("not in the timetable"));
        let mut v = out_tables();
        v["origins"][0]["deps"][0][2] = json!(113);
        assert!(encode_tables(&v, "out-tables", &tt)
            .unwrap_err()
            .contains("not its timetable"));
        let mut v = out_tables();
        v["stop_pos"][0] = json!([1, 3]);
        assert!(encode_tables(&v, "out-tables", &tt)
            .unwrap_err()
            .contains("stop positions"));
        let mut v = out_tables();
        v["paths"][3] = json!([1]);
        assert!(encode_tables(&v, "out-tables", &tt)
            .unwrap_err()
            .contains("do not end"));
        assert!(encode_tables(&out_tables(), "x-tables", &tt).is_err());
    }

    #[test]
    fn malformed_files_fail_cleanly() {
        let tt = timetable();
        let b = encode_tables(&out_tables(), "out-tables", &tt).unwrap();
        assert!(decode_tables(b"{\"fmt\":6}", &tt).is_err());
        for n in 0..b.len() {
            assert!(decode_tables(&b[..n], &tt).is_err(), "truncated at {n}");
        }
        // A changed byte anywhere either fails or decodes (never panics).
        for i in 0..b.len() {
            for x in [0u8, 1, 0x7f, 0x80, 0xff] {
                let mut c = b.clone();
                c[i] = x;
                let _ = decode_tables(&c, &tt);
            }
        }
        // Another timetable: a train that is not there is refused.
        let short = json!({ "schedules": [[[10, -1, 100, 0, 0.0, 0]]] });
        assert!(decode_tables(&b, &short).is_err());
    }

    /// The reference reader accepts the file and sees the same tensors, and
    /// every tensor starts at a multiple of its element size.
    #[expect(
        clippy::cast_possible_truncation,
        reason = "header lengths fit in usize on the 64-bit hosts the pipeline runs on"
    )]
    fn check_with_reference(b: &[u8]) {
        let st = SafeTensors::deserialize(b).expect("safetensors crate rejects the file");
        let ours = read(b).unwrap();
        let hl = u64::from_le_bytes(b[..8].try_into().unwrap()) as usize;
        assert_eq!((8 + hl) % 8, 0);
        for (name, view) in st.tensors() {
            let vals = ours.col(&name).unwrap();
            let sz = view.dtype().bitsize() / 8;
            assert_eq!(view.data().len(), vals.len() * sz, "{name}");
            assert_eq!(
                (view.data().as_ptr() as usize - b.as_ptr() as usize) % sz,
                0,
                "{name} unaligned"
            );
        }
        let (_, md) = SafeTensors::read_metadata(b).unwrap();
        assert_eq!(md.metadata().as_ref().unwrap()["format"], FORMAT);
    }

    #[test]
    fn reference_reader_accepts_our_files() {
        check_with_reference(&encode_tables(&out_tables(), "out-tables", &timetable()).unwrap());
        check_with_reference(&encode_tables(&in_tables(), "in-tables", &timetable()).unwrap());
    }

    /// The committed pack: each tables JSON encodes and decodes back to
    /// itself, and the committed files are what the encoder writes.
    #[test]
    fn committed_pack_round_trips() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../web/public/assets");
        if !crate::pack::exists(&dir, "atlas-v2-schedules.json") {
            return;
        }
        let tt = crate::pack::read_json(&dir, "atlas-v2-schedules.json");
        for (json_name, file, pack) in [
            (
                "atlas-v2-out-tables.json",
                "atlas-v2-out-tables-2.safetensors",
                "out-tables",
            ),
            (
                "atlas-v2-in-tables.json",
                "atlas-v2-in-tables-2.safetensors",
                "in-tables",
            ),
        ] {
            let v = crate::pack::read_json(&dir, json_name);
            let b = encode_tables(&v, pack, &tt).unwrap();
            assert_eq!(decode_tables(&b, &tt).unwrap(), v, "{json_name}");
            if crate::pack::exists(&dir, file) {
                let c = crate::pack::read_bytes(&dir, file);
                check_with_reference(&c);
                assert_eq!(c, b, "the committed {file} is not what the encoder writes");
            }
        }
    }
}
