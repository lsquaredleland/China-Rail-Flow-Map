import type { Direction, DistUnit } from "../../types";
import type { HistRow } from "../../lib";
import type { FilterState } from "../../hooks/filters";

/* The histograms' numbers, free of React: the bins and counts of the three
   charts (hour, distance, duration), their axis ticks, bar titles and
   captions, and what a bar click means. Histograms.tsx wires these to the
   presentational pieces in ./Chart. */

// Chart geometry in viewBox units (shared with ./Chart).
export const W = 560;
export const H = 106;
export const PAD_L = 4;
const PAD_R = 4;
const TOP = 17; // headroom for the peak bar's count label
export const BASE = 84; // baseline y; axis labels hang below it
export const PLOT_W = W - PAD_L - PAD_R;
export const PLOT_H = BASE - TOP;

export interface Tick {
  x: number;
  label: string;
  anchor: "start" | "middle" | "end";
}

function pad2(n: number): string {
  return n < 10 ? "0" + n : String(n);
}

function trainsWord(n: number): string {
  return n === 1 ? " train" : " trains";
}

/** The selected classes as a caption ("G/普"), or "" without a class filter. */
function classText(classes: string[]): string {
  return classes.length > 0 ? classes.map((c) => (c === "plain" ? "普" : c)).join("/") : "";
}

const miles = (km: number) => km * 0.621371;

/** One chart's numbers: the bar counts, the overlaid sub-bar counts (null
    when nothing is overlaid), the bin ranges, axis ticks and bar titles. */
export interface Series {
  counts: number[];
  subCounts: number[] | null;
  binSize: number;
  nb: number;
  ranges: string[];
  ticks: Tick[];
  titles: string[];
}

export interface HistModel {
  hour: Omit<Series, "ranges" | "binSize" | "nb">;
  dist: Series;
  dur: Series;
}

export interface HistInput {
  rows: HistRow[];
  subRows?: HistRow[] | undefined;
  unit: DistUnit;
  direction: Direction;
  panelCity?: { en: string } | null | undefined;
  filters: FilterState;
}

/** A bar title: the range and its count, plus the overlaid count when there is one. */
function titlesFor(
  range: (i: number) => string,
  sep: string,
  counts: number[],
  sub: number[] | null,
  subDesc: string,
  overlaid: boolean,
): string[] {
  return counts.map((c, i) => {
    if (sub && (subDesc || overlaid)) {
      return range(i) + sep + sub[i] + " " + (subDesc || "filtered") + " (of " + c + trainsWord(c) + ")";
    }
    return range(i) + sep + c + trainsWord(c);
  });
}

/** Each chart's sub rows: the base sub rows passed through every filter but
    the chart's own (null when no other filter or pinned city applies). */
function subRowsPerChart(input: HistInput) {
  const { rows, subRows, unit, panelCity, filters } = input;
  const { classes, hours, distBins, durBins } = filters;
  const baseSubRows = panelCity ? (subRows ?? []) : rows;
  const hasClassFilter = classes.length > 0;

  const matchesClass = (r: { cls: string }) => !hasClassFilter || classes.includes(r.cls);
  const matchesHour = (r: { time: string }) => {
    if (hours.length === 0) return true;
    const h = parseInt(r.time.slice(0, 2), 10);
    return hours.includes(h);
  };
  const matchesDist = (r: { distKm: number }) => {
    if (distBins.length === 0) return true;
    const v = unit === "km" ? r.distKm : miles(r.distKm);
    return distBins.some((bin) => Math.min(bin.nb - 1, Math.max(0, Math.floor(v / bin.size))) === bin.bin);
  };
  const matchesDur = (r: { dur: number }) => {
    if (durBins.length === 0) return true;
    return durBins.some((bin) => Math.min(bin.nb - 1, Math.max(0, Math.floor(r.dur / bin.size))) === bin.bin);
  };

  const otherHour = !!panelCity || hasClassFilter || distBins.length > 0 || durBins.length > 0;
  const otherDist = !!panelCity || hasClassFilter || hours.length > 0 || durBins.length > 0;
  const otherDur = !!panelCity || hasClassFilter || hours.length > 0 || distBins.length > 0;
  return {
    otherHour,
    otherDist,
    otherDur,
    hour: otherHour ? baseSubRows.filter((r) => matchesClass(r) && matchesDist(r) && matchesDur(r)) : null,
    dist: otherDist ? baseSubRows.filter((r) => matchesClass(r) && matchesHour(r) && matchesDur(r)) : null,
    dur: otherDur ? baseSubRows.filter((r) => matchesClass(r) && matchesHour(r) && matchesDist(r)) : null,
  };
}

