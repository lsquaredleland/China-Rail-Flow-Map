/* The national files as compact varint streams (writer and reference
   decoder: pipeline/pack/src/national.rs; layout: docs/PACK_FORMAT.md
   "National files"). Each reader rebuilds what its JSON twin holds, as typed
   arrays where it is large, by lookups, copies and running sums:
   - atlas-v2-national-trains.bin (crfm-ntrains-1): every train's path from
     route legs keyed by the timetable's station pairs; stop positions are
     the running sums of the leg lengths.
   - atlas-v2-national-index.bin (crfm-nindex-1): the filter bins, each
     train's sections (the legs' lists joined, each once) and its departure
     and arrival cities with their minutes, read from the timetable stops the
     file names (the city is the stop station's, the minute the stop's).
   - atlas-v2-national-entries.bin (crfm-nentries-1): per train, in the
     index's section order, the tick it first reaches each section; sorted
     here into per-class, per-section lists.
   Every count is bounded by the bytes left; anything that is not exactly
   such a file throws a FmtError ("rebuild the data pack"). */
import type {
  ChordLeg,
  NationalEntries,
  NationalIndex,
  NationalTrainsPack,
  RawStation,
  SchedulesData,
} from "../../types";
import { requireFmt } from "../decode";
import { fail } from "./guards";
import { LegStore } from "./legs";
import { Streams, hasMagic } from "./varint";

const NATIONAL_TRAINS_FORMAT = "crfm-ntrains-1";
const NATIONAL_INDEX_FORMAT = "crfm-nindex-1";
const NATIONAL_ENTRIES_FORMAT = "crfm-nentries-1";

export const isNationalTrains = (u8: Uint8Array) => hasMagic(u8, NATIONAL_TRAINS_FORMAT);
export const isNationalIndex = (u8: Uint8Array) => hasMagic(u8, NATIONAL_INDEX_FORMAT);
export const isNationalEntries = (u8: Uint8Array) => hasMagic(u8, NATIONAL_ENTRIES_FORMAT);

type Schedules = SchedulesData["schedules"];
const DAY_MIN = 1440;
const N_CLASS = 8;
const MAX_SECTIONS = 1 << 24;

const mod = (x: number, m: number) => ((x % m) + m) % m;

/** The minute of day of a stop row's departure (dep) or arrival, or -1. */
function stopMinute(row: readonly (number | undefined)[], dep: boolean): number {
  const m = (dep ? row[2] : row[1]) ?? -1;
  return m >= 0 ? mod(m, DAY_MIN) : -1;
}

function requireSchedules(sched: Schedules, n: number, url: string): void {
  if (!Array.isArray(sched) || sched.length !== n) fail(url, `${n} trains, the timetable has ${sched?.length}`);
}

/* ---------- national trains ---------- */

interface TrainsMeta {
  chords: [number, ChordLeg[]][];
  extra: string[];
  on_sec: [number, number][];
}
/** The trains file's JSON fields: three lists, as the JSON file holds them. */
function isTrainsMeta(d: unknown): d is TrainsMeta {
  return (
    typeof d === "object" &&
    d !== null &&
    "chords" in d &&
    Array.isArray(d.chords) &&
    "extra" in d &&
    Array.isArray(d.extra) &&
    "on_sec" in d &&
    Array.isArray(d.on_sec)
  );
}

const TR = { META: 0, WALK: 1, REF: 2, LEG_LEN: 3, LEG_ID: 4, FLIP: 5, CUM_LEN: 6, CUM_STEP: 7 } as const;
const EMPTY_I32 = new Int32Array(0);
const EMPTY_U32 = new Uint32Array(0);

/** Decode atlas-v2-national-trains.bin against the timetable it refers to:
    the JSON's content (extra_cum in whole metres, as the lengths file), the
    paths and stop positions as views into two typed arrays. */
