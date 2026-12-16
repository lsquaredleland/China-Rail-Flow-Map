/* The tables files (atlas-v2-out-tables-2.safetensors,
   atlas-v2-in-tables-2.safetensors), layout crfm-tables-2: the content of
   the out / in tables JSON coded for the wire, read against the timetable.
   The writer: pipeline/pack/src/tables.rs; the layout: docs/PACK_FORMAT.md
   "Tables". This rebuilds the layout 1 columns (decode.ts `Columns`) the
   expansion reads, as typed arrays. The work is mechanical: running sums of
   lengths, copies of stored route legs, scattering stored columns into rows,
   and reading the stations and clock times a stored stop index points at in
   the timetable. Every field that carries a rule is stored. */
import type { SchedulesData } from "../../types";
import { readSafetensors, requireFmt } from "../decode";
import type { Columns, Tensors } from "../decode";
import { fail } from "./guards";

const FORMAT = "crfm-tables-2";

type Stops = SchedulesData["schedules"];
type Arr = Tensors["cols"][string]["v"];

/** The stored fields: [row index, tensor suffix]. The rest are lookups. */
const OUT_ROW: [number, string][] = [
  [0, "train"],
  [4, "toCity"],
  [6, "dur"],
  [7, "stops"],
  [8, "km"],
];
const IN_ROW: [number, string][] = [
  [0, "train"],
  [2, "fromCity"],
  [6, "dur"],
  [7, "stops"],
  [8, "km"],
];
const OUT_CALL: [number, string][] = [
  [0, "dep"],
  [3, "dayOff"],
  [4, "term"],
  [5, "secCnt"],
];
const IN_CALL: [number, string][] = [
  [0, "arr"],
  [3, "dayOff"],
  [4, "started"],
  [6, "secCnt"],
];
const ROW_W = 9;

const fitsI16 = (lo: number, hi: number) => lo >= -32768 && hi <= 32767;

function range(cols: readonly ArrayLike<number>[], lo = 0, hi = 0): [number, number] {
  for (const c of cols)
    for (let i = 0; i < c.length; i++) {
      if (c[i] < lo) lo = c[i];
      if (c[i] > hi) hi = c[i];
    }
  return [lo, hi];
}

/** Offsets (one more entry) from lengths. */
function offsets(lens: Arr): Uint32Array {
  const off = new Uint32Array(lens.length + 1);
  for (let i = 0; i < lens.length; i++) off[i + 1] = off[i] + lens[i];
  return off;
}

/** A copy as Int16 when every value fits, else Int32 (so the fetched
    buffer is not kept alive by a view into it). */
function narrow(c: ArrayLike<number>): Int16Array | Int32Array {
  const [lo, hi] = range([c]);
  return fitsI16(lo, hi) ? Int16Array.from(c) : Int32Array.from(c);
}

/** Decode a tables file (`pack` "out-tables" | "in-tables") into its
    layout 1 columns, against the timetable. Throws a FmtError ("rebuild the
    data pack") on anything that is not such a file. */
