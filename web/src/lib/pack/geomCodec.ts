/* Decoder for the compact track geometry: the shared file
   (atlas-v2-shared.safetensors) holds the shared JSON without its polyline
   strings, plus the sections and inbound sections as two range-coded streams;
   the grey backdrop network is a third stream in a file of its own
   (atlas-v2-network.safetensors). The format, stream by stream: docs/PACK_FORMAT.md
   "Compact geometry"; the encoder (and the reference decoder):
   pipeline/pack/src/geomcodec.rs. tests/geomCodec.test.ts checks every point
   of the committed pack against the JSON shared file.

   Integers only: every value stays an exact integer below 2^53 (coordinates
   below 2^23, coded magnitudes below 2^25), so every engine decodes the same
   points. Malformed bytes throw a FmtError ("rebuild the data pack"). */

/** `__metadata__.format` of the shared file. */
const GEOM_FORMAT = "crfm-geom-2";
/** `__metadata__.format` of the network file. */
const NET_FORMAT = "crfm-net-1";

const MAX_COORD = 1 << 23;
const MAX_BUCKET = 25;
const MAX_STEP = 1 << 24;

function fail(what: string): never {
  const err = new Error(`${GEOM_FORMAT}: ${what}; rebuild the data pack`);
  err.name = "FmtError";
  throw err;
}

/* ---------- range decoder (LZMA's: 11-bit probabilities, shift 4) ---------- */
class Rc {
  private p = 5;
  private range = 0xffffffff;
  private code: number;
  private readonly b: Uint8Array;
  constructor(b: Uint8Array) {
    if (b.length < 5 || b[0] !== 0) fail("a stream starts with a zero byte and is at least 5 bytes");
    this.b = b;
    this.code = ((b[1] << 24) | (b[2] << 16) | (b[3] << 8) | b[4]) >>> 0;
  }
  private norm(): void {
    while (this.range < 0x1000000) {
      if (this.p >= this.b.length) fail("stream ends early");
      this.range = (this.range * 256) >>> 0;
      this.code = (this.code * 256 + this.b[this.p++]) >>> 0;
    }
  }
  bit(P: Uint16Array, i: number): number {
    const p = P[i];
    const bound = (this.range >>> 11) * p;
    let b = 0;
    if (this.code < bound) {
      this.range = bound;
      P[i] = p + ((2048 - p) >> 4);
    } else {
      this.code -= bound;
      this.range -= bound;
      P[i] = p - (p >> 4);
      b = 1;
    }
    this.norm();
    return b;
  }
  /** n raw bits, up to 8 per coder step, high chunk first. */
  raw(n: number): number {
    let v = 0;
    while (n > 0) {
      const c = Math.min(n, 8);
      n -= c;
      this.range = this.range >>> c;
      const part = Math.floor(this.code / this.range);
      if (part >= 1 << c) fail("raw bits out of range");
      this.code -= part * this.range;
      v = v * (1 << c) + part;
      this.norm();
    }
    return v;
  }
  /** A stream is read to its last byte, no further. */
  end(): void {
    if (this.p !== this.b.length) fail("trailing bytes after the stream");
  }
}

/* ---------- integers: length bucket, two adaptive bits, raw bits, sign ---------- */
const probs = (n: number): Uint16Array => new Uint16Array(n).fill(1024);
class Ints {
  private readonly t: Uint16Array;
  private readonly m = probs(128);
  private readonly s: Uint16Array;
  constructor(nctx: number, nsign = 0) {
    this.t = probs(nctx * 32);
    this.s = probs(Math.max(nsign, 1));
  }
  u(D: Rc, ctx = 0): number {
    let m = 1;
    for (let k = 0; k < 5; k++) m = m * 2 + D.bit(this.t, ctx * 32 + m);
    const b = m - 32;
    if (b === 0) return 0;
    if (b > MAX_BUCKET) fail("value too large");
    let a = 1;
    if (b >= 2) {
      const nb = b - 1;
      const na = Math.min(2, nb);
      let mi = 1;
      for (let k = 0; k < na; k++) {
        const x = D.bit(this.m, b * 4 + mi);
        mi = mi * 2 + x;
        a = a * 2 + x;
      }
      if (nb > na) a = a * 2 ** (nb - na) + D.raw(nb - na);
    }
    return a;
  }
  i(D: Rc, ctx: number, sctx: number): number {
    const a = this.u(D, ctx);
    return a && D.bit(this.s, sctx) ? -a : a;
  }
}

