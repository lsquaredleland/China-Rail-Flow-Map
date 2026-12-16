/* The timetable file (atlas-v2-timetable.bin), layout crfm-timetable-1: the
   content of atlas-v2-schedules.json, each stop value stored as its
   difference from a prediction the reader repeats (the same leg run by an
   earlier train, a typical dwell, a speed for the class). The writer and
   the predictions: pipeline/pack/src/timetable.rs; the layout:
   docs/PACK_FORMAT.md "Timetable". Integers only: every engine computes the
   same predictions. decodeTimetable returns exactly what the JSON held. */
import type { RawTrain, SchedulesData } from "../../types";
import { fail } from "./guards";

const FORMAT = "crfm-timetable-1";
const MAGIC = new TextEncoder().encode(FORMAT);
const DAY = 1440;
const SPEED = [188, 154, 110, 61, 103, 95, 82, 58];
const SPEED_OTHER = 100;

// The streams, in file order (timetable.rs `S`).
const FIRST_STA = 0;
const FIRST_ARR = 1;
const FIRST_DEP = 2;
const FIRST_DAY = 3;
const FIRST_KM = 4;
const FIRST_KMH = 5;
const STA = 6;
const KM = 7;
const KM_NEW = 8;
const RUN = 9;
const RUN_PAIR = 10;
const RUN_SPEED = 11;
const DWELL = 12;
const DAYS = 13;
const KMH = 14;
const N_STREAMS = 15;

/** Does `u8` start like a timetable file (and not, say, an HTML fallback)? */
export function isTimetable(u8: Uint8Array): boolean {
  return u8.length >= MAGIC.length && MAGIC.every((b, i) => u8[i] === b);
}

/** floor((2n + d) / 2d), d > 0: exact in doubles, as |2n + d| < 2^53. */
const rhu = (n: number, d: number) => Math.floor((2 * n + d) / (2 * d));
const mod = (x: number) => ((x % DAY) + DAY) % DAY;
const unzigzag = (u: number) => (u % 2 === 1 ? -(u + 1) / 2 : u / 2);

type Row = SchedulesData["schedules"][number][number];

/** One stop row, km x 10 back to km. Two array literals, so a whole-km row
    stays an array of small integers: V8 types each literal site's arrays by
    what it has seen, and one decimal km would make every row hold doubles
    (about 3 MB more for the timetable). The values are the same either way. */
function stopRow(sta: number, arr: number, dep: number, day: number, km10: number, kmh: number): Row {
  return km10 % 10 === 0 ? [sta, arr, dep, day, (km10 / 10) | 0, kmh] : [sta, arr, dep, day, km10 / 10, kmh];
}

/** The order the trains are coded in (timetable.rs `code_order`): code
    letters (A-Z, compared as UTF-16 code units), then the 1 to 9 digit
    number after them, then table index; any other code is all letters. */
function codeOrder(trains: readonly RawTrain[]): number[] {
  const n = trains.length;
  const pre = new Array<string>(n);
  const num = new Float64Array(n);
  for (let t = 0; t < n; t++) {
    const c = trains[t].code;
    const m = /^([A-Z]*)([0-9]{1,9})$/.exec(c);
    pre[t] = m ? m[1] : c;
    num[t] = m ? Number(m[2]) : 0;
  }
  const order = Array.from({ length: n }, (_, i) => i);
  return order.sort((a, b) => (pre[a] === pre[b] ? num[a] - num[b] || a - b : pre[a] < pre[b] ? -1 : 1));
}

/** Decode a timetable file against the shared train table (`code` and
    `ci` of every train) and station count. Throws a FmtError ("rebuild the
    data pack") on anything that is not exactly such a file. */
