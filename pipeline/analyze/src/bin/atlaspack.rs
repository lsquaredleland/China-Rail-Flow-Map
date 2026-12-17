//! atlaspack: packs the v1 flow-atlas JSON into the compact v2 format.
//!
//! v2 changes vs v1 (all lossless except geometry precision):
//! - `about` / `stats` dropped (documentation metadata).
//! - Section objects keep only `g` (endpoint indices were never rendered).
//! - `deps` / `arrs` objects become positional arrays; the `set` field
//!   (dataset provenance) is dropped; clock times become minutes since
//!   midnight (u32). Day offsets are recoverable as (dep + dur) / 1440.
//! - `calls` / `in_calls` rows keep their shape, with clock times as minutes.
//! - All polyline geometry is re-encoded at 1e4 precision (~11 m) instead of
//!   1e5; the sections were already simplified/rounded near that scale.
//!
//! Per-train paths (`dep_secs` / `arr_secs` semantics; the five-file split
//! stores them deduplicated as `fmt: 6`, see below). In the combined file:
//! - `dep_secs` / `arr_secs` list each train's sections in TRAVEL order
//!   (outbound: from this origin onward; inbound: from the train's first
//!   stop to its arrival here); a section repeats when the train runs back
//!   over it (consecutive repeats collapsed; flows are counted per train
//!   separately, so they are unaffected). A
//!   value `s >= 0` is section `s` travelled along its stored point order;
//!   `s < 0` is section `-s - 1` (`!s`) travelled against it.
//! - Station throats (O1, fmt 6): an entry whose id (after `!`) is `>= n`,
//!   n = the direction's section count (`sections.len()` in `dep_secs`,
//!   `in_sections.len()` in `arr_secs`), is throat `id - n` of the shared
//!   `throats` list: geometry only (polylines like `network`). A throat is a
//!   maximal run of consecutive track edges inside one leg that
//!   `near_station` (1.3 km around every stop) keeps out of the flow
//!   sections; legs are split at their stops, so a station sits exactly
//!   between the arriving leg's last throat and the departing leg's first.
//!   Throats are deduped globally by node chain (one id per piece, `!` when
//!   walked against its stored order) and simplified like sections. They are
//!   never flows: no map flow row, no call `sec_cnt`, no flow counting.
//!   Removing them from a path leaves exactly the pre-O1 (fmt 5) path.
//! - Positions vs counts: every POSITION below (chord legs, stop positions,
//!   `dep_off` / `arr_len`) indexes the whole path, throats included. The
//!   call `sec_cnt` COUNTS flow sections only:
//! - Outbound call `sec_cnt`: the first `sec_cnt` flow sections of
//!   `dep_secs` run from the origin to that call. Inbound call `sec_cnt`:
//!   the LAST `sec_cnt` flow sections of `arr_secs` run from the boarding
//!   stop to the arrival.
//! - `dep_chord_legs` / `arr_chord_legs`: per train, `[stop, s0, s1]` for
//!   each leg without usable track geometry (unresolved, or a gap > 3 km):
//!   the leg departs the train's stop index `stop` (an index into its
//!   schedule) and owns path entries `s0..s1` (empty when unresolved).
//!   Definition: s0/s1 are POSITIONS in the emitted dep_secs/arr_secs
//!   (not section ids), half-open [s0, s1) = the entries the leg itself
//!   produced; the gap may sit at any join k in s0..=s1 (join k = between
//!   entries k-1 and k), so entry s0-1 and entry s1 are the neighbours on
//!   either side; s0 == s1 means the leg produced no entries and the gap is
//!   the single join s0 (between entries s0-1 and s0).
//! - `dep_stop_pos`: per dep row, one entry per stop after boarding, in
//!   stop order: the number of dep_secs entries (throats included) before
//!   that stop. The stop sits at the start of entry `pos`, which is the
//!   departing leg's first entry: its throat at the station when it has one,
//!   so dwells sit at the station itself; the terminus has pos == path length
//!   (the end of the arriving leg's last throat).
//!   Station level, unlike the city calls (first station per city only).
//!   The stops are `schedules[t][len - stops ..]` (`stops` = the dep row's
//!   stop count), which give their stations and times.
//!
//! Five-file split, `fmt: 6` (O15 + O6 = fmt 5, plus O1's throats; every file
//! carries `fmt: 6` and the client refuses anything else, so ids can never
//! be mixed across formats):
//! - O15 section renumbering. Per direction the sections are renumbered
//!   "long paths first": the longest path of each train (trains in first-seen
//!   order, stable-sorted by descending length) lists its not-yet-seen
//!   sections in path order, then every remaining section keeps its old
//!   relative order. Throat ids are not renumbered. `sections` / `in_sections` in the shared file, the map
//!   flows and all path ids use the new numbering (out and in independently).
//!   Map flow rows (`flows`, `in_flows`) are sorted by section id and
//!   delta-encoded: column 0 is the difference to the previous row's section
//!   id (the first row is relative to 0); the other columns are unchanged.
//! - O6 per-train paths. Every table file carries `paths[t]`, the longest
//!   `dep_secs` (out) / `arr_secs` (in) row of train `t`, in raw signed ids
//!   (no deltas: they would break the repeats brotli exploits). Every row of
//!   `t` is a clean slice of it, hard-asserted at pack time: an out row is
//!   the suffix `paths[t][dep_off[i]..]` (`dep_off` per origin), an in row
//!   the prefix `paths[t][..arr_len[i]]` (`arr_len` per origin).
//!   `dep_off` / `arr_len` are explicit because 37 outbound / 31 inbound
//!   trains revisit sections (the slice start is not derivable from ids).
//!   Out-tables also carry `stop_pos[t]`, the longest row's `dep_stop_pos`
//!   in full-path coordinates; a row with `n = stops` takes the last `n`
//!   entries minus `dep_off`. `chords` is `[[t, legs]]` for trains whose
//!   longest row has chord legs, legs in full-path positions; an out row
//!   keeps the legs with `s0 >= dep_off` (positions minus `dep_off`), an in
//!   row the legs with `s1 <= arr_len`. All of it is asserted to rebuild
//!   today's per-row `dep_secs` / `dep_chord_legs` / `dep_stop_pos` /
//!   `arr_secs` / `arr_chord_legs` exactly. Per-train chords and stop
//!   positions measured smaller than per-row copies (stop_pos 180 KB -> 53 KB
//!   brotli, chords 1.1 KB -> 0.3 KB).
//! - `atlas-v2-out.json` / `atlas-v2-in.json` are no longer written (unused,
//!   and their ids would not match the renumbered shared file); the combined
//!   `china-flow-atlas-data-v2.json` keeps the original numbering.
//!
//! Schedules (`atlas-v2-schedules.json`, generated, not hand-committed):
//! `schedules[t]` (t = train_table index) is the train's full stop list,
//! rows `[station_table idx, arr mins, dep mins, day offset, leg km, leg km/h]`
//! (-1 = no time / unknown km; km/h = the arriving leg's timetable average,
//! 0 when unknown). `extra_stations` stays empty (kept for
//! the client's type); every stop resolves into station_table.
//!
//! Train table rows in shared carry `{code, class, ci}`: `ci` is the bucket
//! index `Country::class_idx(class)` (China: 0..=7, `FLOW_CLASSES` order: G D C S
//! Z T K, else plain = 7).
//!
//! Train calendar (train-export builds only, `CRFM_SCHEDULE`; absent
//! otherwise, so a 12306 build's bytes are unchanged): shared carries
//! `calendar`, the export's dates, and each `train_table` row adds `days`
//! (one char per calendar date, '1' = runs), `pattern` (the export's
//! running pattern) and `suspended: true` when listed as suspended on every
//! run date. The pack holds every train that runs on any calendar date,
//! once; the client does not read these fields yet.
//!
//! Provenance for the footer: `shared.about` (same builds, next to
//! `calendar`) is `{source, from, to}`, the timetable source sentence and the
//! schedule window derived from `calendar` (`provenance::about_block`).
//! Optional: a pack without it still loads.
//!
//! Outputs, each also written Brotli-compressed (quality 11) with a `.br`
//! suffix:
//! - china-flow-atlas-data-v2.json (original section numbering)
//! - atlas-v2-shared.json
//! - Five-file split (first-paint staging): atlas-v2-out-map.json,
//!   atlas-v2-out-tables.json, atlas-v2-in-map.json, atlas-v2-in-tables.json
//!   (shared is shared). The four origin files partition the combined
//!   origins exactly; the packer asserts the partition before writing.
//! - atlas-v2-lengths.json: the station throats `throats` and the track
//!   lengths `sec_step_m` / `thr_step_m` (see the geometry facts below), which only
//!   the animation reads, so they load behind first paint with the tables.
//! - atlas-v2-out-map.bin / atlas-v2-in-map.bin: the two map files as
//!   compact integer streams (`crfm_pack::flows`, docs/PACK_FORMAT.md "Flow
//!   maps"), asserted to decode back to the JSON text exactly. The client
//!   loads these; the JSON stays for the tools.
//! - atlas-v2-shared.safetensors and atlas-v2-network.safetensors: the shared
//!   file with its polylines as compact streams (`crfm_pack::geomcodec`), the
//!   grey backdrop network in a file of its own, refused unless the two
//!   decode back to the JSON text. The client loads them; the JSON stays.
//! - atlas-v2-out-tables-2.safetensors / atlas-v2-in-tables-2.safetensors:
//!   the two tables files coded for the wire (layout `crfm-tables-2`,
//!   `crfm_pack::tables`, docs/PACK_FORMAT.md), read against the timetable;
//!   asserted to decode back to the JSON exactly. The client loads these;
//!   the JSON stays for the tools.
//! - atlas-v2-schedules.json, and atlas-v2-timetable.bin: the same timetable
//!   coded for the wire (layout `crfm-timetable-1`, `crfm_pack::timetable`),
//!   read against shared's train table; asserted to decode back to the JSON
//!   exactly. The client loads the .bin; the JSON stays for the tools.
//! - atlas-v2-national.json (P3.1; only when the v1 input has `national`)
//! - atlas-v2-national-trains.json (P2.2 data source; only when the v1 input
//!   has `national_trains`)
//! - atlas-v2-national-entries.json (P3.3; with the national trains file)
//! - atlas-v2-national-{index,entries,trains}.bin: the three national files
//!   as compact streams (`crfm_pack::national`, docs/PACK_FORMAT.md
//!   "National files"), refused unless they decode back to the JSON (the
//!   trains' `extra_cum` in whole metres). The client loads these.
//!
//! National table (`atlas-v2-national.json`, P3.1): `{fmt, trains, total,
//! by_class}` over the shared file's `sections`, in its (renumbered) order:
//! `total[s]` is the number of distinct trains per day that run over any
//! part of section `s`, every train counted once nationally (not once per
//! origin); `by_class[c][s]` splits it into the 8 class buckets of the flow
//! rows (g, d, c, s, z, t, k, plain), so `sum_c by_class[c][s] == total[s]`.
//! `trains` = distinct trains on at least one section. It carries the same
//! `fmt` as the shared file because its indices are only valid against that
//! file's section numbering. The counting rule is atlas's (`flows.rs`).
//! Optional `cities` (per-city national counts): `{idx, dep, arr,
//! dep_by_class, arr_by_class}`, parallel over the cities with a departure
//! or arrival (`idx` = shared `city_table` index, ascending). `dep` = distinct
//! trains that stop at the city and run on, `arr` = distinct trains that
//! stop there after their first stop: exactly an origin's `outbound` /
//! `inbound`. The 8 class rows sum to `dep` / `arr`.
//!
//! National trains (`atlas-v2-national-trains.json`, P2.2 data source for
//! the national animation A): `{fmt, n_sec, n_thr, paths, stop_pos, chords,
//! extra}`, the out-tables per-train shape over the whole run:
//! - `paths[t]` (t = train_table index, the `schedules` key): the train's
//!   whole path, first stop to terminus, in the out-tables encoding and the
//!   shared file's renumbered section ids; `[]` for a train outside the
//!   national set. The set and the legs are the national table's (every
//!   train calling at a selected city; its legs are the union of its
//!   outbound and inbound legs), so recounting distinct trains per section
//!   from these paths gives `atlas-v2-national.json` exactly.
//! - The path is a head (legs before the train's first selected-city
//!   departure) followed verbatim by its out-tables `paths[t]`: the whole
//!   path ends with exactly that row, and a train with no outbound row is
//!   all head. Ids `>= n_sec` are throats `id - n_sec` of the shared file
//!   (`n_thr` of them); ids `>= n_sec + n_thr` are `extra[id - n_sec -
//!   n_thr]`: geometry-only pieces (polylines like `throats`) for track that
//!   only a head runs over and no shared section or throat carries.
//! - `stop_pos[t]`: one entry per stop after the first (`schedules[t][1..]`),
//!   entries before that stop, as out-tables `stop_pos` with the boarding
//!   stop = the first stop; the terminus sits at the path length.
//! - `chords`: `[[t, legs]]`, legs `[stop, s0, s1]` in whole-path positions.
//! - `on_sec`: `[[id, s]]`, sorted by id: geometry-only ids (throat or
//!   extra) that lie on flow section `s`. Sections are cut where per-city
//!   counts change, so a head can join one mid-way (at a junction with
//!   track no selected city's outbound train runs over); the stretch it
//!   covers is such a piece, and the train counts on `s` (counting only:
//!   the geometry is the piece's own).
//!
//! `n_sec` / `n_thr` / `fmt` must match the shared file.
//!
//! National index (`atlas-v2-national-index.json`, with `national.cities`):
//! `{fmt, n_sec, n_train, hour, dist_km, dist_mi, dur, secs, dep, arr}`, every
//! array one row per `shared.train_table` train. `hour` / `dist_km` /
//! `dist_mi` / `dur` are the origin view's filter bins taken over the train's
//! whole run (`flows::NationalIndex`; -1 = unknown). `secs[t]` = the
//! train's distinct national section ids, `dep[t]` / `arr[t]` its distinct
//! departure / arrival city_table ids (cities of `national.cities`), each
//! ascending and delta-coded (first id, then gaps). Selecting trains and
//! summing their rows gives flows and city counts under any filter; with
//! every train selected: `total`, `cities.dep`, `cities.arr` exactly.
//! Optional `dep_min` / `arr_min` (absent in older packs): per train, aligned
//! with its `dep` / `arr` ids (so NOT delta-coded and not time-ordered), the
//! minute of day 0..1439 (clock minute mod 1440, as `national-entries`) of
//! the train's departure from / arrival at that city, at the stop that
//! defines the membership (`flows::departs_from` / `arrives_at`). Counting
//! the events with minute <= t per city gives the city's dep + arr by t;
//! all of them (t = 1439) are `cities.dep` + `cities.arr`.
//!
//! National entries (`atlas-v2-national-entries.json`, P3.3 A+B; written
//! with the national trains file): `{fmt, n_sec, trains, ticks_per_min,
//! by_class}`. `by_class[c][s]` (class buckets as `atlas-v2-national`) is
//! the sorted list of the minutes of day at which each national train of
//! class `c` first reaches section `s` (its first path entry on `s`, an
//! `on_sec` piece included), in ticks of `1 / ticks_per_min` minute, in
//! `[0, 1440 * ticks_per_min)`. The minute is the client animation's
//! (`entries.rs`: same distance space, stop times, dwell, linear legs), taken mod
//! 1440 (D7 wrap) and rounded up to the tick. So `by_class[c][s].len()` is
//! `atlas-v2-national`'s `by_class[c][s]`, and "trains entered by minute m
//! under classes C" is `sum_{c in C} upper_bound(by_class[c][s], m *
//! ticks_per_min)`.
//!
//! Geometry facts (T2, `crfm_pack::facts`; the client reads them instead of
//! deriving them, docs/PACK_FORMAT.md):
//! - lengths `sec_step_m[s]` / `thr_step_m[t]` (`atlas-v2-lengths.json`,
//!   `{fmt, throats, sec_step_m, thr_step_m}`): per section / throat, the
//!   cumulative track length at each of its points (one per point, the first
//!   0), on the points as the client decodes them, rounded to whole metres
//!   and stored as the step from the point before (`facts::steps_m`); the
//!   client's running sum / 1000 is the animation's distance space in km.
//! - shared `class_buckets`: the 8 class bucket names in index order
//!   (`Country::class_buckets`), the order of `ci` and of the flow rows'
//!   class columns.
//! - shared `ferry`: `{sections, in_sections, network}`, each a list of
//!   `[index, k...]` for the polylines that are the Qiongzhou Strait ferry
//!   corridor (`Country::ferry`), where step `k` (point `k - 1` to `k`) is the
//!   water leg.
//! - national trains `extra_cum[e]`: the same lengths for the extra pieces,
//!   as full-precision cumulative km (not rounded).
//! - out-map origin `crow_km` / in-map origin `in_crow_km`: `[[city, km]]`,
//!   ascending by city, the crow-flies km between the origin and each city
//!   that has a train row without a known km (`km <= 0`); the row's distance
//!   for the distance filter and histogram. Empty for most origins.
//!
//! After writing, the packer verifies v2 against v1 by reconstructing the
//! v1 rows from the v2 arrays (inverse mapping) and comparing every field,
//! plus a geometry check (same point counts, coordinates within half a
//! 1e4 step). Any mismatch aborts with a nonzero exit.

