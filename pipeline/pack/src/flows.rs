//! The two flow-map files (`atlas-v2-out-map.json`, `atlas-v2-in-map.json`)
//! as compact integer streams, layout `crfm-flows-1`: the same content, every
//! value exact, stored so brotli finds the patterns. Layout, model and sizes:
//! `docs/PACK_FORMAT.md` "Flow maps".
//!
//! Each origin's values go to 22 streams (one per kind of value), and each
//! stream holds that value for every origin in order ("by column"). Values
//! are unsigned LEB128 varints; a signed difference is zigzag-coded first.
//!
//! - `meta`: per origin, the fields that are not rows (names, point, counts,
//!   chords, `crow_km`) as a length-prefixed JSON object, the same text the
//!   JSON file holds, so floats keep their exact shortest form.
//! - destination rows `[city, trains, fast, term, fastest, median, crow, rail]`
//!   (`dests` / `srcs`): the row count, then each field in its own stream,
//!   each coded against a prediction from the fields before it (see `put_rows`).
//! - flow rows `[section delta, trains, g, d, c, s, z, t, k, plain]` (`flows`
//!   / `in_flows`): consecutive sections with the same class counts form a
//!   run; a run stores the gap to its first section, its length, a bitmask
//!   of the classes that differ from the previous run and those differences.
//!   `trains` is the sum of the classes and is not stored.
//!
//! The encoder checks every assumption it codes on (rows sorted by trains,
//! trains = the sum of the classes, no trailing zero class, ascending
//! sections, ...) and returns an error when one fails: a pack that breaks
//! one needs a new format version, not a silent loss.

use serde_json::{Map, Value};

/// The layout name, written at the start of every file; readers refuse others.
pub const FORMAT: &str = "crfm-flows-1";

/// Class buckets per flow row (`class_buckets` in the shared file).
const N_CLASS: usize = 8;

/// Per pack: its byte tag, its keys in file order, and which of them are the
/// destination rows and the flow rows (every other key is `meta`).
struct Kind {
    tag: u64,
    keys: &'static [&'static str],
    rows: &'static str,
    flows: &'static str,
}

const OUT_MAP: Kind = Kind {
    tag: 0,
    keys: &[
        "zh",
        "en",
        "pt",
        "outbound",
        "inbound",
        "fully_tracked",
        "dests",
        "flows",
        "chords",
        "crow_km",
    ],
    rows: "dests",
    flows: "flows",
};

const IN_MAP: Kind = Kind {
    tag: 1,
    keys: &["srcs", "in_flows", "in_crow_km"],
    rows: "srcs",
    flows: "in_flows",
};

fn kind(pack: &str) -> Result<&'static Kind, String> {
    match pack {
        "out-map" => Ok(&OUT_MAP),
        "in-map" => Ok(&IN_MAP),
        _ => Err(format!("flows: unknown pack {pack}")),
    }
}

/// The streams, in file order.
#[derive(Clone, Copy)]
enum S {
    Meta,
    RowCount,
    City,
    TrainsDrop,
    NotFast,
    Term,
    Rail,
    Fastest,
    Median,
    Crow,
    RunCount,
    Gap,
    Len,
    Mask,
    // Class differences: `Class0 as usize + c` for class `c`.
    Class0,
}

/// Section ids stay below this; a decoder refuses a run past it, so a corrupt
/// length fails instead of filling memory.
const MAX_SECTION: i64 = 1 << 24;

const N_STREAMS: usize = S::Class0 as usize + N_CLASS;

const fn zigzag(v: i64) -> u64 {
    #[expect(clippy::cast_sign_loss, reason = "zigzag: the bit pattern is the code")]
    let u = ((v << 1) ^ (v >> 63)) as u64;
    u
}

const fn unzigzag(u: u64) -> i64 {
    #[expect(
        clippy::cast_possible_wrap,
        reason = "zigzag: the bit pattern is the code"
    )]
    let v = ((u >> 1) as i64) ^ -((u & 1) as i64);
    v
}

