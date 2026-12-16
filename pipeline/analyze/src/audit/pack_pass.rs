//! The pack pass (`AUDIT_PACK_DIR`): loads the packed v2 files once, runs
//! every pack check in order and collects the counters `goldens.json` gates
//! on. It reads only the pack, never the builder's code.

use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use super::goldens::chengdu_counters;
use super::json::*;
use super::national::{audit_national, NATIONAL};
use super::national_cities::audit_national_cities;
use super::national_entries::audit_national_entries;
use super::national_trains::{audit_national_trains, NATIONAL_TRAINS};
use super::paths::check_paths_and_cutoffs;
use super::schedules::{check_dep_stop_pos, check_schedules};
use super::starters::check_starters;
use super::tables::*;
use crate::country::Country;
use crfm_pack::pack;

/// The pack files `audit_pack` checks, loaded once.
pub struct PackFiles {
    pub shared: Value,
    pub out_map: Value,
    pub in_map: Value,
    pub out_t: Value,
    pub in_t: Value,
    pub sch: Value,
}

/// Phase 1-2 checks on a packed v2 build (env AUDIT_PACK_DIR): oriented
/// per-train path continuity outside chord legs, monotone call cutoffs,
/// schedule coverage, and the Chengdu goldens. Returns whether the hard
/// checks pass, plus the counters that goldens.json gates on. Reads each file
/// as `.json.br` when present (what ships), else `.json`.
///
/// `dropped_chains` / `flow_lost` (O8) are not computed here, and cannot be:
/// a dropped chain is a section chain whose nodes have no OSM coordinates, so
/// it never reaches the pack. Its flow is missing from the flow rows and from
/// every train path alike, so the pack is internally consistent without it.
/// Only the full run, which has the OSM extract, can count them; the pack
/// shows at most their side effect (path joins with a gap), which the
/// `continuity_gaps_*` and `chord_leg_rows` counters already gate.
pub fn audit_pack(dir: &Path, country: &dyn Country) -> (bool, BTreeMap<String, i64>) {
    let load = |n: &str| -> Value { pack::read_json(dir, n) };
    let mut shared = load("atlas-v2-shared.json");
    let lengths = load("atlas-v2-lengths.json");
    let out_map = load("atlas-v2-out-map.json");
    let in_map = load("atlas-v2-in-map.json");
    let (mut out_t, mut in_t) = (
        load("atlas-v2-out-tables.json"),
        load("atlas-v2-in-tables.json"),
    );
    let sch = load("atlas-v2-schedules.json");

    match shared.get("build") {
        Some(b) => println!("AUDIT pack build: {b}"),
        None => println!("AUDIT pack build: none (pack predates the provenance block)"),
    }
    let mut ok = check_formats(&shared, &out_map, &in_map, &out_t, &in_t);
    ok &= check_shared_geometry(dir, &shared);
    ok &= check_split(&shared, &lengths) && check_lengths(&shared, &lengths);
    ok &= check_starters(dir, &shared, &out_map, country);
    // The throats ship in the lengths file (first-paint split); the checks
    // below read them with the rest of the shared geometry.
    shared["throats"] = lengths["throats"].clone();
    ok &= check_wire_files(dir, &shared, &sch, &out_t, &in_t);
    ok &= check_flow_maps(dir);
    ok &= check_national_compact(dir, &shared, &sch);
    ok &= check_city_points(&shared);
    ok &= check_train_classes(&shared, country);
    if ok {
        pack::expand_tables(&mut out_t, true);
        pack::expand_tables(&mut in_t, false);
    }
    let f = PackFiles {
        shared,
        out_map,
        in_map,
        out_t,
        in_t,
        sch,
    };
    ok &= check_flow_classes(&f);
    let paths = check_paths_and_cutoffs(&f);
    ok &= paths.sec_cnt_over == 0;
    ok &= check_schedules(&f);
    let stops = check_dep_stop_pos(&f);
    ok &= stops.bad == 0 && stops.call_miss == 0;
    let (shared, out_map, in_map) = (&f.shared, &f.out_map, &f.in_map);
    let (out_t, in_t, sch) = (&f.out_t, &f.in_t, &f.sch);
    let mut g: BTreeMap<String, i64> = BTreeMap::new();
    g.insert("dep_stops_total".into(), stops.total);
    g.insert("dep_rows_with_uncalled_stations".into(), stops.rows_extra);
    g.insert("dep_stops_time_regressions".into(), stops.time_back);
    let n = |v: &Value| arr(v).len() as i64;
    g.insert("origins".into(), n(&out_map["origins"]));
    g.insert("sections".into(), n(&shared["sections"]));
    g.insert("in_sections".into(), n(&shared["in_sections"]));
    g.insert("schedules_trains".into(), n(&sch["schedules"]));
    // City close-ups (atlas `closeup_stations`): flagged stations and the cities they split.
    let close: Vec<Value> = arr(&shared["station_table"])
        .into_iter()
        .filter(|s| s["closeup"].as_bool() == Some(true))
        .collect();
    let close_cities: BTreeSet<i64> = close.iter().map(|s| int(&s["city"])).collect();
    g.insert("closeup_stations".into(), close.len() as i64);
    g.insert("closeup_cities".into(), close_cities.len() as i64);
    let about_bad = check_about(shared, country);
    ok &= about_bad == 0;
    g.insert("about_mismatch".into(), about_bad);
    g.insert("chord_leg_rows".into(), paths.chord_legs as i64);
    g.insert("continuity_gaps_le6km".into(), paths.throat_gaps as i64);
    g.insert(
        "continuity_gaps_gt6km".into(),
        (paths.gaps - paths.throat_gaps) as i64,
    );
    g.insert("continuity_gaps_gt100m".into(), paths.gaps_100m as i64);
    g.insert("throats".into(), paths.throats as i64);
    g.insert("dep_rows_jump_gt35km_outside_chords".into(), paths.jump_out);
    g.insert("dep_rows_jump_gt35km_inside_chords".into(), paths.jump_in);
    g.insert("nonmonotone_sec_cnt_trains".into(), paths.non_mono as i64);
    // the national files more than one check reads, each loaded once
    let load_opt = |n: &str| pack::exists(dir, n).then(|| pack::read_json(dir, n));
    let (nat, nt) = (load_opt(NATIONAL), load_opt(NATIONAL_TRAINS));
    let (nat, nt) = (nat.as_ref(), nt.as_ref());
    ok &= audit_national(nat, shared, out_map, out_t, country, &mut g);
    ok &= audit_national_trains(nt, nat, shared, out_t, in_t, sch, country, &mut g);
    ok &= audit_national_entries(dir, nat, nt, shared, sch, country, &mut g);
    ok &= audit_national_cities(dir, nat, shared, out_map, sch, country, &mut g);
    chengdu_counters(shared, out_map, in_map, &mut g);
    println!("AUDIT pack hard checks: {}", pass_fail(ok));
    (ok, g)
}