use analyze_rs::country::{China, Country};
use analyze_rs::entries;
use analyze_rs::polyline::{decode_ints, encode_ints};
use anyhow::{Context, Result};
use clap::Parser;
use crfm_pack::facts;
use crfm_pack::flows;
use crfm_pack::geomcodec;
use crfm_pack::national;
use crfm_pack::pack::{write_with_br, DATA_FMT};
use crfm_pack::provenance;
use crfm_pack::{tables, timetable};
use serde_json::{json, Map, Value};
use std::path::PathBuf;

fn mins(s: &str) -> i64 {
    let (h, m) = s.split_once(':').expect("HH:MM time");
    h.parse::<i64>().unwrap() * 60 + m.parse::<i64>().unwrap()
}

fn hhmm(mins: i64) -> String {
    format!("{:02}:{:02}", mins / 60, mins % 60)
}

/// Re-encode a 1e5 polyline at 1e4 precision.
fn requant(s: &str) -> String {
    let pts = decode_ints(s);
    // China coordinates are positive, so (v + 5) / 10 rounds to nearest.
    let q: Vec<[i64; 2]> = pts
        .iter()
        .map(|p| [(p[0] + 5) / 10, (p[1] + 5) / 10])
        .collect();
    encode_ints(&q)
}

fn get<'a>(v: &'a Value, key: &str) -> &'a Value {
    v.get(key).unwrap_or_else(|| panic!("missing key {key}"))
}