fn put_varint(out: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        #[expect(clippy::cast_possible_truncation, reason = "the low 7 bits")]
        out.push((v as u8 & 0x7f) | 0x80);
        v >>= 7;
    }
    #[expect(clippy::cast_possible_truncation, reason = "v < 0x80")]
    out.push(v as u8);
}

/// The prediction of a row's fastest minutes from its km: a quarter of the
/// km (a minute per 4 km) when it has fast trains, else 80 %. Integer
/// maths, the same in the client's decoder.
const fn predict_fastest(fast: i64, crow: i64, rail: i64) -> i64 {
    let km = if rail > 0 { rail } else { crow };
    km * (if fast > 0 { 25 } else { 80 }) / 100
}

struct Writer {
    s: Vec<Vec<u8>>,
}

impl Writer {
    fn u(&mut self, s: S, v: i64, what: &str) -> Result<(), String> {
        let u = u64::try_from(v).map_err(|_| format!("flows: {what} is negative ({v})"))?;
        put_varint(&mut self.s[s as usize], u);
        Ok(())
    }
    fn z(&mut self, s: S, v: i64) {
        put_varint(&mut self.s[s as usize], zigzag(v));
    }
    fn class(&mut self, c: usize, v: i64) {
        put_varint(&mut self.s[S::Class0 as usize + c], zigzag(v));
    }
}

fn ints(v: &Value, what: &str) -> Result<Vec<i64>, String> {
    v.as_array()
        .ok_or_else(|| format!("flows: {what} is not an array"))?
        .iter()
        .map(|x| {
            x.as_i64()
                .ok_or_else(|| format!("flows: {what} holds a non-integer {x}"))
        })
        .collect()
}

fn rows<'a>(v: &'a Value, what: &str) -> Result<&'a Vec<Value>, String> {
    v.as_array()
        .ok_or_else(|| format!("flows: {what} is not an array"))
}

/// Destination rows `[city, trains, fast, term, fastest, median, crow, rail]`.
/// trains: the first row's, then the drop from the row before (rows are
/// sorted by trains, most first); fast: trains minus fast; rail: 0 for
/// unknown (-1), else 1 + its zigzag difference from crow; fastest: its
/// difference from `predict_fastest`; median: its difference from fastest,
/// stored only when the row has more than one train (with one, they agree).
fn put_rows(w: &mut Writer, rs: &[Value], what: &str) -> Result<(), String> {
    w.u(
        S::RowCount,
        i64::try_from(rs.len()).unwrap_or(i64::MAX),
        what,
    )?;
    let mut prev = None;
    for r in rs {
        let r = ints(r, what)?;
        let [city, trains, fast, term, fastest, median, crow, rail] = r[..] else {
            return Err(format!("flows: {what} row {r:?} is not 8 wide"));
        };
        w.u(S::City, city, "a city")?;
        match prev {
            None => w.u(S::TrainsDrop, trains, "trains")?,
            Some(p) => w.u(
                S::TrainsDrop,
                p - trains,
                "a row's trains above the row before (rows must be sorted by trains)",
            )?,
        }
        prev = Some(trains);
        if fast > trains {
            return Err(format!("flows: {what} row {r:?} has fast > trains"));
        }
        w.u(S::NotFast, trains - fast, "trains - fast")?;
        w.u(S::Term, term, "term")?;
        w.u(S::Crow, crow, "crow km")?;
        match rail {
            -1 => w.u(S::Rail, 0, "rail")?,
            r if r >= 0 => w.u(
                S::Rail,
                i64::try_from(zigzag(r - crow)).map_err(|_| "flows: rail km")? + 1,
                "rail",
            )?,
            _ => return Err(format!("flows: {what} row {r:?} has rail km below -1")),
        }
        w.z(S::Fastest, fastest - predict_fastest(fast, crow, rail));
        if trains > 1 {
            w.z(S::Median, median - fastest);
        } else if median != fastest {
            return Err(format!(
                "flows: {what} row {r:?}: one train, median != fastest"
            ));
        }
    }
    Ok(())
}

