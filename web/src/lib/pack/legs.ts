/* Route legs (writer: pipeline/pack/src/legs.rs): a train's path cut at its
   stops, each leg stored once per pair of stations. A leg walked from
   station a to b is kept in the a <= b direction; walked the other way it
   is read reversed with every id flipped (~id). A reference is the leg's
   index among its pair's legs; the pair's next index is a new leg, the next
   one stored. The one reader of legs: the tables files (all legs stored up
   front) and the national trains (legs read as they first appear). */
import { fail } from "./guards";

/** Station ids stay below this (the pair key packs two of them). */
const MAX_STATION = 1 << 21;

/** The legs, back to back in the stored (a <= b) direction. */
export class LegStore {
  /** Leg i is ids[off[i] .. off[i + 1]]. */
  private ids: Int32Array;
  private off: number[] | Uint32Array;
  private readonly byPair = new Map<number, number[]>();
  private readonly url: string;
  /** Legs read as they appear (push), or every leg given up front. */
  constructor(url: string, stored?: { ids: Int32Array; off: Uint32Array }) {
    this.url = url;
    this.ids = stored ? stored.ids : new Int32Array(1024);
    this.off = stored ? stored.off : [0];
  }

  /** Append a new leg (as stored) and return its index. */
  push(leg: ArrayLike<number>): number {
    const off = this.off;
    if (!Array.isArray(off)) return fail(this.url, "legs given up front take no more");
    const at = off[off.length - 1];
    if (at + leg.length > this.ids.length) {
      const grown = new Int32Array(Math.max(this.ids.length * 2, at + leg.length));
      grown.set(this.ids);
      this.ids = grown;
    }
    for (let j = 0; j < leg.length; j++) this.ids[at + j] = leg[j];
    off.push(at + leg.length);
    return off.length - 2;
  }

  /** The signed leg of reference `r` from station `a` to `b`: the leg index
      when walked as stored, ~index when reversed. A new leg's index comes
      from `next` (which reads or counts it). */
  ref(a: number, b: number, r: number, next: () => number): number {
    if (!(a >= 0 && b >= 0 && a < MAX_STATION && b < MAX_STATION)) fail(this.url, "a station id is out of range");
    const fw = a <= b;
    const key = fw ? a * MAX_STATION + b : b * MAX_STATION + a;
    let list = this.byPair.get(key);
    if (!list) this.byPair.set(key, (list = []));
    let leg: number;
    if (r === list.length) list.push((leg = next()));
    else if (r < list.length) leg = list[r];
    else fail(this.url, "a leg reference is out of range");
    return fw ? leg : ~leg;
  }

  /** Length of signed leg `l`. */
  len(l: number): number {
    const i = l < 0 ? ~l : l;
    return this.off[i + 1] - this.off[i];
  }

  /** Copy signed leg `l` as walked into `out` at `at`; returns the end. */
  copy(l: number, out: Int16Array | Int32Array, at: number): number {
    const ids = this.ids;
    if (l >= 0) {
      const a = this.off[l],
        b = this.off[l + 1];
      out.set(ids.subarray(a, b), at);
      return at + b - a;
    }
    const i = ~l,
      a = this.off[i],
      b = this.off[i + 1];
    for (let j = b - 1; j >= a; j--) out[at++] = ~ids[j];
    return at;
  }
}