export function decodeTimetable(
  u8: Uint8Array,
  trains: readonly RawTrain[],
  nStation: number,
  url: string,
): SchedulesData {
  if (!isTimetable(u8)) fail(url, `not a ${FORMAT} file`);
  const pos = new Array<number>(N_STREAMS + 1).fill(0);
  const end = new Array<number>(N_STREAMS + 1).fill(0);
  const left = new Array<number>(N_STREAMS + 1).fill(0);
  const HEAD = N_STREAMS;
  pos[HEAD] = MAGIC.length;
  end[HEAD] = u8.length;
  left[HEAD] = Infinity;
  const ranOut = () => fail(url, `${FORMAT}: a stream ran out`);
  // One unsigned LEB128 varint of stream s (below 2^53, at most 9 bytes).
  const rd = (s: number): number => {
    if (left[s] <= 0) ranOut();
    left[s]--;
    let p = pos[s];
    let v = 0;
    let m = 1;
    let b: number;
    let shift = 0;
    do {
      if (p >= end[s]) ranOut();
      if (shift > 56) fail(url, `${FORMAT}: a varint is too long`);
      b = u8[p++];
      v += (b & 127) * m;
      m *= 128;
      shift += 7;
    } while (b & 128);
    if (v >= 2 ** 53) fail(url, `${FORMAT}: a value is out of range`);
    pos[s] = p;
    return v;
  };
  const rz = (s: number) => unzigzag(rd(s));
  if (rd(HEAD) !== trains.length) fail(url, `${FORMAT}: the file is for another train table`);
  for (let s = 0; s < N_STREAMS; s++) {
    left[s] = rd(HEAD);
    const len = rd(HEAD);
    pos[s] = pos[HEAD];
    end[s] = pos[HEAD] + len;
    if (end[s] > u8.length) fail(url, `${FORMAT}: truncated`);
    pos[HEAD] = end[s];
  }
  if (pos[HEAD] !== u8.length) fail(url, `${FORMAT}: bytes after the last stream`);

  // The memories (timetable.rs `Legs`, `Dwells`), in typed arrays so the
  // decode allocates little: each directed station pair gets an edge index
  // the first time a train runs it (one Map). NONE = not set. Classes past
  // the first NC are kept in Maps (no such class in the pack today).
  const NONE = -2147483648;
  const NS = nStation + 1;
  const NC = 8;
  const edgeOf = new Map<number, number>();
  let nEdge = 0;
  let cap = 4096;
  let kmE = new Int32Array(cap);
  let runE = new Int32Array(cap).fill(NONE);
  let runC = new Int32Array(cap * NC).fill(NONE);
  const grow = () => {
    const g = (x: Int32Array, fill: number) => {
      const y = new Int32Array(x.length * 2).fill(fill);
      y.set(x);
      return y;
    };
    kmE = g(kmE, 0);
    runE = g(runE, NONE);
    runC = g(runC, NONE);
    cap *= 2;
  };
  const runMore = new Map<number, number>();
  const dwAny = new Int32Array(NS * 2).fill(NONE);
  const dwC = new Int32Array(NS * 2 * NC).fill(NONE);
  const dwMore = new Map<number, number>();
  const out = new Array<SchedulesData["schedules"][number]>(trains.length);
  const legB: number[] = [];
  const legRun: number[] = [];
  const legKm: number[] = [];
  for (const t of codeOrder(trains)) {
    const ci = trains[t].ci;
    if (!Number.isInteger(ci) || ci < 0 || ci > 255) fail(url, `${FORMAT}: train ${t} has no class bucket`);
    const speed = ci < SPEED.length ? SPEED[ci] : SPEED_OTHER;
    const f0 = rz(FIRST_STA);
    const f1 = rz(FIRST_ARR);
    const f2 = rz(FIRST_DEP);
    const f3 = rz(FIRST_DAY);
    const f4 = rz(FIRST_KM);
    const f5 = rz(FIRST_KMH);
    const first = stopRow(f0, f1, f2, f3, f4, f5);
    legB.length = 0;
    legRun.length = 0;
    legKm.length = 0;
    let a = f0;
    for (;;) {
      const sta = rd(STA);
      if (sta === 0) break;
      if (sta > nStation) fail(url, `${FORMAT}: station ${sta - 1} out of range`);
      const b = sta - 1;
      // km: the last km on this pair, either way round.
      let e = edgeOf.get(a * NS + b);
      const back = e === undefined ? edgeOf.get(b * NS + a) : undefined;
      const km = e !== undefined ? kmE[e] + rz(KM) : back !== undefined ? kmE[back] + rz(KM) : rz(KM_NEW);
      if (e === undefined) {
        e = nEdge++;
        edgeOf.set(a * NS + b, e);
        if (nEdge > cap) grow();
      }
      kmE[e] = km;
      // run: the last run on this pair by this class, else by any class, else from the speed.
      const rcKey = e * 256 + ci;
      const rc = ci < NC ? runC[e * NC + ci] : (runMore.get(rcKey) ?? NONE);
      const rp = runE[e];
      const run =
        rc !== NONE ? rc + rz(RUN) : rp !== NONE ? rp + rz(RUN_PAIR) : rhu(km * 6, speed * 10) + rz(RUN_SPEED);
      if (ci < NC) runC[e * NC + ci] = run;
      else runMore.set(rcKey, run);
      runE[e] = run;
      legB.push(b);
      legRun.push(run);
      legKm.push(km);
      a = b;
    }
    // Dwell, day and km/h: once the last stop is known.
    const rows: SchedulesData["schedules"][number] = new Array(legB.length + 1);
    rows[0] = first;
    let p = first;
    for (let i = 0; i < legB.length; i++) {
      const b = legB[i];
      const run = legRun[i];
      const km = legKm[i];
      const last = i === legB.length - 1 ? 1 : 0;
      const ka = b * 2 + last;
      const kc = ka * 256 + ci;
      const dc = ci < NC ? dwC[ka * NC + ci] : (dwMore.get(kc) ?? NONE);
      const da = dwAny[ka];
      const dw = (dc !== NONE ? dc : da !== NONE ? da : last ? 0 : 2) + rz(DWELL);
      if (ci < NC) dwC[ka * NC + ci] = dw;
      else dwMore.set(kc, dw);
      dwAny[ka] = dw;
      const arr = mod(p[2] + run);
      const dep = mod(arr + dw);
      const day = p[3] + (arr < p[2] ? 1 : 0) + (p[2] < p[1] ? 1 : 0) + rz(DAYS);
      const kmh = (run > 0 ? rhu(km * 6, run) : 0) + rz(KMH);
      const row = stopRow(b, arr, dep, day, km, kmh);
      rows[i + 1] = row;
      p = row;
    }
    out[t] = rows;
  }
  for (let s = 0; s < N_STREAMS; s++) {
    if (left[s] !== 0 || pos[s] !== end[s]) fail(url, `${FORMAT}: a stream has values left over`);
  }
  return { extra_stations: [], schedules: out };
}
