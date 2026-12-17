/* Wire-format decoding: polylines, section sets, the fmt 6 packs. */
import type {
  AtlasData,
  BBox,
  ChordLeg,
  DecodedAtlas,
  DecodedOutline,
  DecodedSet,
  InTablesData,
  InTablesPack,
  LengthsData,
  LengthsFile,
  NetworkData,
  OutTablesData,
  OutTablesPack,
  OutlineData,
  Polyline,
  RawArr,
  RawCall,
  RawDep,
  RawFlow,
  RawInCall,
} from "../types";
import { ARR, DEP, FLOW } from "./pack/columns";

/* ---------- polyline decoding ---------- */

// Google polyline encoding, precision 1e4, [lat, lon] order on the wire.
// Returns a flat array [lon0, lat0, lon1, lat1, ...]. Points already decoded
// (an Int32Array of 1e4 units, lib/pack/geomCodec) give the same numbers.
export function decodeFlat(str: Polyline): number[] {
  if (typeof str !== "string") return degrees(str);
  const pts: number[] = [];
  let lat = 0,
    lon = 0,
    i = 0;
  const n = str.length;
  let b = 0,
    shift = 0,
    result = 0;
  while (i < n) {
    shift = 0;
    result = 0;
    do {
      b = str.charCodeAt(i++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;
    shift = 0;
    result = 0;
    do {
      b = str.charCodeAt(i++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lon += result & 1 ? ~(result >> 1) : result >> 1;
    pts.push(lon / 1e4, lat / 1e4);
  }
  return pts;
}

/** 1e4 integers as degrees, as decodeFlat computes them. */
function degrees(p: Int32Array): number[] {
  const out = new Array<number>(p.length);
  for (let j = 0; j < p.length; j++) out[j] = p[j] / 1e4;
  return out;
}

/** Decode a list of encoded strings once into one typed array + offsets +
    bboxes, with the per-polyline HSR flag and posted speed limit (km/h, 0 =
    untagged) when given, and the pack's facts about the polylines: their
    cumulative track km per point (`cum`) and ferry water legs (`ferry`,
    `[index, k...]` rows). */
export function decodeSet(
  strings: readonly Polyline[],
  hsrFlags?: ArrayLike<number>,
  speeds?: ArrayLike<number | undefined>,
  facts?: { cum?: readonly ArrayLike<number>[]; ferry?: number[][] },
): DecodedSet {
  const flats = new Array<number[]>(strings.length);
  let total = 0;
  for (let i = 0; i < strings.length; i++) {
    const f = decodeFlat(strings[i]);
    flats[i] = f;
    total += f.length;
  }
  const pts = new Float32Array(total);
  const off = new Int32Array(strings.length);
  const len = new Int32Array(strings.length);
  const bb = new Float32Array(strings.length * 4);
  const hsr = new Uint8Array(strings.length);
  if (hsrFlags) {
    for (let i = 0; i < strings.length; i++) hsr[i] = hsrFlags[i] ? 1 : 0;
  }
  const speed = new Uint16Array(strings.length);
  if (speeds) {
    for (let i = 0; i < strings.length; i++) speed[i] = speeds[i] || 0;
  }
  let pos = 0;
  for (let i = 0; i < strings.length; i++) {
    const f = flats[i];
    off[i] = pos;
    len[i] = f.length / 2;
    pts.set(f, pos);
    let x0 = 1e9,
      y0 = 1e9,
      x1 = -1e9,
      y1 = -1e9;
    for (let j = 0; j < f.length; j += 2) {
      if (f[j] < x0) x0 = f[j];
      if (f[j] > x1) x1 = f[j];
      if (f[j + 1] < y0) y0 = f[j + 1];
      if (f[j + 1] > y1) y1 = f[j + 1];
    }
    bb[i * 4] = x0;
    bb[i * 4 + 1] = y0;
    bb[i * 4 + 2] = x1;
    bb[i * 4 + 3] = y1;
    pos += f.length;
  }
  const cum = facts?.cum ? facts.cum.map((c) => Float64Array.from(c)) : null;
  const ferry = new Map<number, number[]>();
  for (const [s, ...water] of facts?.ferry ?? []) ferry.set(s, water);
  return { pts, off, len, bb, hsr, speed, cum, ferry };
}

export function flatBB(f: number[]): BBox {
  let x0 = 1e9,
    y0 = 1e9,
    x1 = -1e9,
    y1 = -1e9;
  for (let j = 0; j < f.length; j += 2) {
    if (f[j] < x0) x0 = f[j];
    if (f[j] > x1) x1 = f[j];
    if (f[j + 1] < y0) y0 = f[j + 1];
    if (f[j + 1] > y1) y1 = f[j + 1];
  }
  return { x0, y0, x1, y1 };
}

/** The backdrop network, decoded once. */
export function prepNetwork(d: NetworkData): DecodedSet {
  return decodeSet(d.network, undefined, undefined, { ferry: d.ferry });
}

/** Decode the shared geometry once: sections, data extent (the backdrop
    network's included, from shared's network_extent).
    The throats and the track lengths merge later (applyLengths). */
export function prepAtlas(data: AtlasData): DecodedAtlas {
  const sec = decodeSet(
    data.sections.map((s) => s.g),
    data.sections.map((s) => (s.h ? 1 : 0)),
    data.sections.map((s) => s.v),
    { ferry: data.ferry.sections },
  );
  const inSec = decodeSet(
    data.in_sections.map((s) => s.g),
    data.in_sections.map((s) => (s.h ? 1 : 0)),
    data.in_sections.map((s) => s.v),
    { ferry: data.ferry.in_sections },
  );
  const thr = decodeSet(data.throats);
  const e = { lon0: 1e9, lat0: 1e9, lon1: -1e9, lat1: -1e9 };
  if (data.network_extent) {
    // Single precision, as the decoded lines' own boxes are.
    const [x0, y0, x1, y1] = data.network_extent.map((v) => Math.fround(v / 1e4));
    Object.assign(e, { lon0: x0, lat0: y0, lon1: x1, lat1: y1 });
  }
  for (let i = 0; i < data.city_table.length; i++) {
    const p = data.city_table[i].pt;
    if (p[0] < e.lon0) e.lon0 = p[0];
    if (p[0] > e.lon1) e.lon1 = p[0];
    if (p[1] < e.lat0) e.lat0 = p[1];
    if (p[1] > e.lat1) e.lat1 = p[1];
  }
  e.lon0 -= 1.2;
  e.lon1 += 1.2;
  e.lat0 -= 1.0;
  e.lat1 += 1.0;
  return { data, sec, inSec, thr, extent: e };
}

/** The lengths file's whole-metre steps as cumulative km (docs/PACK_FORMAT.md,
    "Geometry facts"): the running sum of each list, divided by 1000. */
export function decodeLengths(f: LengthsFile): LengthsData {
  const cum = (lists: number[][]) =>
    lists.map((steps) => {
      let m = 0;
      return steps.map((d) => (m += d) / 1000);
    });
  return { fmt: f.fmt, throats: f.throats, sec_cum: cum(f.sec_step_m), thr_cum: cum(f.thr_step_m) };
}

/** Merge the lengths file into the atlas, in place (idempotent): the
    throats (with their lengths) and the sections' lengths. The caller has
    checked the counts (requireLengthsFit). */
export function applyLengths(at: Pick<DecodedAtlas, "data" | "sec" | "thr">, l: LengthsData): void {
  if (at.sec.cum) return;
  at.data.throats = l.throats;
  at.thr = decodeSet(l.throats, undefined, undefined, { cum: l.thr_cum });
  at.sec.cum = l.sec_cum.map((c) => Float64Array.from(c));
}

/** Decode the China + islands outline rings and Nine-dash line once. */
export function prepOutline(data: OutlineData): DecodedOutline {
  return {
    rings: decodeSet(data.rings),
    lines: decodeSet(data.lines),
  };
}

/* ---------- fmt 6 decode ---------- */
// The packs ship sections renumbered, map flows sorted + delta-coded and
// per-row paths deduplicated into per-train paths (see atlaspack.rs). These
// rebuild exactly the per-row shapes the rest of the client reads. fmt 6 =
// fmt 5 plus station throats in the paths (O1): positions (dep_off, arr_len,
// chord legs, stop positions) index the whole path; decodeSecs drops the
// throats for everything but the dot animation.

/** The data pack format every file must carry. */
export const DATA_FMT = 6;

/** Throw a FmtError unless `fmt` is the supported pack format. */
export function requireFmt(fmt: unknown, url: string): void {
  if (fmt === DATA_FMT) return;
  const msg = `${url}: unsupported data format ${String(fmt)} (need fmt ${DATA_FMT}); rebuild the data pack`;
  const err = new Error(msg);
  err.name = "FmtError";
  throw err;
}

/** Undo the delta coding of map flow rows in place: column 0 becomes the section id. */
export function decodeFlows(rows: RawFlow[] | undefined): void {
  if (!rows) return;
  let id = 0;
  for (let i = 0; i < rows.length; i++) {
    id += rows[i][FLOW.sec];
    rows[i][FLOW.sec] = id;
  }
}

/* ---------- per-train tables: lazy per-origin expansion ---------- */
// A tables pack holds per-train paths; the client reads per-row ones. The
// expansion runs per origin on first read of its fields (the selected
// origin, typically), so the other origins never allocate per-row copies.
// Copy an expanded origin with copyFields, not Object.assign or spread
// (those read every getter and so expand every origin).

/** What the per-row expansion reads from a tables pack, JSON or columns. */
interface TableSource<Row, Call> {
  n: number;
  rows(o: number): Row[];
  lists(o: number): Call[][];
  /** Per row: `dep_off` (out) or `arr_len` (in). */
  mark(o: number): ArrayLike<number>;
  path(t: number): ArrayLike<number>;
  /** Out tables only. */
  stopPos(t: number): ArrayLike<number>;
  chords: [number, ChordLeg[]][];
}

function slice(a: ArrayLike<number>, from: number, to = a.length): number[] {
  from = Math.max(0, from);
  const out = new Array<number>(Math.max(0, to - from));
  for (let i = from; i < to; i++) out[i - from] = a[i];
  return out;
}

function once<T>(f: () => T): () => T {
  let box: { v: T } | null = null;
  return () => {
    if (!box) box = { v: f() };
    return box.v;
  };
}

/** An object whose fields are each computed on first read, then kept as
    plain data properties (assignment works too). */
function lazyFields<T extends object>(make: { [K in keyof T]: () => T[K] }): T {
  // Filled below with one accessor per key of `make`, which is keyed by T.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const obj = {} as T;
  const keep = (target: object, k: PropertyKey, value: unknown) =>
    Object.defineProperty(target, k, { value, writable: true, enumerable: true, configurable: true });
  // Object.keys is typed string[]; `make` is keyed by T.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  for (const k of Object.keys(make) as (keyof T)[]) {
    Object.defineProperty(obj, k, {
      enumerable: true,
      configurable: true,
      get() {
        const v = make[k]();
        keep(this, k, v);
        return v;
      },
      set(v) {
        keep(this, k, v);
      },
    });
  }
  return obj;
}

/** Merge `src`'s fields into `target` without reading lazy ones. */
export function copyFields(target: object, src: object): void {
  Object.defineProperties(target, Object.getOwnPropertyDescriptors(src));
}

function outOrigins<Row extends RawDep, Call>(s: TableSource<Row, Call>) {
  const chords = once(() => new Map(s.chords));
  return Array.from({ length: s.n }, (_, o) => {
    const rows = once(() => s.rows(o));
    const lists = once(() => s.lists(o));
    const expand = once(() => {
      const deps = rows();
      const off = s.mark(o);
      const dep_secs: number[][] = [];
      const dep_chord_legs: ChordLeg[][] = [];
      const dep_stop_pos: number[][] = [];
      for (let i = 0; i < deps.length; i++) {
        const t = deps[i][DEP.train];
        const d = off[i];
        dep_secs.push(slice(s.path(t), d));
        dep_chord_legs.push(
          (chords().get(t) || []).filter((l) => l[1] >= d).map((l): ChordLeg => [l[0], l[1] - d, l[2] - d]),
        );
        const sp = s.stopPos(t);
        dep_stop_pos.push(slice(sp, sp.length - deps[i][DEP.stops]).map((p) => p - d));
      }
      return { dep_secs, dep_chord_legs, dep_stop_pos };
    });
    return lazyFields<OutTablesData["origins"][number]>({
      deps: rows,
      // Pack boundary: the calls column holds RawCall rows.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      calls: () => lists() as RawCall[][],
      dep_secs: () => expand().dep_secs,
      dep_chord_legs: () => expand().dep_chord_legs,
      dep_stop_pos: () => expand().dep_stop_pos,
    });
  });
}

function inOrigins<Row extends RawArr, Call>(s: TableSource<Row, Call>) {
  const chords = once(() => new Map(s.chords));
  return Array.from({ length: s.n }, (_, o) => {
    const rows = once(() => s.rows(o));
    const lists = once(() => s.lists(o));
    const expand = once(() => {
      const arrs = rows();
      const len = s.mark(o);
      const arr_secs: number[][] = [];
      const arr_chord_legs: ChordLeg[][] = [];
      for (let i = 0; i < arrs.length; i++) {
        const t = arrs[i][ARR.train];
        arr_secs.push(slice(s.path(t), 0, len[i]));
        arr_chord_legs.push((chords().get(t) || []).filter((l) => l[2] <= len[i]));
      }
      return { arr_secs, arr_chord_legs };
    });
    return lazyFields<InTablesData["origins"][number]>({
      arrs: rows,
      // Pack boundary: the in-calls column holds RawInCall rows.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      in_calls: () => lists() as RawInCall[][],
      arr_secs: () => expand().arr_secs,
      arr_chord_legs: () => expand().arr_chord_legs,
    });
  });
}

/** Per-row dep_secs / dep_chord_legs / dep_stop_pos from the fmt 6 JSON out tables (lazy per origin). */
export function expandOutTables(d: OutTablesPack): OutTablesData {
  return {
    origins: outOrigins({
      n: d.origins.length,
      rows: (o) => d.origins[o].deps,
      lists: (o) => d.origins[o].calls,
      mark: (o) => d.origins[o].dep_off,
      path: (t) => d.paths[t],
      stopPos: (t) => d.stop_pos[t],
      chords: d.chords,
    }),
  };
}

/** Per-row arr_secs / arr_chord_legs from the fmt 6 JSON in tables (lazy per origin). */
export function expandInTables(d: InTablesPack): InTablesData {
  return {
    origins: inOrigins({
      n: d.origins.length,
      rows: (o) => d.origins[o].arrs,
      lists: (o) => d.origins[o].in_calls,
      mark: (o) => d.origins[o].arr_len,
      path: (t) => d.paths[t],
      stopPos: () => [],
      chords: d.chords,
    }),
  };
}

/* ---------- the tables as integer columns ---------- */
// The client reads the tables as integer columns (layout crfm-tables-1's
// tensors, docs/PACK_FORMAT.md): typed arrays, no per-row objects; only an
// origin's rows that are read get materialised, by the expansion above.
// They are rebuilt from the wire file (crfm-tables-2) by ./pack/tables.ts.

type ColumnArray = Int16Array | Int32Array | Uint32Array;

/** The tables as layout 1 columns: `cols[name].v` holds the tensor, rows of `width`. */
export interface Columns {
  fmt: number;
  pack: string;
  cols: Record<string, { width: number; v: ColumnArray }>;
}

/* ---------- safetensors files ---------- */
// Container: a u64 little-endian header length, the JSON header, then the
// tensors back to back (https://huggingface.co/docs/safetensors).

type TensorArray = Uint8Array | Int8Array | Uint16Array | Int16Array | Uint32Array | Int32Array;

const DTYPES = {
  U8: Uint8Array,
  I8: Int8Array,
  U16: Uint16Array,
  I16: Int16Array,
  U32: Uint32Array,
  I32: Int32Array,
} as const;

/** A safetensors file's tensors (views into its buffer when aligned). */
export interface Tensors {
  fmt: number;
  pack: string;
  cols: Record<string, { width: number; v: TensorArray }>;
}

/** Does `u8` look like a safetensors file (and not, say, an HTML fallback)? */
export function isSafetensors(u8: Uint8Array): boolean {
  if (u8.length < 10 || u8[8] !== 0x7b) return false;
  const dv = new DataView(u8.buffer, u8.byteOffset, 8);
  return dv.getUint32(4, true) === 0 && dv.getUint32(0, true) < u8.length;
}

/** Read a safetensors file whose `__metadata__.format` is `format`. Throws
    on anything else (another format, a tensor outside the file). */
export function readSafetensors(u8: Uint8Array, format: string): Tensors {
  if (!isSafetensors(u8)) throw new Error("not a safetensors file");
  const hl = new DataView(u8.buffer, u8.byteOffset, 8).getUint32(0, true);
  const h = JSON.parse(new TextDecoder().decode(u8.subarray(8, 8 + hl)));
  const md = h.__metadata__ || {};
  if (md.format !== format) throw new Error(`not a ${format} file`);
  const bodyLen = u8.length - 8 - hl;
  const body = u8.byteOffset + 8 + hl;
  const cols: Tensors["cols"] = {};
  for (const [name, t] of Object.entries<{
    dtype: keyof typeof DTYPES;
    shape: number[];
    data_offsets: [number, number];
  }>(h)) {
    if (name === "__metadata__") continue;
    const Arr = DTYPES[t.dtype];
    if (!Arr) throw new Error(`${name}: unsupported dtype ${t.dtype}`);
    const [b0, b1] = t.data_offsets;
    const size = Arr.BYTES_PER_ELEMENT;
    if (!(b0 >= 0 && b0 <= b1 && b1 <= bodyLen && (b1 - b0) % size === 0)) throw new Error(`${name}: out of the file`);
    const n = (b1 - b0) / size;
    const at = body + b0;
    // Our writer keeps every tensor aligned; copy one that is not (another
    // writer, or a pooled Node buffer).
    const v =
      at % size === 0
        ? // fetch / readFile bytes are an ArrayBuffer, never a SharedArrayBuffer.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion
          new Arr(u8.buffer as ArrayBuffer, at, n)
        : new Arr(u8.slice(8 + hl + b0, 8 + hl + b1).buffer);
    cols[name] = { width: t.shape[1] ?? 1, v };
  }
  return { fmt: Number(md.fmt), pack: md.pack, cols };
}

function columnsSource<Row, Call>(
  t: Columns,
  rowsKey: string,
  markKey: string,
  listsKey: string,
): TableSource<Row, Call> {
  const col = (name: string) => {
    const c = t.cols[name];
    if (!c) throw new Error(`${t.pack}: no column ${name}`);
    return c;
  };
  const rowsOf = (v: ColumnArray, w: number, r0: number, r1: number) => {
    const out = new Array(r1 - r0);
    for (let r = r0; r < r1; r++) out[r - r0] = slice(v, r * w, r * w + w);
    return out;
  };
  const pathOff = col("path_off").v;
  const paths = col("paths").v;
  const rowOff = col("row_off").v;
  const rows = col(rowsKey);
  const mark = col(markKey).v;
  const listOff = col("list_off").v;
  const callOff = col("call_off").v;
  const calls = col(listsKey);
  const stop = t.cols["stop_off"] && { off: t.cols["stop_off"].v, v: col("stop_pos").v };
  const chordTrain = col("chord_train").v;
  const chordOff = col("chord_off").v;
  const chordLegs = col("chord_legs").v;
  const chords: [number, ChordLeg[]][] = Array.from(chordTrain, (tr, i) => [
    tr,
    // Pack boundary: chord_legs rows are width 3, one ChordLeg each.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    rowsOf(chordLegs, 3, chordOff[i], chordOff[i + 1]) as ChordLeg[],
  ]);
  return {
    n: rowOff.length - 1,
    rows: (o) => rowsOf(rows.v, rows.width, rowOff[o], rowOff[o + 1]),
    lists: (o) => {
      const out: Call[][] = [];
      for (let l = listOff[o]; l < listOff[o + 1]; l++)
        out.push(rowsOf(calls.v, calls.width, callOff[l], callOff[l + 1]));
      return out;
    },
    mark: (o) => mark.subarray(rowOff[o], rowOff[o + 1]),
    path: (train) => paths.subarray(pathOff[train], pathOff[train + 1]),
    stopPos: (train) => (stop ? stop.v.subarray(stop.off[train], stop.off[train + 1]) : []),
    chords,
  };
}

/** The out tables from their columns (lazy per origin). */
export function expandOutColumns(t: Columns): OutTablesData {
  if (t.pack !== "out-tables") throw new Error(`expected out-tables, got ${t.pack}`);
  return { origins: outOrigins(columnsSource<RawDep, RawCall>(t, "deps", "dep_off", "calls")) };
}

/** The in tables from their columns (lazy per origin). */
export function expandInColumns(t: Columns): InTablesData {
  if (t.pack !== "in-tables") throw new Error(`expected in-tables, got ${t.pack}`);
  return { origins: inOrigins(columnsSource<RawArr, RawInCall>(t, "arrs", "arr_len", "in_calls")) };
}

/** Decode a travel-ordered path into its flow sections: `~s` marks a
    section walked in reverse; entries >= nSec are throats (O1) and are
    dropped, so flows, counts and highlights never see them. */
export function decodeSecs(raw: number[] | undefined, nSec: number): { secs: number[]; revs: Uint8Array } {
  const secs: number[] = [];
  const revs: number[] = [];
  for (const v of raw || []) {
    const id = v < 0 ? ~v : v;
    if (id >= nSec) continue;
    secs.push(id);
    revs.push(v < 0 ? 1 : 0);
  }
  return { secs, revs: Uint8Array.from(revs) };
}