/// Flow rows (section id delta-coded from 0, trains, classes with trailing
/// zeros stripped), as runs of consecutive sections with equal classes.
fn put_flows(w: &mut Writer, fs: &[Value], what: &str) -> Result<(), String> {
    struct Run {
        start: i64,
        end: i64,
        v: [i64; N_CLASS],
    }
    let mut runs: Vec<Run> = Vec::new();
    let mut id = 0;
    for (i, f) in fs.iter().enumerate() {
        let f = ints(f, what)?;
        if f.len() < 2 || f.len() > 2 + N_CLASS {
            return Err(format!(
                "flows: {what} row {f:?} is not 2 to {} wide",
                2 + N_CLASS
            ));
        }
        if f[0] < 0 || (i > 0 && f[0] == 0) {
            return Err(format!(
                "flows: {what} sections are not strictly ascending at {f:?}"
            ));
        }
        id += f[0];
        if id >= MAX_SECTION {
            return Err(format!("flows: {what} section {id} is too large"));
        }
        let mut v = [0; N_CLASS];
        v[..f.len() - 2].copy_from_slice(&f[2..]);
        if v.iter().any(|&c| c < 0) {
            return Err(format!("flows: {what} row {f:?} has a negative class"));
        }
        if v.iter().sum::<i64>() != f[1] {
            return Err(format!(
                "flows: {what} row {f:?}: trains != the sum of the classes"
            ));
        }
        if f.len() > 2 && f[f.len() - 1] == 0 {
            return Err(format!("flows: {what} row {f:?} has a trailing zero class"));
        }
        match runs.last_mut() {
            Some(r) if id == r.end + 1 && r.v == v => r.end = id,
            _ => runs.push(Run {
                start: id,
                end: id,
                v,
            }),
        }
    }
    w.u(
        S::RunCount,
        i64::try_from(runs.len()).unwrap_or(i64::MAX),
        what,
    )?;
    let mut end = -1;
    let mut prev = [0; N_CLASS];
    for r in &runs {
        w.u(S::Gap, r.start - end - 1, "a run gap")?;
        w.u(S::Len, r.end - r.start, "a run length")?;
        end = r.end;
        let changed = |c: &usize| r.v[*c] != prev[*c];
        let mask = (0..N_CLASS).filter(changed).fold(0, |m, c| m | 1 << c);
        w.u(S::Mask, mask, "a mask")?;
        for c in (0..N_CLASS).filter(changed) {
            w.class(c, r.v[c] - prev[c]);
        }
        prev = r.v;
    }
    Ok(())
}

/// Encode an out-map or in-map JSON value (`pack` = "out-map" | "in-map").
/// Errors name the assumption a value breaks.
pub fn encode_map(v: &Value, pack: &str) -> Result<Vec<u8>, String> {
    let k = kind(pack)?;
    let top: Vec<&str> = v
        .as_object()
        .ok_or("flows: not an object")?
        .keys()
        .map(String::as_str)
        .collect();
    if top != ["fmt", "origins"] {
        return Err(format!(
            "flows: top-level keys {top:?}, expected [fmt, origins]"
        ));
    }
    let fmt = u64::try_from(v["fmt"].as_i64().ok_or("flows: fmt is not an integer")?)
        .map_err(|_| "flows: negative fmt")?;
    let origins = rows(&v["origins"], "origins")?;
    let mut w = Writer {
        s: vec![Vec::new(); N_STREAMS],
    };
    for (i, o) in origins.iter().enumerate() {
        let o = o
            .as_object()
            .ok_or_else(|| format!("flows: origin {i} is not an object"))?;
        let keys: Vec<&str> = o.keys().map(String::as_str).collect();
        if keys != k.keys {
            return Err(format!(
                "flows: origin {i} keys {keys:?}, expected {:?}",
                k.keys
            ));
        }
        let meta: Map<String, Value> = o
            .iter()
            .filter(|(key, _)| *key != k.rows && *key != k.flows)
            .map(|(key, x)| (key.clone(), x.clone()))
            .collect();
        let text = serde_json::to_vec(&meta).map_err(|e| e.to_string())?;
        put_varint(&mut w.s[S::Meta as usize], text.len() as u64);
        w.s[S::Meta as usize].extend(text);
        put_rows(
            &mut w,
            rows(&o[k.rows], k.rows)?,
            &format!("origin {i} {}", k.rows),
        )?;
        put_flows(
            &mut w,
            rows(&o[k.flows], k.flows)?,
            &format!("origin {i} {}", k.flows),
        )?;
    }
    let mut out = FORMAT.as_bytes().to_vec();
    put_varint(&mut out, k.tag);
    put_varint(&mut out, fmt);
    put_varint(&mut out, origins.len() as u64);
    for s in &w.s {
        put_varint(&mut out, s.len() as u64);
    }
    for s in w.s {
        out.extend(s);
    }
    Ok(out)
}