fn arr(v: &Value) -> &Vec<Value> {
    v.as_array().expect("array")
}

fn obj(v: &Value) -> &Map<String, Value> {
    v.as_object().expect("object")
}

fn pack_dep(r: &Value) -> Value {
    json!([
        get(r, "t"),
        get(r, "fs"),
        mins(get(r, "dep").as_str().unwrap()),
        get(r, "ts"),
        get(r, "tc"),
        mins(get(r, "arr").as_str().unwrap()),
        get(r, "dur"),
        get(r, "stops"),
        get(r, "km"),
    ])
}

fn pack_arr(r: &Value) -> Value {
    json!([
        get(r, "t"),
        get(r, "fs"),
        get(r, "fc"),
        mins(get(r, "dep").as_str().unwrap()),
        get(r, "ts"),
        mins(get(r, "arr").as_str().unwrap()),
        get(r, "dur"),
        get(r, "stops"),
        get(r, "km"),
    ])
}

fn pack_calls(cells: &Value, in_: bool) -> Value {
    let mut out = Vec::new();
    for cell in arr(cells) {
        let mut rows = Vec::new();
        for r in arr(cell) {
            let a = arr(r);
            let mut row = vec![
                a[0].clone(),
                json!(mins(a[1].as_str().unwrap())),
                json!(mins(a[2].as_str().unwrap())),
                a[3].clone(),
                a[4].clone(),
            ];
            if in_ {
                row.push(a[5].clone());
                row.push(a[6].clone());
            } else {
                row.push(a[5].clone());
            }
            rows.push(Value::Array(row));
        }
        out.push(Value::Array(rows));
    }
    Value::Array(out)
}

fn pack_origin(o: &Value) -> Value {
    let mut chords = Vec::new();
    for c in arr(get(o, "chords")) {
        chords.push(json!({
            "a": get(c, "a"), "b": get(c, "b"), "n": get(c, "n"),
            "g": requant(get(c, "g").as_str().unwrap()),
        }));
    }
    json!({
        "zh": get(o, "zh"), "en": get(o, "en"), "pt": get(o, "pt"),
        "outbound": get(o, "outbound"), "inbound": get(o, "inbound"),
        "fully_tracked": get(o, "fully_tracked"),
        "dests": get(o, "dests"), "srcs": get(o, "srcs"),
        "calls": pack_calls(get(o, "calls"), false),
        "in_calls": pack_calls(get(o, "in_calls"), true),
        "flows": get(o, "flows"), "in_flows": get(o, "in_flows"),
        "chords": chords,
        "deps": arr(get(o, "deps")).iter().map(pack_dep).collect::<Vec<_>>(),
        "arrs": arr(get(o, "arrs")).iter().map(pack_arr).collect::<Vec<_>>(),
        "dep_secs": get(o, "dep_secs"),
        "dep_chord_legs": get(o, "dep_chord_legs"),
        "dep_stop_pos": get(o, "dep_stop_pos"),
        "arr_secs": get(o, "arr_secs"),
        "arr_chord_legs": get(o, "arr_chord_legs"),
    })
}

fn is_hsr(s: &Value) -> bool {
    s.get("h").and_then(Value::as_u64).unwrap_or(0) != 0
}

fn pack_sections(secs: &Value) -> Value {
    Value::Array(
        arr(secs)
            .iter()
            .map(|s| {
                let mut o = json!({ "g": requant(get(s, "g").as_str().unwrap()) });
                if is_hsr(s) {
                    o["h"] = json!(1);
                }
                if let Some(l) = s.get("l") {
                    o["l"] = l.clone();
                }
                if let Some(v) = s.get("v") {
                    o["v"] = v.clone();
                }
                o
            })
            .collect(),
    )
}

// ---------------- verification: reconstruct v1 rows from v2 ----------------

fn unpack_dep(a: &[Value]) -> Value {
    json!({
        "t": a[0], "fs": a[1], "dep": hhmm(a[2].as_i64().unwrap()),
        "ts": a[3], "tc": a[4], "arr": hhmm(a[5].as_i64().unwrap()),
        "dur": a[6], "stops": a[7], "km": a[8],
    })
}

fn unpack_arr(a: &[Value]) -> Value {
    json!({
        "t": a[0], "fs": a[1], "fc": a[2], "dep": hhmm(a[3].as_i64().unwrap()),
        "ts": a[4], "arr": hhmm(a[5].as_i64().unwrap()),
        "dur": a[6], "stops": a[7], "km": a[8],
    })
}

fn strip_set(r: &Value) -> Value {
    let mut m = obj(r).clone();
    m.remove("set");
    Value::Object(m)
}

fn check_geom(v1: &str, v2: &str) -> Result<(), String> {
    let a = decode_ints(v1);
    let b = decode_ints(v2);
    if a.len() != b.len() {
        return Err(format!("point count {} vs {}", a.len(), b.len()));
    }
    for (p, q) in a.iter().zip(b.iter()) {
        // v2 point q is in 1e4 units; compare at 1e5 scale.
        if (p[0] - q[0] * 10).abs() > 6 || (p[1] - q[1] * 10).abs() > 6 {
            return Err(format!("coord drift {p:?} vs {q:?}"));
        }
    }
    Ok(())
}

fn verify(v1: &Value, v2: &Value) -> Result<(), String> {
    for key in ["city_table", "station_table", "train_table"] {
        if get(v1, key) != get(v2, key) {
            return Err(format!("{key} changed"));
        }
    }
    for key in ["sections", "in_sections"] {
        let (a, b) = (arr(get(v1, key)), arr(get(v2, key)));
        if a.len() != b.len() {
            return Err(format!("{key} count"));
        }
        for (s1, s2) in a.iter().zip(b.iter()) {
            check_geom(
                get(s1, "g").as_str().unwrap(),
                get(s2, "g").as_str().unwrap(),
            )?;
            if is_hsr(s1) != is_hsr(s2) {
                return Err(format!("{key} hsr flag mismatch"));
            }
            if s1.get("l") != s2.get("l") || s1.get("v") != s2.get("v") {
                return Err(format!("{key} line names / speeds mismatch"));
            }
        }
    }
    for key in ["network", "throats"] {
        let (a, b) = (arr(get(v1, key)), arr(get(v2, key)));
        if a.len() != b.len() {
            return Err(format!("{key} count"));
        }
        for (s1, s2) in a.iter().zip(b.iter()) {
            check_geom(s1.as_str().unwrap(), s2.as_str().unwrap())?;
        }
    }
    let (o1s, o2s) = (arr(get(v1, "origins")), arr(get(v2, "origins")));
    if o1s.len() != o2s.len() {
        return Err("origin count".into());
    }
    for (o1, o2) in o1s.iter().zip(o2s.iter()) {
        for key in [
            "zh",
            "en",
            "pt",
            "outbound",
            "inbound",
            "fully_tracked",
            "dests",
            "srcs",
            "flows",
            "in_flows",
            "dep_secs",
            "dep_chord_legs",
            "dep_stop_pos",
            "arr_secs",
            "arr_chord_legs",
        ] {
            if get(o1, key) != get(o2, key) {
                return Err(format!("origin {} key {key}", get(o1, "zh")));
            }
        }
        for (d1, d2) in arr(get(o1, "deps")).iter().zip(arr(get(o2, "deps")).iter()) {
            if strip_set(d1) != unpack_dep(arr(d2)) {
                return Err(format!("dep mismatch in {}", get(o1, "zh")));
            }
        }
        for (d1, d2) in arr(get(o1, "arrs")).iter().zip(arr(get(o2, "arrs")).iter()) {
            if strip_set(d1) != unpack_arr(arr(d2)) {
                return Err(format!("arr mismatch in {}", get(o1, "zh")));
            }
        }
        for (cells1, cells2, in_) in [
            (get(o1, "calls"), get(o2, "calls"), false),
            (get(o1, "in_calls"), get(o2, "in_calls"), true),
        ] {
            for (c1, c2) in arr(cells1).iter().zip(arr(cells2).iter()) {
                for (r1, r2) in arr(c1).iter().zip(arr(c2).iter()) {
                    let (a1, a2) = (arr(r1), arr(r2));
                    let mut e = vec![
                        a2[0].clone(),
                        json!(hhmm(a2[1].as_i64().unwrap())),
                        json!(hhmm(a2[2].as_i64().unwrap())),
                        a2[3].clone(),
                        a2[4].clone(),
                    ];
                    if in_ {
                        e.push(a2[5].clone());
                        e.push(a2[6].clone());
                    } else {
                        e.push(a2[5].clone());
                    }
                    if *a1 != e {
                        return Err(format!("call mismatch in {}", get(o1, "zh")));
                    }
                }
            }
        }
        for (c1, c2) in arr(get(o1, "chords"))
            .iter()
            .zip(arr(get(o2, "chords")).iter())
        {
            for key in ["a", "b", "n"] {
                if get(c1, key) != get(c2, key) {
                    return Err("chord field".into());
                }
            }
            check_geom(
                get(c1, "g").as_str().unwrap(),
                get(c2, "g").as_str().unwrap(),
            )?;
        }
    }
    Ok(())
}