export function decodeNationalTrains(u8: Uint8Array, sched: Schedules, url: string): NationalTrainsPack {
  const st = Streams.open(u8, NATIONAL_TRAINS_FORMAT, 3, 8, url);
  const [fmt, nSec, nThr] = st.header;
  requireFmt(fmt, url);
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(st.take(TR.META)));
  } catch {
    fail(url, "unreadable fields");
  }
  if (!isTrainsMeta(raw)) fail(url, "fields are not the expected ones");
  const meta = raw;
  const nT = sched.length;
  // Pass 1: every train's signed legs (references resolved, new legs read).
  const legs = new LegStore(url);
  const tmp: number[] = [];
  const readNew = () => {
    const n = st.count(TR.LEG_LEN, st.left(TR.LEG_ID), "a leg's length");
    tmp.length = 0;
    for (let j = 0; j < n; j++) tmp.push(st.z(TR.LEG_ID));
    const flip = st.u(TR.FLIP);
    if (flip > 1) fail(url, "a flip bit is not 0 or 1");
    if (flip) {
      tmp.reverse();
      for (let j = 0; j < n; j++) tmp[j] = ~tmp[j];
    }
    return legs.push(tmp);
  };
  const legOff = new Uint32Array(nT + 1);
  const walked: number[] = [];
  let total = 0;
  for (let t = 0; t < nT; t++) {
    const w = st.u(TR.WALK);
    if (w > 1) fail(url, `train ${t}: walk flag ${w}`);
    const s = sched[t];
    if (w)
      for (let i = 0; i + 1 < s.length; i++) {
        const l = legs.ref(s[i][0], s[i + 1][0], st.u(TR.REF), readNew);
        walked.push(l);
        total += legs.len(l);
      }
    legOff[t + 1] = walked.length;
  }
  // Pass 2: the paths and the stop positions (running sums of leg lengths).
  const pathBuf = new Int32Array(total);
  const stopBuf = new Uint32Array(walked.length);
  const paths: Int32Array[] = new Array<Int32Array>(nT);
  const stopPos: Uint32Array[] = new Array<Uint32Array>(nT);
  let p = 0;
  for (let t = 0; t < nT; t++) {
    const p0 = p;
    for (let q = legOff[t]; q < legOff[t + 1]; q++) {
      p = legs.copy(walked[q], pathBuf, p);
      stopBuf[q] = p - p0;
    }
    paths[t] = p > p0 ? pathBuf.subarray(p0, p) : EMPTY_I32;
    stopPos[t] = legOff[t + 1] > legOff[t] ? stopBuf.subarray(legOff[t], legOff[t + 1]) : EMPTY_U32;
  }
  const extraCum: number[][] = [];
  for (let e = 0; e < meta.extra.length; e++) {
    const n = st.count(TR.CUM_LEN, st.left(TR.CUM_STEP), "a length count");
    const c = new Array<number>(n);
    let m = 0;
    for (let i = 0; i < n; i++) c[i] = (m += st.z(TR.CUM_STEP)) / 1000;
    extraCum.push(c);
  }
  st.done();
  return {
    fmt,
    n_sec: nSec,
    n_thr: nThr,
    paths,
    stop_pos: stopPos,
    chords: meta.chords,
    extra: meta.extra,
    on_sec: meta.on_sec,
    extra_cum: extraCum,
  };
}

/* ---------- national index ---------- */

const IX = {
  HOUR: 0,
  DIST_KM: 1,
  DIST_MI: 2,
  DUR: 3,
  WALK: 4,
  REF: 5,
  LEG_LEN: 6,
  LEG_SEC: 7,
  EV_COUNT: 8,
  EV_GAP: 9,
  EX_COUNT: 10,
  EX_CITY: 11,
  EX_MIN: 12,
} as const;

/** Decode atlas-v2-national-index.bin against the timetable and the shared
    station table (each station's city). */
