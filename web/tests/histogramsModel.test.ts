// The histograms' pure model: bins, counts, ticks, titles, captions and click intents.
import { describe, expect, test } from "bun:test";
import { ariaLabels, binClick, durBarClass, histModel, subLabel } from "../src/components/histograms/model";
import { emptyFilters } from "../src/hooks/filters";
import type { HistRow } from "../src/lib";

const rows: HistRow[] = [
  { time: "08:15", distKm: 120, dur: 45, cls: "G" },
  { time: "08:45", distKm: 300, dur: 90, cls: "G" },
  { time: "14:00", distKm: 1200, dur: 360, cls: "D" },
  { time: "20:30", distKm: 2100, dur: 600, cls: "K" },
];

describe("histModel", () => {
  test("bins hours, distance and duration", () => {
    const m = histModel({ rows, unit: "km", direction: "out", filters: emptyFilters() });
    expect(m.hour.counts[8]).toBe(2);
    expect(m.hour.subCounts).toBeNull();
    expect(m.hour.titles[8]).toBe("08:00–09:00 · 2 trains");
    expect(m.dist.nb).toBe(22);
    expect(m.dist.counts[1] + m.dist.counts[3] + m.dist.counts[12] + m.dist.counts[21]).toBe(4);
    expect(m.dist.ranges[21]).toBe("2,100+ km");
    expect(m.dist.ticks.map((t) => t.label)).toEqual(["0", "500", "1,000", "1,500", "2,100+"]);
    expect(m.dur.nb).toBe(11);
    expect(m.dur.ranges[10]).toBe("10h+");
    expect(m.dur.ticks.map((t) => t.label)).toEqual(["0h", "2h", "4h", "6h", "8h", "10h+"]);
  });

  test("a class filter overlays the matching rows on every chart", () => {
    const m = histModel({ rows, unit: "km", direction: "out", filters: { ...emptyFilters(), classes: ["G"] } });
    expect(m.hour.subCounts?.[8]).toBe(2);
    expect(m.hour.titles[14]).toBe("14:00–15:00 · 0 G (of 1 train)");
    expect(m.dur.subCounts?.reduce((a, b) => a + b, 0)).toBe(2);
  });

  test("a chart's own filter does not filter its overlay", () => {
    const m = histModel({ rows, unit: "km", direction: "out", filters: { ...emptyFilters(), hours: [8] } });
    expect(m.hour.subCounts).toBeNull();
    expect(m.dist.subCounts?.reduce((a, b) => a + b, 0)).toBe(2);
    expect(m.dist.titles[1]).toBe("100–200 km · 1 filtered (of 1 train)");
  });

  test("miles cap at 2000", () => {
    const m = histModel({
      rows: [{ time: "00:00", distKm: 5000, dur: 0, cls: "G" }],
      unit: "mi",
      direction: "in",
      filters: emptyFilters(),
    });
    expect(m.dist.nb).toBe(41);
    expect(m.dist.ranges[40]).toBe("+2000mi");
  });
});

describe("captions", () => {
  test("subLabel names the pinned city or the classes", () => {
    expect(subLabel("out", null, [])).toBeNull();
    expect(subLabel("out", null, ["G", "plain"])).toBe("G/普 trains");
    expect(subLabel("in", { en: "Wuhan" }, ["G"])).toBe("From Wuhan (G)");
  });

  test("ariaLabels name the peak hour and the bin size", () => {
    const counts = new Array<number>(24).fill(0);
    counts[8] = 3;
    const a = ariaLabels("out", "China", null, "mi", counts, 50);
    expect(a.hour).toContain("the busiest hour is 08:00 with 3 trains");
    expect(a.dist).toContain("in bins of 50 miles");
  });

  test("durBarClass colours by journey time", () => {
    expect(durBarClass("bar-t", 3, 60)).toBe("bar-t bar-t-petrol");
    expect(durBarClass("bar-t-sub", 4, 60)).toBe("bar-t-sub bar-t-saffron");
    expect(durBarClass("bar-t", 12, 60)).toBe("bar-t bar-t-ultra");
  });
});

describe("binClick", () => {
  const ev = (k: Partial<{ shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }> = {}) => ({
    shiftKey: false,
    metaKey: false,
    ctrlKey: false,
    ...k,
  });

  test("plain click selects and remembers; on the only selected bar it forgets", () => {
    const last = { current: null as number | null };
    expect(binClick(3, ev(), last, false)).toEqual({ op: "select" });
    expect(last.current).toBe(3);
    expect(binClick(3, ev(), last, true)).toEqual({ op: "select" });
    expect(last.current).toBeNull();
  });

  test("shift click spans from the last bar; without one it selects", () => {
    const last = { current: 5 as number | null };
    expect(binClick(2, ev({ shiftKey: true }), last, false)).toEqual({ op: "range", range: [2, 3, 4, 5] });
    expect(last.current).toBe(5);
    last.current = null;
    expect(binClick(2, ev({ shiftKey: true }), last, false)).toEqual({ op: "select" });
  });

  test("ctrl or cmd click toggles", () => {
    const last = { current: null as number | null };
    expect(binClick(7, ev({ metaKey: true }), last, false)).toEqual({ op: "toggle" });
    expect(last.current).toBe(7);
  });
});