// ------- fmt 6: renumbering (O15) + path dedupe (O6) + throats (O1) -------

/// Which per-direction fields to pack.
struct Dir {
    out: bool,
    rows: &'static str,
    secs: &'static str,
    chords: &'static str,
}

const OUT: Dir = Dir {
    out: true,
    rows: "deps",
    secs: "dep_secs",
    chords: "dep_chord_legs",
};
const IN: Dir = Dir {
    out: false,
    rows: "arrs",
    secs: "arr_secs",
    chords: "arr_chord_legs",
};

fn ints(v: &Value) -> Vec<i64> {
    arr(v).iter().map(|x| x.as_i64().unwrap()).collect()
}

/// Section ids go through `perm`; throat entries (`>= perm.len()`, O1) keep
/// their id.
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_possible_wrap,
    clippy::cast_sign_loss,
    reason = "signed path entries (`!id` when reversed) and their permuted ids are indices far below 2^31; the exact casts are the pack bytes"
)]
fn remap(v: i64, perm: &[usize]) -> i64 {
    if (if v >= 0 { v } else { !v }) as usize >= perm.len() {
        v
    } else if v >= 0 {
        perm[v as usize] as i64
    } else {
        !(perm[(!v) as usize] as i64)
    }
}

/// Old section id -> new id, "long paths first" (see the header).
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a signed path entry's id (`!id` when reversed) is a non-negative section index"
)]
fn renumber(origins: &[Value], d: &Dir, secs: &[Value]) -> Vec<usize> {
    let n_secs = secs.len();
    let mut best: Vec<(i64, Vec<i64>)> = Vec::new(); // first-seen train order
    let mut at: std::collections::HashMap<i64, usize> = std::collections::HashMap::new();
    for o in origins {
        for (row, path) in arr(get(o, d.rows)).iter().zip(arr(get(o, d.secs))) {
            let (t, path) = (arr(row)[0].as_i64().unwrap(), ints(path));
            match at.get(&t) {
                None => {
                    at.insert(t, best.len());
                    best.push((t, path));
                }
                Some(&i) if path.len() > best[i].1.len() => best[i].1 = path,
                _ => {}
            }
        }
    }
    best.sort_by_key(|(_, p)| std::cmp::Reverse(p.len())); // stable
    let mut seen = vec![false; n_secs];
    let mut order = Vec::with_capacity(n_secs);
    for (_, p) in &best {
        for &v in p {
            let s = if v >= 0 { v } else { !v } as usize;
            if s < n_secs && !seen[s] {
                seen[s] = true;
                order.push(s);
            }
        }
    }
    // sections on no path (none expected): by polyline, so the order never
    // depends on the build's section numbering
    let mut rest: Vec<usize> = (0..n_secs).filter(|&s| !seen[s]).collect();
    rest.sort_by(|&x, &y| (get(&secs[x], "g").as_str(), x).cmp(&(get(&secs[y], "g").as_str(), y)));
    order.extend(rest);
    let mut perm = vec![0usize; n_secs];
    for (new, &old) in order.iter().enumerate() {
        perm[old] = new;
    }
    perm
}

/// Sort map flow rows by (new) section id and delta-encode column 0.
#[expect(
    clippy::cast_possible_truncation,
    reason = "section indices read from the atlas JSON are far below 2^31"
)]
fn pack_flows(rows: &Value, perm: &[usize]) -> Value {
    let mut r: Vec<Vec<Value>> = arr(rows)
        .iter()
        .map(|f| {
            let mut f = arr(f).clone();
            f[0] = json!(perm[f[0].as_u64().unwrap() as usize]);
            f
        })
        .collect();
    r.sort_by_key(|f| f[0].as_u64().unwrap());
    let mut prev = 0u64;
    for f in &mut r {
        let id = f[0].as_u64().unwrap();
        f[0] = json!(id - prev);
        prev = id;
    }
    Value::Array(r.into_iter().map(Value::Array).collect())
}

/// Rebuild one row's chord legs from the train's full-path legs.
fn row_legs(full: &[Vec<i64>], d: &Dir, off: i64, len: i64) -> Vec<Vec<i64>> {
    full.iter()
        .filter(|l| if d.out { l[1] >= off } else { l[2] <= len })
        .map(|l| {
            if d.out {
                vec![l[0], l[1] - off, l[2] - off]
            } else {
                l.clone()
            }
        })
        .collect()
}

/// A train's full path, stop positions and chord legs (raw old ids).
type FullPath = (Vec<i64>, Vec<i64>, Vec<Vec<i64>>);

/// Dedupe one direction's per-row paths into per-train tables. Returns
/// (paths, stop_pos (out only), chords, per-origin offsets/lengths); ids are
/// remapped through `perm`. Every row is asserted to be the exact slice.
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_possible_wrap,
    clippy::cast_sign_loss,
    reason = "train indices, path offsets and lengths are non-negative and far below 2^31; the exact casts are the pack bytes"
)]
fn pack_paths(
    origins: &[Value],
    d: &Dir,
    n_trains: usize,
    perm: &[usize],
) -> (Vec<Value>, Vec<Value>, Vec<Value>, Vec<Value>) {
    // The longest row per train is its full path.
    let mut full: Vec<Option<(usize, usize)>> = vec![None; n_trains];
    for (oi, o) in origins.iter().enumerate() {
        for (ri, (row, path)) in arr(get(o, d.rows))
            .iter()
            .zip(arr(get(o, d.secs)))
            .enumerate()
        {
            let t = arr(row)[0].as_u64().unwrap() as usize;
            let l = arr(path).len();
            if full[t].is_none_or(|(fo, fr)| l > arr(&get(&origins[fo], d.secs)[fr]).len()) {
                full[t] = Some((oi, ri));
            }
        }
    }
    let at = |(oi, ri): (usize, usize), key: &str| get(&origins[oi], key)[ri].clone();
    let mut paths = Vec::new();
    let mut stop_pos = Vec::new();
    let mut chords = Vec::new();
    let mut fulls: Vec<FullPath> = Vec::new();
    for (t, f) in full.iter().enumerate() {
        let Some(f) = *f else {
            fulls.push(Default::default());
            paths.push(json!([]));
            stop_pos.push(json!([]));
            continue;
        };
        let p = ints(&at(f, d.secs));
        let sp = if d.out {
            ints(&at(f, "dep_stop_pos"))
        } else {
            vec![]
        };
        let ch: Vec<Vec<i64>> = arr(&at(f, d.chords)).iter().map(ints).collect();
        paths.push(json!(p.iter().map(|&v| remap(v, perm)).collect::<Vec<_>>()));
        stop_pos.push(json!(sp));
        if !ch.is_empty() {
            chords.push(json!([t, ch]));
        }
        fulls.push((p, sp, ch));
    }
    let mut per_origin = Vec::new();
    for (oi, o) in origins.iter().enumerate() {
        let mut marks = Vec::new();
        for (ri, row) in arr(get(o, d.rows)).iter().enumerate() {
            let t = arr(row)[0].as_u64().unwrap() as usize;
            let (fp, fsp, fch) = &fulls[t];
            let p = ints(&get(o, d.secs)[ri]);
            let (off, len) = if d.out {
                ((fp.len() - p.len()) as i64, p.len() as i64)
            } else {
                (0, p.len() as i64)
            };
            let slice = if d.out {
                &fp[off as usize..]
            } else {
                &fp[..p.len()]
            };
            assert!(
                slice == &p[..],
                "{} row {oi}/{ri}: path is not a clean slice of train {t}'s full path",
                d.rows
            );
            let legs: Vec<Vec<i64>> = arr(&get(o, d.chords)[ri]).iter().map(ints).collect();
            assert_eq!(
                row_legs(fch, d, off, len),
                legs,
                "{} row {oi}/{ri}: chord legs",
                d.rows
            );
            if d.out {
                let n = arr(row)[7].as_u64().unwrap() as usize;
                let want = ints(&get(o, "dep_stop_pos")[ri]);
                let got: Vec<i64> = fsp[fsp.len() - n..].iter().map(|x| x - off).collect();
                assert_eq!(got, want, "dep row {oi}/{ri}: stop positions");
                marks.push(json!(off));
            } else {
                marks.push(json!(len));
            }
        }
        per_origin.push(Value::Array(marks));
    }
    (paths, stop_pos, chords, per_origin)
}