export function decodeNationalIndex(
  u8: Uint8Array,
  sched: Schedules,
  stations: readonly RawStation[],
  url: string,
): NationalIndex {
  const st = Streams.open(u8, NATIONAL_INDEX_FORMAT, 3, 13, url);
  const [fmt, nSec, nTrain] = st.header;
  requireFmt(fmt, url);
  if (nSec > MAX_SECTIONS) fail(url, "too many sections");
  requireSchedules(sched, nTrain, url);
  const bin = (s: number) => {
    const a = new Int8Array(nTrain);
    for (let t = 0; t < nTrain; t++) {
      const v = st.z(s);
      if (v < -128 || v > 127) fail(url, "a filter bin out of range");
      a[t] = v;
    }
    return a;
  };
  const hour = bin(IX.HOUR),
    distKm = bin(IX.DIST_KM),
    distMi = bin(IX.DIST_MI),
    dur = bin(IX.DUR);
  // Section lists per leg, keyed by the directed station pair.
  const listOff: number[] = [0];
  const listSec: number[] = [];
  const byPair = new Map<number, number[]>();
  const seen = new Uint8Array(nSec);
  const secOff = new Uint32Array(nTrain + 1);
  const secs: number[] = [];
  const depOff = new Uint32Array(nTrain + 1),
    arrOff = new Uint32Array(nTrain + 1);
  const dep: number[] = [],
    depMin: number[] = [],
    arr: number[] = [],
    arrMin: number[] = [];
  const ev: [number, number][] = [];
  const cityOf = (station: number): number => {
    const c = stations[station]?.city;
    if (c === undefined) fail(url, `station ${station} has no city`);
    return c;
  };
  for (let t = 0; t < nTrain; t++) {
    const s = sched[t];
    const w = st.u(IX.WALK);
    if (w > 1) fail(url, `train ${t}: walk flag ${w}`);
    const t0 = secs.length;
    if (w)
      for (let i = 0; i + 1 < s.length; i++) {
        const a = s[i][0],
          b = s[i + 1][0];
        if (!(a >= 0 && b >= 0 && a < 1 << 21 && b < 1 << 21)) fail(url, "a station id out of range");
        const key = a * (1 << 21) + b;
        let list = byPair.get(key);
        if (!list) byPair.set(key, (list = []));
        const r = st.u(IX.REF);
        let l: number;
        if (r === list.length) {
          const n = st.count(IX.LEG_LEN, st.left(IX.LEG_SEC), "a leg's length");
          let prev = 0;
          for (let j = 0; j < n; j++) {
            prev += st.z(IX.LEG_SEC);
            if (!(prev >= 0 && prev < nSec)) fail(url, `section ${prev} out of range`);
            listSec.push(prev);
          }
          listOff.push(listSec.length);
          list.push((l = listOff.length - 2));
        } else if (r < list.length) l = list[r];
        else fail(url, `train ${t}: a leg reference out of range`);
        for (let j = listOff[l]; j < listOff[l + 1]; j++) {
          const x = listSec[j];
          if (!seen[x]) {
            seen[x] = 1;
            secs.push(x);
          }
        }
      }
    for (let j = t0; j < secs.length; j++) seen[secs[j]] = 0;
    secOff[t + 1] = secs.length;
    for (const isDep of [true, false]) {
      ev.length = 0;
      const n = st.count(IX.EV_COUNT, s.length, "an event count");
      let next = 0;
      for (let i = 0; i < n; i++) {
        const k = next + st.u(IX.EV_GAP);
        if (k >= s.length) fail(url, `train ${t}: a stop reference past its last stop`);
        next = k + 1;
        const m = stopMinute(s[k], isDep);
        if (m < 0) fail(url, `train ${t}: stop ${k} has no such time`);
        ev.push([cityOf(s[k][0]), m]);
      }
      const nx = st.count(IX.EX_COUNT, st.left(IX.EX_CITY), "an exception count");
      for (let i = 0; i < nx; i++) ev.push([st.u(IX.EX_CITY), st.u(IX.EX_MIN)]);
      ev.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
      const ids = isDep ? dep : arr,
        mins = isDep ? depMin : arrMin;
      for (let i = 0; i < ev.length; i++) {
        if (i > 0 && ev[i][0] === ev[i - 1][0]) fail(url, `train ${t}: a city twice`);
        if (ev[i][1] >= DAY_MIN) fail(url, "an event minute past the day");
        ids.push(ev[i][0]);
        mins.push(ev[i][1]);
      }
      (isDep ? depOff : arrOff)[t + 1] = ids.length;
    }
  }
  st.done();
  return {
    fmt,
    n_sec: nSec,
    n_train: nTrain,
    hour,
    dist_km: distKm,
    dist_mi: distMi,
    dur,
    secOff,
    secs: Uint32Array.from(secs),
    depOff,
    dep: Uint32Array.from(dep),
    depMin: Uint16Array.from(depMin),
    arrOff,
    arr: Uint32Array.from(arr),
    arrMin: Uint16Array.from(arrMin),
  };
}

