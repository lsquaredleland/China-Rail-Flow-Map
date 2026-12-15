import { describe, expect, test } from "bun:test";
import { remeasureLabels } from "../src/components/map/deck/labelsOverlay";
import type { MapCtx } from "../src/components/map/context";

/** A map context with only what remeasureLabels reads: the label canvas, the style's font and the cache. */
function ctxWith(widths: (font: string, text: string) => number, cache: Map<string, number>, caps = false) {
  const seen: string[] = [];
  const ctx = {
    font: "",
    measureText(text: string) {
      seen.push(this.font + " / " + text);
      return { width: widths(this.font, text) };
    },
  };
  const M = {
    canvasRef: { current: { getContext: () => ctx } },
    P: { current: { style: { font: { family: "Inter, 'Noto Sans SC', sans-serif", caps } } } },
    S: { current: { labelWidthCache: cache } },
  } as unknown as MapCtx;
  return { M, seen };
}

describe("remeasureLabels", () => {
  test("no width changed: false, the cache is untouched (no redraw follows)", () => {
    const cache = new Map([["北京|12|600", 30]]);
    const { M, seen } = ctxWith(() => 30, cache);
    expect(remeasureLabels(M)).toBe(false);
    expect(cache.get("北京|12|600")).toBe(30);
    expect(seen).toEqual(["600 12px Inter, 'Noto Sans SC', sans-serif / 北京"]);
  });

  test("a font that changes a width: true, and the cache holds the new width", () => {
    const cache = new Map([
      ["北京|12|600", 30],
      ["Shanghai|10.5|400", 40],
    ]);
    const { M } = ctxWith((_f, t) => (t === "北京" ? 24 : 40), cache);
    expect(remeasureLabels(M)).toBe(true);
    expect([...cache]).toEqual([
      ["北京|12|600", 24],
      ["Shanghai|10.5|400", 40],
    ]);
  });

  test("the key splits from the end, and caps measure the drawn (upper-case) text", () => {
    const cache = new Map([["a|b|11|400", 5]]);
    const { M, seen } = ctxWith(() => 5, cache, true);
    remeasureLabels(M);
    expect(seen).toEqual(["400 11px Inter, 'Noto Sans SC', sans-serif / A|B"]);
  });
});