/// A cursor over one stream that reports reads past its end.
struct Cursor<'a> {
    b: &'a [u8],
    p: usize,
}

impl Cursor<'_> {
    fn u(&mut self) -> Result<u64, String> {
        let mut v = 0u64;
        for shift in (0..64).step_by(7) {
            let b = *self.b.get(self.p).ok_or("flows: a stream ends early")?;
            self.p += 1;
            v |= u64::from(b & 0x7f) << shift;
            if b & 0x80 == 0 {
                return Ok(v);
            }
        }
        Err("flows: varint too long".into())
    }
    fn i(&mut self) -> Result<i64, String> {
        i64::try_from(self.u()?).map_err(|_| "flows: value too large".into())
    }
    fn z(&mut self) -> Result<i64, String> {
        Ok(unzigzag(self.u()?))
    }
    fn n(&mut self) -> Result<usize, String> {
        usize::try_from(self.u()?).map_err(|_| "flows: count too large".into())
    }
}

/// Rebuild the out-map or in-map JSON value a file was encoded from.
pub fn decode_map(bytes: &[u8]) -> Result<Value, String> {
    let rest = bytes
        .strip_prefix(FORMAT.as_bytes())
        .ok_or_else(|| format!("not a {FORMAT} file"))?;
    let mut h = Cursor { b: rest, p: 0 };
    let k = match h.u()? {
        0 => &OUT_MAP,
        1 => &IN_MAP,
        t => return Err(format!("flows: unknown pack tag {t}")),
    };
    let fmt = h.i()?;
    let n = h.n()?;
    let mut lens = Vec::with_capacity(N_STREAMS);
    for _ in 0..N_STREAMS {
        lens.push(h.n()?);
    }
    let mut body = &rest[h.p..];
    if lens.iter().sum::<usize>() != body.len() {
        return Err("flows: stream lengths do not add up to the file".into());
    }
    let mut c: Vec<Cursor> = Vec::with_capacity(N_STREAMS);
    for l in lens {
        let (s, tail) = body.split_at(l);
        c.push(Cursor { b: s, p: 0 });
        body = tail;
    }
    let mut origins = Vec::with_capacity(n.min(1 << 16));
    for _ in 0..n {
        let ml = c[S::Meta as usize].n()?;
        let m = &mut c[S::Meta as usize];
        let text = m.b.get(m.p..m.p + ml).ok_or("flows: meta ends early")?;
        m.p += ml;
        let Value::Object(mut meta) = serde_json::from_slice(text).map_err(|e| e.to_string())?
        else {
            return Err("flows: meta is not an object".into());
        };
        let dests = get_rows(&mut c)?;
        let flows = get_flows(&mut c)?;
        let mut o = Map::new();
        for &key in k.keys {
            let x = if key == k.rows {
                dests.clone()
            } else if key == k.flows {
                flows.clone()
            } else {
                meta.remove(key)
                    .ok_or_else(|| format!("flows: meta has no {key}"))?
            };
            o.insert(key.into(), x);
        }
        if !meta.is_empty() {
            return Err("flows: meta has extra keys".into());
        }
        origins.push(Value::Object(o));
    }
    if c.iter().any(|s| s.p != s.b.len()) {
        return Err("flows: a stream has bytes left over".into());
    }
    Ok(serde_json::json!({ "fmt": fmt, "origins": origins }))
}

