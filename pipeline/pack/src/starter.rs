//! Starter files (docs/PACK_FORMAT.md "Starter files"): one small,
//! self-contained file per configured city that holds only what that city's
//! opening outbound map draws, so the client can draw it before the full
//! phase-1 files (shared + out-map) have arrived, then swap the full atlas in
//! whole.
//!
//! A starter is derived from the pack files alone (no router, no OSM). Its
//! content is this JSON value ([`build`]):
//!
//! ```text
//! {"fmt": 6,
//!  "starter": {"origin": i, "zh": "广州", "en": "Guangzhou"},
//!  "shared":  <atlas-v2-shared.json without the network's lines, rows it does not need replaced by placeholders>,
//!  "out_map": <atlas-v2-out-map.json, other origins without their map lists>}
//! ```
//!
//! and the file ([`encode`], [`decode`]) stores it in the pack's compact
//! formats, nothing new: a safetensors container ([`FORMAT`]) whose metadata
//! is the `starter` header and `fmt`, with two `U8` tensors, `shared` (the
//! shared part as a `crfm-geom-2` shared file, [`geomcodec::encode_shared`])
//! and `out_map` (the out-map part as a `crfm-flows-1` file,
//! [`flows::encode_map`]). Every value decodes back exactly: [`encode`]
//! refuses a file that does not decode to the same JSON text.
//!
//! Every table keeps the full file's length and order, so every id (origin,
//! city, station, section, train, line) means the same in the starter and in
//! the full pack, and the client's guards, `prepAtlas` and `buildOrigin` run on
//! it unchanged. A row the starter does not need is the table's placeholder
//! ([`PLACEHOLDER`]); a city placeholder keeps its point, because the map's
//! fitted extent counts every city point. The backdrop network is not here:
//! it is its own file, fetched once, right after the starter. The extent it
//! gives the map is ([`geomcodec::split_network`]: `network_extent`).
//!
//! Kept rows, for starter origin `o`:
//! - `sections`: every section in `o`'s flow rows; `lines`: the lines those
//!   sections name; `ferry.sections`: the ferry rows of kept sections.
//! - `city_table`: the origin's city, its destination cities and its
//!   `crow_km` cities; `station_table`: the stations its chords join, and the
//!   close-up stations of the kept cities (the origin and a selected
//!   destination split into them).
//! - `network`: its count and extent; `ferry.network`: all. `in_sections`,
//!   `train_table`: none (the inbound view and the tables wait for the full
//!   files).
//! - `out_map`: `o`'s entry verbatim; every other origin keeps its identity
//!   and counts with empty map lists ([`MAP_LISTS`]).
//! - Every other field of shared (`fmt`, `build`, `calendar`, `about`,
//!   `class_buckets`, ...) verbatim.

use crate::flows;
use crate::geomcodec::{self, read_container, write_container};
use serde_json::{json, Map, Value};
use std::collections::BTreeSet;
use std::io::{Read, Write};

