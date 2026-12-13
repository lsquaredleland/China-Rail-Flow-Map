use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::env;
use std::fs;
use std::path::PathBuf;

use analyze_rs::atlas::assemble::*;
use analyze_rs::atlas::corridor::{Corridor, LegCaches};
use analyze_rs::atlas::ctx::{principal_points, select_cities, Ctx};
use analyze_rs::atlas::interner::Interner;
use analyze_rs::atlas::national::*;
use analyze_rs::atlas::output::*;
use analyze_rs::atlas::sections::*;
use analyze_rs::atlas::walks::*;
use analyze_rs::atlas::works::*;
use analyze_rs::cn::*;
use analyze_rs::geo::*;
use analyze_rs::inputs;
use analyze_rs::legs::*;
use analyze_rs::names::*;
use analyze_rs::osm;
use analyze_rs::polyline::*;
use analyze_rs::provenance;
use analyze_rs::timetable::*;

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
fn schedules_phase(m: &Model, it: &mut Interner) -> Vec<Vec<ScheduleRow>> {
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

/// Network backdrop (shared, polyline-encoded).
fn network_backdrop(cx: &Ctx) -> Vec<String> {
    let path_map = &cx.inp.path_map;

    let mut network: Vec<String> = Vec::new();
    {
        let mut seen: HashSet<(String, String)> = HashSet::new();
        let mut keys: Vec<&(String, String)> = path_map.keys().collect();
        keys.sort();
        for key in keys {
            let segs = &path_map[key].1;
            if !seen.insert(key.clone()) {
                continue;
            }
            for s in segs {
                let c = cx.seg_coords(s);
                if c.len() >= 2 {
                    let simp = dp_keep(&c, 0.008);
                    let simp: Vec<[f64; 2]> = simp.iter().map(|p| round_pt(*p, 3)).collect();
                    if simp.len() >= 2 {
                        network.push(polyline_encode(&simp));
                    }
                }
            }
        }
    }
    println!("network polylines: {}", network.len());
    network
}

/// The `about` sentence and, for train-export builds, the date window.
fn about_and_calendar(cx: &Ctx) -> (String, Option<Vec<String>>) {
    let inp = cx.inp;
    let trains = &inp.trains;

    let mut about = "China Rail Flow Atlas - Minard-style outbound flow maps for China's top 100 rail cities. Shared national track-section atlas (each section = a stretch of track with constant per-city train counts); every origin city is a sparse index (section, trains/day) into it, plus destination stats and departures. Track geometry: OpenStreetMap. Timetables: 12306 timetables Wed 2026-10-21 (5,043 trains, trunk) and Wed 2026-10-28 (2,210 intercity C/S trains). Flow width = trains/day summed over each shared track section. Dashed chords = legs with no track routing. Geometry strings are Google-polyline-encoded at 1e5 precision, [lat, lon] order.".to_string();
    let calendar = inp.calendar.as_ref().map(|(_, window)| window.clone());
    if let Some(w) = &calendar {
        about = about.replace(
            "Timetables: 12306 timetables Wed 2026-10-21 (5,043 trains, trunk) and Wed 2026-10-28 (2,210 intercity C/S trains). Flow width = trains/day",
            &format!(
                "Timetables: train export, every train that runs on any date of {} .. {} counted once ({} trains). Flow width = trains",
                w.first().map_or("?", |d| d.as_str()),
                w.last().map_or("?", |d| d.as_str()),
                trains.len()
            ),
        );
    }
    (about, calendar)
}

/// Each station's point and city, for the client's city close-ups. Runs last,
/// so it only fills rows: every table index stays as before. A point more
/// than CLOSEUP_FAR_KM from its city's is a homonym's: the station's OSM
/// candidate nearest the city replaces it; a station still that far keeps no
/// city (its own point or its city's is wrong), so it never splits from it.
fn station_places(cx: &Ctx, city_pt: &HashMap<String, [f64; 2]>, it: &mut Interner) {
    const CLOSEUP_FAR_KM: f64 = 60.0;
    let ll = |p: [f64; 2]| [p[1], p[0]];
    let (mut moved, mut far) = (0usize, 0usize);
    for i in 0..it.station_table.len() {
        let zh = it.station_table[i].zh.clone();
        let city = city_of(&zh);
        let mut pt = cx.station_pt(&zh);
        let mut in_city = true;
        if let (Some(p), Some(c)) = (pt, city_pt.get(&city)) {
            if hav_km_ll(ll(p), ll(*c)) > CLOSEUP_FAR_KM {
                if let Some(q) = cx.inp.stations.point_near(&zh, *c) {
                    if hav_km_ll(ll(q), ll(*c)) < hav_km_ll(ll(p), ll(*c)) {
                        pt = Some(q);
                        moved += 1;
                    }
                }
                if pt.is_some_and(|q| hav_km_ll(ll(q), ll(*c)) > CLOSEUP_FAR_KM) {
                    far += 1;
                    in_city = false;
                }
            }
        }
        it.station_table[i].pt = pt.map(ll);
        it.station_table[i].city = if in_city {
            it.city_idx.get(&city).copied()
        } else {
            None
        };
    }
    println!("station places: {moved} moved to their city's homonym, {far} still over {CLOSEUP_FAR_KM} km from their city (left out of it)");
}

/// `data/closeup_stations.json` (optional): per origin city, stations always
/// in its close-up (`include`) or never (`exclude`), whatever the rules say.
#[derive(Deserialize, Default)]
struct CloseupOverrides {
    #[serde(default)]
    include: std::collections::BTreeMap<String, Vec<String>>,
    #[serde(default)]
    exclude: std::collections::BTreeMap<String, Vec<String>>,
}

/// The close-up stations of the origin cities (owner-approved rules,
/// 2026-10-27). A station of the city (placed, `city` set) at
/// CLOSEUP_MIN_TRAINS+ trains/day is major when it is named after the city,
/// or the city plus 东/西/南/北; else, at CLOSEUP_MIN_SHARE+ of the city's
/// station calls, when CLOSEUP_TERMINUS+ long-distance trains (not C / S)
/// start or end there, or CLOSEUP_HUB+ stop there from CLOSEUP_HUB_DIRS+
/// neighbouring stations. At most CLOSEUP_MAX, name / cardinal first, then
/// busiest; the overrides win over all of it. A city with fewer than two
/// splits into none.
fn closeup_stations(cx: &Ctx, origins: &[String], it: &mut Interner) {
    const CLOSEUP_MIN_TRAINS: u32 = 20;
    const CLOSEUP_MIN_SHARE: f64 = 0.03;
    const CLOSEUP_TERMINUS: u32 = 30;
    const CLOSEUP_HUB: u32 = 100;
    const CLOSEUP_HUB_DIRS: usize = 3;
    const CLOSEUP_MAX: usize = 8;
    let trains = &cx.inp.trains;
    let file = cx.inp.paths.data_dir.join("closeup_stations.json");
    let ov: CloseupOverrides = match fs::read_to_string(&file) {
        Ok(s) => serde_json::from_str(&s).unwrap_or_else(|e| panic!("{}: {e}", file.display())),
        Err(_) => CloseupOverrides::default(),
    };

    // Per station, over the pack's trains: all trains, long-distance trains,
    // long-distance trains starting or ending there, and the stations
    // long-distance trains come from or go to next.
    let (mut all, mut long, mut ends) = (
        HashMap::<&str, u32>::new(),
        HashMap::<&str, u32>::new(),
        HashMap::<&str, u32>::new(),
    );
    let mut dirs: HashMap<&str, HashSet<&str>> = HashMap::new();
    for &ti in &it.train_ti {
        let names = &cx.train_names[ti];
        let ld = !matches!(trains[ti].train_class.as_str(), "C" | "S");
        let mut seen = HashSet::new();
        for nm in names.iter().filter(|n| seen.insert(n.as_str())) {
            *all.entry(nm).or_default() += 1;
            if ld {
                *long.entry(nm).or_default() += 1;
            }
        }
        if !ld {
            continue;
        }
        if let (Some(a), Some(b)) = (names.first(), names.last()) {
            *ends.entry(a).or_default() += 1;
            *ends.entry(b).or_default() += 1;
        }
        for w in names.windows(2) {
            dirs.entry(&w[0]).or_default().insert(&w[1]);
            dirs.entry(&w[1]).or_default().insert(&w[0]);
        }
    }
    let get = |m: &HashMap<&str, u32>, k: &str| m.get(k).copied().unwrap_or(0);

    let mut by_city: HashMap<i64, Vec<usize>> = HashMap::new();
    for (i, s) in it.station_table.iter().enumerate() {
        if let (Some(c), Some(_)) = (s.city, s.pt) {
            by_city.entry(c).or_default().push(i);
        }
    }
    let (mut n_cities, mut n_stations) = (0usize, 0usize);
    let mut flagged: Vec<usize> = Vec::new();
    for city in origins {
        let Some(&ci) = it.city_idx.get(city) else {
            continue;
        };
        let list = by_city.get(&ci).cloned().unwrap_or_default();
        let total: u32 = list
            .iter()
            .map(|&i| get(&all, &it.station_table[i].zh))
            .sum();
        let inc = ov.include.get(city).cloned().unwrap_or_default();
        let exc = ov.exclude.get(city).cloned().unwrap_or_default();
        for nm in inc.iter().chain(exc.iter()) {
            assert!(
                list.iter().any(|&i| &it.station_table[i].zh == nm),
                "{}: {nm} is not a placed station of {city}",
                file.display()
            );
        }
        let rule = |zh: &str| -> Option<&'static str> {
            if inc.iter().any(|n| n == zh) {
                return Some("include");
            }
            if exc.iter().any(|n| n == zh) || get(&all, zh) < CLOSEUP_MIN_TRAINS {
                return None;
            }
            if zh == city {
                return Some("name");
            }
            if zh
                .strip_prefix(city.as_str())
                .is_some_and(|r| ["东", "西", "南", "北"].contains(&r))
            {
                return Some("cardinal");
            }
            if f64::from(get(&all, zh)) < CLOSEUP_MIN_SHARE * f64::from(total) {
                return None;
            }
            if get(&ends, zh) >= CLOSEUP_TERMINUS {
                return Some("terminus");
            }
            if get(&long, zh) >= CLOSEUP_HUB
                && dirs.get(zh).map_or(0, std::collections::HashSet::len) >= CLOSEUP_HUB_DIRS
            {
                return Some("hub");
            }
            None
        };
        let mut keep: Vec<(usize, &str)> = list
            .iter()
            .filter_map(|&i| rule(&it.station_table[i].zh).map(|r| (i, r)))
            .collect();
        // rank: overrides, then name / cardinal, then busiest (name breaks ties)
        let rank = |r: &str| match r {
            "include" => 0,
            "name" | "cardinal" => 1,
            _ => 2,
        };
        keep.sort_by(|a, b| {
            let (za, zb) = (&it.station_table[a.0].zh, &it.station_table[b.0].zh);
            rank(a.1)
                .cmp(&rank(b.1))
                .then(get(&all, zb).cmp(&get(&all, za)))
                .then(za.cmp(zb))
        });
        let n_inc = keep.iter().filter(|k| k.1 == "include").count();
        keep.truncate(CLOSEUP_MAX.max(n_inc));
        let split = keep.len() >= 2;
        let line: Vec<String> = keep
            .iter()
            .map(|(i, r)| {
                format!(
                    "{}({}, {r})",
                    it.station_table[*i].zh,
                    get(&all, &it.station_table[*i].zh)
                )
            })
            .collect();
        let mut dropped: Vec<&usize> = list
            .iter()
            .filter(|i| !keep.iter().any(|k| k.0 == **i))
            .collect();
        dropped.sort_by_key(|&&i| std::cmp::Reverse(get(&all, &it.station_table[i].zh)));
        let dl: Vec<String> = dropped
            .iter()
            .map(|&&i| {
                format!(
                    "{} {}",
                    it.station_table[i].zh,
                    get(&all, &it.station_table[i].zh)
                )
            })
            .collect();
        println!(
            "closeup {} {city}: {} | dropped: {}",
            if split { "SPLIT" } else { "one  " },
            line.join(" "),
            dl.join(" ")
        );
        if split {
            n_cities += 1;
            n_stations += keep.len();
            flagged.extend(keep.iter().map(|k| k.0));
        }
    }
    for i in flagged {
        it.station_table[i].closeup = Some(true);
    }
    println!(
        "closeups: {n_cities} of {} origin cities split, into {n_stations} stations",
        origins.len()
    );
}

