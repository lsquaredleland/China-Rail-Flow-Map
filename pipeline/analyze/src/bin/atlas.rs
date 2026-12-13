use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::env;
use std::fs;
use std::path::PathBuf;

use analyze_rs::atlas::assemble::*;
use analyze_rs::atlas::corridor::{Corridor, LegCaches};
use analyze_rs::atlas::ctx::{principal_points, select_cities, Ctx};
use analyze_rs::atlas::interner::Interner;
use analyze_rs::atlas::output::*;
use analyze_rs::atlas::sections::*;
use analyze_rs::atlas::walks::*;
use analyze_rs::atlas::works::*;
use analyze_rs::cn::*;
use analyze_rs::flows;
use analyze_rs::geo::*;
use analyze_rs::inputs;
use analyze_rs::legs::*;
use analyze_rs::legwalk::*;
use analyze_rs::names::*;
use analyze_rs::osm;
use analyze_rs::polyline::*;
use analyze_rs::provenance;
use analyze_rs::timetable::*;
use analyze_rs::trainpath;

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

/// P3.1 national table over `sections`: every train once.
/// A train's legs are the union of its outbound rows (from its first
/// selected city on) and inbound rows (from its first stop to a selected
/// city), so it covers its whole run whenever it calls at a selected city.
/// Edges go through the same rule as the per-city counts (one count per
/// edge, outbound near_station grid); a train counts once on a section
/// when it covers any of its edges (flows::national_table).
fn national_table(
    m: &Model,
    os: &SectionSet,
) -> (
    std::collections::BTreeMap<usize, TrainLegs>,
    flows::National,
) {
    let (coords, lc) = (&m.cx.inp.coords, &m.lc);
    let (works, in_works) = (&m.out.works, &m.in_works);
    let station_grid = &m.station_grid;
    let (edge_dir_to_sec, sections) = (&os.edge_dir_to_sec, &os.sections);
    let seqs_of = |k: &(String, String, String)| leg_seqs(k, &lc.leg_cache, &lc.variant_cache);

    let mut nat_legs: std::collections::BTreeMap<usize, TrainLegs> = Default::default();
    let all_legs = works
        .iter()
        .flat_map(|w| w.train_leg_keys.iter())
        .chain(in_works.iter().flat_map(|w| w.train_leg_keys.iter()));
    for (cidx, ti, legs) in all_legs {
        nat_legs
            .entry(*ti)
            .or_insert_with(|| (*cidx, *ti, Vec::new()))
            .2
            .extend(legs.iter().cloned());
    }
    for (_, _, legs) in nat_legs.values_mut() {
        legs.sort();
        legs.dedup();
    }
    let nat_trains = nat_legs.values().map(|(cidx, ti, legs)| {
        let eset = flows::train_edges(legs, seqs_of, coords, |p| near_station(station_grid, p));
        (*ti, *cidx, eset)
    });
    let (national, nat_u) = flows::national_table(
        nat_trains,
        |e| edge_dir_to_sec.get(e).map(|&(s, _)| s),
        sections.len(),
    );
    println!(
        "national: {} trains; widest section {}; sum over sections {}",
        national.trains,
        national.total.iter().max().copied().unwrap_or(0),
        national.total.iter().map(|&n| u64::from(n)).sum::<u64>()
    );
    println!(
        "national uniformity: {} sections with unequal per-edge counts (max spread {}); {} sections whose distinct trains exceed their busiest edge (max +{})",
        nat_u.nonuniform, nat_u.max_spread, nat_u.union_above_max, nat_u.max_union_gain
    );
    (nat_legs, national)
}

