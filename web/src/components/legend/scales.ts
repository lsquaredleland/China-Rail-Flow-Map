import type { MapStyle } from "../../lib";
import {
  DEFAULT_SKIN,
  NAT_WIDTH_FACTOR,
  SPEED_BANDS,
  WIDTH_K,
  boxSide,
  flowUnits,
  mapStyle,
  natCityR,
  rampColor,
  stationR,
  stationZoomK,
} from "../../lib";

/* The legend's numbers, free of React and the DOM: the constants of its
   three scales, the initial geometry the card first renders with, and the
   layout the map's draw() applies at the live zoom. Legend.tsx writes them
   into the SVG; ./parts renders the pieces. */

export const W = 196; // card content width in CSS px (matches the old canvas)
const STEPS = [1, 10, 50, 100];
// The time bar wears the dots' three bands (see TIME_BANDS in lib.ts):
// gradient stops in minutes, each band flat, with the same ±30-minute
// blend at the 4h / 12h joins, under three labels centred on their
// blocks. BAR_H is tall enough to carry the labels inside the bar.
const LIGHT = mapStyle(DEFAULT_SKIN, "light");
export const BAND_STOPS = [0, 210, 270, 690, 750, 1440];
export const BAND_HEX = BAND_STOPS.map((m) => rampColor(m, LIGHT.pal));
export const BAND_LABELS: { label: string; mid: number; ink: string }[] = [
  { label: "0–4h", mid: 120, ink: LIGHT.ink.bandLabelOnDark.css },
  { label: "4–12h", mid: 480, ink: LIGHT.ink.bandLabelOnLight.css },
  { label: "12–24h", mid: 1080, ink: LIGHT.ink.bandLabelOnDark.css },
];
export const BAR_H = 15;
export const TIMESEC_H = 8 + BAR_H + 6; // vertical room the band section takes
// Speed-band key (speedLimit line colour): a heading and the SPEED_BANDS plus
// "untagged" in two columns of three rows; SPEED_H is the room it takes.
export const SPEED_ROW = 13;
const SPEED_H = 16 + 3 * SPEED_ROW + 4;
export const SPEED_LABELS = [...SPEED_BANDS.map((b) => b.label), "untagged"];
const SAMPLES = [10, 50, 200];
const NAT_STEPS = [10, 100, 300, 500];
const NAT_SAMPLES = [10, 100, 1000];

/** What the legend lays out: the origin legend's scales or the national ones. */
export interface Scale {
  steps: number[];
  samples: number[];
  k: number;
  nat: boolean;
}

export function scaleFor(national: boolean): Scale {
  return {
    steps: national ? NAT_STEPS : STEPS,
    samples: national ? NAT_SAMPLES : SAMPLES,
    k: national ? WIDTH_K * NAT_WIDTH_FACTOR : WIDTH_K,
    nat: national,
  };
}

/** A sample's dot radius at zoom ratio 1: a city's (national) or a station's. */
const radius = (scale: Scale, n: number) => (scale.nat ? natCityR(n) : stationR(n));

/** A width step's height: its stroke width on the map at this zoom ratio. */
export const stepHeight = (scale: Scale, n: number, ratio: number) => Math.max(0.5, flowUnits(n) * scale.k * ratio);

/** The geometry the card first renders with: zoom ratio 1 with the band bar
    shown. The first map draw corrects it (palette and live zoom). */
export function initialLayout(scale: Scale) {
  // Circle samples laid out left to right, each sitting on the shared
  // baseline (the group origin), exactly as the old canvas drew them.
  const circles: { cx: number; r: number; label: string }[] = [];
  let cxp = 4 + 2;
  for (const n of scale.samples) {
    const rr = radius(scale, n);
    const ccx = cxp + rr;
    circles.push({ cx: ccx, r: rr, label: String(n) });
    cxp = ccx + rr + 18;
  }
  const circD = radius(scale, scale.samples[scale.samples.length - 1]) * 2;
  const maxH = stepHeight(scale, scale.steps[scale.steps.length - 1], 1);
  const base = TIMESEC_H + 15 + maxH;
  const cbase = base + 24 + 8 + circD;
  const height = Math.round(TIMESEC_H + 15 + maxH + 14 + 24 + 8 + circD + 14);
  return { circles, circD, base, cbase, height };
}

