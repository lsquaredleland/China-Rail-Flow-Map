//! The national phase: every train once, over the outbound sections. Takes
//! the `Model`, the outbound `SectionSet` and (for the whole-run paths) the
//! assembled origins; produces the per-section national table
//! (`national_table`), every national train's whole path
//! (`national_trains_phase`), the per-city dep / arr counts
//! (`national_cities`) and the per-train filter facts
//! (`national_index_phase`).

use std::collections::{HashMap, HashSet};

use super::assemble::Assembled;
use super::interner::Interner;
use super::output::*;
use super::sections::*;
use super::walks::*;
use super::works::*;
use crate::flows;
use crate::geo::*;
use crate::legs::*;
use crate::legwalk::*;
use crate::timetable::*;
use crate::trainpath;

/// P3.1 national table over `sections`: every train once.
/// A train's legs are the union of its outbound rows (from its first
/// selected city on) and inbound rows (from its first stop to a selected
/// city), so it covers its whole run whenever it calls at a selected city.
/// Edges go through the same rule as the per-city counts (one count per
/// edge, outbound near_station grid); a train counts once on a section
/// when it covers any of its edges (flows::national_table).
pub fn national_table(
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
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_possible_wrap,
    clippy::cast_sign_loss,
    reason = "signed path entries (`!id` when reversed) and their ids are non-negative indices far below 2^31; the exact casts are the pack bytes"
)]
pub fn national_trains_phase(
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

/// Per-city national counts (dep/arr), the origins' counting rules.
/// Interned after every other city so existing city_table indices keep
/// their values; a city with no coordinates is not drawable and left out.
pub fn national_cities(
    m: &Model,
    asm: &Assembled,
    national: &mut flows::National,
    it: &mut Interner,
) {
    let cx = m.cx;
    let (trains, city_en) = (&cx.inp.trains, &cx.inp.city_en);
    let (train_cities, city_pt) = (&cx.train_cities, &m.city_pt);
    let origins = &asm.origins;

    // over the pack's trains (train_table), the same set as the sections
    let counts = flows::city_counts(it.train_ti.iter().map(|&ti| {
        (
            cx.inp.country.class_idx(&trains[ti].train_class),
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
#[expect(
    clippy::cast_possible_truncation,
    reason = "section indices written to the pack as u32; far below 2^32 sections"
)]
pub fn national_index_phase(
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
                (Some(a), Some(b)) => {
                    equirect_km_china(LatLon(*a).to_lonlat(), LatLon(*b).to_lonlat())
                }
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
