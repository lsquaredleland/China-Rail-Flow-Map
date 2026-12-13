// The legend's pure scales: the origin / national steps and samples, the
// initial geometry and the layout draw() applies.
import { describe, expect, test } from "bun:test";
import { drawLayout, initialLayout, scaleFor, stepHeight } from "../src/components/legend/scales";
import { NAT_WIDTH_FACTOR, WIDTH_K, flowUnits, mapStyle, stationR } from "../src/lib";

describe("legend scales", () => {
  test("origin and national scales", () => {
    expect(scaleFor(false)).toEqual({ steps: [1, 10, 50, 100], samples: [10, 50, 200], k: WIDTH_K, nat: false });
    const nat = scaleFor(true);
    expect(nat.steps).toEqual([10, 100, 300, 500]);
    expect(nat.samples).toEqual([10, 100, 1000]);
    expect(nat.k).toBe(WIDTH_K * NAT_WIDTH_FACTOR);
  });

  test("step heights are the map's stroke widths, floored at 0.5", () => {
    const s = scaleFor(false);
    expect(stepHeight(s, 100, 2)).toBe(flowUnits(100) * WIDTH_K * 2);
    expect(stepHeight(s, 1, 0.01)).toBe(0.5);
  });

  test("initial layout lays the samples left to right on the baseline", () => {
    const s = scaleFor(false);
    const init = initialLayout(s);
    expect(init.circles.map((c) => c.label)).toEqual(["10", "50", "200"]);
    expect(init.circles[0].cx).toBe(6 + stationR(10));
    expect(init.circles[1].cx).toBe(init.circles[0].cx + init.circles[0].r + 18 + init.circles[1].r);
    expect(init.circD).toBe(stationR(200) * 2);
    expect(init.cbase).toBeCloseTo(init.base + 32 + init.circD, 9);
  });

  test("draw layout: the zoom cap, the speed key and the optional keys", () => {
    const s = scaleFor(false);
    const paper = mapStyle("paper", "light");
    const a = drawLayout(s, paper, 8, true, false, false, 0);
    const b = drawLayout(s, paper, 100, true, false, false, 0);
    expect(b).toEqual(a);
    expect(a.showTime).toBe(true);
    expect(a.speedY).toBe(29);
    const withKeys = drawLayout(s, paper, 8, true, true, true, 0);
    expect(withKeys.height).toBe(a.height + 48 + 44);
    expect(withKeys.infraY).toBe(withKeys.animY + 48);
    const noOrigin = drawLayout(s, paper, 1, false, false, false, 0);
    expect(noOrigin.showTime).toBe(false);
    expect(noOrigin.widthHeadY).toBe(8 + 2);

    const terminal = mapStyle("terminal", "dark");
    const t = drawLayout(s, terminal, 1, false, false, false, 0);
    expect(t.speed).toBe(true);
    expect(t.steps.every((st) => st.fill === "currentColor")).toBe(true);
    expect(t.widthHeadY).toBeGreaterThan(noOrigin.widthHeadY);
  });
});
