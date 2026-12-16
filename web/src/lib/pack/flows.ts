/* The flow-map files (atlas-v2-out-map.bin, atlas-v2-in-map.bin), layout
   crfm-flows-1: the content of the out-map / in-map JSON as varint streams
   that brotli compresses well. The writer and the model of each value live
   in pipeline/pack/src/flows.rs; docs/PACK_FORMAT.md "Flow maps" describes
   the layout. decodeFlowMap returns what the JSON file held, with the flow
   rows' section ids already absolute (what decodeFlows does to the JSON).
   The caller narrows the result with requireOutMap / requireInMap. */
import { requireFmt } from "../decode";
import { fail } from "./guards";

const FLOWS_FORMAT = "crfm-flows-1";
const MAGIC = new TextEncoder().encode(FLOWS_FORMAT);
const N_CLASS = 8;
const MAX_SECTION = 1 << 24; // flows.rs: a run past it is a corrupt file

// The streams, in file order (flows.rs `S`).
const META = 0;
const ROW_COUNT = 1;
const CITY = 2;
const TRAINS_DROP = 3;
const NOT_FAST = 4;
const TERM = 5;
const RAIL = 6;
const FASTEST = 7;
const MEDIAN = 8;
const CROW = 9;
const RUN_COUNT = 10;
const GAP = 11;
const LEN = 12;
const MASK = 13;
const CLASS0 = 14;
const N_STREAMS = CLASS0 + N_CLASS;

/** Per pack: its tag, its keys in file order, the row and flow keys. */
const PACKS = {
  "out-map": {
    tag: 0,
    keys: ["zh", "en", "pt", "outbound", "inbound", "fully_tracked", "dests", "flows", "chords", "crow_km"],
    rows: "dests",
    flows: "flows",
  },
  "in-map": { tag: 1, keys: ["srcs", "in_flows", "in_crow_km"], rows: "srcs", flows: "in_flows" },
} as const;
export type FlowMapPack = keyof typeof PACKS;

/** Does `u8` start like a flow-map file (and not, say, an HTML fallback)? */
export function isFlowMap(u8: Uint8Array): boolean {
  return u8.length >= MAGIC.length && MAGIC.every((b, i) => u8[i] === b);
}

const unzigzag = (u: number) => (u % 2 === 1 ? -(u + 1) / 2 : u / 2);

/** flows.rs `predict_fastest`. */
const predictFastest = (fast: number, crow: number, rail: number) =>
  Math.trunc(((rail > 0 ? rail : crow) * (fast > 0 ? 25 : 80)) / 100);

/** Decode a flow-map file into the JSON value it was written from (flow
    section ids absolute). Throws a FmtError on anything else. */
export function decodeFlowMap(u8: Uint8Array, pack: FlowMapPack, url: string): unknown {
  if (!isFlowMap(u8)) fail(url, `not a ${FLOWS_FORMAT} file`);
  const spec = PACKS[pack];
  const pos = new Array<number>(N_STREAMS + 1).fill(0);
  const end = new Array<number>(N_STREAMS + 1).fill(0);
  const HEAD = N_STREAMS; // the header's own cursor
  pos[HEAD] = MAGIC.length;
  end[HEAD] = u8.length;
  // One unsigned LEB128 varint from stream s. A read past the stream's end
  // is caught by the end check below (bytes past the buffer read as 0).
  const rd = (s: number): number => {
    let p = pos[s];
    let v = 0;
    let m = 1;
    let b: number;
    do {
      b = u8[p++] ?? 0;
      v += (b & 127) * m;
      m *= 128;
    } while (b & 128 && p <= end[s]);
    pos[s] = p;
    return v;
  };
  const tag = rd(HEAD);
  if (tag !== spec.tag) fail(url, `expected ${pack} (tag ${spec.tag}), got tag ${tag}`);
  const fmt = rd(HEAD);
  requireFmt(fmt, url);
  const n = rd(HEAD);
  const lens: number[] = [];
  for (let s = 0; s < N_STREAMS; s++) lens.push(rd(HEAD));
  let p = pos[HEAD];
  for (let s = 0; s < N_STREAMS; s++) {
    pos[s] = p;
    p += lens[s];
    end[s] = p;
  }
  if (p !== u8.length || pos[HEAD] > u8.length) fail(url, "stream lengths do not match the file");
  const left = (s: number) => end[s] - pos[s];
  if (n > left(META)) fail(url, "more origins than the file holds");

  const text = new TextDecoder();
  const origins: Record<string, unknown>[] = [];
  for (let o = 0; o < n; o++) {
    const ml = rd(META);
    if (ml > left(META)) fail(url, "origin fields run past their stream");
    let meta: unknown;
    try {
      meta = JSON.parse(text.decode(u8.subarray(pos[META], pos[META] + ml)));
    } catch {
      fail(url, "unreadable origin fields");
    }
    pos[META] += ml;
    if (typeof meta !== "object" || meta === null || Array.isArray(meta)) fail(url, "origin fields are not an object");
    const m: Record<string, unknown> = { ...meta };
    // Every key but the rows and the flows; a missing one fails below.
    if (Object.keys(m).length !== spec.keys.length - 2) fail(url, "origin fields are not the expected ones");

    const nd = rd(ROW_COUNT);
    if (nd > left(CITY)) fail(url, "more rows than the file holds");
    const rows: number[][] = new Array(nd);
    let prev = 0;
    for (let i = 0; i < nd; i++) {
      const city = rd(CITY);
      const trains = i === 0 ? rd(TRAINS_DROP) : prev - rd(TRAINS_DROP);
      prev = trains;
      const fast = trains - rd(NOT_FAST);
      const term = rd(TERM);
      const crow = rd(CROW);
      const r = rd(RAIL);
      const rail = r === 0 ? -1 : unzigzag(r - 1) + crow;
      const fastest = unzigzag(rd(FASTEST)) + predictFastest(fast, crow, rail);
      const median = trains > 1 ? unzigzag(rd(MEDIAN)) + fastest : fastest;
      rows[i] = [city, trains, fast, term, fastest, median, crow, rail];
    }

    const nr = rd(RUN_COUNT);
    if (nr > left(GAP)) fail(url, "more flow runs than the file holds");
    const flows: number[][] = [];
    const v = new Array<number>(N_CLASS).fill(0);
    let last = -1;
    for (let i = 0; i < nr; i++) {
      const start = last + 1 + rd(GAP);
      last = start + rd(LEN);
      if (last >= MAX_SECTION) fail(url, "a flow run past the largest section id");
      const mask = rd(MASK);
      if (mask >= 1 << N_CLASS) fail(url, "a flow mask names a class that does not exist");
      for (let c = 0; c < N_CLASS; c++) if ((mask >> c) & 1) v[c] += unzigzag(rd(CLASS0 + c));
      let top = N_CLASS;
      while (top > 0 && v[top - 1] === 0) top--;
      let sum = 0;
      for (let c = 0; c < N_CLASS; c++) sum += v[c];
      const classes = v.slice(0, top);
      for (let id = start; id <= last; id++) flows.push([id, sum, ...classes]);
    }

    const origin: Record<string, unknown> = {};
    for (const k of spec.keys) {
      if (k === spec.rows) origin[k] = rows;
      else if (k === spec.flows) origin[k] = flows;
      else if (k in m) origin[k] = m[k];
      else fail(url, `origin ${o} has no ${k}`);
    }
    origins.push(origin);
  }
  for (let s = 0; s < N_STREAMS; s++) if (pos[s] !== end[s]) fail(url, `stream ${s} does not end where it should`);
  return { fmt, origins };
}