/* ---------- national entries ---------- */

/** Decode atlas-v2-national-entries.bin: the ticks stored per train in the
    index's section order (`ix.secs`), sorted into per-class, per-section
    lists. `ci[t]` is train t's class bucket (`train_table[t].ci`). */
export function decodeNationalEntries(
  u8: Uint8Array,
  ix: NationalIndex,
  sched: Schedules,
  ci: ArrayLike<number>,
  url: string,
): NationalEntries {
  const st = Streams.open(u8, NATIONAL_ENTRIES_FORMAT, 4, 2, url);
  const [fmt, nSec, trains, tpm] = st.header;
  requireFmt(fmt, url);
  if (nSec !== ix.n_sec) fail(url, `${nSec} sections, the national index has ${ix.n_sec}`);
  if (!(tpm > 0 && tpm * DAY_MIN <= 65536)) fail(url, "ticks_per_min out of range");
  const nT = ix.n_train;
  requireSchedules(sched, nT, url);
  if (ci.length !== nT) fail(url, "the train table does not match the national index");
  const day = DAY_MIN * tpm;
  const N = ix.secs.length;
  // Each entry's (class, section) key and tick, in file order.
  const key = new Uint32Array(N);
  const tick = new Uint16Array(N);
  const byTick = new Uint32Array(day + 1);
  for (let t = 0; t < nT; t++) {
    const c = ci[t];
    const a = ix.secOff[t],
      b = ix.secOff[t + 1];
    if (a === b) continue;
    if (!(c >= 0 && c < N_CLASS)) fail(url, `train ${t}: no class bucket`);
    const f = stopMinute(sched[t][0] ?? [], true);
    let k = mod((f < 0 ? 0 : f * tpm) + st.z(0), day);
    for (let j = a; j < b; j++) {
      if (j > a) k = mod(k + st.z(1), day);
      key[j] = c * nSec + ix.secs[j];
      tick[j] = k;
      byTick[k + 1]++;
    }
  }
  st.done();
  // Counting sort by tick, then each (class, section) list fills in tick order.
  for (let k = 0; k < day; k++) byTick[k + 1] += byTick[k];
  const order = new Uint32Array(N);
  for (let j = 0; j < N; j++) order[byTick[tick[j]]++] = j;
  const off: Uint32Array[] = [];
  const ticks: Uint16Array[] = [];
  const cur: Uint32Array[] = [];
  const count = new Uint32Array(N_CLASS * nSec);
  for (let j = 0; j < N; j++) count[key[j]]++;
  for (let c = 0; c < N_CLASS; c++) {
    const o = new Uint32Array(nSec + 1);
    for (let s = 0; s < nSec; s++) o[s + 1] = o[s] + count[c * nSec + s];
    off.push(o);
    ticks.push(new Uint16Array(o[nSec]));
    cur.push(o.slice(0, nSec));
  }
  for (let q = 0; q < N; q++) {
    const j = order[q];
    const c = Math.floor(key[j] / nSec),
      s = key[j] - c * nSec;
    ticks[c][cur[c][s]++] = tick[j];
  }
  return { fmt, n_sec: nSec, trains, ticks_per_min: tpm, off, ticks };
}