fn get_rows(c: &mut [Cursor]) -> Result<Value, String> {
    let n = c[S::RowCount as usize].n()?;
    let mut out = Vec::with_capacity(n.min(1 << 16));
    let mut prev = 0;
    for i in 0..n {
        let city = c[S::City as usize].i()?;
        let d = c[S::TrainsDrop as usize].i()?;
        let trains = if i == 0 { d } else { prev - d };
        prev = trains;
        let fast = trains - c[S::NotFast as usize].i()?;
        let term = c[S::Term as usize].i()?;
        let crow = c[S::Crow as usize].i()?;
        let rail = match c[S::Rail as usize].u()? {
            0 => -1,
            r => unzigzag(r - 1) + crow,
        };
        let fastest = c[S::Fastest as usize].z()? + predict_fastest(fast, crow, rail);
        let median = if trains > 1 {
            c[S::Median as usize].z()? + fastest
        } else {
            fastest
        };
        out.push(serde_json::json!([
            city, trains, fast, term, fastest, median, crow, rail
        ]));
    }
    Ok(Value::Array(out))
}

fn get_flows(c: &mut [Cursor]) -> Result<Value, String> {
    let n = c[S::RunCount as usize].n()?;
    let mut out = Vec::new();
    let mut v = [0i64; N_CLASS];
    let mut end = -1;
    let mut last = 0;
    for _ in 0..n {
        let gap = c[S::Gap as usize].i()?;
        let len = c[S::Len as usize].i()?;
        if gap >= MAX_SECTION || len >= MAX_SECTION || end + 1 + gap + len >= MAX_SECTION {
            return Err("flows: a run past the largest section id".into());
        }
        let start = end + 1 + gap;
        end = start + len;
        let mask = c[S::Mask as usize].u()?;
        if mask >> N_CLASS != 0 {
            return Err("flows: a mask names a class that does not exist".into());
        }
        for (k, x) in v.iter_mut().enumerate() {
            if mask >> k & 1 == 1 {
                *x += c[S::Class0 as usize + k].z()?;
            }
        }
        let top = v.iter().rposition(|&x| x != 0).map_or(0, |t| t + 1);
        let row = |d: i64| {
            let mut r = vec![d, v.iter().sum()];
            r.extend(&v[..top]);
            Value::from(r)
        };
        out.push(row(start - last));
        for _ in start..end {
            out.push(row(1));
        }
        last = end;
    }
    Ok(Value::Array(out))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pack::DATA_FMT;
    use serde_json::json;

    fn out_map() -> Value {
        json!({ "fmt": DATA_FMT, "origins": [
            { "zh": "广州", "en": "Guangzhou", "pt": [113.264038, 22.991414], "outbound": 5, "inbound": 4,
              "fully_tracked": 5,
              "dests": [[3, 4, 3, 1, 30, 41, 120, 131], [0, 1, 0, 0, 90, 90, 100, -1], [7, 1, 1, 0, 2, 2, 0, 0]],
              "flows": [[2, 4, 3, 1], [1, 4, 3, 1], [1, 4, 3, 1], [5, 1, 0, 0, 0, 0, 0, 0, 0, 1], [1, 0], [3, 2, 2]],
              "chords": [[1, 2]], "crow_km": [[0, 101.25]] },
            { "zh": "x", "en": "X", "pt": [0.1, -0.2], "outbound": 0, "inbound": 0, "fully_tracked": 0,
              "dests": [], "flows": [], "chords": [], "crow_km": [] }
        ]})
    }

    fn text(v: &Value) -> String {
        serde_json::to_string(v).unwrap()
    }

    #[test]
    fn out_map_round_trip_is_byte_exact() {
        let v = out_map();
        let b = encode_map(&v, "out-map").unwrap();
        assert!(b.starts_with(FORMAT.as_bytes()));
        assert_eq!(text(&decode_map(&b).unwrap()), text(&v));
    }

    #[test]
    fn in_map_round_trip_is_byte_exact() {
        let v = json!({ "fmt": DATA_FMT, "origins": [
            { "srcs": [[2, 9, 9, 9, 10, 12, 40, 44]], "in_flows": [[0, 9, 9]], "in_crow_km": [] },
            { "srcs": [], "in_flows": [], "in_crow_km": [[4, 0.5]] }
        ]});
        let b = encode_map(&v, "in-map").unwrap();
        assert_eq!(text(&decode_map(&b).unwrap()), text(&v));
    }

    fn breaks(edit: impl FnOnce(&mut Value), says: &str) {
        let mut v = out_map();
        edit(&mut v);
        let e = encode_map(&v, "out-map").unwrap_err();
        assert!(e.contains(says), "{e}");
    }

    #[test]
    fn encoder_refuses_what_it_cannot_code() {
        breaks(
            |v| v["origins"][0]["flows"][0][1] = json!(5),
            "sum of the classes",
        );
        breaks(|v| v["origins"][0]["flows"][1][0] = json!(0), "ascending");
        breaks(
            |v| v["origins"][0]["flows"][4] = json!([1, 0, 0]),
            "trailing zero",
        );
        breaks(
            |v| v["origins"][0]["dests"][1][1] = json!(9),
            "sorted by trains",
        );
        breaks(
            |v| v["origins"][0]["dests"][0][2] = json!(9),
            "fast > trains",
        );
        breaks(
            |v| v["origins"][0]["dests"][1][5] = json!(91),
            "median != fastest",
        );
        breaks(|v| v["origins"][0]["dests"][1][7] = json!(-2), "below -1");
        breaks(
            |v| v["origins"][0]["dests"][0][4] = json!(1.5),
            "non-integer",
        );
        breaks(
            |v| {
                v["origins"][0].as_object_mut().unwrap().remove("crow_km");
            },
            "keys",
        );
        breaks(|v| v["origins"][1]["extra"] = json!(1), "keys");
        assert!(encode_map(&out_map(), "in-map").is_err());
    }

    #[test]
    fn decoder_refuses_other_bytes() {
        assert!(decode_map(b"{\"fmt\":6}").is_err());
        let b = encode_map(&out_map(), "out-map").unwrap();
        assert!(decode_map(&b[..b.len() - 1]).is_err());
        let mut longer = b;
        longer.push(0);
        assert!(decode_map(&longer).is_err());
    }

    #[test]
    fn decoder_refuses_a_bad_run() {
        let run = |len: u64, mask: u64| {
            let mut s = vec![Vec::new(); N_STREAMS];
            put_varint(&mut s[S::RunCount as usize], 1);
            put_varint(&mut s[S::Gap as usize], 0);
            put_varint(&mut s[S::Len as usize], len);
            put_varint(&mut s[S::Mask as usize], mask);
            let mut c: Vec<Cursor> = s.iter().map(|b| Cursor { b, p: 0 }).collect();
            get_flows(&mut c)
        };
        assert!(run(2, 0).is_ok());
        assert!(run(1 << 40, 0).unwrap_err().contains("largest section"));
        assert!(run(i64::MAX as u64, 0).is_err());
        assert!(run(0, 1 << 8).unwrap_err().contains("mask"));
    }

    /// The committed files decode to exactly the committed JSON.
    #[test]
    fn committed_files_equal_their_json() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../web/public/assets");
        for (bin, json) in [
            ("atlas-v2-out-map.bin", "atlas-v2-out-map.json"),
            ("atlas-v2-in-map.bin", "atlas-v2-in-map.json"),
        ] {
            if crate::pack::exists(&dir, bin) {
                let got = decode_map(&crate::pack::read_bytes(&dir, bin)).unwrap();
                assert_eq!(text(&got), crate::pack::read_text(&dir, json), "{bin}");
            }
        }
    }
}
