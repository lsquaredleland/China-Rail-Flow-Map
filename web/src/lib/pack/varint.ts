/* Varint streams, the container of the compact pack files (writer:
   pipeline/pack/src/varint.rs): the format name, a fixed number of header
   varints, the byte length of each stream, then the streams back to back.
   Every number is an unsigned LEB128 varint; a signed one is zigzag-coded.
   A read past a stream's end, lengths that do not cover the file, or bytes
   left over throw a FmtError ("rebuild the data pack"). */
import { fail } from "./guards";

const enc = new TextEncoder();

/** Does `u8` start with the format name `format`? */
export function hasMagic(u8: Uint8Array, format: string): boolean {
  const m = enc.encode(format);
  return u8.length >= m.length && m.every((b, i) => u8[i] === b);
}

export const unzigzag = (u: number) => (u % 2 === 1 ? -(u + 1) / 2 : u / 2);

/** The streams of one file, each read through its own cursor; stream
    `nStreams` is the header's. `open` reads the container above; a file with
    its own header (the timetable's) places each stream with `place`. */
export class Streams {
  readonly header: number[] = [];
  private readonly pos: Int32Array;
  private readonly end: Int32Array;
  readonly u8: Uint8Array;
  readonly url: string;
  /** The header cursor's index. */
  readonly head: number;
  constructor(u8: Uint8Array, format: string, nStreams: number, url: string) {
    this.u8 = u8;
    this.url = url;
    if (!hasMagic(u8, format)) fail(url, `not a ${format} file`);
    this.pos = new Int32Array(nStreams + 1);
    this.end = new Int32Array(nStreams + 1);
    this.head = nStreams;
    this.pos[nStreams] = enc.encode(format).length;
    this.end[nStreams] = u8.length;
  }
  /** Open a file in the container above: `nHeader` header varints, then
      one byte length per stream. */
  static open(u8: Uint8Array, format: string, nHeader: number, nStreams: number, url: string): Streams {
    const st = new Streams(u8, format, nStreams, url);
    const H = st.head;
    for (let i = 0; i < nHeader; i++) st.header.push(st.u(H));
    const lens: number[] = [];
    for (let s = 0; s < nStreams; s++) lens.push(st.u(H));
    for (let s = 0; s < nStreams; s++) st.place(s, lens[s]);
    if (st.pos[H] !== u8.length) fail(url, "stream lengths do not match the file");
    return st;
  }
  /** Stream `s` is the next `len` bytes after the header cursor, which moves past them. */
  place(s: number, len: number): void {
    const H = this.head;
    const a = this.pos[H];
    if (a + len > this.u8.length) fail(this.url, "stream lengths do not match the file");
    this.pos[s] = a;
    this.end[s] = a + len;
    this.pos[H] = a + len;
  }
  /** Whether the header cursor is at the end of the file. */
  atEnd(): boolean {
    return this.pos[this.head] === this.u8.length;
  }
  /** One unsigned varint of stream `s`. */
  u(s: number): number {
    const u8 = this.u8;
    let p = this.pos[s];
    const end = this.end[s];
    let v = 0;
    let m = 1;
    let b: number;
    do {
      if (p >= end) fail(this.url, `stream ${s} ends early`);
      b = u8[p++];
      v += (b & 127) * m;
      m *= 128;
    } while (b & 128 && m < 2 ** 56);
    if (b & 128) fail(this.url, "a varint is too long");
    this.pos[s] = p;
    return v;
  }
  /** One zigzag-coded signed varint of stream `s`. */
  z(s: number): number {
    return unzigzag(this.u(s));
  }
  /** One count, refused above `max` (a corrupt count must not size memory). */
  count(s: number, max: number, what: string): number {
    const n = this.u(s);
    if (n > max) fail(this.url, `${what} ${n} is above its bound ${max}`);
    return n;
  }
  /** Bytes left in stream `s` (each value takes at least one). */
  left(s: number): number {
    return this.end[s] - this.pos[s];
  }
  /** Stream `s`'s bytes not read yet, consumed. */
  take(s: number): Uint8Array {
    const b = this.u8.subarray(this.pos[s], this.end[s]);
    this.pos[s] = this.end[s];
    return b;
  }
  /** Throw unless every stream was read to its end. */
  done(): void {
    for (let s = 0; s < this.head; s++)
      if (this.pos[s] !== this.end[s]) fail(this.url, `stream ${s} does not end where it should`);
  }
}
