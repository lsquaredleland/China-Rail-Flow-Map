//! Assembling the per-origin output. Takes the `Model` and both directions'
//! `SectionSet`s; produces one `AtlasOrigin` per selected city (destination
//! and source stats, calls, flows, chords, dep / arr rows and their section
//! paths), the station throat pieces both directions share, and the
//! simplified throat geometry (`throat_geometry`, which also draws the
//! national trains' extra pieces).

use std::collections::HashMap;

use super::ctx::Ctx;
use super::interner::Interner;
use super::output::*;
use super::sections::*;
use super::walks::*;
use super::works::*;
use crate::geo::*;
use crate::legs::*;
use crate::legwalk::*;
use crate::polyline::*;
use crate::timetable::*;

/// Join key for a train's departure row: (train index, origin station, depart time).
type DepKey = (usize, String, String);
/// Join key for a train's arrival row: (train index, origin station, depart time, dataset index).
type ArrKey = (usize, String, String, u8);

/// What `assemble_origins` threads through the per-city loop.
pub struct Assembled {
    pub origins: Vec<AtlasOrigin>,
    /// O1: throat pieces shared by both directions; path entries `base + j`
    /// with base = that direction's section count
    pub throats: Throats,
    pub throat_drops: [u64; 2],
}

#[derive(Default)]
struct AsmCounters {
    chord_legs_out: usize,
    chord_legs_in: usize,
    pair_mismatch: u64,
}

/// The outbound half of one origin's assembly.
struct OutSide {
    dep_secs: Vec<Vec<i64>>,
    dep_chord_legs: Vec<Vec<[usize; 3]>>,
    dep_stop_pos: Vec<Vec<usize>>,
    dests: Vec<[i64; 8]>,
    calls_out: Vec<CallList>,
    chords: Vec<AtlasChord>,
    deps: Vec<AtlasDep>,
}