function countHours(rows: HistRow[]): number[] {
  const hours = new Array<number>(24).fill(0);
  for (const d of rows) {
    const h = parseInt(d.time.slice(0, 2), 10);
    if (h >= 0 && h < 24) hours[h]++;
  }
  return hours;
}

/** The fixed hour axis: 00, 06, 12, 18 and 23, centred on their bars. */
function hourTicks(): Tick[] {
  return [0, 6, 12, 18, 23].map((h) => ({
    x: PAD_L + ((h + 0.5) / 24) * PLOT_W,
    label: pad2(h),
    anchor: "middle" as const,
  }));
}

function distSeries(
  rows: HistRow[],
  sub: HistRow[] | null,
  unit: DistUnit,
  subDesc: string,
  overlaid: boolean,
): Series {
  const size = unit === "km" ? 100 : 50;
  const maxCap = unit === "km" ? 3000 : 2000;
  const vals = rows.map((d) => (unit === "km" ? d.distKm : miles(d.distKm)));
  let maxV = 0;
  for (const v of vals) if (v > maxV) maxV = v;
  const maxBins = Math.floor(maxCap / size) + 1;
  const nb = Math.max(1, Math.min(maxBins, Math.floor(maxV / size) + 1));
  const counts = new Array<number>(nb).fill(0);
  for (const v of vals) counts[Math.min(nb - 1, Math.floor(v / size))]++;
  const subCounts = sub ? new Array<number>(nb).fill(0) : null;
  if (sub && subCounts) {
    for (const d of sub) {
      const v = unit === "km" ? d.distKm : miles(d.distKm);
      subCounts[Math.min(nb - 1, Math.max(0, Math.floor(v / size)))]++;
    }
  }
  const lastStart = (nb - 1) * size;
  const u = unit === "km" ? " km" : " mi";
  const capLabel = unit === "km" ? "+3000km" : "+2000mi";
  const ranges = counts.map((_, b) =>
    b === nb - 1
      ? lastStart >= maxCap
        ? capLabel
        : lastStart.toLocaleString("en-US") + "+" + u
      : (b * size).toLocaleString("en-US") + "–" + ((b + 1) * size).toLocaleString("en-US") + u,
  );
  const span = nb * size;
  const xFor = (v: number) => PAD_L + (v / span) * PLOT_W;
  const ticks: Tick[] = [{ x: xFor(0), label: "0", anchor: "start" }];
  const step = unit === "km" ? 500 : 250;
  for (let v = step; v + size * 2 <= lastStart; v += step) {
    ticks.push({ x: xFor(v), label: v.toLocaleString("en-US"), anchor: "middle" });
  }
  if (lastStart > 0) {
    ticks.push({
      x: xFor(lastStart),
      label: lastStart >= maxCap ? capLabel : lastStart.toLocaleString("en-US") + "+",
      anchor: "middle",
    });
  }
  const titles = titlesFor((b) => ranges[b], " · ", counts, subCounts, subDesc, overlaid);
  return { counts, subCounts, binSize: size, nb, ranges, ticks, titles };
}

/** Journey duration: 1-hour (60-minute) bins, capped at 25 bins (24h+). */
function durSeries(rows: HistRow[], sub: HistRow[] | null, subDesc: string, overlaid: boolean): Series {
  const size = 60;
  let maxDur = 0;
  for (const r of rows) if (r.dur > maxDur) maxDur = r.dur;
  const nb = Math.max(1, Math.min(25, Math.floor(maxDur / size) + 1));
  const bin = (counts: number[], list: HistRow[]) => {
    for (const r of list) if (r.dur >= 0) counts[Math.min(nb - 1, Math.floor(r.dur / size))]++;
  };
  const counts = new Array<number>(nb).fill(0);
  bin(counts, rows);
  const subCounts = sub ? new Array<number>(nb).fill(0) : null;
  if (sub && subCounts) bin(subCounts, sub);
  const ranges = counts.map((_, b) => (b === nb - 1 ? b + "h+" : b + "–" + (b + 1) + "h"));
  const xFor = (h: number) => PAD_L + (h / nb) * PLOT_W;
  const ticks: Tick[] = [{ x: xFor(0), label: "0h", anchor: "start" }];
  const stepH = nb > 14 ? 4 : 2;
  for (let h = stepH; h + 2 <= nb - 1; h += stepH) {
    ticks.push({ x: xFor(h), label: h + "h", anchor: "middle" });
  }
  if (nb - 1 > 0) ticks.push({ x: xFor(nb - 1), label: nb - 1 + "h+", anchor: "middle" });
  const titles = titlesFor((b) => ranges[b], " · ", counts, subCounts, subDesc, overlaid);
  return { counts, subCounts, binSize: size, nb, ranges, ticks, titles };
}