export function decodeTables(u8: Uint8Array, pack: "out-tables" | "in-tables", schedules: Stops, url: string): Columns {
  let t: Tensors;
  try {
    t = readSafetensors(u8, FORMAT);
  } catch (err) {
    fail(url, err instanceof Error ? err.message : String(err));
  }
  requireFmt(t.fmt, url);
  if (t.pack !== pack) fail(url, `expected ${pack}, got ${t.pack}`);
  const out = pack === "out-tables";
  const col = (name: string): Arr => {
    const c = t.cols[name];
    if (!c) fail(url, `no ${name} column`);
    return c.v;
  };
  const rowsKey = out ? "deps" : "arrs";
  const markKey = out ? "dep_off" : "arr_len";
  const listsKey = out ? "calls" : "in_calls";
  const rowKept = out ? OUT_ROW : IN_ROW;
  const callKept = out ? OUT_CALL : IN_CALL;
  const callW = out ? 6 : 7;
  const T = schedules.length;
  const stopsOf = (tr: number) => {
    const s = schedules[tr];
    if (!s) fail(url, `train ${tr} is not in the timetable`);
    return s;
  };
  const stopOf = (s: Stops[number], k: number) => {
    const x = s[k];
    if (!x) fail(url, `a stop is not in the timetable`);
    return x;
  };

  /* ---- rows: stored fields plus timetable lookups ---- */
  const rowOff = offsets(col("row_len"));
  const nRows = rowOff[rowOff.length - 1];
  const rc = rowKept.map(([, n]) => col(`${rowsKey}.${n}`));
  const callOff = offsets(col("call_len"));
  const nCalls = callOff[callOff.length - 1];
  const cc = callKept.map(([, n]) => col(`${listsKey}.${n}`));
  const k1 = col(out ? "calls.k" : "in_calls.kb");
  const k2 = out ? k1 : col("in_calls.ka");
  if (rc.some((c) => c.length !== nRows) || [...cc, k1, k2].some((c) => c.length !== nCalls))
    fail(url, "column lengths do not match their offsets");
  let sLo = 0;
  let sHi = 0;
  for (const s of schedules)
    for (const x of s) {
      if (Math.min(x[0], x[1], x[2]) < sLo) sLo = Math.min(x[0], x[1], x[2]);
      if (Math.max(x[0], x[1], x[2]) > sHi) sHi = Math.max(x[0], x[1], x[2]);
    }
  const [lo, hi] = range([...rc, ...cc], sLo, sHi);
  const small = fitsI16(lo, hi);
  const rows = small ? new Int16Array(nRows * ROW_W) : new Int32Array(nRows * ROW_W);
  for (let r = 0; r < nRows; r++) {
    const b = r * ROW_W;
    for (let j = 0; j < rowKept.length; j++) rows[b + rowKept[j][0]] = rc[j][r];
    const s = stopsOf(rows[b]);
    const stops = rows[b + 7];
    if (out) {
      const kb = stopOf(s, s.length - 1 - stops);
      const last = s[s.length - 1];
      rows[b + 1] = kb[0];
      rows[b + 2] = kb[2];
      rows[b + 3] = last[0];
      rows[b + 5] = last[1];
    } else {
      const first = s[0];
      const at = stopOf(s, stops);
      rows[b + 1] = first[0];
      rows[b + 3] = first[2];
      rows[b + 4] = at[0];
      rows[b + 5] = at[1];
    }
  }

  /* ---- route legs: each train's legs, in path order ---- */
  // Per train, the stop indices where its legs end. Out: every stop after
  // the boarding stop of its longest row (k = most stops of its rows).
  // In: each row's arrival stop, rows sorted by it (with their rows).
  const cnt = new Uint32Array(T + 1);
  const kOf = out ? new Uint16Array(T) : null;
  if (kOf) {
    for (let r = 0; r < nRows; r++) {
      const tr = rows[r * ROW_W];
      const k = rows[r * ROW_W + 7];
      if (k > kOf[tr]) kOf[tr] = k;
    }
    for (let tr = 0; tr < T; tr++) {
      if (kOf[tr] >= schedules[tr].length) fail(url, `train ${tr} has more stops than its timetable`);
      cnt[tr + 1] = cnt[tr] + kOf[tr];
    }
  } else {
    for (let r = 0; r < nRows; r++) cnt[rows[r * ROW_W] + 1]++;
    for (let tr = 0; tr < T; tr++) cnt[tr + 1] += cnt[tr];
  }
  const nMarks = cnt[T];
  const mark = new Uint16Array(nMarks); // schedule index where each leg ends
  const markRow = out ? null : new Uint32Array(nMarks);
  if (kOf) {
    for (let tr = 0; tr < T; tr++) {
      const n = schedules[tr].length;
      const k = kOf[tr];
      for (let i = 0; i < k; i++) mark[cnt[tr] + i] = n - k + i;
    }
  } else if (markRow) {
    const fill = cnt.slice(0, T);
    for (let r = 0; r < nRows; r++) {
      const q = fill[rows[r * ROW_W]]++;
      mark[q] = rows[r * ROW_W + 7];
      markRow[q] = r;
    }
    // Sort each train's few marks by (stop, row), insertion sort.
    for (let tr = 0; tr < T; tr++) {
      for (let i = cnt[tr] + 1; i < cnt[tr + 1]; i++) {
        const m = mark[i];
        const rr = markRow[i];
        let j = i - 1;
        while (j >= cnt[tr] && (mark[j] > m || (mark[j] === m && markRow[j] > rr))) {
          mark[j + 1] = mark[j];
          markRow[j + 1] = markRow[j];
          j--;
        }
        mark[j + 1] = m;
        markRow[j + 1] = rr;
      }
    }
  }

  // The stored legs, flips undone (canonical order: lower station first).
  const legLen = col("leg_len");
  const legOff = offsets(legLen);
  const secs = col("leg_secs");
  const flip = col("leg_flip");
  const ref = col("leg_ref");
  const nLeg = legLen.length;
  if (legOff[nLeg] !== secs.length || flip.length !== Math.ceil(nLeg / 8) || ref.length !== nMarks)
    fail(url, "the leg columns do not match");
  const canon = new Int32Array(secs.length);
  for (let i = 0; i < nLeg; i++) {
    const a = legOff[i];
    const b = legOff[i + 1];
    if ((flip[i >> 3] >> (7 - (i & 7))) & 1) for (let j = a; j < b; j++) canon[j] = ~secs[a + b - 1 - j];
    else for (let j = a; j < b; j++) canon[j] = secs[j];
  }
  // Each leg: the station pair's list of stored legs, by its reference.
  const byPair = new Map<number, number[]>();
  const NS = 65536;
  const legOf = new Int32Array(nMarks); // stored leg, ~leg when walked reversed
  const pathOff = new Uint32Array(T + 1);
  let next = 0;
  for (let tr = 0; tr < T; tr++) {
    const s = schedules[tr];
    let prev = kOf ? s.length - 1 - kOf[tr] : 0;
    let len = 0;
    for (let q = cnt[tr]; q < cnt[tr + 1]; q++) {
      const a = stopOf(s, prev)[0];
      const b = stopOf(s, mark[q])[0];
      if (a >= NS || b >= NS) fail(url, "a station id is out of range");
      const fw = a <= b;
      const key = fw ? a * NS + b : b * NS + a;
      let list = byPair.get(key);
      if (!list) byPair.set(key, (list = []));
      const i = ref[q];
      let leg: number;
      if (i === list.length) list.push((leg = next++));
      else if (i < list.length) leg = list[i];
      else fail(url, "a leg reference is out of range");
      if (leg >= nLeg) fail(url, "more legs than stored");
      legOf[q] = fw ? leg : ~leg;
      len += legLen[leg];
      prev = mark[q];
    }
    pathOff[tr + 1] = pathOff[tr] + len;
  }
  if (next !== nLeg) fail(url, "stored legs left over");
  const paths = fitsI16(...range([secs])) ? new Int16Array(pathOff[T]) : new Int32Array(pathOff[T]);
  const endPos = new Uint32Array(nMarks); // path position after each leg, train-relative
  let p = 0;
  for (let tr = 0; tr < T; tr++) {
    const p0 = p;
    for (let q = cnt[tr]; q < cnt[tr + 1]; q++) {
      const lg = legOf[q];
      if (lg >= 0) {
        paths.set(canon.subarray(legOff[lg], legOff[lg + 1]), p);
        p += legOff[lg + 1] - legOff[lg];
      } else {
        const a = legOff[~lg];
        for (let j = legOff[~lg + 1] - 1; j >= a; j--) paths[p++] = ~canon[j];
      }
      endPos[q] = p - p0;
    }
  }

  /* ---- marks: running sums of the leg lengths ---- */
  const cols: Columns["cols"] = {};
  cols["path_off"] = { width: 1, v: pathOff };
  cols["paths"] = { width: 1, v: paths };
  const marks = new Int32Array(nRows);
  if (kOf) {
    cols["stop_off"] = { width: 1, v: cnt };
    cols["stop_pos"] = { width: 1, v: narrow(endPos) };
    for (let r = 0; r < nRows; r++) {
      const tr = rows[r * ROW_W];
      const j = kOf[tr] - rows[r * ROW_W + 7];
      marks[r] = j === 0 ? 0 : endPos[cnt[tr] + j - 1];
    }
    const xr = col("dep_off_row");
    const xv = col("dep_off_val");
    if (xr.length !== xv.length) fail(url, "the dep_off exceptions do not match");
    for (let i = 0; i < xr.length; i++) {
      if (xr[i] < 0 || xr[i] >= nRows) fail(url, "a dep_off exception is out of range");
      marks[xr[i]] = xv[i];
    }
  } else if (markRow) {
    for (let q = 0; q < nMarks; q++) marks[markRow[q]] = endPos[q];
  }
  cols[markKey] = { width: 1, v: narrow(marks) };

  /* ---- chords, as stored ---- */
  const chordOff = offsets(col("chord_len"));
  const chordLegs = col("chord_legs");
  const chordTrain = col("chord_train");
  if (chordOff.length !== chordTrain.length + 1 || chordOff[chordTrain.length] * 3 !== chordLegs.length)
    fail(url, "the chord columns do not match");
  cols["chord_train"] = { width: 1, v: narrow(chordTrain) };
  cols["chord_off"] = { width: 1, v: chordOff };
  cols["chord_legs"] = { width: 3, v: narrow(chordLegs) };

  /* ---- calls: stored fields plus timetable lookups ---- */
  const listOff = offsets(col("list_len"));
  if (listOff.length !== rowOff.length || callOff.length !== listOff[listOff.length - 1] + 1)
    fail(url, "column lengths do not match their offsets");
  const calls = small ? new Int16Array(nCalls * callW) : new Int32Array(nCalls * callW);
  for (let o = 0; o + 1 < rowOff.length; o++) {
    const r0 = rowOff[o];
    const nr = rowOff[o + 1] - r0;
    for (let l = listOff[o]; l < listOff[o + 1]; l++) {
      for (let q = callOff[l]; q < callOff[l + 1]; q++) {
        const b = q * callW;
        for (let j = 0; j < callKept.length; j++) calls[b + callKept[j][0]] = cc[j][q];
        if (calls[b] < 0 || calls[b] >= nr) fail(url, "a call's row is out of range");
        const rb = (r0 + calls[b]) * ROW_W;
        const s = stopsOf(rows[rb]);
        if (out) {
          const st = stopOf(s, s.length - 1 - rows[rb + 7] + k1[q]);
          calls[b + 1] = st[1];
          calls[b + 2] = st[2];
        } else {
          const ka = rows[rb + 7] + k2[q];
          const board = stopOf(s, ka - k1[q]);
          calls[b + 1] = board[2];
          calls[b + 2] = stopOf(s, ka)[1];
          calls[b + 5] = board[0];
        }
      }
    }
  }
  cols["row_off"] = { width: 1, v: rowOff };
  cols["list_off"] = { width: 1, v: listOff };
  cols["call_off"] = { width: 1, v: callOff };
  cols[rowsKey] = { width: ROW_W, v: rows };
  cols[listsKey] = { width: callW, v: calls };
  return { fmt: t.fmt, pack: t.pack, cols };
}