/// The inbound half of one origin's assembly.
struct InSide {
    arr_secs: Vec<Vec<i64>>,
    arr_chord_legs: Vec<Vec<[usize; 3]>>,
    srcs: Vec<[i64; 8]>,
    in_calls_out: Vec<InCallList>,
    arrs_out: Vec<AtlasArr>,
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_possible_wrap,
    reason = "rounded km and u64 train counts written to the atlas JSON as i64, all far below 2^53; the exact casts are the pack bytes"
)]
fn assemble_outbound(
    m: &Model,
    os: &SectionSet,
    asm: &mut Assembled,
    cnt: &mut AsmCounters,
    it: &mut Interner,
    w: &CityWork,
) -> OutSide {
    let cx = m.cx;
    let (coords, city_en, city_pt) = (&cx.inp.coords, &cx.inp.city_en, &m.city_pt);
    let lc = &m.lc;
    let station_pt = |name: &str| -> Option<[f64; 2]> { cx.station_pt(name) };
    let station_grid = &m.station_grid;
    let (sections, edge_dir_to_sec, sec_edges) = (&os.sections, &os.edge_dir_to_sec, &os.sec_edges);
    let geom = |key: &(String, String, String)| {
        leg_seqs(key, &lc.leg_cache, &lc.variant_cache).zip(m.leg_walks.get(key))
    };
    let (throats, throat_drops) = (&mut asm.throats, &mut asm.throat_drops);
    let chord_legs_out = &mut cnt.chord_legs_out;
    let inp = cx.inp;

    // dep_secs: sections in travel order, a section again whenever the
    // train runs back over it (flows dedupe per train separately, above);
    // `!sec` (= -(sec + 1)) marks a section travelled against its
    // stored point order; entries >= sections.len() are throats (O1,
    // see row_path). Positions count every entry; call sec_cnt counts
    // flow sections only (dep_leg_sec_cnt = RowPath::flow_cnt).
    let mut dep_secs: Vec<Vec<i64>> = Vec::with_capacity(w.deps.len());
    let mut dep_leg_sec_cnt: Vec<Vec<usize>> = Vec::with_capacity(w.deps.len());
    let mut dep_chord_legs: Vec<Vec<[usize; 3]>> = Vec::with_capacity(w.deps.len());
    // dep_stop_pos: per dep row, the path position of every stop after
    // boarding (entries before it = full_cnt at its stop, so the stop
    // sits at the start of the departing leg's station throat), station
    // level; times and stations come from schedules[t]
    let mut dep_stop_pos: Vec<Vec<usize>> = Vec::with_capacity(w.deps.len());
    for d in &w.deps {
        let p = row_path(
            &d.leg_keys,
            &d.leg_fwd,
            &d.leg_stop,
            &geom,
            &|u, v| edge_dir_to_sec.get(&(u, v)).copied(),
            sec_edges,
            &|_, _, p| near_station(station_grid, p).then_some(None),
            coords,
            throats,
            sections.len(),
            throat_drops,
        );
        let chord_legs = p.chord_legs;
        *chord_legs_out += chord_legs.len();
        dep_stop_pos.push(
            ((d.board + 1)..=(d.board + d.stops_after as usize))
                .map(|j| p.full_cnt[d.leg_stop.partition_point(|&s| s < j)])
                .collect(),
        );
        dep_secs.push(p.secs);
        dep_leg_sec_cnt.push(p.flow_cnt);
        dep_chord_legs.push(chord_legs);
    }
    let dep_lookup: HashMap<DepKey, usize> = w
        .deps
        .iter()
        .enumerate()
        .map(|(i, d)| ((d.ti, d.from_station.clone(), d.depart.clone()), i))
        .collect();
    let mut dests: Vec<[i64; 8]> = Vec::new();
    let mut calls_out: Vec<CallList> = Vec::new();
    for (zh, st) in &w.dests {
        let dp = match city_pt.get(zh) {
            Some(p) => *p,
            None => continue,
        };
        let idx = it.city(zh, city_en, city_pt);
        let mut times = st.times.clone();
        times.sort();
        let fastest = times.first().copied().unwrap_or(-1);
        let median_v = if times.is_empty() {
            -1
        } else {
            times[times.len() / 2]
        };
        // crow-flies km (origin pt -> destination city pt) and rail km
        // (median over direct trains of summed track leg lengths)
        let crow = equirect_km_china(LonLat(w.home_pt), LatLon(dp).to_lonlat()).round() as i64;
        let mut rail = st.rail.clone();
        rail.sort_by(f64::total_cmp);
        let rail_v = if rail.is_empty() {
            -1
        } else {
            rail[rail.len() / 2].round() as i64
        };
        dests.push([
            idx,
            st.total as i64,
            st.fast as i64,
            st.terminating as i64,
            fastest,
            median_v,
            crow,
            rail_v,
        ]);
        let mut cl: Vec<(usize, String, String, i64, u8, usize)> = Vec::new();
        for c in &st.calls {
            if let Some(di) = dep_lookup.get(&(c.ti, c.from_station.clone(), c.depart.clone())) {
                let sec_cnt = dep_leg_sec_cnt[*di]
                    .get(c.leg_cnt)
                    .copied()
                    .unwrap_or(*dep_leg_sec_cnt[*di].last().unwrap());
                cl.push((
                    *di,
                    c.arr.clone(),
                    c.dep.clone(),
                    c.off,
                    if c.term { 1 } else { 0 },
                    sec_cnt,
                ));
            }
        }
        cl.sort_by_key(|r| (r.3, mins(&r.1).unwrap_or(0)));
        if cl.len() as u64 != st.total {
            println!(
                "CALLS MISMATCH {} -> {}: {} calls vs total {}",
                w.zh,
                zh,
                cl.len(),
                st.total
            );
        }
        calls_out.push(cl);
    }
    let mut chords: Vec<AtlasChord> = Vec::new();
    for (key, n) in &w.legs {
        let resolved = leg_seqs(key, &lc.leg_cache, &lc.variant_cache).is_some();
        if resolved {
            continue;
        }
        if let (Some(p1), Some(p2)) = (station_pt(&key.0), station_pt(&key.1)) {
            let a_i = it.station(&key.0, city_en);
            let b_i = it.station(&key.1, city_en);
            chords.push(AtlasChord {
                a: a_i,
                b: b_i,
                n: *n,
                g: polyline_encode(&[[p1[1], p1[0]], [p2[1], p2[0]]]),
            });
        }
    }
    let mut deps: Vec<AtlasDep> = Vec::new();
    for d in &w.deps {
        let t_i = it.train(inp, d.ti);
        let fs_i = it.station(&d.from_station, city_en);
        let ts_i = it.station(&d.to_station, city_en);
        let tc_i = it.city(&d.to_city, city_en, city_pt);
        deps.push(AtlasDep {
            t: t_i,
            fs: fs_i,
            dep: d.depart.clone(),
            ts: ts_i,
            tc: tc_i,
            arr: d.arrive.clone(),
            dur: d.dur.unwrap_or(-1),
            stops: d.stops_after,
            set: d.set,
            km: if d.km > 0.0 { d.km.round() as i64 } else { -1 },
        });
    }
    OutSide {
        dep_secs,
        dep_chord_legs,
        dep_stop_pos,
        dests,
        calls_out,
        chords,
        deps,
    }
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_possible_wrap,
    reason = "rounded km and u64 train counts written to the atlas JSON as i64, all far below 2^53; the exact casts are the pack bytes"
)]
fn assemble_inbound(
    m: &Model,
    is_: &SectionSet,
    asm: &mut Assembled,
    cnt: &mut AsmCounters,
    it: &mut Interner,
    iw: &InCityWork,
) -> InSide {
    let cx = m.cx;
    let (coords, city_en, city_pt) = (&cx.inp.coords, &cx.inp.city_en, &m.city_pt);
    let lc = &m.lc;
    let (selected, works) = (&m.selected, &m.out.works);
    let in_station_grid = &m.in_station_grid;
    let (in_sections, in_edge_dir_to_sec, in_sec_edges) =
        (&is_.sections, &is_.edge_dir_to_sec, &is_.sec_edges);
    let geom = |key: &(String, String, String)| {
        leg_seqs(key, &lc.leg_cache, &lc.variant_cache).zip(m.leg_walks.get(key))
    };
    let (throats, throat_drops) = (&mut asm.throats, &mut asm.throat_drops);
    let chord_legs_in = &mut cnt.chord_legs_in;
    let pair_mismatch = &mut cnt.pair_mismatch;
    let inp = cx.inp;

    // arr_secs: same encoding as dep_secs (throats >= in_sections.len()),
    // in travel order (train origin -> arrival here). arr_leg_sec_cnt[li]
    // = flow sections from leg li to the arrival, so a call's sec_cnt is
    // the trailing count.
    let mut arr_secs: Vec<Vec<i64>> = Vec::with_capacity(iw.arrs.len());
    let mut arr_leg_sec_cnt: Vec<Vec<usize>> = Vec::with_capacity(iw.arrs.len());
    let mut arr_chord_legs: Vec<Vec<[usize; 3]>> = Vec::with_capacity(iw.arrs.len());
    for a in &iw.arrs {
        let p = row_path(
            &a.leg_keys,
            &a.leg_fwd,
            &a.leg_stop,
            &geom,
            &|u, v| in_edge_dir_to_sec.get(&(u, v)).copied(),
            in_sec_edges,
            &|_, _, p| near_station(in_station_grid, p).then_some(None),
            coords,
            throats,
            in_sections.len(),
            throat_drops,
        );
        let total = *p.flow_cnt.last().unwrap();
        *chord_legs_in += p.chord_legs.len();
        arr_secs.push(p.secs);
        arr_leg_sec_cnt.push(p.flow_cnt.iter().map(|c| total - c).collect());
        arr_chord_legs.push(p.chord_legs);
    }
    let arr_lookup: HashMap<ArrKey, usize> = iw
        .arrs
        .iter()
        .enumerate()
        .map(|(i, a)| ((a.ti, a.from_station.clone(), a.depart.clone(), a.set), i))
        .collect();
    let mut srcs: Vec<[i64; 8]> = Vec::new();
    let mut in_calls_out: Vec<InCallList> = Vec::new();
    for (zh, st) in &iw.sources {
        let dp = match city_pt.get(zh) {
            Some(p) => *p,
            None => continue,
        };
        let idx = it.city(zh, city_en, city_pt);
        let mut times = st.times.clone();
        times.sort();
        let fastest = times.first().copied().unwrap_or(-1);
        let median_v = if times.is_empty() {
            -1
        } else {
            times[times.len() / 2]
        };
        let crow = equirect_km_china(LonLat(iw.home_pt), LatLon(dp).to_lonlat()).round() as i64;
        let mut rail = st.rail.clone();
        rail.sort_by(f64::total_cmp);
        let rail_v = if rail.is_empty() {
            -1
        } else {
            rail[rail.len() / 2].round() as i64
        };
        srcs.push([
            idx,
            st.total as i64,
            st.fast as i64,
            st.originating as i64,
            fastest,
            median_v,
            crow,
            rail_v,
        ]);
        let mut cl: Vec<(usize, String, String, i64, u8, i64, usize)> = Vec::new();
        for c in &st.calls {
            if let Some(ai) =
                arr_lookup.get(&(c.ti, c.okey_station.clone(), c.okey_depart.clone(), c.set))
            {
                let bfs_i = it.station(&c.from_station, city_en);
                let sec_cnt = arr_leg_sec_cnt[*ai]
                    .get(c.leg_start)
                    .copied()
                    .unwrap_or(arr_leg_sec_cnt[*ai][0]);
                cl.push((
                    *ai,
                    c.depart.clone(),
                    c.arr.clone(),
                    c.off,
                    if c.started { 1 } else { 0 },
                    bfs_i,
                    sec_cnt,
                ));
            }
        }
        cl.sort_by_key(|r| (r.3, mins(&r.2).unwrap_or(0)));
        if cl.len() as u64 != st.total {
            println!(
                "IN CALLS MISMATCH {} <- {}: {} calls vs total {}",
                iw.zh,
                zh,
                cl.len(),
                st.total
            );
        }
        in_calls_out.push(cl);
        // pair identity: srcs[X][P] must equal dests[P][X] when P is selected
        if let Some(pi) = selected.iter().position(|c| c == zh) {
            match works[pi].dests.iter().find(|(dz, _)| dz == &iw.zh) {
                Some((_, dst)) => {
                    if dst.total != st.total {
                        *pair_mismatch += 1;
                        println!(
                            "PAIR IDENTITY MISMATCH {} -> {}: out {} vs in {}",
                            zh, iw.zh, dst.total, st.total
                        );
                    }
                }
                None => {
                    *pair_mismatch += 1;
                    println!("PAIR IDENTITY MISSING {} -> {}", zh, iw.zh);
                }
            }
        }
    }
    let mut arrs_out: Vec<AtlasArr> = Vec::new();
    for a in &iw.arrs {
        let t_i = it.train(inp, a.ti);
        let fs_i = it.station(&a.from_station, city_en);
        let fc_i = it.city(&a.from_city, city_en, city_pt);
        let ts_i = it.station(&a.arr_station, city_en);
        arrs_out.push(AtlasArr {
            t: t_i,
            fs: fs_i,
            fc: fc_i,
            dep: a.depart.clone(),
            ts: ts_i,
            arr: a.arrive.clone(),
            dur: a.dur.unwrap_or(-1),
            stops: a.stops_before,
            set: a.set,
            km: if a.km > 0.0 { a.km.round() as i64 } else { -1 },
        });
    }
    InSide {
        arr_secs,
        arr_chord_legs,
        srcs,
        in_calls_out,
        arrs_out,
    }
}