/** The three charts' bins, counts, ticks and titles. */
export function histModel(input: HistInput): HistModel {
  const { rows, unit, direction, panelCity, filters } = input;
  const sub = subRowsPerChart(input);
  const clsText = classText(filters.classes);
  const prep = direction === "in" ? "from " : "to ";
  const subDesc = panelCity ? prep + panelCity.en + (filters.classes.length > 0 ? " (" + clsText + ")" : "") : clsText;

  const counts = countHours(rows);
  const subCounts = sub.hour ? countHours(sub.hour) : null;
  const hourRange = (h: number) => pad2(h) + ":00–" + pad2(h + 1) + ":00";
  return {
    hour: {
      counts,
      subCounts,
      ticks: hourTicks(),
      titles: titlesFor(hourRange, " · ", counts, subCounts, subDesc, sub.otherHour),
    },
    dist: distSeries(rows, sub.dist, unit, subDesc, sub.otherDist),
    dur: durSeries(rows, sub.dur, subDesc, sub.otherDur),
  };
}

/** The key beside each caption ("To Wuhan (G)", "G trains"), or null for the click hint. */
export function subLabel(
  direction: Direction,
  panelCity: { en: string } | null | undefined,
  classes: string[],
): string | null {
  const clsText = classText(classes);
  if (panelCity)
    return (direction === "in" ? "From " : "To ") + panelCity.en + (classes.length > 0 ? " (" + clsText + ")" : "");
  return classes.length > 0 ? clsText + " trains" : null;
}

/** The duration bars' colour class by journey time: under 4h, under 12h, longer. */
export function durBarClass(prefix: "bar-t" | "bar-t-sub", i: number, binSize: number): string {
  const h = (i * binSize) / 60;
  return prefix + (h < 4 ? " bar-t-petrol" : h < 12 ? " bar-t-saffron" : " bar-t-ultra");
}

/** What a bar click asks for: a Shift click the range from the last clicked
    bar, a Ctrl / Cmd click a toggle, a plain click a select. `last` is the
    last clicked bar, updated here (a plain click on the only selected bar
    clears it). */
export function binClick(
  b: number,
  e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean },
  last: { current: number | null },
  onlySelected: boolean,
): { op: "range"; range: number[] } | { op: "toggle" } | { op: "select" } {
  if (e.shiftKey && last.current !== null) {
    const start = Math.min(last.current, b);
    const end = Math.max(last.current, b);
    const range: number[] = [];
    for (let i = start; i <= end; i++) range.push(i);
    return { op: "range", range };
  }
  if (e.metaKey || e.ctrlKey) {
    last.current = b;
    return { op: "toggle" };
  }
  last.current = onlySelected ? null : b;
  return { op: "select" };
}

/** The three charts' accessible descriptions. */
export function ariaLabels(
  direction: Direction,
  where: string,
  panelCity: { en: string } | null | undefined,
  unit: DistUnit,
  hourCounts: number[],
  distBinSize: number,
): { hour: string; dist: string; dur: string } {
  const inbound = direction === "in";
  const peakHour = hourCounts.indexOf(Math.max(...hourCounts));
  const hour =
    "Histogram of " +
    (inbound ? "arrivals" : "departures") +
    " by hour of day " +
    (inbound ? "in " : "from ") +
    where +
    (panelCity ? " with " + (inbound ? "arrivals from " : "calls at ") + panelCity.en + " overlaid" : "") +
    "; the busiest hour is " +
    pad2(peakHour) +
    ":00 with " +
    Math.max(...hourCounts) +
    " trains";
  const dist =
    "Histogram of trains " +
    (inbound ? "arriving in " : "from ") +
    where +
    " by journey distance " +
    (inbound ? "from their origin" : "to their final destination") +
    (panelCity ? " with " + (inbound ? "trains from " : "trains calling at ") + panelCity.en + " overlaid" : "") +
    ", in bins of " +
    distBinSize +
    (unit === "km" ? " kilometres" : " miles");
  const dur =
    "Histogram of trains " + (inbound ? "arriving in " : "from ") + where + " by journey duration in 1-hour bins";
  return { hour, dist, dur };
}