/* ---------- steps: main axis first, the other from the previous slope ---------- */
const bl = (a: number): number => (a === 0 ? 0 : 32 - Math.clz32(a));
const C = (v: number): number => Math.min(bl(Math.abs(v)), 15);
const sg = (v: number): number => (v > 0 ? 1 : v < 0 ? 2 : 0);
/** Math.round(n / d) on integers: |2n + d| < 2^51, so the floor of the
    double quotient is the exact integer floor. */
function predict(a: number, pa: number, pb: number): number {
  if (pa === 0) return 0;
  let n = a * pb;
  let d = pa;
  if (d < 0) {
    n = -n;
    d = -d;
  }
  const r = Math.floor((2 * n + d) / (2 * d));
  return r < -MAX_STEP ? -MAX_STEP : r > MAX_STEP ? MAX_STEP : r;
}
class Steps {
  private readonly a = new Ints(256, 9);
  private readonly b = new Ints(256, 27);
  dx = 0;
  dy = 0;
  /** Decode the step after (pdx, pdy) into dx / dy. */
  next(D: Rc, pdx: number, pdy: number): void {
    const sw = Math.abs(pdy) > Math.abs(pdx);
    const pa = sw ? pdy : pdx;
    const pb = sw ? pdx : pdy;
    const a = this.a.i(D, C(pa) * 16 + C(pb), sg(pa) * 3 + sg(pb));
    const b = this.b.i(D, C(a) * 16 + C(pb), sg(pb) * 9 + sg(a) * 3 + sg(pa)) + predict(a, pa, pb);
    this.dx = sw ? b : a;
    this.dy = sw ? a : b;
  }
}

const coord = (v: number): number => (v > -MAX_COORD && v < MAX_COORD ? v : fail("coordinate out of range"));

/* ---------- known nodes, nearest first ---------- */
// Cells of 2^shift units hash into a fixed 512 x 512 table (wrapping); a
// wrapped cell only adds nodes hundreds of cells away, which the distance
// test drops, so the order is the encoder's exactly.
const CELLS = 512;
const RING = 4;
class Nodes {
  x: Int32Array = new Int32Array(1024);
  y: Int32Array = new Int32Array(1024);
  n = 0;
  private nxt: Int32Array = new Int32Array(1024);
  private readonly head = new Int32Array(CELLS * CELLS).fill(-1);
  private readonly bd: number[] = [];
  private readonly bi: number[] = [];
  private readonly shift: number;
  constructor(shift: number) {
    this.shift = shift;
  }
  add(x: number, y: number): number {
    const i = this.n++;
    if (i === this.x.length) {
      const grow = (a: Int32Array): Int32Array => {
        const b = new Int32Array(a.length * 2);
        b.set(a);
        return b;
      };
      this.x = grow(this.x);
      this.y = grow(this.y);
      this.nxt = grow(this.nxt);
    }
    this.x[i] = x;
    this.y[i] = y;
    const k = ((x >> this.shift) & (CELLS - 1)) * CELLS + ((y >> this.shift) & (CELLS - 1));
    this.nxt[i] = this.head[k];
    this.head[k] = i;
    return i;
  }
  /** The r-th nearest known node to (x, y) within RING cells' width (ties by
      index). Rings of cells are visited outward; once the r-th is nearer
      than ring k's inner edge (k cells' width), no unvisited node can beat it. */
  kth(x: number, y: number, r: number): number {
    const { bd, bi, head, nxt, x: X, y: Y } = this;
    const G = 1 << this.shift;
    const cx = x >> this.shift;
    const cy = y >> this.shift;
    const lim = RING * G * RING * G;
    let have = 0; // bd / bi: the r + 1 smallest (distance, index) so far, ascending
    const visit = (i: number, j: number): void => {
      for (let v = head[(i & (CELLS - 1)) * CELLS + (j & (CELLS - 1))]; v >= 0; v = nxt[v]) {
        const dx = X[v] - x;
        const dy = Y[v] - y;
        const d = dx * dx + dy * dy;
        if (d > lim || (have > r && (d > bd[r] || (d === bd[r] && v > bi[r])))) continue;
        let k = have < r + 1 ? have++ : r;
        while (k > 0 && (bd[k - 1] > d || (bd[k - 1] === d && bi[k - 1] > v))) {
          bd[k] = bd[k - 1];
          bi[k] = bi[k - 1];
          k--;
        }
        bd[k] = d;
        bi[k] = v;
      }
    };
    for (let k = 0; k <= RING; k++) {
      if (k === 0) visit(cx, cy);
      else {
        for (let d = -k; d <= k; d++) {
          visit(cx + d, cy - k);
          visit(cx + d, cy + k);
        }
        for (let d = 1 - k; d < k; d++) {
          visit(cx - k, cy + d);
          visit(cx + k, cy + d);
        }
      }
      if (have > r && bd[r] <= k * G * k * G) return bi[r];
    }
    return have > r ? bi[r] : fail("node reference outside its disk");
  }
}

