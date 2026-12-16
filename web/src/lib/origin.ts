/* The per-origin view-model: buildOrigin turns the decoded atlas into
   the dests / srcs / flows / train rows the UI reads. */
import type { ArrVM, DayTimelineVM, DecodedAtlas, DepVM, DestVM, OriginVM, SrcVM } from "../types";
import { decodeFlat, decodeSecs, flatBB } from "./decode";
import { ARR, CALL, DEP, FLOW, IN_CALL } from "./pack/columns";
import { enName, fmtClock } from "./format";
import { buildDayTimeline } from "./timeline";

/* ---------- per-origin view-model ---------- */

/** A row's journey distance: its km when known, else the pack's crow-flies
    km for its city (`crow_km` / `in_crow_km`). */
function rowDist(km: number, city: number, crow: Map<number, number>): number {
  if (km > 0) return km;
  const d = crow.get(city);
  if (d === undefined) {
    const err = new Error(`no distance for a row to city ${city}; rebuild the data pack`);
    err.name = "FmtError";
    throw err;
  }
  return d;
}

/** The class bucket names in index order, as the UI labels them. The pack
    owns the classification (`train_table[].ci`) and states this order
    (shared `class_buckets`, checked at load by requireShared). */
export const FLOW_CLASSES = ["G", "D", "C", "S", "Z", "T", "K", "plain"] as const;

/** Bucket index of a class name chosen in the UI (a FLOW_CLASSES entry; -1 if none). */
export function flowClassIndex(name: string): number {
  return (FLOW_CLASSES as readonly string[]).indexOf(name);
}