fn main() {
    let inp = inputs::load();
    let out_path = env::var("ATLAS_OUT").map_or_else(
        |_| inp.paths.files.join("china-flow-atlas-data.json"),
        PathBuf::from,
    );
    let ways = osm::scan_ways(&inp.osm_data);
    let cx = Ctx::new(&inp);
    let selected = select_cities(&cx, true);
    let city_pt = principal_points(&cx);
    let corr = Corridor::build(&cx);
    let mut lc = LegCaches::default();
    let mut it = Interner::default();
    let out = outbound_works(&cx, &selected, &city_pt, &corr, &mut lc);
    let in_works = inbound_works(&cx, &selected, &city_pt, &corr);
    let in_throat_stations = resolve_inbound_legs(&cx, &out, &in_works, &corr, &mut lc);
    let leg_walks = orient_legs(&cx, &out.works, &in_works, &lc);
    let station_grid = throat_grid(&cx, &out.throat_stations);
    let in_station_grid = throat_grid(&cx, &in_throat_stations);
    let station_pts_all = section_station_points(&cx);
    let m = Model {
        cx: &cx,
        ways,
        selected,
        city_pt,
        corr,
        lc,
        out,
        in_works,
        leg_walks,
        station_grid,
        in_station_grid,
        station_pts_all,
    };
    let (works, in_works) = (&m.out.works, &m.in_works);
    let os = sections(
        &m,
        &mut it,
        works.iter().map(|w| &w.train_leg_keys),
        works
            .iter()
            .flat_map(|w| &w.deps)
            .map(|d| (&d.leg_keys[..], &d.leg_fwd[..])),
        false,
    );
    let (nat_legs, mut national) = national_table(&m, &os);
    let is_ = sections(
        &m,
        &mut it,
        in_works.iter().map(|w| &w.train_leg_keys),
        in_works
            .iter()
            .flat_map(|w| &w.arrs)
            .map(|a| (&a.leg_keys[..], &a.leg_fwd[..])),
        true,
    );
    let asm = assemble_origins(&m, &os, &is_, &mut it);
    let (mut national_trains, extra_chains) =
        national_trains_phase(&m, &os, &nat_legs, &national, &asm, &it);
    let schedules = schedules_phase(&m, &mut it);
    let network = network_backdrop(&cx);
    let throat_geo = throat_geometry(&cx, &asm, &extra_chains, &mut national_trains, &os, &is_);
    let (about, calendar) = about_and_calendar(&cx);
    national_cities(&m, &asm, &mut national, &mut it);
    let national_index = national_index_phase(&m, &national, &it);
    station_places(&cx, &m.city_pt, &mut it);
    closeup_stations(&cx, &m.selected, &mut it);
    let mut stats: std::collections::BTreeMap<String, i64> = Default::default();
    stats.insert("origins".into(), asm.origins.len() as i64);
    stats.insert("sections".into(), os.sections.len() as i64);
    stats.insert("in_sections".into(), is_.sections.len() as i64);
    stats.insert("section_points".into(), os.total_sec_pts as i64);
    stats.insert("city_table".into(), it.city_table.len() as i64);
    stats.insert("station_table".into(), it.station_table.len() as i64);
    stats.insert("train_table".into(), it.train_table.len() as i64);
    stats.insert("network_polylines".into(), network.len() as i64);
    stats.insert("throats".into(), throat_geo.len() as i64);
    stats.insert("lines".into(), it.line_table.len() as i64);
    let out = AtlasOut {
        build: provenance::build_block(&inp),
        about,
        origins: asm.origins,
        sections: os.sections,
        in_sections: is_.sections,
        lines: it.line_table,
        throats: throat_geo,
        city_table: it.city_table,
        station_table: it.station_table,
        train_table: it.train_table,
        network,
        stats,
        schedules,
        national,
        national_trains,
        national_index,
        calendar,
    };

    let txt = serde_json::to_string(&out).unwrap();
    fs::write(&out_path, &txt).unwrap();
    println!(
        "wrote {} ({:.2} MB)",
        out_path.display(),
        txt.len() as f64 / 1e6
    );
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