/** A node reference: -1 = a new node, else the known node (1 = by recency,
    r >= 2 = the (r - 2)-th nearest to (x, y)). */
class Refs {
  private readonly r = new Ints(4);
  private readonly esc = new Ints(1);
  get(D: Rc, N: Nodes, ctx: number, x: number, y: number): number {
    const r = this.r.u(D, ctx);
    if (r === 0) return -1;
    if (r === 1) {
      const back = this.esc.u(D);
      return back < N.n ? N.n - 1 - back : fail("node reference past the first node");
    }
    return N.kth(x, y, r - 2);
  }
}

/* ---------- sections and new inbound lines (one shared state) ---------- */
class Lines {
  private readonly N = new Nodes(9);
  private readonly m = new Ints(16);
  private readonly refs = new Refs();
  private readonly st = new Ints(2, 2);
  private readonly s = new Steps();
  private lx = 0;
  private ly = 0;
  private pm = 0;
  line(D: Rc): Int32Array {
    const { N, s } = this;
    const m = this.m.u(D, Math.min(bl(this.pm), 15));
    this.pm = m;
    if (m === 0) return new Int32Array(0);
    const p: number[] = [];
    let i = this.refs.get(D, N, 0, this.lx, this.ly);
    let x: number;
    let y: number;
    if (i >= 0) {
      x = N.x[i];
      y = N.y[i];
    } else {
      x = coord(this.lx + this.st.i(D, 0, 0));
      y = coord(this.ly + this.st.i(D, 1, 1));
      N.add(x, y);
    }
    p.push(x, y);
    let pdx = 0;
    let pdy = 0;
    for (let j = 1; j < m - 1; j++) {
      s.next(D, pdx, pdy);
      pdx = s.dx;
      pdy = s.dy;
      x = coord(x + pdx);
      y = coord(y + pdy);
      p.push(x, y);
    }
    if (m > 1) {
      i = this.refs.get(D, N, m === 2 ? 1 : 2, x, y);
      if (i >= 0) {
        x = N.x[i];
        y = N.y[i];
      } else {
        s.next(D, pdx, pdy);
        x = coord(x + s.dx);
        y = coord(y + s.dy);
        N.add(x, y);
      }
      p.push(x, y);
    }
    this.lx = x;
    this.ly = y;
    return Int32Array.from(p);
  }
  sections(buf: Uint8Array): Int32Array[] {
    const D = new Rc(buf);
    const n = new Ints(1).u(D);
    const out: Int32Array[] = [];
    for (let i = 0; i < n; i++) out.push(this.line(D));
    D.end();
    return out;
  }
  /** Each inbound section: a step through the outbound list to an identical
      polyline (bit 0), or a new line (bit 1). */
  inbound(buf: Uint8Array, sec: Int32Array[]): Int32Array[] {
    const D = new Rc(buf);
    const n = new Ints(1).u(D);
    const kind = probs(1);
    const dm = new Ints(3, 3);
    let prev = -1;
    let pd = 0;
    const out: Int32Array[] = [];
    for (let i = 0; i < n; i++) {
      if (D.bit(kind, 0)) {
        out.push(this.line(D));
        continue;
      }
      pd = dm.i(D, sg(pd), sg(pd));
      prev += pd;
      out.push(prev >= 0 && prev < sec.length ? sec[prev] : fail("inbound reference outside the sections"));
    }
    D.end();
    return out;
  }
}