export function buildOrigin(atlas: DecodedAtlas, idx: number): OriginVM {
  const { data } = atlas;
  const o = data.origins[idx];
  const flows = o.flows.map((f) => ({
    s: f[FLOW.sec],
    n: f[FLOW.trains],
    byClass: [
      f[FLOW.g] || 0,
      f[FLOW.d] || 0,
      f[FLOW.c] || 0,
      f[FLOW.s] || 0,
      f[FLOW.z] || 0,
      f[FLOW.t] || 0,
      f[FLOW.k] || 0,
      f[FLOW.plain] || 0,
    ],
  }));
  // Widest first, narrower on top: strokes are opaque, so where a
  // narrower section shares ground with a wider one it reads as a
  // clean step down in width, never a ghost stripe inside the band,
  // and junction overlaps cannot double-darken.
  flows.sort((a, b) => b.n - a.n);
  // Departures are built first: each destination's `calls` list joins
  // back into this array by index, so a calling train carries its code,
  // boarding station/time and final terminus with it.
  // v2 deps rows are positional:
  // [train, from-station, dep minutes, to-station, to-city, arr minutes,
  //  duration, stops, km].
  const crow = new Map(o.crow_km);
  const deps: DepVM[] = (o.deps || []).map((d, di) => {
    const t = data.train_table[d[DEP.train]];
    const fs = data.station_table[d[DEP.fromSta]];
    const ts = data.station_table[d[DEP.toSta]];
    const tc = data.city_table[d[DEP.toCity]];
    const dp = (o.dep_secs && o.dep_secs[di]) || [];
    const ds = decodeSecs(dp, data.sections.length);
    const rec: DepVM = {
      t: d[DEP.train],
      code: t.code,
      cls: t.class,
      ci: t.ci,
      dep: fmtClock(d[DEP.depMin]),
      arr: fmtClock(d[DEP.arrMin]),
      depMins: d[DEP.depMin],
      arrMins: d[DEP.arrMin],
      dur: d[DEP.dur],
      stops: d[DEP.stops],
      tcIdx: d[DEP.toCity],
      fsZh: fs.zh,
      fsEn: fs.en,
      tsZh: ts.zh,
      tsEn: ts.en,
      tcZh: tc.zh,
      tcEn: enName(tc.en),
      km: d[DEP.km],
      distKm: rowDist(d[DEP.km], d[DEP.toCity], crow),
      hay: "",
      secs: ds.secs,
      secRevs: ds.revs,
      path: dp,
      chordLegs: (o.dep_chord_legs && o.dep_chord_legs[di]) || [],
      stopPos: (o.dep_stop_pos && o.dep_stop_pos[di]) || [],
    };
    rec.hay = (
      rec.code +
      " " +
      rec.cls +
      " " +
      rec.fsZh +
      " " +
      rec.fsEn +
      " " +
      rec.tsZh +
      " " +
      rec.tsEn +
      " " +
      rec.tcZh +
      " " +
      tc.en +
      " " +
      rec.tcEn
    ).toLowerCase();
    return rec;
  });
  const dests: DestVM[] = o.dests.map((d, di) => {
    const c = data.city_table[d[0]];
    return {
      idx: d[0],
      zh: c.zh,
      en: enName(c.en),
      pt: c.pt,
      trains: d[1],
      fast: d[2],
      endpoint: d[3],
      terminating: d[3],
      fastest: d[4],
      median: d[5],
      crow: d[6],
      rail: d[7],
      nn: 0,
      arrTimes: ((o.calls || [])[di] || [])
        .map((call) => (call[CALL.arrMin] >= 0 ? call[CALL.dayOff] * 1440 + call[CALL.arrMin] : -1))
        .filter((t) => t >= 0)
        .sort((a, b) => a - b),
      calls: ((o.calls || [])[di] || []).map((call) => {
        const rawDep = (o.deps || [])[call[CALL.dep]];
        const depMins = rawDep ? rawDep[DEP.depMin] : -1;
        const dur =
          depMins >= 0 && call[CALL.arrMin] >= 0 ? call[CALL.dayOff] * 1440 + call[CALL.arrMin] - depMins : -1;
        return {
          dep: deps[call[CALL.dep]],
          arr: fmtClock(call[CALL.arrMin]),
          depAt: call[CALL.term] === 1 ? "—" : fmtClock(call[CALL.depMin]),
          dur: dur > 0 ? dur : -1,
          dayOff: call[CALL.dayOff],
          term: call[CALL.term] === 1,
          secCnt:
            call[CALL.secCnt] !== undefined
              ? call[CALL.secCnt]!
              : deps[call[CALL.dep]]
                ? deps[call[CALL.dep]].secs.length
                : 0,
          arrMins: call[CALL.arrMin] >= 0 ? call[CALL.dayOff] * 1440 + call[CALL.arrMin] : -1,
        };
      }),
    };
  });
  dests.sort((a, b) => b.trains - a.trains);
  // Nearest-neighbour distance for every destination: the label pass
  // places the most squeezed termini first (Hong Kong's dot sits ~5 px
  // from Shenzhen's at national scale), before their neighbours' labels
  // take the only free spots around them.
  for (let di = 0; di < dests.length; di++) {
    let best2 = Infinity;
    for (let dj = 0; dj < dests.length; dj++) {
      if (dj === di) continue;
      const ddx = dests[di].pt[0] - dests[dj].pt[0];
      const ddy = dests[di].pt[1] - dests[dj].pt[1];
      const dd2 = ddx * ddx + ddy * ddy;
      if (dd2 < best2) best2 = dd2;
    }
    dests[di].nn = Math.sqrt(best2);
  }
  const chords = o.chords.map((ch) => {
    const f = decodeFlat(ch.g);
    return { a: ch.a, b: ch.b, n: ch.n, flat: f, count: f.length / 2, bb: flatBB(f) };
  });
  chords.sort((a, b) => a.n - b.n);

  /* ---------- inbound mirror ---------- */
  // The inbound fields are absent until the inbound files have loaded;
  // every inbound list then builds as empty and the header/table counts
  // stay at zero behind the map's loading affordance.
  const inFlows = (o.in_flows || []).map((f) => ({
    s: f[FLOW.sec],
    n: f[FLOW.trains],
    byClass: [
      f[FLOW.g] || 0,
      f[FLOW.d] || 0,
      f[FLOW.c] || 0,
      f[FLOW.s] || 0,
      f[FLOW.z] || 0,
      f[FLOW.t] || 0,
      f[FLOW.k] || 0,
      f[FLOW.plain] || 0,
    ],
  }));
  inFlows.sort((a, b) => b.n - a.n);
  // Arrivals are built before the sources: each source's `in_calls`
  // list joins back into this array by index, exactly as outbound
  // calls join into deps.
  // v2 arrs rows are positional:
  // [train, origin-station, origin-city, dep minutes, arrival-station,
  //  arr minutes, duration, stops, km].
  const inCrow = new Map(o.in_crow_km);
  const arrs: ArrVM[] = (o.arrs || []).map((a, ai) => {
    const t = data.train_table[a[ARR.train]];
    const fs = data.station_table[a[ARR.fromSta]];
    const ts = data.station_table[a[ARR.arrSta]];
    const fc = data.city_table[a[ARR.fromCity]];
    const ap = (o.arr_secs && o.arr_secs[ai]) || [];
    const as = decodeSecs(ap, data.in_sections.length);
    const rec: ArrVM = {
      t: a[ARR.train],
      code: t.code,
      cls: t.class,
      ci: t.ci,
      dep: fmtClock(a[ARR.depMin]),
      arr: fmtClock(a[ARR.arrMin]),
      depMins: a[ARR.depMin],
      arrMins: a[ARR.arrMin],
      dur: a[ARR.dur],
      stops: a[ARR.stops],
      dayOff: a[ARR.dur] >= 0 ? Math.floor((a[ARR.depMin] + a[ARR.dur]) / 1440) : 0,
      fcIdx: a[ARR.fromCity],
      fcZh: fc.zh,
      fcEn: enName(fc.en),
      fsZh: fs.zh,
      fsEn: fs.en,
      tsZh: ts.zh,
      tsEn: ts.en,
      km: a[ARR.km],
      distKm: rowDist(a[ARR.km], a[ARR.fromCity], inCrow),
      hay: "",
      secs: as.secs,
      secRevs: as.revs,
      path: ap,
      chordLegs: (o.arr_chord_legs && o.arr_chord_legs[ai]) || [],
    };
    rec.hay = (
      rec.code +
      " " +
      rec.cls +
      " " +
      rec.fsZh +
      " " +
      rec.fsEn +
      " " +
      rec.tsZh +
      " " +
      rec.tsEn +
      " " +
      rec.fcZh +
      " " +
      fc.en +
      " " +
      rec.fcEn
    ).toLowerCase();
    return rec;
  });
  const srcs: SrcVM[] = (o.srcs || []).map((s, si) => {
    const c = data.city_table[s[0]];
    return {
      idx: s[0],
      zh: c.zh,
      en: enName(c.en),
      pt: c.pt,
      trains: s[1],
      fast: s[2],
      endpoint: s[3],
      originating: s[3],
      fastest: s[4],
      median: s[5],
      crow: s[6],
      rail: s[7],
      nn: 0,
      arrTimes: ((o.in_calls || [])[si] || [])
        .map((call) => call[IN_CALL.boardMin])
        .filter((t) => t >= 0)
        .sort((a, b) => a - b),
      inCalls: ((o.in_calls || [])[si] || []).map((call) => {
        const bs = data.station_table[call[IN_CALL.boardSta]];
        const dur =
          call[IN_CALL.boardMin] >= 0 && call[IN_CALL.arrMin] >= 0
            ? call[IN_CALL.dayOff] * 1440 + call[IN_CALL.arrMin] - call[IN_CALL.boardMin]
            : -1;
        return {
          arr: arrs[call[IN_CALL.arr]],
          board: fmtClock(call[IN_CALL.boardMin]),
          arrTime: fmtClock(call[IN_CALL.arrMin]),
          dur: dur > 0 ? dur : -1,
          dayOff: call[IN_CALL.dayOff],
          started: call[IN_CALL.started] === 1,
          bsZh: bs ? bs.zh : "—",
          bsEn: bs ? bs.en : "",
          secCnt:
            call[IN_CALL.secCnt] !== undefined
              ? call[IN_CALL.secCnt]!
              : arrs[call[IN_CALL.arr]]
                ? arrs[call[IN_CALL.arr]].secs.length
                : 0,
          boardMins: call[IN_CALL.boardMin],
          arrMins: call[IN_CALL.arrMin] >= 0 ? call[IN_CALL.dayOff] * 1440 + call[IN_CALL.arrMin] : -1,
        };
      }),
    };
  });
  srcs.sort((a, b) => b.trains - a.trains);
  for (let si = 0; si < srcs.length; si++) {
    let best2 = Infinity;
    for (let sj = 0; sj < srcs.length; sj++) {
      if (sj === si) continue;
      const ddx = srcs[si].pt[0] - srcs[sj].pt[0];
      const ddy = srcs[si].pt[1] - srcs[sj].pt[1];
      const dd2 = ddx * ddx + ddy * ddy;
      if (dd2 < best2) best2 = dd2;
    }
    srcs[si].nn = Math.sqrt(best2);
  }
  const res: OriginVM = {
    o,
    en: enName(o.en),
    flows,
    dests,
    chords,
    deps,
    maxFlow: flows.length ? flows[0].n : 0,
    inFlows,
    srcs,
    arrs,
    maxInFlow: inFlows.length ? inFlows[0].n : 0,
  };

  let timelineCache: DayTimelineVM | undefined;

  Object.defineProperty(res, "timeline", {
    get() {
      // The track lengths load last (phase 2): no timeline until they are in.
      if (!timelineCache && deps.length > 0 && atlas.sec.cum) {
        timelineCache = buildDayTimeline(res, atlas);
      }
      return timelineCache;
    },
    set(v) {
      timelineCache = v;
    },
    configurable: true,
    enumerable: true,
  });

  return res;
}