/// Ascending ids as first value then gaps (empty stays empty).
fn delta(mut v: Vec<i64>) -> Vec<i64> {
    v.sort_unstable();
    v.dedup();
    let mut prev = 0;
    for x in &mut v {
        let cur = *x;
        *x = cur - prev;
        prev = cur;
    }
    v
}

/// The per-train national index (`atlas-v2-national-index.json`, see the
/// header): the v1 `national_index` with section ids in the shared file's
/// order. Per train `secs` / `dep` / `arr` are ascending and delta-coded.
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_possible_wrap,
    clippy::cast_sign_loss,
    reason = "section indices are non-negative and far below 2^31; the exact casts are the pack bytes"
)]
fn pack_national_index(ix: &Value, perm: &[usize], n_trains: usize) -> Value {
    let n = ix["hour"].as_array().map_or(0, std::vec::Vec::len);
    assert_eq!(n, n_trains, "national index: one row per train_table train");
    let secs: Vec<Vec<i64>> = arr(get(ix, "secs"))
        .iter()
        .map(|r| {
            delta(
                ints(r)
                    .into_iter()
                    .map(|s| perm[s as usize] as i64)
                    .collect(),
            )
        })
        .collect();
    let lists =
        |k: &str| -> Vec<Vec<i64>> { arr(get(ix, k)).iter().map(|r| delta(ints(r))).collect() };
    let mut out = json!({
        "fmt": DATA_FMT,
        "n_sec": perm.len(),
        "n_train": n,
        "hour": get(ix, "hour"),
        "dist_km": get(ix, "dist_km"),
        "dist_mi": get(ix, "dist_mi"),
        "dur": get(ix, "dur"),
        "secs": secs,
        "dep": lists("dep"),
        "arr": lists("arr"),
    });
    for k in ["dep_min", "arr_min"] {
        if let Some(v) = ix.get(k) {
            out[k] = v.clone();
        }
    }
    out
}

/// The national table in the shared file's section order (see the header).
/// Asserts the arrays are section-parallel and the classes sum to the total.
fn pack_national(nat: &Value, perm: &[usize]) -> Value {
    let reorder = |v: &Value| -> Vec<i64> {
        let old = ints(v);
        assert_eq!(
            old.len(),
            perm.len(),
            "national arrays must be section-parallel"
        );
        let mut out = vec![0i64; perm.len()];
        for (o, &n) in old.iter().zip(perm) {
            out[n] = *o;
        }
        out
    };
    let total = reorder(get(nat, "total"));
    let by_class: Vec<Vec<i64>> = arr(get(nat, "by_class")).iter().map(reorder).collect();
    assert_eq!(by_class.len(), 8, "national by_class: 8 class buckets");
    for (s, &t) in total.iter().enumerate() {
        let sum: i64 = by_class.iter().map(|c| c[s]).sum();
        assert_eq!(
            sum, t,
            "national section {s}: classes sum to {sum}, total {t}"
        );
    }
    let mut out = json!({ "fmt": DATA_FMT, "trains": get(nat, "trains"), "total": total, "by_class": by_class });
    // per-city counts are indexed by city_table, which packing leaves alone
    if let Some(c) = nat
        .get("cities")
        .filter(|c| !get(c, "idx").is_null() && !arr(get(c, "idx")).is_empty())
    {
        out["cities"] = c.clone();
    }
    out
}

/// The national trains in the shared file's section order (see the
/// header). Asserts that every train with an out-tables path ends with it:
/// path, stop positions and chord legs (`op` / `osp` / `och`, already
/// remapped, as `pack_paths` returns them).
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_possible_wrap,
    clippy::cast_sign_loss,
    reason = "train and section indices and path offsets are non-negative and far below 2^31; the exact casts are the pack bytes"
)]
fn pack_national_trains(
    nt: &Value,
    perm: &[usize],
    n_thr: usize,
    op: &[Value],
    osp: &[Value],
    och: &[Value],
) -> Value {
    let paths: Vec<Vec<i64>> = arr(get(nt, "paths"))
        .iter()
        .map(|p| ints(p).into_iter().map(|v| remap(v, perm)).collect())
        .collect();
    let stop_pos: Vec<Vec<i64>> = arr(get(nt, "stop_pos")).iter().map(ints).collect();
    let chords: std::collections::BTreeMap<usize, Vec<Vec<i64>>> = arr(get(nt, "chords"))
        .iter()
        .map(|c| {
            let c = arr(c);
            (
                c[0].as_u64().unwrap() as usize,
                arr(&c[1]).iter().map(ints).collect(),
            )
        })
        .collect();
    let out_chords: std::collections::HashMap<usize, Vec<Vec<i64>>> = och
        .iter()
        .map(|c| {
            let c = arr(c);
            (
                c[0].as_u64().unwrap() as usize,
                arr(&c[1]).iter().map(ints).collect(),
            )
        })
        .collect();
    assert_eq!(paths.len(), op.len(), "national trains: one path per train");
    assert_eq!(
        stop_pos.len(),
        op.len(),
        "national trains: one stop list per train"
    );
    for t in 0..op.len() {
        let o = ints(&op[t]);
        if o.is_empty() {
            continue;
        }
        let (w, sp) = (&paths[t], &stop_pos[t]);
        assert!(
            w.ends_with(&o),
            "national train {t}: whole path does not end with its out-tables path"
        );
        let off = (w.len() - o.len()) as i64;
        let osp_t = ints(&osp[t]);
        let tail: Vec<i64> = sp[sp.len() - osp_t.len()..]
            .iter()
            .map(|p| p - off)
            .collect();
        assert_eq!(
            tail, osp_t,
            "national train {t}: stop positions of the out part"
        );
        let tail_legs: Vec<Vec<i64>> = chords
            .get(&t)
            .into_iter()
            .flatten()
            .filter(|l| l[1] >= off)
            .map(|l| vec![l[0], l[1] - off, l[2] - off])
            .collect();
        let want = out_chords.get(&t).cloned().unwrap_or_default();
        assert_eq!(
            tail_legs, want,
            "national train {t}: chord legs of the out part"
        );
    }
    let chords: Vec<Value> = chords.into_iter().map(|(t, l)| json!([t, l])).collect();
    let extra: Value = arr(get(nt, "extra"))
        .iter()
        .map(|s| json!(requant(s.as_str().unwrap())))
        .collect();
    let on_sec: Vec<Value> = arr(get(nt, "on_sec"))
        .iter()
        .map(|r| {
            let r = ints(r);
            json!([r[0], perm[r[1] as usize]])
        })
        .collect();
    json!({
        "fmt": DATA_FMT,
        "n_sec": perm.len(),
        "n_thr": n_thr,
        "paths": paths,
        "stop_pos": stop_pos,
        "chords": chords,
        "extra": extra,
        "on_sec": on_sec,
        "extra_cum": cum_lists(&extra),
    })
}

/// Entry ticks per minute in the national entries file.
const ENTRY_TICKS_PER_MIN: u32 = 10;

/// The national entries file (see the header) from the packed shared file
/// and national trains.
/// Also returns each train's `(section, tick)` in first-reach order (the
/// compact entries file stores those).
fn pack_national_entries(
    shared: &Value,
    nt: &Value,
    schedules: &Value,
) -> (Value, Vec<Vec<(usize, i64)>>) {
    let trains = entries::from_pack(shared, nt, schedules, &China);
    let n_sec = arr(get(shared, "sections")).len();
    let by_class = entries::by_class(&trains, n_sec, ENTRY_TICKS_PER_MIN);
    let mut ticks = vec![Vec::new(); arr(get(nt, "paths")).len()];
    for tr in &trains {
        ticks[tr.t] = tr
            .entries
            .iter()
            .map(|&(s, _, a)| (s, i64::from(entries::day_tick(a, ENTRY_TICKS_PER_MIN))))
            .collect();
    }
    let v = json!({
        "fmt": DATA_FMT,
        "n_sec": n_sec,
        "trains": trains.iter().filter(|t| !t.entries.is_empty()).count(),
        "ticks_per_min": ENTRY_TICKS_PER_MIN,
        "by_class": by_class,
    });
    (v, ticks)
}

