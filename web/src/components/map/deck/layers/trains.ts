/* Train layers: the moving dots, their gradient tails, station-dwell rings and
   the hover / selected / isolated ring, as deck.gl layers. Mirrors
   the former Canvas drawTrains; which trains are shown (class filter, selected
   destination window, isolation) comes from lib isTrainShown, so both
   renderers agree.

   Dots and tails are binary attributes filled into per-frame buffers (§2.2):
   every frame builds a new `data` object over the same typed arrays, so deck
   re-uploads them and nothing is allocated per train. The dot is a
   ScatterplotLayer with `getRadius 3`, `getLineWidth 2` (isolated 4.15 / 2.7):
   the stroke is centred on the radius (C17), so the ring spans 2-4 px (4.15 ±
   1.35 = 2.8-5.5 isolated) over a white core, as in Canvas. No module state
   shared with the entry bundle (C23): the buffer pool is the deck host's
   (LayerCaches.trains). */
import type { Layer } from "@deck.gl/core";
import { markerLayer } from "../BoxLayer";
import type { ActiveTrainVM } from "../../../../types";
import type { RGBA } from "../../../../lib/palette";
import type { MapStyle } from "../../../../lib/skin";
import { TailLayer } from "../TailLayer";

/** The train's glow colour in `style` (paper: high-speed amber, conventional
    cyan, the rest slate; the same in both modes). */
export function glowOf(cls: string, style: MapStyle): RGBA {
  const ink = style.ink;
  if (cls === "G" || cls === "D" || cls === "C") return ink.trainHs.rgba;
  if (cls === "Z" || cls === "T" || cls === "K" || cls === "S") return ink.trainConv.rgba;
  return ink.trainOther.rgba;
}

/** Tail length in px: 12 (22 isolated) times speed fraction; none while dwelling or on a chord. */
export function tailLength(tr: ActiveTrainVM, isolated: boolean): number {
  const dwelling = Boolean(tr.isDwelling);
  const speedFrac = tr.speedFrac !== undefined ? tr.speedFrac : dwelling ? 0 : 1;
  return dwelling || tr.onChord ? 0 : Math.round((isolated ? 22 : 12) * speedFrac);
}

/** The trains drawn this frame: `isShown` is lib isTrainShown (class filter,
    destination window); an isolated train hides all others. */
export function shownTrains(
  trains: readonly ActiveTrainVM[],
  isShown: (code: string) => boolean,
  isolatedCode: string | null | undefined,
): ActiveTrainVM[] {
  const out: ActiveTrainVM[] = [];
  for (const tr of trains) {
    if (!isShown(tr.code)) continue;
    if (isolatedCode && tr.code !== isolatedCode) continue;
    out.push(tr);
  }
  return out;
}

/** What an isolated train shows while it dwells at a station: its isolation
    ring fades back and two stop rings, a solid inner and a wide soft outer one,
    are drawn above it, so the stop reads at the default zoom (not only when
    zoomed in). Shared by the origin and national views. */
export function isoDwellRings(pos: [number, number], g: readonly number[]): Disc[] {
  return [
    { pos, r: 9, w: 2.5, col: [g[0], g[1], g[2], 90] },
    { pos, r: 15, w: 3, col: [g[0], g[1], g[2], 255] },
    { pos, r: 24, w: 2, col: [g[0], g[1], g[2], 120] },
  ];
}

export interface Disc {
  pos: [number, number];
  r: number;
  w: number;
  col: RGBA;
}

/** What the dot layers read: shared by the origin view's `TrainBuffers` and the
    national frame, so the two marks are built by one function. */
export interface DotBuffers {
  /** Dot count; the typed arrays are longer (pooled). */
  count: number;
  pos: Float32Array;
  /** Byte stride of `pos` when the dots are interleaved with other fields (national: 24); default packed xy. */
  posStride?: number;
  line: Uint8Array;
  /** Per-dot fill; absent = opaque white. */
  fill?: Uint8Array;
  /** Tail count and endpoints (source = pos − heading·len/scale). */
  tailCount: number;
  tailSrc: Float32Array;
  tailTgt: Float32Array;
  tailCol: Uint8Array;
  dwell: Disc[];
}