/// The placeholder row of each shared table the starter thins.
pub const PLACEHOLDER: [(&str, &str); 6] = [
    ("sections", r#"{"g":""}"#),
    ("in_sections", r#"{"g":""}"#),
    ("lines", r#"["",""]"#),
    ("station_table", r#"{"zh":"","en":""}"#),
    ("train_table", r#"{"code":"","class":"","ci":0}"#),
    // City placeholders keep their own `pt`: see [`city_placeholder`].
    ("city_table", r#"{"zh":"","en":"","pt":null}"#),
];

/// The per-origin out-map lists that only the starter origin keeps.
pub const MAP_LISTS: [&str; 4] = ["dests", "flows", "chords", "crow_km"];

/// `__metadata__.format` of a starter file: this container.
pub const FORMAT: &str = "crfm-starter-1";

/// The file a starter for the origin named `en` ships as (before `.br`):
/// `atlas-v2-starter-<slug>.safetensors`, the slug being `en` in lower case with
/// every run of other characters turned into one `-`.
pub fn file_name(en: &str) -> String {
    let mut slug = String::new();
    for c in en.chars() {
        if c.is_ascii_alphanumeric() {
            slug.push(c.to_ascii_lowercase());
        } else if !slug.is_empty() && !slug.ends_with('-') {
            slug.push('-');
        }
    }
    while slug.ends_with('-') {
        slug.pop();
    }
    format!("atlas-v2-starter-{slug}.safetensors")
}

/// Is `name` (a file in the assets dir) a starter file, of this layout or an
/// older one (so `starters` removes, and the audit flags, a leftover)?
pub fn is_starter_file(name: &str) -> bool {
    name.starts_with("atlas-v2-starter-")
}

fn placeholder(table: &str) -> Value {
    let (_, text) = PLACEHOLDER
        .iter()
        .find(|(t, _)| *t == table)
        .unwrap_or_else(|| panic!("no placeholder for {table}"));
    serde_json::from_str(text).expect("placeholder JSON")
}

fn city_placeholder(full: &Value) -> Value {
    json!({"zh": "", "en": "", "pt": full["pt"].clone()})
}

fn rows<'a>(v: &'a Value, key: &str) -> Result<&'a Vec<Value>, String> {
    v[key].as_array().ok_or_else(|| format!("no {key} array"))
}

fn index(v: &Value, what: &str) -> Result<usize, String> {
    v.as_u64()
        .and_then(|n| usize::try_from(n).ok())
        .ok_or_else(|| format!("{what}: not an index: {v}"))
}

/// The section ids of a delta-coded flow list (column 0 is the difference to
/// the previous row's section id, the first relative to 0).
fn flow_sections(flows: &[Value]) -> Result<BTreeSet<usize>, String> {
    let mut out = BTreeSet::new();
    let mut s: i64 = 0;
    for f in flows {
        s += f[0].as_i64().ok_or("flow row without a section")?;
        out.insert(usize::try_from(s).map_err(|_| format!("negative section {s}"))?);
    }
    Ok(out)
}

/// What starter origin `o` keeps of each thinned table.
struct Keep {
    sections: BTreeSet<usize>,
    lines: BTreeSet<usize>,
    cities: BTreeSet<usize>,
    stations: BTreeSet<usize>,
}

fn keep(shared: &Value, o: &Value) -> Result<Keep, String> {
    let sections = flow_sections(rows(o, "flows")?)?;
    let secs = rows(shared, "sections")?;
    let mut lines = BTreeSet::new();
    for &s in &sections {
        let row = secs
            .get(s)
            .ok_or_else(|| format!("flow section {s} out of range"))?;
        for l in row["l"].as_array().into_iter().flatten() {
            lines.insert(index(l, "line")?);
        }
    }
    let city_rows = rows(shared, "city_table")?;
    let mut cities = BTreeSet::new();
    let zh = o["zh"].as_str().ok_or("origin without zh")?;
    if let Some(c) = city_rows.iter().position(|c| c["zh"] == zh) {
        cities.insert(c);
    }
    for key in ["dests", "crow_km"] {
        for r in rows(o, key)? {
            cities.insert(index(&r[0], key)?);
        }
    }
    let mut stations = BTreeSet::new();
    for c in rows(o, "chords")? {
        stations.insert(index(&c["a"], "chord a")?);
        stations.insert(index(&c["b"], "chord b")?);
    }
    for (i, s) in rows(shared, "station_table")?.iter().enumerate() {
        let closeup = s["closeup"].as_bool() == Some(true);
        if closeup
            && s["city"].as_u64().is_some()
            && cities.contains(&index(&s["city"], "station city")?)
        {
            stations.insert(i);
        }
    }
    Ok(Keep {
        sections,
        lines,
        cities,
        stations,
    })
}

/// The index of the origin named `zh` in the out-map.
pub fn origin_index(out_map: &Value, zh: &str) -> Result<usize, String> {
    rows(out_map, "origins")?
        .iter()
        .position(|o| o["zh"] == zh)
        .ok_or_else(|| format!("{zh} is not an origin of the pack"))
}

/// Table `key` of `shared` with the rows `keep` does not hold replaced by `ph(row)`.
fn thin(
    shared: &Value,
    key: &str,
    keep: &BTreeSet<usize>,
    ph: impl Fn(&Value) -> Value,
) -> Result<Value, String> {
    Ok(Value::Array(
        rows(shared, key)?
            .iter()
            .enumerate()
            .map(|(i, r)| if keep.contains(&i) { r.clone() } else { ph(r) })
            .collect(),
    ))
}

/// The starter of the origin named `zh`, from the pack's shared and out-map files.
pub fn build(shared: &Value, out_map: &Value, zh: &str) -> Result<Value, String> {
    let oi = origin_index(out_map, zh)?;
    let origins = rows(out_map, "origins")?;
    let o = &origins[oi];
    let k = keep(shared, o)?;
    let none = BTreeSet::new();
    let mut sh = Map::new();
    let split = geomcodec::split_network(shared)?;
    let src = split.as_object().ok_or("shared is not an object")?;
    for (key, v) in src {
        let thinned = match key.as_str() {
            "sections" => thin(shared, key, &k.sections, |_| placeholder(key))?,
            "in_sections" | "train_table" => thin(shared, key, &none, |_| placeholder(key))?,
            "lines" => thin(shared, key, &k.lines, |_| placeholder(key))?,
            "station_table" => thin(shared, key, &k.stations, |_| placeholder(key))?,
            "city_table" => thin(shared, key, &k.cities, city_placeholder)?,
            "ferry" => {
                let mut f = v.clone();
                let kept: Vec<Value> = rows(v, "sections")?
                    .iter()
                    .filter(|r| {
                        r[0].as_u64()
                            .and_then(|s| usize::try_from(s).ok())
                            .is_some_and(|s| k.sections.contains(&s))
                    })
                    .cloned()
                    .collect();
                f["sections"] = Value::Array(kept);
                f["in_sections"] = json!([]);
                f
            }
            _ => v.clone(),
        };
        sh.insert(key.clone(), thinned);
    }
    let mut om = Map::new();
    for (key, v) in out_map.as_object().ok_or("out-map is not an object")? {
        if key != "origins" {
            om.insert(key.clone(), v.clone());
        }
    }
    let thinned: Vec<Value> = origins
        .iter()
        .enumerate()
        .map(|(i, x)| {
            if i == oi {
                x.clone()
            } else {
                strip_map_lists(x)
            }
        })
        .collect();
    om.insert("origins".into(), Value::Array(thinned));
    Ok(json!({
        "fmt": shared["fmt"].clone(),
        "starter": {"origin": oi, "zh": o["zh"].clone(), "en": o["en"].clone()},
        "shared": Value::Object(sh),
        "out_map": Value::Object(om),
    }))
}

fn strip_map_lists(o: &Value) -> Value {
    let mut x = o.clone();
    if let Some(m) = x.as_object_mut() {
        for k in MAP_LISTS {
            if m.contains_key(k) {
                m.insert(k.into(), json!([]));
            }
        }
    }
    x
}

/// Check a starter against the full files on its own terms (not by
/// regenerating it): the same scalars, every table as long as the full one
/// with each row equal to the full row or the placeholder, the starter
/// origin's entry verbatim, and every other origin equal but for empty map
/// lists.
pub fn check(starter: &Value, shared: &Value, out_map: &Value) -> Result<(), String> {
    let zh = starter["starter"]["zh"].as_str().ok_or("no starter.zh")?;
    let oi = origin_index(out_map, zh)?;
    if starter["starter"]["origin"].as_u64() != u64::try_from(oi).ok() {
        return Err(format!("starter.origin is not {zh}'s index {oi}"));
    }
    if starter["fmt"] != shared["fmt"] {
        return Err("fmt differs from the pack".into());
    }
    let s = &starter["shared"];
    let split = geomcodec::split_network(shared)?;
    let full = split.as_object().ok_or("shared is not an object")?;
    let keys = |v: &Value| v.as_object().map(|m| m.keys().cloned().collect::<Vec<_>>());
    if keys(s) != keys(&split) {
        return Err("shared fields differ from the pack's".into());
    }
    for (key, v) in full {
        let thinned = PLACEHOLDER.iter().any(|(t, _)| t == key);
        if key == "ferry" {
            for list in ["sections", "in_sections", "network"] {
                let all = rows(v, list)?;
                if rows(&s[key], list)?.iter().any(|r| !all.contains(r)) {
                    return Err(format!("ferry.{list} has a row the pack does not"));
                }
            }
        } else if thinned {
            let a = s[key].as_array().ok_or_else(|| format!("no {key} array"))?;
            let b = rows(shared, key)?;
            if a.len() != b.len() {
                return Err(format!("{key}: {} rows, the pack has {}", a.len(), b.len()));
            }
            for (i, (x, y)) in a.iter().zip(b).enumerate() {
                let ph = if key == "city_table" {
                    city_placeholder(y)
                } else {
                    placeholder(key)
                };
                if x != y && *x != ph {
                    return Err(format!(
                        "{key}[{i}] is neither the pack's row nor the placeholder"
                    ));
                }
            }
        } else if s[key] != *v {
            return Err(format!("{key} differs from the pack"));
        }
    }
    let (a, b) = (
        rows(&starter["out_map"], "origins")?,
        rows(out_map, "origins")?,
    );
    if a.len() != b.len() {
        return Err(format!("{} origins, the pack has {}", a.len(), b.len()));
    }
    for (i, (x, y)) in a.iter().zip(b).enumerate() {
        let want = if i == oi {
            y.clone()
        } else {
            strip_map_lists(y)
        };
        if *x != want {
            return Err(format!("origin {i} differs from the pack"));
        }
    }
    Ok(())
}

/// The starter file's bytes (the one writer, so the format can change in one
/// place): the [`FORMAT`] container of the `shared` and `out_map` parts in
/// their compact formats. Fails on a value those formats cannot hold, and
/// unless the file decodes back to the same JSON text.
pub fn encode(starter: &Value) -> Result<Vec<u8>, String> {
    let st = &starter["starter"];
    let (Some(origin), Some(zh), Some(en)) =
        (st["origin"].as_u64(), st["zh"].as_str(), st["en"].as_str())
    else {
        return Err("starter header needs origin, zh and en".into());
    };
    let shared = geomcodec::encode_shared(&starter["shared"])?;
    let out_map = flows::encode_map(&starter["out_map"], "out-map")?;
    let meta = json!({
        "format": FORMAT,
        "fmt": starter["fmt"].to_string(),
        "origin": origin.to_string(),
        "zh": zh,
        "en": en,
        "doc": "docs/PACK_FORMAT.md",
    });
    let out = write_container(meta, &[("shared", &shared), ("out_map", &out_map)])?;
    let text = |v: &Value| serde_json::to_string(v).map_err(|e| e.to_string());
    if text(&decode(&out)?)? != text(starter)? {
        return Err("the starter file does not decode back to its JSON".into());
    }
    Ok(out)
}

/// A starter's JSON value ([`build`]'s shape) from its file's bytes (the one reader).
pub fn decode(bytes: &[u8]) -> Result<Value, String> {
    let (md, t) = read_container(bytes, FORMAT)?;
    let get = |k: &str| {
        t.get(k)
            .copied()
            .ok_or_else(|| format!("{FORMAT}: no {k} tensor"))
    };
    let shared = geomcodec::decode_shared(get("shared")?)?;
    let out_map = flows::decode_map(get("out_map")?)?;
    let origin: u64 = md["origin"]
        .as_str()
        .and_then(|o| o.parse().ok())
        .ok_or_else(|| format!("{FORMAT}: no origin"))?;
    let (Some(zh), Some(en)) = (md["zh"].as_str(), md["en"].as_str()) else {
        return Err(format!("{FORMAT}: no zh or en"));
    };
    if md["fmt"].as_str() != Some(shared["fmt"].to_string().as_str())
        || out_map["fmt"] != shared["fmt"]
    {
        return Err(format!("{FORMAT}: fmt differs between the parts"));
    }
    Ok(json!({
        "fmt": shared["fmt"].clone(),
        "starter": {"origin": origin, "zh": zh, "en": en},
        "shared": shared,
        "out_map": out_map,
    }))
}

/// Brotli-compress `bytes` as the pack's `.br` files are (quality 11, window 22).
pub fn brotli(bytes: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    {
        let mut w = brotli::CompressorWriter::new(&mut out, 8192, 11, 22);
        w.write_all(bytes).expect("brotli write");
    }
    out
}

/// Decompress a `.br` file's bytes.
pub fn unbrotli(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    brotli::Decompressor::new(bytes, 1 << 16)
        .read_to_end(&mut out)
        .map_err(|e| format!("brotli: {e}"))?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A polyline string through `n` points from (`x`, `y`) (1e4 units).
    fn pl(x: i32, y: i32, n: i32) -> String {
        geomcodec::to_polyline(&(0..n).map(|i| [x + 10 * i, y + 7 * i]).collect::<Vec<_>>())
    }

    fn pack() -> (Value, Value) {
        let shared = json!({
            "fmt": 6,
            "city_table": [{"zh": "甲", "en": "A", "pt": [100.0, 30.0]}, {"zh": "乙", "en": "B", "pt": [110.0, 35.0]}, {"zh": "丙", "en": "C", "pt": [120.0, 40.0]}],
            "station_table": [{"zh": "甲站", "en": "A", "city": 0, "closeup": true}, {"zh": "甲东", "en": "A East", "city": 0, "closeup": true}, {"zh": "丙站", "en": "C", "city": 2, "closeup": true}],
            "train_table": [{"code": "G1", "class": "G", "ci": 0}],
            "sections": [{"g": pl(1_000_000, 300_000, 3), "l": [1]}, {"g": pl(1_100_000, 350_000, 2)}, {"g": pl(1_000_020, 300_014, 4)}],
            "in_sections": [{"g": pl(1_100_000, 350_000, 2)}],
            "lines": [["x", "X"], ["y", "Y"]],
            "network": [pl(1_000_000, 300_000, 5)],
            "ferry": {"sections": [[0, 2], [1, 1]], "in_sections": [[0, 1]], "network": [[0, 1]]},
            "class_buckets": ["G"],
            "about": {"source": "s", "from": "a", "to": "b"}
        });
        let out_map = json!({"fmt": 6, "origins": [
            {"zh": "丙", "en": "C", "pt": [120.0, 40.0], "outbound": 1, "inbound": 0, "fully_tracked": 1, "dests": [[0, 1, 1, 0, 30, 31, 60, 60]], "flows": [[2, 1, 1]], "chords": [], "crow_km": []},
            {"zh": "甲", "en": "A", "pt": [100.0, 30.0], "outbound": 2, "inbound": 1, "fully_tracked": 2, "dests": [[1, 2, 2, 1, 40, 41, 80, 90]], "flows": [[0, 2, 2], [2, 1, 1]], "chords": [{"a": 2, "b": 0, "n": 1, "g": "zz"}], "crow_km": [[1, 5.0]]}
        ]});
        (shared, out_map)
    }

    #[test]
    fn keeps_only_what_the_origin_draws_and_every_id() {
        let (shared, out_map) = pack();
        let s = build(&shared, &out_map, "甲").unwrap();
        assert_eq!(s["starter"], json!({"origin": 1, "zh": "甲", "en": "A"}));
        let sh = &s["shared"];
        // Flow rows are delta-coded: sections 0 and 2.
        assert_eq!(
            sh["sections"],
            json!([shared["sections"][0], {"g": ""}, shared["sections"][2]])
        );
        assert_eq!(sh["lines"], json!([["", ""], ["y", "Y"]]));
        assert_eq!(sh["in_sections"], json!([{"g": ""}]));
        assert_eq!(
            sh["train_table"],
            json!([{"code": "", "class": "", "ci": 0}])
        );
        // The origin's city and its destination; the other keeps its point.
        assert_eq!(
            sh["city_table"][2],
            json!({"zh": "", "en": "", "pt": [120.0, 40.0]})
        );
        assert_eq!(sh["city_table"][1], shared["city_table"][1]);
        // Close-ups of kept cities, and the chord's stations.
        assert_eq!(sh["station_table"], shared["station_table"]);
        assert_eq!(
            sh["ferry"],
            json!({"sections": [[0, 2]], "in_sections": [], "network": [[0, 1]]})
        );
        // The network is its own file; its count and extent stay.
        assert_eq!(sh["network"], json!(1));
        assert_eq!(
            sh["network_extent"],
            json!([1_000_000, 300_000, 1_000_040, 300_028])
        );
        assert_eq!(sh["about"], shared["about"]);
        assert_eq!(s["out_map"]["origins"][1], out_map["origins"][1]);
        assert_eq!(
            s["out_map"]["origins"][0],
            json!({"zh": "丙", "en": "C", "pt": [120.0, 40.0], "outbound": 1, "inbound": 0, "fully_tracked": 1, "dests": [], "flows": [], "chords": [], "crow_km": []})
        );
        check(&s, &shared, &out_map).unwrap();
        assert_eq!(
            decode(&unbrotli(&brotli(&encode(&s).unwrap())).unwrap()).unwrap(),
            s
        );
    }

    #[test]
    fn check_refuses_a_stale_starter() {
        let (shared, out_map) = pack();
        let s = build(&shared, &out_map, "甲").unwrap();
        let mut moved = out_map.clone();
        moved["origins"][1]["outbound"] = json!(3);
        assert!(check(&s, &shared, &moved).unwrap_err().contains("origin 1"));
        let mut other = shared.clone();
        other["sections"][0]["g"] = json!("ab");
        assert!(check(&s, &other, &out_map)
            .unwrap_err()
            .contains("sections[0]"));
        let mut other = shared;
        other["sections"]
            .as_array_mut()
            .unwrap()
            .push(json!({"g": "ee"}));
        assert!(check(&s, &other, &out_map).unwrap_err().contains("rows"));
    }

    #[test]
    fn names_and_unknown_cities() {
        assert_eq!(
            file_name("Guangzhou"),
            "atlas-v2-starter-guangzhou.safetensors"
        );
        assert_eq!(
            file_name("Hong Kong (West Kowloon)"),
            "atlas-v2-starter-hong-kong-west-kowloon.safetensors"
        );
        assert!(is_starter_file("atlas-v2-starter-guangzhou.safetensors.br"));
        assert!(is_starter_file("atlas-v2-starter-guangzhou.json.br"));
        assert!(!is_starter_file("atlas-v2-shared.json.br"));
        let (shared, out_map) = pack();
        assert!(build(&shared, &out_map, "丁").is_err());
    }

    /// Any origin of the committed pack can have a starter (modularity: a
    /// second city is one config line). Built, checked and round-tripped for
    /// the shipped city and two that do not ship.
    #[test]
    fn committed_pack_any_city() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../web/public/assets");
        if !crate::pack::exists(&dir, "atlas-v2-shared.json") {
            return;
        }
        let shared = crate::pack::read_json(&dir, "atlas-v2-shared.json");
        let out_map = crate::pack::read_json(&dir, "atlas-v2-out-map.json");
        for zh in ["广州", "北京", "拉萨"] {
            let s = build(&shared, &out_map, zh).unwrap();
            check(&s, &shared, &out_map).unwrap();
            assert_eq!(decode(&encode(&s).unwrap()).unwrap(), s);
            let n = |k: &str| s["shared"][k].as_array().map(Vec::len);
            assert_eq!(n("sections"), shared["sections"].as_array().map(Vec::len));
        }
    }
}