/// The compact national files (`crfm_pack::national`): index, entries and
/// trains, each refused unless it decodes back to its JSON (the trains'
/// `extra_cum` rounded to whole metres, the approved exception).
fn national_twins(
    by_name: &[(&str, Value)],
    ticks: &[Vec<(usize, i64)>],
) -> Result<Vec<(&'static str, Vec<u8>)>> {
    let file = |n: &str| {
        by_name
            .iter()
            .find(|(name, _)| *name == n)
            .map(|(_, v)| v)
            .with_context(|| format!("{n} was not built"))
    };
    let (shared, sch) = (
        file("atlas-v2-shared.json")?,
        file("atlas-v2-schedules.json")?,
    );
    let (ix, nt) = (
        file("atlas-v2-national-index.json")?,
        file("atlas-v2-national-trains.json")?,
    );
    let en = file("atlas-v2-national-entries.json")?;
    let e = anyhow::Error::msg;
    let tt = national::Timetable::from_json(&sch["schedules"]).map_err(e)?;
    let cities = national::station_cities(shared).map_err(e)?;
    let ci: Vec<usize> = arr(get(shared, "train_table"))
        .iter()
        .map(|r| {
            r["ci"]
                .as_u64()
                .and_then(|c| usize::try_from(c).ok())
                .context("a train without ci")
        })
        .collect::<Result<_>>()?;
    let text = |v: &Value| serde_json::to_string(v).map_err(anyhow::Error::from);
    let ib = national::encode_index(ix, nt, &tt, &cities)
        .map_err(e)
        .context("atlas-v2-national-index.bin")?;
    let back = national::decode_index(&ib, &tt, &cities).map_err(e)?;
    anyhow::ensure!(
        text(&back.json)? == text(ix)?,
        "atlas-v2-national-index.bin: does not decode back to its JSON"
    );
    let eb = national::encode_entries(en, ticks, &back.order, &tt, &ci)
        .map_err(e)
        .context("atlas-v2-national-entries.bin")?;
    let ent = national::decode_entries(&eb, &back.order, &tt, &ci).map_err(e)?;
    anyhow::ensure!(
        text(&ent)? == text(en)?,
        "atlas-v2-national-entries.bin: does not decode back to its JSON"
    );
    let tb = national::encode_trains(nt, &tt)
        .map_err(e)
        .context("atlas-v2-national-trains.bin")?;
    let trn = national::decode_trains(&tb, &tt).map_err(e)?;
    anyhow::ensure!(
        text(&trn)? == text(&national::round_extra_cum(nt).map_err(e)?)?,
        "atlas-v2-national-trains.bin: does not decode back to its JSON"
    );
    println!("national files: PASS (index, entries and trains decode back to their JSON; extra_cum in whole metres)");
    Ok(vec![
        ("atlas-v2-national-index.bin", ib),
        ("atlas-v2-national-entries.bin", eb),
        ("atlas-v2-national-trains.bin", tb),
    ])
}

/// The polyline strings of a list of `g` objects (`sections`) or plain strings.
fn polys(v: &Value) -> Vec<&str> {
    arr(v)
        .iter()
        .map(|s| s.get("g").unwrap_or(s).as_str().expect("polyline string"))
        .collect()
}

/// Cumulative track km per point of each polyline (`facts::cum_km`).
fn cum_lists(v: &Value) -> Value {
    json!(polys(v).into_iter().map(facts::cum_km).collect::<Vec<_>>())
}

/// The same lengths as whole-metre steps per polyline (`facts::steps_m`),
/// the lengths file's form.
fn step_lists(v: &Value) -> Value {
    json!(polys(v)
        .into_iter()
        .map(|g| facts::steps_m(&facts::cum_km(g)))
        .collect::<Vec<_>>())
}

/// The geometry facts of the packed shared file (see the header). Moves the
/// throats out of shared and returns the lengths file (`throats`,
/// `sec_step_m`, `thr_step_m`), which ships on its own.
fn add_geometry_facts(shared: &mut Value) -> Value {
    let strait = China.ferry();
    let ferry = json!({
        "sections": strait.split(&polys(get(shared, "sections"))),
        "in_sections": strait.split(&polys(get(shared, "in_sections"))),
        "network": strait.split(&polys(get(shared, "network"))),
    });
    let sec_step_m = step_lists(get(shared, "sections"));
    let thr_step_m = step_lists(get(shared, "throats"));
    let m = shared.as_object_mut().unwrap();
    m.insert("class_buckets".into(), json!(China.class_buckets()));
    m.insert("ferry".into(), ferry);
    let throats = m.shift_remove("throats").unwrap();
    json!({ "fmt": DATA_FMT, "throats": throats, "sec_step_m": sec_step_m, "thr_step_m": thr_step_m })
}

/// `[[city, km]]` (ascending city) for the cities of `rows` (positional
/// dep / arr rows, km at index 8, city at `city_col`) with a row whose km is
/// not positive: the crow-flies km between `pt` and the city, measured from
/// the origin when `from_origin`, else towards it (the client's operand order).
#[expect(
    clippy::cast_possible_truncation,
    reason = "city indices read from the atlas JSON are far below 2^31"
)]
fn crow_km(
    rows: &Value,
    city_col: usize,
    pt: [f64; 2],
    cities: &[Value],
    from_origin: bool,
) -> Value {
    let pt_of = |v: &Value| [v[0].as_f64().unwrap(), v[1].as_f64().unwrap()];
    let mut ids: Vec<usize> = arr(rows)
        .iter()
        .filter(|r| r[8].as_f64().unwrap() <= 0.0) // km is an integer, -1 when unknown
        .map(|r| r[city_col].as_u64().unwrap() as usize)
        .collect();
    ids.sort_unstable();
    ids.dedup();
    let rows: Vec<Value> = ids
        .into_iter()
        .map(|c| {
            let cp = pt_of(get(&cities[c], "pt"));
            let km = if from_origin {
                facts::haversine_km(pt, cp)
            } else {
                facts::haversine_km(cp, pt)
            };
            json!([c, km])
        })
        .collect();
    Value::Array(rows)
}

fn with_fmt(mut m: Map<String, Value>) -> Value {
    m.insert("fmt".into(), json!(DATA_FMT));
    Value::Object(m)
}

/// Pack the v1 flow atlas JSON into the v2 pack files (each also as `.br`).
///
/// The default directory for --in and --out-dir is CRFM_OUTPUT_DIR, else
/// `output` when it exists, else `../output`.
#[derive(Parser)]
#[command(name = "atlaspack")]
struct Args {
    /// The v1 atlas to pack [default: <dir>/china-flow-atlas-data.json].
    #[arg(long = "in", value_name = "PATH")]
    input: Option<String>,
    /// Where to write the pack [default: <dir>].
    #[arg(long, value_name = "DIR")]
    out_dir: Option<String>,
    /// Brotli quality for the `.br` files (0 to 11).
    #[arg(long, default_value_t = 11)]
    quality: u32,
}