/// Assemble origins.
pub fn assemble_origins(
    m: &Model,
    os: &SectionSet,
    is_: &SectionSet,
    it: &mut Interner,
) -> Assembled {
    let en = |c: &str| -> String { m.cx.inp.en(c) };
    let out = &m.out;
    let mut asm = Assembled {
        origins: Vec::new(),
        throats: Throats::default(),
        throat_drops: [0u64; 2],
    };
    let mut cnt = AsmCounters::default();
    for (ci, w) in out.works.iter().enumerate() {
        let o = assemble_outbound(m, os, &mut asm, &mut cnt, it, w);
        let iw = &m.in_works[ci];
        let i = assemble_inbound(m, is_, &mut asm, &mut cnt, it, iw);
        asm.origins.push(AtlasOrigin {
            zh: w.zh.clone(),
            en: en(&w.zh),
            pt: w.home_pt,
            outbound: w.outbound,
            fully_tracked: w.fully_tracked,
            dests: o.dests,
            calls: o.calls_out,
            flows: os.flows_per_city[ci].clone(),
            chords: o.chords,
            deps: o.deps,
            dep_secs: o.dep_secs,
            dep_chord_legs: o.dep_chord_legs,
            dep_stop_pos: o.dep_stop_pos,
            inbound: iw.arrivals,
            srcs: i.srcs,
            in_calls: i.in_calls_out,
            in_flows: is_.flows_per_city[ci].clone(),
            arrs: i.arrs_out,
            arr_secs: i.arr_secs,
            arr_chord_legs: i.arr_chord_legs,
        });
    }
    let (skipped_rows, skipped_trains, skipped_example) =
        (&out.skipped_rows, &out.skipped_trains, &out.skipped_example);
    let (pair_mismatch, chord_legs_out, chord_legs_in) =
        (cnt.pair_mismatch, cnt.chord_legs_out, cnt.chord_legs_in);
    let lc = &m.lc;

    println!("pair identity mismatches: {pair_mismatch}");
    println!(
        "dep rows with stations lacking a city call: {} ({} trains): home city {}, terminus city {}, intermediate city {}",
        skipped_rows[3],
        skipped_trains.len(),
        skipped_rows[0],
        skipped_rows[1],
        skipped_rows[2]
    );
    println!("  examples (home / terminus / intermediate): {skipped_example:?}");
    println!("chord legs (per-train rows): out {chord_legs_out} in {chord_legs_in}");
    println!(
        "variant legs: {} resolved via override tiling, {} fell back to base pair geometry",
        lc.variant_stats.0, lc.variant_stats.1
    );
    asm
}

