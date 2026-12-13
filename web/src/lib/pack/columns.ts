/* Named column indices for the pack's positional per-origin rows (the
   Raw* tuples in ../../types.ts). The layouts are written by
   pipeline/analyze/src/bin/atlaspack.rs (pack_dep, pack_arr, pack_calls)
   and documented in docs/PACK_FORMAT.md. Read a row as `d[DEP.depMin]`,
   never by a bare number, so a layout change touches only this file. */

/** A departure row (RawDep). Clock times are minutes since midnight. */
export const DEP = {
  /** train_table index */
  train: 0,
  /** from-station index */
  fromSta: 1,
  depMin: 2,
  /** to-station index (the train's final stop) */
  toSta: 3,
  /** to-city index */
  toCity: 4,
  arrMin: 5,
  /** duration minutes */
  dur: 6,
  stops: 7,
  /** journey km by rail to the final stop; -1 when any leg is unrouted */
  km: 8,
} as const;

/** An arrival row (RawArr). */
export const ARR = {
  /** train_table index */
  train: 0,
  /** origin-station index (where the train truly starts) */
  fromSta: 1,
  /** origin-city index */
  fromCity: 2,
  /** departure minutes at the true origin */
  depMin: 3,
  /** arrival-station index in this city */
  arrSta: 4,
  arrMin: 5,
  /** duration minutes, origin to this city */
  dur: 6,
  /** stops before this city */
  stops: 7,
  /** journey km by rail from the origin; -1 when unknown */
  km: 8,
} as const;

/** A train calling at a destination city (RawCall). */
export const CALL = {
  /** index into the same origin's deps */
  dep: 0,
  /** arrival minutes at the city */
  arrMin: 1,
  /** departure minutes from the city */
  depMin: 2,
  /** arrival day offset from the boarding day */
  dayOff: 3,
  /** 1 if the train terminates in this city, else 0 */
  term: 4,
  /** optional: number of section indices from the origin to this stop */
  secCnt: 5,
} as const;

/** A train arriving in the origin city, as seen from a source city (RawInCall). */
export const IN_CALL = {
  /** index into the origin's arrs */
  arr: 0,
  /** boarding minutes at the source city */
  boardMin: 1,
  /** arrival minutes in the origin city */
  arrMin: 2,
  /** arrival day offset from the boarding day */
  dayOff: 3,
  /** 1 if the train originates in the source city, else 0 */
  started: 4,
  /** boarding-station index */
  boardSta: 5,
  /** optional: number of section indices from the boarding stop to the origin */
  secCnt: 6,
} as const;

/** A map flow row (RawFlow): section, trains/day, then the trains/day of
    each class bucket in FLOW_CLASSES order (absent trailing buckets are 0). */
export const FLOW = {
  /** section index (delta-coded on the wire, decoded at load) */
  sec: 0,
  /** trains/day */
  trains: 1,
  g: 2,
  d: 3,
  c: 4,
  s: 5,
  z: 6,
  t: 7,
  k: 8,
  plain: 9,
} as const;