/// P2.2 national trains (A): every national train's whole run.
/// Same train set and legs as the national table (nat_legs: the union of
/// a train's outbound and inbound legs, which is every leg of its run).
/// The whole path is a head over the legs before the train's first
/// selected-city departure, then that city's out-tables row verbatim (a
/// train with no outbound row is all head). The head walks `sections`
/// through the same edge map as the national table, so the sections it
/// touches are exactly the ones that table counts. A section the head
/// covers whole is a flow entry as in the out-tables rows. Sections are
/// cut where per-city counts change, so a head (track no selected city's
/// outbound train runs over) can join one at a junction mid-way: that
/// partial stretch, and track no section carries, become geometry-only
/// pieces interned like throats (a shared throat when the node chain
/// matches one, else a new piece in `extra`); a piece on a partly covered
/// section is listed in `on_sec`, so the train still counts there.
/// Returns the trains and the extra pieces' node chains.
fn national_trains_phase(
    m: &Model,
    os: &SectionSet,
    nat_legs: &std::collections::BTreeMap<usize, TrainLegs>,
    national: &flows::National,
    asm: &Assembled,
    it: &Interner,
) -> (NationalTrains, Vec<Vec<i64>>) {
    let cx = m.cx;
    let inp = cx.inp;
    let (trains, coords, override_map) = (&inp.trains, &inp.coords, &inp.override_map);
    let train_names = &cx.train_names;
    let (lc, works) = (&m.lc, &m.out.works);
    let (sections, edge_dir_to_sec, sec_edges) = (&os.sections, &os.edge_dir_to_sec, &os.sec_edges);
    let (origins, throats) = (&asm.origins, &asm.throats);
    let geom = |key: &(String, String, String)| {
        leg_seqs(key, &lc.leg_cache, &lc.variant_cache).zip(m.leg_walks.get(key))
    };

    // ti -> (boarding stop, origin, dep row) of its earliest outbound row
    let mut first_dep: HashMap<usize, (usize, usize, usize)> = HashMap::new();
    for (ci, w) in works.iter().enumerate() {
        for (ri, d) in w.deps.iter().enumerate() {
            let e = first_dep.entry(d.ti).or_insert((d.board, ci, ri));
            if d.board < e.0 {
                *e = (d.board, ci, ri);
            }
        }
    }
    let n_sec = sections.len();
    let is_flow = |v: i64| ((if v >= 0 { v } else { !v }) as usize) < n_sec;
    let mut nat_throats = throats.clone();
    let mut national_trains = NationalTrains::default();
    // trains, with a head, all head, emptied (on no section)
    let mut nt_n = [0usize; 4];
    // seam: dup dropped, flow repeat, reversal
    let mut nt_seam = [0usize; 3];
    // head entries: flow sections, shared throats, extra pieces
    let mut nt_head = [0usize; 3];
    // (throat index, section) of pieces on partly covered sections
    let mut nt_on_sec: std::collections::BTreeMap<usize, usize> = Default::default();
    let mut nt_partial = 0usize;
    let mut nt_rev_examples: Vec<String> = Vec::new();
    for (t, tr) in it.train_table.iter().enumerate() {
        let ti = it.train_ti[t];
        let Some((_, _, nat_keys)) = nat_legs.get(&ti) else {
            national_trains.paths.push(Vec::new());
            national_trains.stop_pos.push(Vec::new());
            continue;
        };
        let (names, tt) = (&train_names[ti], &trains[ti]);
        let (mut keys, mut fwd, mut stop) = (Vec::new(), Vec::new(), Vec::new());
        for k in 0..names.len() - 1 {
            let (a, b) = (&names[k], &names[k + 1]);
            if a != b {
                keys.push(leg_key3(override_map, tt, a, b));
                fwd.push(a < b);
                stop.push(k);
            }
        }
        let mut uniq = keys.clone();
        uniq.sort();
        uniq.dedup();
        assert_eq!(
            &uniq, nat_keys,
            "train {}: whole-run legs differ from the national table's",
            tr.code
        );
        let dep = first_dep.get(&ti).copied();
        let b = dep.map_or(names.len() - 1, |d| d.0);
        let nh = stop.partition_point(|&s| s < b);
        // the head's edges per section: which sections it covers whole
        let mut cover: HashMap<usize, HashSet<(i64, i64)>> = HashMap::new();
        for li in 0..nh {
            if let Some((seqs, walk)) = geom(&keys[li]) {
                walk_edges(seqs, walk, fwd[li], |u, v| {
                    if let Some(&(s, _)) = edge_dir_to_sec.get(&(u, v)) {
                        cover.entry(s).or_default().insert((u.min(v), u.max(v)));
                    }
                });
            }
        }
        let whole_sec = |s: usize| cover.get(&s).is_some_and(|e| e.len() == sec_edges[s]);
        nt_partial += cover.keys().filter(|&&s| !whole_sec(s)).count();
        let h = row_path(
            &keys[..nh],
            &fwd[..nh],
            &stop[..nh],
            &geom,
            &|u, v| {
                edge_dir_to_sec
                    .get(&(u, v))
                    .copied()
                    .filter(|&(s, _)| whole_sec(s))
            },
            sec_edges,
            &|u, v, _| Some(edge_dir_to_sec.get(&(u, v)).map(|&(s, _)| s)),
            coords,
            &mut nat_throats,
            n_sec,
            &mut [0u64; 2],
        );
        for &(j, s) in &h.on_sec {
            let prev = nt_on_sec.insert(j, s);
            assert!(prev.is_none_or(|p| p == s), "piece {j} on two sections");
        }
        for &v in &h.secs {
            let id = (if v >= 0 { v } else { !v }) as usize;
            nt_head[if id < n_sec {
                0
            } else if id < n_sec + throats.chains.len() {
                1
            } else {
                2
            }] += 1;
        }
        let head = trainpath::PathPart {
            stop_pos: (1..=b)
                .map(|j| h.full_cnt[stop[..nh].partition_point(|&s| s < j)])
                .collect(),
            secs: h.secs,
            chord_legs: h.chord_legs,
        };
        let tail = match dep {
            Some((_, ci, ri)) => trainpath::PathPart {
                secs: origins[ci].dep_secs[ri].clone(),
                stop_pos: origins[ci].dep_stop_pos[ri].clone(),
                chord_legs: origins[ci].dep_chord_legs[ri].clone(),
            },
            None => Default::default(),
        };
        nt_n[0] += 1;
        nt_n[1] += usize::from(!head.secs.is_empty());
        nt_n[2] += usize::from(dep.is_none());
        let (whole, seam) = trainpath::join(head, &tail, is_flow);
        assert_eq!(whole.stop_pos.len(), names.len() - 1, "train {}", tr.code);
        for (n, hit) in nt_seam
            .iter_mut()
            .zip([seam.dup_dropped, seam.flow_repeat, seam.reversal])
        {
            *n += usize::from(hit);
        }
        if seam.reversal && nt_rev_examples.len() < 8 {
            nt_rev_examples.push(format!("{} at {}", tr.code, names[b]));
        }
        let counted = |v: i64| {
            let id = (if v >= 0 { v } else { !v }) as usize;
            id < n_sec || nt_on_sec.contains_key(&(id - n_sec))
        };
        if !whole.secs.iter().any(|&v| counted(v)) {
            nt_n[3] += 1;
            national_trains.paths.push(Vec::new());
            national_trains.stop_pos.push(Vec::new());
            continue;
        }
        if !whole.chord_legs.is_empty() {
            national_trains.chords.push((t, whole.chord_legs));
        }
        national_trains.paths.push(whole.secs);
        national_trains.stop_pos.push(whole.stop_pos);
    }
    let nt_trains = national_trains
        .paths
        .iter()
        .filter(|p| !p.is_empty())
        .count();
    assert_eq!(
        nt_trains, national.trains,
        "national trains file and national table disagree on the train count"
    );
    // keep only the extra pieces a path still refers to (row_path drops a
    // throat run again when a flow section repeats right after it), numbered
    // by first use
    let extra_base = n_sec + throats.chains.len();
    let mut extra_chains: Vec<Vec<i64>> = Vec::new();
    let mut extra_new: HashMap<usize, usize> = HashMap::new();
    for v in national_trains.paths.iter_mut().flatten() {
        let (id, rev) = if *v >= 0 {
            (*v as usize, false)
        } else {
            ((!*v) as usize, true)
        };
        if id < extra_base {
            continue;
        }
        let j = *extra_new.entry(id).or_insert_with(|| {
            extra_chains.push(nat_throats.chains[id - n_sec].clone());
            extra_chains.len() - 1
        });
        let nv = (extra_base + j) as i64;
        *v = if rev { !nv } else { nv };
    }
    let n_extra = extra_chains.len();
    // pieces on partly covered sections, in path id space (as renumbered)
    for (j, s) in &nt_on_sec {
        let id = n_sec + j;
        let id = if id < extra_base {
            Some(id)
        } else {
            extra_new.get(&id).map(|&k| extra_base + k)
        };
        if let Some(id) = id {
            national_trains.on_sec.push((id, *s));
        }
    }
    national_trains.on_sec.sort_unstable();
    println!(
        "national trains: {} trains ({} with a head before their first selected-city departure, {} all head, {} on no section left out); seam: {} duplicated pieces dropped, {} flow repeats, {} reversals; head entries: {} sections, {} shared throats, {} extra pieces ({} distinct pieces kept); {} trains with chord legs ({} legs)",
        nt_trains,
        nt_n[1],
        nt_n[2],
        nt_n[3],
        nt_seam[0],
        nt_seam[1],
        nt_seam[2],
        nt_head[0],
        nt_head[1],
        nt_head[2],
        n_extra,
        national_trains.chords.len(),
        national_trains.chords.iter().map(|c| c.1.len()).sum::<usize>()
    );
    println!("  seam reversal examples: {nt_rev_examples:?}");
    println!(
        "national trains: {nt_partial} (train, section) pairs where a head covers only part of a section, on {} pieces",
        national_trains.on_sec.len()
    );
    (national_trains, extra_chains)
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

/// Per-city national counts (dep/arr), the origins' counting rules.
/// Interned after every other city so existing city_table indices keep
/// their values; a city with no coordinates is not drawable and left out.
fn national_cities(m: &Model, asm: &Assembled, national: &mut flows::National, it: &mut Interner) {
    let cx = m.cx;
    let (trains, city_en) = (&cx.inp.trains, &cx.inp.city_en);
    let (train_cities, city_pt) = (&cx.train_cities, &m.city_pt);
    let origins = &asm.origins;

    // over the pack's trains (train_table), the same set as the sections
    let counts = flows::city_counts(it.train_ti.iter().map(|&ti| {
        (
            class_idx(&trains[ti].train_class),
            train_cities[ti].as_slice(),
        )
    }));
    let mut rows: Vec<(i64, [u32; 8], [u32; 8])> = Vec::new();
    let mut no_pt = 0usize;
    for (zh, (d, a)) in &counts {
        if !city_pt.contains_key(zh) {
            no_pt += 1;
            continue;
        }
        let i = it.city(zh, city_en, city_pt);
        rows.push((i, *d, *a));
    }
    rows.sort_by_key(|r| r.0);
    let nc = &mut national.cities;
    nc.dep_by_class = vec![Vec::new(); 8];
    nc.arr_by_class = vec![Vec::new(); 8];
    for (i, d, a) in rows {
        nc.idx.push(i);
        nc.dep.push(d.iter().sum());
        nc.arr.push(a.iter().sum());
        for c in 0..8 {
            nc.dep_by_class[c].push(d[c]);
            nc.arr_by_class[c].push(a[c]);
        }
    }
    // parity: every origin's outbound/inbound is its city's dep/arr
    for o in origins {
        let k = it
            .city_idx
            .get(&o.zh)
            .and_then(|i| nc.idx.binary_search(i).ok())
            .unwrap_or_else(|| panic!("origin {} has no national city row", o.zh));
        assert_eq!(
            (u64::from(nc.dep[k]), u64::from(nc.arr[k])),
            (o.outbound, o.inbound),
            "national city counts differ from origin {}",
            o.zh
        );
    }
    println!(
        "national cities: {} with trains ({} without coordinates left out); {} origins agree with their dep/arr",
        nc.idx.len(),
        no_pt,
        origins.len()
    );
}

/// Per-train national index (see flows::NationalIndex).
fn national_index_phase(
    m: &Model,
    national: &flows::National,
    it: &Interner,
) -> flows::NationalIndex {
    let cx = m.cx;
    let (trains, override_map) = (&cx.inp.trains, &cx.inp.override_map);
    let (train_names, train_cities) = (&cx.train_names, &cx.train_cities);
    let (corr, city_pt) = (&m.corr, &m.city_pt);
    let nc = &national.cities;

    let secs_of: HashMap<usize, &Vec<usize>> =
        national.train_secs.iter().map(|(ti, v)| (*ti, v)).collect();
    let mut national_index = flows::NationalIndex::default();
    for &ti in &it.train_ti {
        let (tr, names, cities) = (&trains[ti], &train_names[ti], &train_cities[ti]);
        let last = tr.stops.len() - 1;
        national_index
            .hour
            .push(flows::hour_bin(&tr.stops[0].depart));
        national_index
            .dur
            .push(flows::dur_bin(travel_time(&tr.stops, 0, last)));
        let (mut km, mut ok) = (0f64, true);
        for k in 0..last {
            if names[k] != names[k + 1] {
                match leg_km(override_map, &corr.pair_len, tr, &names[k], &names[k + 1]) {
                    Some(l) => km += l,
                    None => ok = false,
                }
            }
        }
        let km = if ok && km > 0.0 {
            km.round()
        } else {
            match (city_pt.get(&cities[0]), city_pt.get(&cities[last])) {
                (Some(a), Some(b)) => hav_km_ll([a[1], a[0]], [b[1], b[0]]),
                _ => -1.0,
            }
        };
        let (dk, dm) = flows::dist_bins(km);
        national_index.dist_km.push(dk);
        national_index.dist_mi.push(dm);
        national_index.secs.push(
            secs_of
                .get(&ti)
                .map_or(Vec::new(), |v| v.iter().map(|&s| s as u32).collect()),
        );
        // (city id, event minute) per distinct city, ascending id; the
        // stop is the one `f` finds, which also decides the membership.
        let ids =
            |f: &dyn Fn(&[String], &str) -> Option<usize>, dep: bool| -> (Vec<i64>, Vec<u16>) {
                let mut v: Vec<(i64, u16)> = cities
                    .iter()
                    .filter_map(|c| {
                        let k = f(cities, c)?;
                        let i = *it.city_idx.get(c)?;
                        nc.idx.binary_search(&i).ok()?;
                        let s = &tr.stops[k];
                        let m = if dep {
                            flows::event_minute(&s.depart, &s.arrive)
                        } else {
                            flows::event_minute(&s.arrive, &s.depart)
                        };
                        Some((i, m))
                    })
                    .collect();
                v.sort_unstable();
                v.dedup_by_key(|e| e.0);
                v.into_iter().unzip()
            };
        let (ids_d, min_d) = ids(&flows::departs_from, true);
        let (ids_a, min_a) = ids(&flows::arrives_at, false);
        national_index.dep.push(ids_d);
        national_index.dep_min.push(min_d);
        national_index.arr.push(ids_a);
        national_index.arr_min.push(min_a);
    }
    national_index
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