fn main() -> Result<()> {
    let args = Args::parse();
    let quality = args.quality;
    let default_out_dir = if let Ok(d) = std::env::var("CRFM_OUTPUT_DIR") {
        d
    } else if PathBuf::from("output").exists() {
        "output".to_string()
    } else {
        "../output".to_string()
    };
    let in_path = args
        .input
        .unwrap_or_else(|| format!("{default_out_dir}/china-flow-atlas-data.json"));
    let out_dir = PathBuf::from(args.out_dir.unwrap_or(default_out_dir));
    std::fs::create_dir_all(&out_dir).with_context(|| format!("creating {}", out_dir.display()))?;
    let v1: Value = serde_json::from_str(
        &std::fs::read_to_string(&in_path).with_context(|| format!("reading {in_path}"))?,
    )
    .with_context(|| format!("parsing {in_path}"))?;

    let shared = json!({
        "city_table": get(&v1, "city_table"),
        "station_table": get(&v1, "station_table"),
        "train_table": get(&v1, "train_table"),
        "sections": pack_sections(get(&v1, "sections")),
        "in_sections": pack_sections(get(&v1, "in_sections")),
        "lines": v1.get("lines").cloned().unwrap_or_else(|| json!([])),
        "network": arr(get(&v1, "network")).iter()
            .map(|s| json!(requant(s.as_str().unwrap()))).collect::<Vec<_>>(),
        "throats": arr(get(&v1, "throats")).iter()
            .map(|s| json!(requant(s.as_str().unwrap()))).collect::<Vec<_>>(),
    });
    let origins: Vec<Value> = arr(get(&v1, "origins")).iter().map(pack_origin).collect();
    let mut combined = shared.clone();
    combined
        .as_object_mut()
        .unwrap()
        .insert("origins".into(), Value::Array(origins.clone()));

    verify(&v1, &combined).expect("v2 verification failed");
    println!("verify: PASS (rows reconstructed identical; geometry within half a 1e4 step)");

    // Five-file split: per direction, map aggregates (what first paint
    // needs) ship separately from the per-train table rows (interaction
    // data). Identity fields ride in out-map, which always loads first,
    // so in-map needs no copy of them.
    let pick = |o: &Value, keys: &[&str]| -> Value {
        let mut m = Map::new();
        for k in keys {
            m.insert((*k).to_string(), get(o, k).clone());
        }
        Value::Object(m)
    };
    let out_map: Vec<Value> = origins
        .iter()
        .map(|o| {
            pick(
                o,
                &[
                    "zh",
                    "en",
                    "pt",
                    "outbound",
                    "inbound",
                    "fully_tracked",
                    "dests",
                    "flows",
                    "chords",
                ],
            )
        })
        .collect();
    let out_tables: Vec<Value> = origins
        .iter()
        .map(|o| {
            pick(
                o,
                &[
                    "deps",
                    "calls",
                    "dep_secs",
                    "dep_chord_legs",
                    "dep_stop_pos",
                ],
            )
        })
        .collect();
    let in_map: Vec<Value> = origins
        .iter()
        .map(|o| pick(o, &["srcs", "in_flows"]))
        .collect();
    let in_tables: Vec<Value> = origins
        .iter()
        .map(|o| pick(o, &["arrs", "in_calls", "arr_secs", "arr_chord_legs"]))
        .collect();
    for (i, o) in origins.iter().enumerate() {
        let mut merged = Map::new();
        for part in [&out_map[i], &out_tables[i], &in_map[i], &in_tables[i]] {
            for (k, v) in obj(part) {
                assert!(merged.insert(k.clone(), v.clone()).is_none(), "dup key {k}");
            }
        }
        assert_eq!(
            Value::Object(merged),
            *o,
            "partition mismatch at origin {i}"
        );
    }
    println!("five-file partition: PASS (all origins reconstruct exactly)");

    // fmt 6: renumber sections per direction, dedupe the per-row paths into
    // per-train tables, sort + delta-encode the map flows.
    let n_trains = arr(get(&v1, "train_table")).len();
    let perm_out = renumber(&origins, &OUT, arr(get(&shared, "sections")));
    let perm_in = renumber(&origins, &IN, arr(get(&shared, "in_sections")));
    let reorder = |secs: &Value, perm: &[usize]| -> Value {
        let mut v = vec![Value::Null; perm.len()];
        for (old, s) in arr(secs).iter().enumerate() {
            v[perm[old]] = s.clone();
        }
        Value::Array(v)
    };
    let mut shared5 = obj(&shared).clone();
    shared5.insert(
        "sections".into(),
        reorder(get(&shared, "sections"), &perm_out),
    );
    shared5.insert(
        "in_sections".into(),
        reorder(get(&shared, "in_sections"), &perm_in),
    );
    let mut shared5 = with_fmt(shared5);
    // Provenance rides along in shared (the client ignores it); v1 files
    // from before the block have none.
    if let Some(b) = v1.get("build") {
        shared5
            .as_object_mut()
            .unwrap()
            .insert("build".into(), b.clone());
    }
    // Train-export builds: the dates `train_table[t].days` indexes.
    if let Some(c) = v1.get("calendar") {
        shared5
            .as_object_mut()
            .unwrap()
            .insert("calendar".into(), c.clone());
        // The footer's source sentence and window: a pack fact (optional).
        let dates: Vec<String> = arr(c)
            .iter()
            .filter_map(|d| d.as_str().map(String::from))
            .collect();
        if let Some(about) = provenance::about_block(&dates, China.timetable_source()) {
            shared5
                .as_object_mut()
                .unwrap()
                .insert("about".into(), about);
        }
    }
    let (op, osp, och, ooff) = pack_paths(&origins, &OUT, n_trains, &perm_out);
    let national_trains = v1.get("national_trains").map(|nt| {
        let n_thr = arr(get(&v1, "throats")).len();
        pack_national_trains(nt, &perm_out, n_thr, &op, &osp, &och)
    });
    let (national_entries, entry_ticks) = national_trains
        .as_ref()
        .map(|nt| pack_national_entries(&shared5, nt, get(&v1, "schedules")))
        .unzip();
    let lengths = add_geometry_facts(&mut shared5);
    let (ip, _, ich, ilen) = pack_paths(&origins, &IN, n_trains, &perm_in);
    let map5 = |maps: &[Value], key: &str, perm: &[usize]| -> Vec<Value> {
        maps.iter()
            .map(|m| {
                let mut m = obj(m).clone();
                if let Some(f) = m.get_mut(key) {
                    *f = pack_flows(f, perm);
                }
                Value::Object(m)
            })
            .collect()
    };
    let mut out_map5 = map5(&out_map, "flows", &perm_out);
    let mut in_map5 = map5(&in_map, "in_flows", &perm_in);
    // The crow-flies distance of rows without a known km (see the header).
    let cities = arr(get(&v1, "city_table"));
    for (i, o) in origins.iter().enumerate() {
        let pt = [
            get(o, "pt")[0].as_f64().unwrap(),
            get(o, "pt")[1].as_f64().unwrap(),
        ];
        let out_crow = crow_km(get(o, "deps"), 4, pt, cities, true);
        let in_crow = crow_km(get(o, "arrs"), 2, pt, cities, false);
        out_map5[i]
            .as_object_mut()
            .unwrap()
            .insert("crow_km".into(), out_crow);
        in_map5[i]
            .as_object_mut()
            .unwrap()
            .insert("in_crow_km".into(), in_crow);
    }
    let tables5 = |tables: &[Value], drop: &[&str], mark: &str, marks: Vec<Value>| -> Vec<Value> {
        tables
            .iter()
            .zip(marks)
            .map(|(t, m)| {
                let mut t = obj(t).clone();
                for k in drop {
                    t.remove(*k);
                }
                t.insert(mark.into(), m);
                Value::Object(t)
            })
            .collect()
    };
    let out_tables5 = tables5(
        &out_tables,
        &["dep_secs", "dep_chord_legs", "dep_stop_pos"],
        "dep_off",
        ooff,
    );
    let in_tables5 = tables5(&in_tables, &["arr_secs", "arr_chord_legs"], "arr_len", ilen);
    println!("fmt 6 pack: PASS (every row is an exact slice of its train's full path)");

    use rayon::prelude::*;

    let mut by_name: Vec<(&str, Value)> = Vec::new();
    by_name.push(("china-flow-atlas-data-v2.json", combined));
    by_name.push(("atlas-v2-shared.json", shared5));
    by_name.push((
        "atlas-v2-out-map.json",
        json!({ "fmt": DATA_FMT, "origins": out_map5 }),
    ));
    by_name.push((
        "atlas-v2-out-tables.json",
        json!({ "fmt": DATA_FMT, "paths": op, "stop_pos": osp, "chords": och, "origins": out_tables5 }),
    ));
    by_name.push((
        "atlas-v2-in-map.json",
        json!({ "fmt": DATA_FMT, "origins": in_map5 }),
    ));
    by_name.push((
        "atlas-v2-in-tables.json",
        json!({ "fmt": DATA_FMT, "paths": ip, "chords": ich, "origins": in_tables5 }),
    ));
    by_name.push(("atlas-v2-lengths.json", lengths));
    by_name.push((
        "atlas-v2-schedules.json",
        json!({ "extra_stations": [], "schedules": get(&v1, "schedules") }),
    ));
    if let Some(nat) = v1.get("national") {
        let national = pack_national(nat, &perm_out);
        println!(
            "national: {} trains over {} sections",
            get(&national, "trains"),
            perm_out.len()
        );
        by_name.push(("atlas-v2-national.json", national));
    }
    if let Some(ix) = v1.get("national_index") {
        let packed = pack_national_index(ix, &perm_out, arr(get(&v1, "train_table")).len());
        println!("national index: {} trains", get(&packed, "n_train"));
        by_name.push(("atlas-v2-national-index.json", packed));
    }
    if let Some(packed) = national_trains {
        println!(
            "national trains: {} trains, {} extra pieces; every out-tables path is the tail of its whole path",
            arr(get(&packed, "paths")).iter().filter(|p| !arr(p).is_empty()).count(),
            arr(get(&packed, "extra")).len()
        );
        by_name.push(("atlas-v2-national-trains.json", packed));
    }
    if let Some(packed) = national_entries {
        println!(
            "national entries: {} trains, {} entry minutes",
            get(&packed, "trains"),
            arr(get(&packed, "by_class"))
                .iter()
                .flat_map(arr)
                .map(|s| arr(s).len())
                .sum::<usize>()
        );
        by_name.push(("atlas-v2-national-entries.json", packed));
    }

    // The wire files the client loads: the timetable, and the tables read
    // against it. Each must decode back to its JSON exactly.
    let get_file = |n: &str| {
        by_name
            .iter()
            .find(|(name, _)| *name == n)
            .map(|(_, v)| v)
            .with_context(|| format!("{n} was not built"))
    };
    let shared_v = get_file("atlas-v2-shared.json")?;
    let sched_v = get_file("atlas-v2-schedules.json")?;
    let mut items: Vec<(&str, Vec<u8>)> = Vec::new();
    let tt = timetable::encode_timetable(sched_v, shared_v)
        .map_err(anyhow::Error::msg)
        .context("atlas-v2-timetable.bin")?;
    anyhow::ensure!(
        timetable::decode_timetable(&tt, shared_v).as_ref() == Ok(sched_v),
        "atlas-v2-timetable.bin: does not decode back to atlas-v2-schedules.json"
    );
    items.push(("atlas-v2-timetable.bin", tt));
    for (name, wire, pack) in [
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
        let val = get_file(name)?;
        let b = tables::encode_tables(val, pack, sched_v)
            .map_err(anyhow::Error::msg)
            .with_context(|| wire.to_string())?;
        anyhow::ensure!(
            tables::decode_tables(&b, sched_v).as_ref() == Ok(val),
            "{wire}: does not decode back to {name}"
        );
        items.push((wire, b));
    }
    println!("wire files: PASS (the timetable and both tables decode back to their JSON exactly)");
    // Compact twins of the two map files: what the client loads (flows.rs).
    for (name, val) in &by_name {
        let twin = match *name {
            "atlas-v2-out-map.json" => Some(("atlas-v2-out-map.bin", "out-map")),
            "atlas-v2-in-map.json" => Some(("atlas-v2-in-map.bin", "in-map")),
            _ => None,
        };
        if let Some((tn, pack)) = twin {
            let b = flows::encode_map(val, pack).map_err(|e| anyhow::anyhow!("{tn}: {e}"))?;
            let back = flows::decode_map(&b).map_err(|e| anyhow::anyhow!("{tn}: {e}"))?;
            anyhow::ensure!(
                serde_json::to_string(&back)? == serde_json::to_string(val)?,
                "{tn}: does not decode back to {name}"
            );
            items.push((tn, b));
        }
    }
    println!("flow maps: PASS (both decode back to their JSON exactly)");
    // The shared file as the client loads it: the geometry as compact streams
    // (geomcodec.rs), the backdrop network in its own file; the encoders refuse
    // a file that does not decode back to the JSON text.
    if let Some((_, shared)) = by_name.iter().find(|(n, _)| *n == "atlas-v2-shared.json") {
        let b = geomcodec::split_network(shared)
            .and_then(|s| geomcodec::encode_shared(&s))
            .map_err(anyhow::Error::msg)
            .context("atlas-v2-shared.safetensors")?;
        items.push(("atlas-v2-shared.safetensors", b));
        let b = geomcodec::encode_network(shared)
            .map_err(anyhow::Error::msg)
            .context("atlas-v2-network.safetensors")?;
        items.push(("atlas-v2-network.safetensors", b));
        println!(
            "shared geometry ({}): PASS (decodes back to its JSON exactly)",
            geomcodec::FORMAT
        );
    }
    // Compact twins of the national files: what the client loads
    // (crfm_pack::national), refused unless they decode back to the JSON.
    if let Some(ticks) = &entry_ticks {
        items.extend(national_twins(&by_name, ticks)?);
    }
    items.extend(
        by_name
            .into_iter()
            .map(|(name, val)| (name, serde_json::to_string(&val).unwrap().into_bytes())),
    );

    let results: Vec<(&str, usize, usize)> = items
        .par_iter()
        .map(|(name, bytes)| {
            let (raw, br) = write_with_br(&out_dir.join(name), bytes, quality)?;
            Ok((*name, raw, br))
        })
        .collect::<Result<_>>()?;

    for (name, raw, br) in results {
        println!("{name}: raw {raw} bytes, brotli {br}");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn secs(n: usize) -> Vec<Value> {
        // "g" decreasing with the id, so the polyline tie-break is visible
        (0..n)
            .map(|i| json!({ "g": format!("{}", 9 - i) }))
            .collect()
    }

    fn origin(rows: &[i64], paths: &[Vec<i64>]) -> Value {
        json!({
            "deps": rows.iter().map(|t| json!([t])).collect::<Vec<_>>(),
            "dep_secs": paths,
        })
    }

    #[test]
    fn renumber_puts_the_longest_paths_first() {
        // train 0: [3, ~1] (2 long); train 1: [0, 2, 3] (3 long); section 4 on no path
        let o = origin(&[0, 1], &[vec![3, !1], vec![0, 2, 3]]);
        let perm = renumber(&[o], &OUT, &secs(5));
        // order: 0, 2, 3 (train 1), then 1 (train 0; 3 seen), then the unused 4
        assert_eq!(perm, vec![0, 3, 1, 2, 4]);
    }

    #[test]
    fn renumber_takes_a_trains_longest_row_across_origins() {
        let a = origin(&[7], &[vec![2]]);
        let b = origin(&[7], &[vec![1, 2, 0]]);
        let perm = renumber(&[a, b], &OUT, &secs(3));
        assert_eq!(perm, vec![2, 0, 1]);
    }

    #[test]
    fn renumber_is_a_permutation_and_orders_unused_sections_by_polyline() {
        let o = origin(&[0], &[vec![1]]);
        let perm = renumber(&[o], &OUT, &secs(4));
        // section 1 first; 0, 2, 3 on no path -> by "g" ascending = id descending
        assert_eq!(perm, vec![3, 0, 2, 1]);
        let mut sorted = perm;
        sorted.sort();
        assert_eq!(sorted, vec![0, 1, 2, 3]);
    }

    #[test]
    fn remap_keeps_throat_ids_and_signs() {
        let perm = vec![2, 0, 1];
        assert_eq!(remap(0, &perm), 2);
        assert_eq!(remap(!0, &perm), !2);
        assert_eq!(remap(3, &perm), 3, "3 is a throat, not a section");
        assert_eq!(remap(!4, &perm), !4);
    }

    #[test]
    fn pack_flows_sorts_by_new_id_and_delta_encodes() {
        let rows = json!([[2, 10], [0, 5, 3], [1, 7]]);
        // old 0 -> 1, old 1 -> 0, old 2 -> 2
        let packed = pack_flows(&rows, &[1, 0, 2]);
        // new ids 0 (7), 1 (5, 3), 2 (10) -> deltas 0, 1, 1
        assert_eq!(packed, json!([[0, 7], [1, 5, 3], [1, 10]]));
    }

    #[test]
    fn pack_national_follows_the_section_renumbering() {
        let mut by_class = vec![json!([0, 0, 0]); 8];
        by_class[0] = json!([2, 0, 0]);
        by_class[1] = json!([1, 1, 0]);
        let nat = json!({ "trains": 4, "total": [3, 1, 0], "by_class": by_class });
        // old 0 -> 2, old 1 -> 0, old 2 -> 1
        let p = pack_national(&nat, &[2, 0, 1]);
        assert_eq!(p["fmt"], DATA_FMT);
        assert_eq!(p["trains"], 4);
        assert_eq!(p["total"], json!([1, 0, 3]));
        assert_eq!(p["by_class"][0], json!([0, 0, 2]));
        assert_eq!(p["by_class"][1], json!([1, 0, 1]));
    }

    #[test]
    #[should_panic(expected = "classes sum")]
    fn pack_national_rejects_classes_that_do_not_sum() {
        let mut by_class = vec![json!([0]); 8];
        by_class[0] = json!([1]);
        let nat = json!({ "trains": 1, "total": [2], "by_class": by_class });
        pack_national(&nat, &[0]);
    }

    #[test]
    fn pack_national_trains_renumbers_and_checks_the_out_tail() {
        // train 0: head [5] (a throat, id >= 3 sections) then out path [0, !1];
        // train 1: no national path
        let nt = json!({
            "paths": [[5, 0, !1], []],
            "stop_pos": [[1, 3], []],
            "chords": [[0, [[1, 1, 3]]]],
            "extra": [],
            "on_sec": [[5, 2]],
        });
        let perm = [2, 0, 1];
        let op = [json!([2, !0]), json!([])];
        let osp = [json!([2]), json!([])];
        let och = [json!([0, [[1, 0, 2]]])];
        let p = pack_national_trains(&nt, &perm, 4, &op, &osp, &och);
        assert_eq!(p["paths"], json!([[5, 2, !0], []]));
        assert_eq!(p["on_sec"], json!([[5, 1]]));
        assert_eq!(
            (p["n_sec"].clone(), p["n_thr"].clone()),
            (json!(3), json!(4))
        );
    }

    #[test]
    #[should_panic(expected = "does not end with its out-tables path")]
    fn pack_national_trains_rejects_a_path_without_its_out_tail() {
        let nt = json!({
            "paths": [[5, 0]], "stop_pos": [[1, 2]], "chords": [], "extra": [], "on_sec": [],
        });
        pack_national_trains(&nt, &[0, 1], 4, &[json!([1])], &[json!([2])], &[]);
    }

    #[test]
    fn pack_flows_keeps_gaps_as_deltas() {
        let rows = json!([[4, 9], [1, 2]]);
        let packed = pack_flows(&rows, &[0, 1, 2, 3, 4]);
        assert_eq!(packed, json!([[1, 2], [3, 9]]));
    }
}