interface TrainBuffers extends DotBuffers {
  fill: Uint8Array;
  rings: Disc[];
}

/** The per-frame train buffers, grown (doubling, at least 1024 dots) when a frame needs more. */
export interface TrainPool {
  cap: number;
  pool: Pick<TrainBuffers, "pos" | "line" | "fill" | "tailSrc" | "tailTgt" | "tailCol"> | null;
}
function ensure(tp: TrainPool, n: number) {
  if (tp.pool && n <= tp.cap) return tp.pool;
  const cap = (tp.cap = Math.max(n, tp.cap * 2, 1024));
  tp.pool = {
    pos: new Float32Array(cap * 2),
    line: new Uint8Array(cap * 4),
    fill: new Uint8Array(cap * 4),
    tailSrc: new Float32Array(cap * 2),
    tailTgt: new Float32Array(cap * 2),
    tailCol: new Uint8Array(cap * 4),
  };
  return tp.pool;
}

/** Fills the pooled buffers for `trains` (already filtered by `shownTrains`). */
export function buildTrainBuffers(
  tp: TrainPool,
  trains: readonly ActiveTrainVM[],
  scale: number,
  isolatedCode: string | null | undefined,
  selectedCode: string | null | undefined,
  hoveredCode: string | null,
  style: MapStyle,
): TrainBuffers {
  const b = ensure(tp, trains.length);
  const dwell: Disc[] = [];
  const rings: Disc[] = [];
  let tc = 0;
  for (let i = 0; i < trains.length; i++) {
    const tr = trains[i];
    const iso = isolatedCode === tr.code;
    const g = glowOf(tr.cls, style);
    const a = tr.onChord ? 115 : 255; // globalAlpha 0.45 on chords
    b.pos[i * 2] = tr.lon;
    b.pos[i * 2 + 1] = tr.lat;
    b.line[i * 4] = g[0];
    b.line[i * 4 + 1] = g[1];
    b.line[i * 4 + 2] = g[2];
    b.line[i * 4 + 3] = a;
    b.fill[i * 4] = 255;
    b.fill[i * 4 + 1] = 255;
    b.fill[i * 4 + 2] = 255;
    b.fill[i * 4 + 3] = a;
    const len = tailLength(tr, iso);
    if (len > 0) {
      const dx = (Math.cos(tr.heading) * len) / scale;
      const dy = (Math.sin(tr.heading) * len) / scale;
      b.tailSrc[tc * 2] = tr.lon - dx;
      b.tailSrc[tc * 2 + 1] = tr.lat - dy;
      b.tailTgt[tc * 2] = tr.lon;
      b.tailTgt[tc * 2 + 1] = tr.lat;
      b.tailCol[tc * 4] = g[0];
      b.tailCol[tc * 4 + 1] = g[1];
      b.tailCol[tc * 4 + 2] = g[2];
      b.tailCol[tc * 4 + 3] = 255;
      tc++;
    }
    if (tr.isDwelling) {
      dwell.push({ pos: [tr.lon, tr.lat], r: iso ? 8.5 : 6.5, w: 1.3, col: [g[0], g[1], g[2], 217] });
    }
    if (iso && tr.isDwelling) {
      rings.push(...isoDwellRings([tr.lon, tr.lat], g));
    } else if (hoveredCode === tr.code || selectedCode === tr.code || iso) {
      rings.push({
        pos: [tr.lon, tr.lat],
        r: iso ? 9 : 7,
        w: iso ? 2.5 : 2,
        col: iso ? [g[0], g[1], g[2], 255] : [255, 255, 255, 255],
      });
    }
  }
  return {
    count: trains.length,
    pos: b.pos,
    line: b.line,
    fill: b.fill,
    tailCount: tc,
    tailSrc: b.tailSrc,
    tailTgt: b.tailTgt,
    tailCol: b.tailCol,
    dwell,
    rings,
  };
}