/* ---------- the network: walks over arcs coded at first use ---------- */
function network(buf: Uint8Array): Int32Array[] {
  const D = new Rc(buf);
  const head = new Ints(2);
  const div = head.u(D, 0);
  if (div < 1 || div >= MAX_COORD) fail("network grid divisor out of range");
  const n = head.u(D, 1);
  const N = new Nodes(7);
  const k = new Ints(1);
  const nf = probs(32);
  const ch = new Ints(16);
  const refs = new Refs();
  const st = new Ints(2, 2);
  const mm = new Ints(1);
  const s = new Steps();
  const inc: number[][] = []; // per node: (arc, reversed, other end) triples
  const arcs: number[][] = [];
  const addNode = (x: number, y: number): number => {
    inc.push([]);
    return N.add(x, y);
  };
  let lx = 0;
  let ly = 0;
  const out: Int32Array[] = [];
  for (let l = 0; l < n; l++) {
    const na = k.u(D); // arcs + 1; 0 = an empty line
    if (na === 0) {
      out.push(new Int32Array(0));
      continue;
    }
    let at = refs.get(D, N, 0, lx, ly);
    if (at < 0) at = addNode(coord(lx + st.i(D, 0, 0)), coord(ly + st.i(D, 1, 1)));
    const p = [N.x[at], N.y[at]];
    for (let a = 0; a < na - 1; a++) {
      const c = inc[at];
      const nc = Math.min(c.length / 3, 15);
      if (D.bit(nf, nc * 2 + (a ? 1 : 0))) {
        const mi = mm.u(D);
        let x = N.x[at];
        let y = N.y[at];
        const arc = [x, y];
        let pdx = 0;
        let pdy = 0;
        for (let j = 0; j < mi; j++) {
          s.next(D, pdx, pdy);
          pdx = s.dx;
          pdy = s.dy;
          x = coord(x + pdx);
          y = coord(y + pdy);
          arc.push(x, y);
        }
        let en = refs.get(D, N, mi === 0 ? 1 : 2, x, y);
        if (en < 0) {
          s.next(D, pdx, pdy);
          en = addNode(coord(x + s.dx), coord(y + s.dy));
        }
        arc.push(N.x[en], N.y[en]);
        const id = arcs.length;
        arcs.push(arc);
        inc[at].push(id, 0, en);
        inc[en].push(id, 1, at);
        for (let j = 2; j < arc.length; j++) p.push(arc[j]);
        at = en;
      } else {
        const ci = ch.u(D, nc) * 3;
        if (ci >= c.length) fail("arc choice past the node's arcs");
        const arc = arcs[c[ci]];
        if (c[ci + 1]) for (let j = arc.length - 4; j >= 0; j -= 2) p.push(arc[j], arc[j + 1]);
        else for (let j = 2; j < arc.length; j++) p.push(arc[j]);
        at = c[ci + 2];
      }
    }
    lx = N.x[at];
    ly = N.y[at];
    const q = new Int32Array(p.length);
    for (let j = 0; j < p.length; j++) q[j] = coord(p[j] * div);
    out.push(q);
  }
  D.end();
  return out;
}

/** The decoded polylines, each a flat Int32Array [lon0, lat0, lon1, ...] in 1e4 units. */
interface GeomLines {
  sections: Int32Array[];
  in_sections: Int32Array[];
}

/** Yield to the event loop between streams, so the decode is several short tasks. */
const yieldTask = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** Decode the two section streams (each its own task). */
async function decodeGeomStreams(sec: Uint8Array, inb: Uint8Array): Promise<GeomLines> {
  const lines = new Lines();
  const sections = lines.sections(sec);
  await yieldTask();
  return { sections, in_sections: lines.inbound(inb, sections) };
}

/** A flat [lon, lat, ...] line as the pack's polyline string (1e4, latitude first). */
export function toPolyline(p: Int32Array): string {
  const c: number[] = [];
  let plat = 0;
  let plon = 0;
  const put = (d: number): void => {
    let v = d < 0 ? ~(d * 2) : d * 2;
    while (v >= 0x20) {
      c.push((0x20 | (v & 0x1f)) + 63);
      v >>>= 5;
    }
    c.push(v + 63);
  };
  for (let j = 0; j < p.length; j += 2) {
    put(p[j + 1] - plat);
    put(p[j] - plon);
    plat = p[j + 1];
    plon = p[j];
  }
  let s = "";
  for (let j = 0; j < c.length; j += 8192) s += String.fromCharCode(...c.slice(j, j + 8192));
  return s;
}

