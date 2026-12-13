// flowChains: chainedDraw joins same-count, same-colour paths that meet two at
// a point, cuts open ends square, and leaves everything else apart.
import { describe, expect, test } from "bun:test";
import { flowCommonWidth } from "../src/lib";
import { chainedDraw, newDrawId, pathColor } from "../src/components/map/deck/layers/flowChains";
import type { DrawData } from "../src/components/map/deck/layers/flowChains";

/** DrawData from paths of [x, y] points, with per-path count and RGBA. */
function draw(paths: [number, number][][], n: number[], rgba: number[][]): DrawData {
  const starts: number[] = [];
  const pts: number[] = [];
  for (const p of paths) {
    starts.push(pts.length / 2);
    for (const [x, y] of p) pts.push(x, y);
  }
  return {
    id: newDrawId(),
    data: {
      length: paths.length,
      startIndices: Uint32Array.from(starts),
      attributes: { getPath: { value: Float32Array.from(pts), size: 2 } },
    },
    n: Float32Array.from(n),
    rgba: Uint8Array.from(rgba.flat()),
  };
}
const RED = [200, 0, 0, 255];
const BLUE = [0, 0, 200, 255];
const pathsOf = (d: DrawData) => {
  const P = d.data.attributes.getPath.value;
  const out: number[][] = [];
  for (let i = 0; i < d.data.length; i++) {
    const a = d.data.startIndices[i];
    const b = i + 1 < d.data.length ? d.data.startIndices[i + 1] : P.length / 2;
    out.push(Array.from(P.subarray(a * 2, b * 2)));
  }
  return out;
};

describe("chainedDraw", () => {
  const fit = 10;
  const half = flowCommonWidth(4, fit) / 2;

  test("two paths meeting end to start (one reversed) become one path; the ends are pushed out by half the width", () => {
    const d = chainedDraw(
      draw(
        [
          [
            [0, 0],
            [1, 0],
          ],
          [
            [2, 0],
            [1, 0],
          ],
        ],
        [4, 4],
        [RED, RED],
      ),
      fit,
    );
    expect(d.data.length).toBe(1);
    const [p] = pathsOf(d);
    expect(p.length).toBe(6); // three vertices, the shared joint once
    expect(Math.min(p[0], p[4])).toBeCloseTo(-half, 6);
    expect(Math.max(p[0], p[4])).toBeCloseTo(2 + half, 6);
    expect(p[2]).toBe(1);
    expect(Array.from(d.rgba)).toEqual(RED);
    expect(d.n[0]).toBe(4);
  });

  test("a different colour or count keeps paths apart", () => {
    expect(
      chainedDraw(
        draw(
          [
            [
              [0, 0],
              [1, 0],
            ],
            [
              [1, 0],
              [2, 0],
            ],
          ],
          [4, 4],
          [RED, BLUE],
        ),
        fit,
      ).data.length,
    ).toBe(2);
    expect(
      chainedDraw(
        draw(
          [
            [
              [0, 0],
              [1, 0],
            ],
            [
              [1, 0],
              [2, 0],
            ],
          ],
          [4, 5],
          [RED, RED],
        ),
        fit,
      ).data.length,
    ).toBe(2);
  });

  test("three paths at one point are not joined (no mitre through a junction)", () => {
    const d = chainedDraw(
      draw(
        [
          [
            [0, 0],
            [1, 0],
          ],
          [
            [1, 0],
            [2, 0],
          ],
          [
            [1, 0],
            [1, 1],
          ],
        ],
        [4, 4, 4],
        [RED, RED, RED],
      ),
      fit,
    );
    expect(d.data.length).toBe(3);
  });

  test("a closed ring is one path and its ends are not pushed", () => {
    const d = chainedDraw(
      draw(
        [
          [
            [0, 0],
            [1, 0],
            [1, 1],
          ],
          [
            [1, 1],
            [0, 1],
            [0, 0],
          ],
        ],
        [4, 4],
        [RED, RED],
      ),
      fit,
    );
    expect(d.data.length).toBe(1);
    const [p] = pathsOf(d);
    expect([p[0], p[1]]).toEqual([p[p.length - 2], p[p.length - 1]]);
  });

  test("transparent and zero-count paths are dropped; memoised per (pass, fitScale)", () => {
    const pd = draw(
      [
        [
          [0, 0],
          [1, 0],
        ],
        [
          [5, 5],
          [6, 5],
        ],
        [
          [7, 7],
          [8, 7],
        ],
      ],
      [4, 0, 4],
      [RED, RED, [200, 0, 0, 0]],
    );
    const d = chainedDraw(pd, fit);
    expect(d.data.length).toBe(1);
    expect(chainedDraw(pd, fit)).toBe(d);
    expect(chainedDraw(pd, fit * 2)).not.toBe(d);
  });
});

describe("pathColor", () => {
  test("reads each path's RGBA; scales only the alpha", () => {
    const pd = { rgba: Uint8Array.from([10, 20, 30, 200, 1, 2, 3, 4]) };
    expect(pathColor(pd)(null, { index: 1 })).toEqual([1, 2, 3, 4]);
    expect(pathColor(pd, 0.5)(null, { index: 0 })).toEqual([10, 20, 30, 100]);
  });
});
