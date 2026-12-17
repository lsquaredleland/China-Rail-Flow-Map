// lib/ferry: the pack's ferry corridor polylines and their water legs.
import { expect, test } from "bun:test";
import { decodeSet, isFerrySection, splitFerry } from "../src/lib";
import { pack } from "./fixture";

for (const key of ["sec", "inSec", "net"] as const) {
  test(`${key}: ferry sections split into exactly one water piece each; others untouched`, () => {
    const set = key === "net" ? pack().net : pack().atlas[key];
    const ferry: number[] = [];
    for (let s = 0; s < set.len.length; s++) if (isFerrySection(set, s)) ferry.push(s);
    const { landPieces, waterPieces } = splitFerry(set);
    // every ferry section has exactly one water piece, and no other section has pieces
    expect(waterPieces.map((p) => p.s).sort((a, b) => a - b)).toEqual(ferry);
    for (const p of landPieces) expect(ferry).toContain(p.s);
    for (const p of waterPieces) expect(p.pts.length).toBe(4);
    // land pieces keep every point of the section
    for (const s of ferry) {
      const land = landPieces.filter((p) => p.s === s);
      expect(land.length).toBe(2);
      expect(land.reduce((a, p) => a + p.pts.length / 2, 0)).toBe(set.len[s]);
    }
  });
}

test("the pack has at least one ferry section", () => {
  const set = pack().net;
  let n = 0;
  for (let s = 0; s < set.len.length; s++) if (isFerrySection(set, s)) n++;
  expect(n).toBeGreaterThan(0);
});

test("splitFerry cuts a ferry polyline at its shipped water steps only", () => {
  // polyline 0: 4 points, water step 2 (point 1 -> 2); polyline 1: not a ferry
  const set = decodeSet(["_seK_gsR_seK_gsR_seK_gsR_seK_gsR", "_seK_gsR_seK_gsR"], undefined, undefined, {
    ferry: [[0, 2]],
  });
  expect([isFerrySection(set, 0), isFerrySection(set, 1)]).toEqual([true, false]);
  const { landPieces, waterPieces } = splitFerry(set);
  expect(waterPieces.map((p) => p.s)).toEqual([0]);
  expect(landPieces.map((p) => [p.s, p.pts.length / 2])).toEqual([
    [0, 2],
    [0, 2],
  ]);
});
