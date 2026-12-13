// lib/palette: the RGBA tuples the WebGL layers use equal the CSS strings the
// Canvas renderer uses, parsed independently here.
import { expect, test } from "bun:test";
import { mapStyle, palette, rgba } from "../src/lib";

/** Independent parse: canvas-style CSS colour -> [r, g, b, round(255a)]. */
function parse(css: string): number[] {
  if (css.startsWith("#")) {
    const h = css.length === 4 ? Array.from(css.slice(1), (c) => c + c).join("") : css.slice(1);
    return [0, 2, 4].map((i) => Number.parseInt(h.slice(i, i + 2), 16)).concat(255);
  }
  const m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(css);
  if (!m) throw new Error("unparsed " + css);
  return [+m[1], +m[2], +m[3], Math.round(255 * (m[4] === undefined ? 1 : +m[4]))];
}

for (const dark of [false, true]) {
  test(`paper ${dark ? "dark" : "light"} inks: the RGBA tuples equal the parsed CSS palette`, () => {
    const css = palette(dark) as unknown as Record<string, unknown>;
    const inks = mapStyle("paper", dark ? "dark" : "light").ink as unknown as Record<string, { rgba: number[] }>;
    for (const [k, v] of Object.entries(css))
      if (typeof v === "string" && k in inks) expect(inks[k].rgba).toEqual(parse(v));
    expect(inks["ferry"].rgba).toEqual(parse(dark ? "#38BDF8" : "#0284C7"));
  });
}

test("rgba handles short hex, rgb(), rgba() and the alpha multiplier; results are cached", () => {
  expect(rgba("#abc")).toEqual([170, 187, 204, 255]);
  expect(rgba("rgb(200,48,42)")).toEqual([200, 48, 42, 255]);
  expect(rgba("rgba(46,48,53,0.5)")).toEqual([46, 48, 53, 128]);
  expect(rgba("#111111", 0.18)).toEqual([17, 17, 17, 46]);
  expect(rgba("#111111", 0.18)).toBe(rgba("#111111", 0.18));
  expect(() => rgba("blue")).toThrow();
});