/** The `__metadata__` (string values) and the U8 tensors of a safetensors
    file whose `__metadata__.format` is `format` (geomcodec.rs
    `read_container`: the shared file, and the starter files around it). */
export function readContainer(
  u8: Uint8Array,
  format: string,
): { meta: Record<string, unknown>; tensors: Map<string, Uint8Array> } {
  if (u8.length < 8) fail("not a safetensors file");
  const dv = new DataView(u8.buffer, u8.byteOffset, 8);
  const hl = dv.getUint32(0, true);
  if (dv.getUint32(4, true) !== 0 || 8 + hl > u8.length || u8[8] !== 0x7b) fail("not a safetensors file");
  let h: Record<string, { dtype?: string; data_offsets?: number[]; format?: string } | undefined>;
  try {
    h = JSON.parse(new TextDecoder().decode(u8.subarray(8, 8 + hl)));
  } catch {
    fail("unreadable safetensors header");
  }
  const meta = h["__metadata__"];
  if (meta?.format !== format) fail(`not a ${format} file`);
  const out = new Map<string, Uint8Array>();
  for (const [name, t] of Object.entries(h)) {
    if (name === "__metadata__") continue;
    const [b0, b1] = t?.data_offsets ?? [];
    if (
      t?.dtype !== "U8" ||
      !Number.isInteger(b0) ||
      !Number.isInteger(b1) ||
      b0 < 0 ||
      b0 > b1 ||
      8 + hl + b1 > u8.length
    ) {
      fail(`bad tensor ${name}`);
    }
    out.set(name, u8.subarray(8 + hl + b0, 8 + hl + b1));
  }
  return { meta, tensors: out };
}

/** The shared JSON (atlas-v2-shared.json, unchecked) from the shared file's
    bytes: the JSON tensor with every section's `g` put back as decoded
    points (Int32Array, 1e4 units: the polyline strings' exact integers, so
    decodeFlat gives the same numbers without a string round trip; toPolyline
    turns one back into the JSON file's string). `network` stays its line
    count, and `network_extent` says what those lines cover: they are in the
    network file (decodeNetworkFile). */
export async function decodeSharedFile(u8: Uint8Array): Promise<unknown> {
  const t = readContainer(u8, GEOM_FORMAT).tensors;
  const get = (k: string): Uint8Array => t.get(k) ?? fail(`no ${k} tensor`);
  // The shared JSON without its geometry: sections without `g`. Checked here
  // as far as the geometry goes, then by requireShared.
  let o: { sections?: unknown; in_sections?: unknown };
  try {
    o = JSON.parse(new TextDecoder().decode(get("json")));
  } catch {
    fail("unreadable shared JSON");
  }
  if (!Array.isArray(o.sections) || !Array.isArray(o.in_sections)) {
    fail("shared JSON without sections or in_sections");
  }
  await yieldTask();
  const g = await decodeGeomStreams(get("sec"), get("in"));
  if (g.sections.length !== o.sections.length || g.in_sections.length !== o.in_sections.length) {
    fail("geometry counts differ from the shared JSON");
  }
  await yieldTask();
  // `g` first, as in the JSON file
  const put = (rows: unknown[], lines: Int32Array[]): object[] =>
    rows.map((s, i) =>
      typeof s === "object" && s !== null ? { g: lines[i], ...s } : fail("a section is not an object"),
    );
  o.sections = put(o.sections, g.sections);
  o.in_sections = put(o.in_sections, g.in_sections);
  return o;
}

/** The network file's bytes (unchecked: requireNetwork narrows it):
    `{fmt, ferry, network}`, the lines as decoded points. */
export function decodeNetworkFile(u8: Uint8Array): unknown {
  const t = readContainer(u8, NET_FORMAT).tensors;
  const get = (k: string): Uint8Array => t.get(k) ?? fail(`no ${k} tensor`);
  let o: unknown;
  try {
    o = JSON.parse(new TextDecoder().decode(get("json")));
  } catch {
    fail("unreadable network JSON");
  }
  if (typeof o !== "object" || o === null) fail("the network JSON is not an object");
  return { ...o, network: network(get("net")) };
}
