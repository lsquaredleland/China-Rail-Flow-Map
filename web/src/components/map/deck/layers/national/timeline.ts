/* National timeline and selection: the timeline built once per (atlas, national
   trains file), the filters resolved into a train selection, the keep masks and
   the one isolated train. Memo keys: see ./index.ts. */
import type {
  DecodedAtlas,
  NationalFlowsPack,
  NationalIndex,
  NationalTimeline,
  NationalTrainsData,
} from "../../../../../types";
import { buildNational } from "../../../../../lib/national";
import {
  natCityCounts,
  natFilterKey,
  natFlowCounts,
  natIndexActive,
  natSelect,
} from "../../../../../lib/nationalIndex";
import type { NatFilter } from "../../../../../lib/nationalIndex";

/** This module's single-slot memos (LayerCaches.natTimeline), keys as in ./index.ts. */
export interface NatTimelineCache {
  built: { atlas: DecodedAtlas; data: NationalTrainsData; tl: NationalTimeline; ms: number } | null;
  view: {
    atlas: DecodedAtlas;
    nf: NationalFlowsPack | null;
    ix: NationalIndex | null;
    key: string;
    v: NatView;
  } | null;
  keep: { tl: NationalTimeline; sel: Uint8Array; keep: Uint8Array } | null;
  iso: { tl: NationalTimeline; code: string; v: { q: number; keep: Uint8Array } | null } | null;
}

/** The national timeline for this atlas and trains file, built on first use. */
export function nationalTimeline(
  c: NatTimelineCache,
  atlas: DecodedAtlas,
  data: NationalTrainsData | null | undefined,
): { tl: NationalTimeline; ms: number } | null {
  if (!data) return null;
  if (!c.built || c.built.atlas !== atlas || c.built.data !== data) {
    const t0 = performance.now();
    const tl = buildNational(atlas, data.trains, data.schedules);
    c.built = { atlas, data, tl, ms: performance.now() - t0 };
  }
  return c.built;
}

/** Most dots the timeline can show at once: a run of L minutes covers at
    most floor(L / 1440) + 1 instants m + 1440k. */
export function maxDots(tl: NationalTimeline): number {
  let c = 0;
  for (let q = 0; q < tl.n; q++) c += Math.floor(Math.max(0, tl.end[q] - tl.start[q]) / 1440) + 1;
  return c;
}

/** The national filters resolved once per (atlas, index, filter): the selected
    `train_table` rows (null = every train), the flow counts and, with the
    pack's `cities`, the city counts. */
export interface NatView {
  key: string;
  sel: Uint8Array | null;
  counts: Uint32Array;
  cities: { idx: number[]; dep: Uint32Array; arr: Uint32Array };
  /** An index filter (hour / distance / duration / code) is applied. */
  indexed: boolean;
}
export function natView(
  c: NatTimelineCache,
  atlas: DecodedAtlas,
  nf: NationalFlowsPack | null,
  ix: NationalIndex | null,
  f: NatFilter,
): NatView {
  const key = natFilterKey(f) + (ix ? "|i" : "");
  const viewMemo = c.view;
  if (viewMemo && viewMemo.atlas === atlas && viewMemo.nf === nf && viewMemo.ix === ix && viewMemo.key === key)
    return viewMemo.v;
  const sel = natSelect(atlas.data.train_table, ix, f);
  const v: NatView = {
    key,
    sel,
    counts: nf ? natFlowCounts(nf, ix, f, sel) : new Uint32Array(0),
    cities: nf ? natCityCounts(nf, ix, f, sel) : { idx: [], dep: new Uint32Array(0), arr: new Uint32Array(0) },
    indexed: !!ix && natIndexActive(f),
  };
  c.view = { atlas, nf, ix, key, v };
  return v;
}

/** Per-timeline-train 0/1 flag from the selected `train_table` rows (null =
    all). Memoised per (timeline, selection). */
export function nationalKeep(c: NatTimelineCache, tl: NationalTimeline, sel: Uint8Array | null): Uint8Array | null {
  if (!sel) return null;
  const keepMemo = c.keep;
  if (keepMemo && keepMemo.tl === tl && keepMemo.sel === sel) return keepMemo.keep;
  const keep = new Uint8Array(tl.n);
  for (let q = 0; q < tl.n; q++) keep[q] = sel[tl.tIdx[q]];
  c.keep = { tl, sel, keep };
  return keep;
}

/** The timeline row of the train with this code (null if it has no run) and a
    keep mask holding only it. Memoised per (timeline, code). */
export function nationalIsolated(
  c: NatTimelineCache,
  atlas: DecodedAtlas,
  tl: NationalTimeline,
  code: string,
): { q: number; keep: Uint8Array } | null {
  const isoMemo = c.iso;
  if (isoMemo && isoMemo.tl === tl && isoMemo.code === code) return isoMemo.v;
  const t = atlas.data.train_table.findIndex((r) => r.code === code);
  let v: { q: number; keep: Uint8Array } | null = null;
  for (let q = 0; t >= 0 && q < tl.n; q++) {
    if (tl.tIdx[q] !== t) continue;
    const keep = new Uint8Array(tl.n);
    keep[q] = 1;
    v = { q, keep };
    break;
  }
  c.iso = { tl, code, v };
  return v;
}