/// O1 throat geometry, simplified like the sections; also fills the national
/// trains' extra pieces. Returns the throat pieces.
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a signed path entry's id (`!id` when reversed) is a non-negative table index"
)]
pub fn throat_geometry(
    cx: &Ctx,
    asm: &Assembled,
    extra_chains: &[Vec<i64>],
    national_trains: &mut NationalTrains,
    os: &SectionSet,
    is_: &SectionSet,
) -> Vec<String> {
    let coords = &cx.inp.coords;
    let (origins, throats, throat_drops) = (&asm.origins, &asm.throats, asm.throat_drops);
    let (sections, in_sections) = (&os.sections, &is_.sections);

    let mut throat_pts = 0usize;
    let throat_geo: Vec<String> = throats
        .chains
        .iter()
        .map(|chain| {
            let raw: Vec<[f64; 2]> = chain.iter().map(|id| coords[id]).collect();
            let simp: Vec<[f64; 2]> = dp_keep(&raw, 0.00035)
                .iter()
                .map(|p| round_pt(*p, 4))
                .collect();
            throat_pts += simp.len();
            polyline_encode(&simp)
        })
        .collect();
    let mut extra_km = 0.0f64;
    let extra_geo: Vec<String> = extra_chains
        .iter()
        .map(|chain| {
            let raw: Vec<[f64; 2]> = chain.iter().map(|id| coords[id]).collect();
            extra_km += raw
                .windows(2)
                .map(|w| equirect_km_china(LonLat(w[0]), LonLat(w[1])))
                .sum::<f64>();
            let simp: Vec<[f64; 2]> = dp_keep(&raw, 0.00035)
                .iter()
                .map(|p| round_pt(*p, 4))
                .collect();
            polyline_encode(&simp)
        })
        .collect();
    println!(
        "national trains extra pieces: {} ({extra_km:.1} km of head track the shared sections and throats do not draw)",
        extra_geo.len()
    );
    national_trains.extra = extra_geo;
    let throat_refs = |rows: &dyn Fn(&AtlasOrigin) -> &Vec<Vec<i64>>, base: usize| -> usize {
        origins
            .iter()
            .flat_map(|o| rows(o).iter().flatten())
            .filter(|&&v| (if v < 0 { !v } else { v }) as usize >= base)
            .count()
    };
    println!(
        "throats: {} pieces, {} points; row refs out {} in {}; flow repeats that dropped throats {} ({} across a leg boundary)",
        throat_geo.len(),
        throat_pts,
        throat_refs(&|o| &o.dep_secs, sections.len()),
        throat_refs(&|o| &o.arr_secs, in_sections.len()),
        throat_drops[0],
        throat_drops[1]
    );
    throat_geo
}