interface TrainLayerInput {
  /** This deck host's buffer pool (LayerCaches.trains). */
  pool: TrainPool;
  trains: readonly ActiveTrainVM[];
  scale: number;
  isolatedCode: string | null | undefined;
  selectedCode: string | null | undefined;
  hoveredCode: string | null;
  /** The clock, as an update-trigger for the per-frame disc accessors. */
  animTime: number;
  /** Class colours and marker shape. */
  style: MapStyle;
}

/** An unfilled ring layer, one disc per ring. `trigger` is the update-trigger of the per-frame accessors. */
export function ringLayer(id: string, discs: Disc[], trigger: string | number, style: MapStyle): Layer {
  const Ring = markerLayer(style);
  return new Ring<Disc>({
    id,
    data: discs,
    getPosition: (d) => d.pos,
    getRadius: (d) => d.r,
    getLineWidth: (d) => d.w,
    getLineColor: (d) => d.col,
    radiusUnits: "pixels",
    lineWidthUnits: "pixels",
    stroked: true,
    filled: false,
    pickable: false,
    updateTriggers: { getPosition: trigger, getRadius: trigger, getLineColor: trigger },
  });
}

/** Tails under dots under dwell rings, ids `${prefix}tails | trains | dwell`. `isolated` widens the
    tails and enlarges the dot (both views alike). The origin view's dots are never
    pickable; the national ones are while the clock is paused. */
export function dotLayers(
  prefix: "" | "nat-",
  b: DotBuffers,
  o: { pickable: boolean; isolated: boolean; trigger: string | number; style: MapStyle },
): Layer[] {
  // dots and rings in the style's marker shape
  const Dot = markerLayer(o.style);
  return [
    new TailLayer({
      id: prefix + "tails",
      data: {
        length: b.tailCount,
        attributes: {
          getSourcePosition: { value: b.tailSrc, size: 2 },
          getTargetPosition: { value: b.tailTgt, size: 2 },
          getColor: { value: b.tailCol, size: 4 },
        },
      },
      widthUnits: "pixels",
      getWidth: o.isolated ? 3.5 : 2.5,
      pickable: false,
    }),
    new Dot({
      id: prefix + "trains",
      data: {
        length: b.count,
        attributes: {
          getPosition: b.posStride
            ? { value: b.pos, size: 2, stride: b.posStride, offset: 0 }
            : { value: b.pos, size: 2 },
          getLineColor: { value: b.line, size: 4 },
          ...(b.fill ? { getFillColor: { value: b.fill, size: 4 } } : {}),
        },
      },
      radiusUnits: "pixels",
      lineWidthUnits: "pixels",
      stroked: true,
      filled: true,
      getRadius: o.isolated ? 4.15 : 3,
      getLineWidth: o.isolated ? 2.7 : 2,
      ...(b.fill ? {} : { getFillColor: [255, 255, 255, 255] as RGBA }),
      pickable: o.pickable,
      parameters: { depthCompare: "always" },
    }),
    ringLayer(prefix + "dwell", b.dwell, o.trigger, o.style),
  ];
}

export function trainLayers(inp: TrainLayerInput): Layer[] {
  const b = buildTrainBuffers(
    inp.pool,
    inp.trains,
    inp.scale,
    inp.isolatedCode,
    inp.selectedCode,
    inp.hoveredCode,
    inp.style,
  );
  const trig = inp.animTime + "|" + inp.scale;
  return [
    ...dotLayers("", b, { pickable: false, isolated: !!inp.isolatedCode, trigger: trig, style: inp.style }),
    ringLayer("trainring", b.rings, trig, inp.style),
  ];
}