/** One sample's geometry at the live zoom: the dot and the box of equal area. */
interface SampleGeom {
  cx: number;
  r: number;
  side: number;
}

/** Everything draw() writes, for one map frame. */
export interface DrawLayout {
  stopColors: string[];
  showTime: boolean;
  speed: boolean;
  /** The speed key's top (below the time bar, or the top margin). */
  speedY: number;
  steps: { h: number; fill: string }[];
  widthHeadY: number;
  /** The width steps' shared baseline. */
  base: number;
  samples: SampleGeom[];
  circleHeadY: number;
  /** The size samples' shared baseline. */
  cbase: number;
  animY: number;
  infraY: number;
  height: number;
}

export function drawLayout(
  scale: Scale,
  style: MapStyle,
  zoomRatio: number,
  hasOrigin: boolean,
  showInfra: boolean | undefined,
  showAnim: boolean | undefined,
  stationT: number,
): DrawLayout {
  // Band stop colours come from the same rampColor as the dots
  // (the 12–24h band is periwinkle at night).
  const stopColors = BAND_STOPS.map((m) => rampColor(m, style.pal));
  // The time bar keys the dots' travel-time colours; the speed key the
  // lines' speedLimit colours (then the width steps are plain ink).
  const showTime = hasOrigin && style.enc.nodeColor.id === "timeBand";
  const speed = style.enc.lineColor.id === "speedLimit";
  let headH = showTime ? TIMESEC_H : 8;
  const speedY = headH;
  if (speed) headH += SPEED_H;
  // Same width mapping as the map; the zoom factor is capped for
  // the legend alone so a deep zoom cannot grow the panel without
  // bound. Step i spans [4 + i*stepW, ...] on a shared baseline.
  const ratio = Math.min(zoomRatio, 8);
  const { steps, samples } = scale;
  let maxH = 0.5;
  const stepGeom = steps.map((n) => {
    const h = stepHeight(scale, n, ratio);
    if (h > maxH) maxH = h;
    // Each step wears its ramp colour, normalised to the legend's own
    // widest step: salmon for the thinnest, deep crimson for the widest;
    // both schemes have a flow ramp.
    const fill = speed
      ? "currentColor"
      : style.enc.lineColor.color({ n, maxN: steps[steps.length - 1], s: -1, speed: 0 }, style);
    return { h, fill };
  });
  const barH = maxH;
  // The stepped bar's baseline sits headH + 15 below the top; the
  // rest of the card hangs off it, so both lower groups translate.
  const base = headH + 15 + barH;
  // Sample dots wear the map's zoom factor, laid out left to right
  // with the same spacing; the largest sets the row height.
  let cxp = 6;
  const sampleGeom = samples.map((n) => {
    const r0 = radius(scale, n);
    const rr = r0 * stationZoomK(r0, stationT);
    const cx = cxp + rr;
    cxp = cx + rr + 18;
    // A box sample: the square of the circle's area, on the same baseline.
    return { cx, r: rr, side: boxSide(rr) };
  });
  const big = samples[samples.length - 1];
  const circD = radius(scale, big) * stationZoomK(radius(scale, big), stationT) * 2;
  const cbase = base + 24 + 8 + circD;
  const animH = showAnim ? 48 : 0;
  const infraH = showInfra ? 44 : 0;
  return {
    stopColors,
    showTime,
    speed,
    speedY,
    steps: stepGeom,
    widthHeadY: headH + 2,
    base,
    samples: sampleGeom,
    circleHeadY: -(8 + circD),
    cbase,
    animY: cbase + 24,
    infraY: cbase + 24 + animH,
    height: Math.round(headH + 15 + barH + 14 + 24 + 8 + circD + 14 + animH + infraH),
  };
}
