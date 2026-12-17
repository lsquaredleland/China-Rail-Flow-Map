// The compact shared file (atlas-v2-shared.safetensors) and the network file
// against the JSON shared file they were encoded from, over the committed pack:
// every point of every section, inbound section and network line, the
// polyline strings and the rest of the JSON. Runs in JavaScriptCore (bun
// test); the decoder is integer-only, so V8 decodes the same points (checked
// when the format shipped, docs/PACK_FORMAT.md). Malformed bytes must fail
// as a FmtError, never decode to wrong lines.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { decodeFlat, prepAtlas, prepNetwork, requireNetwork } from "../src/lib";
import { decodeNetworkFile, decodeSharedFile, toPolyline } from "../src/lib/pack/geomCodec";
import type { Polyline, SharedData } from "../src/types";
import { ASSETS, jsonText, loadJson, networkOf, splitNetwork } from "./fixture";
import type { SharedJson } from "./fixture";

const FILE = join(ASSETS, "atlas-v2-shared.safetensors.br");
const have = existsSync(FILE);
const bytes = (): Uint8Array => new Uint8Array(brotliDecompressSync(readFileSync(FILE)));
const netBytes = (): Uint8Array =>
  new Uint8Array(brotliDecompressSync(readFileSync(join(ASSETS, "atlas-v2-network.safetensors.br"))));
const readNetwork = () => {
  const d = decodeNetworkFile(netBytes());
  requireNetwork(d, "network");
  return d;
};

/** decodeFlat's [lon, lat] degrees back to the pack's 1e4 integers. */
const ints = (g: Polyline): number[] => decodeFlat(g).map((v) => Math.round(v * 1e4));

describe.if(have)("shared file: compact geometry", () => {
  test("decodes to exactly the JSON shared file, point for point", async () => {
    const json = loadJson<SharedJson>("atlas-v2-shared.json");
    const t0 = performance.now();
    const got = (await decodeSharedFile(bytes())) as SharedData;
    console.log(`decode ${Math.round(performance.now() - t0)} ms`);
    // every point, compared as integers: the decoder hands over points
    // (Int32Array), the JSON file strings
    for (const [k, a, b] of [
      ["sections", got.sections.map((s) => s.g), json.sections.map((s) => s.g)],
      ["in_sections", got.in_sections.map((s) => s.g), json.in_sections.map((s) => s.g)],
      ["network", readNetwork().network, json.network],
    ] as const) {
      expect(a.length, k).toBe(b.length);
      let points = 0;
      for (let i = 0; i < a.length; i++) {
        expect(a[i]).toBeInstanceOf(Int32Array);
        const p = ints(a[i]);
        const q = ints(b[i]);
        if (p.length !== q.length || p.some((v, j) => v !== q[j])) throw new Error(`${k} ${i} differs`);
        points += p.length / 2;
      }
      console.log(`${k}: ${a.length} lines, ${points} points equal`);
    }
    // and the whole file, down to the JSON text (points as their strings)
    expect(jsonText(got)).toBe(JSON.stringify(splitNetwork(json)));
    expect(readNetwork().ferry).toEqual(json.ferry.network);
  });

  test("prepAtlas decodes the points to the same numbers as the strings", async () => {
    const json = loadJson<SharedJson>("atlas-v2-shared.json");
    const got = (await decodeSharedFile(bytes())) as SharedData;
    const at = (s: SharedData) => prepAtlas({ ...s, throats: [], about: "", origins: [] });
    const [x, y] = [at(got), at(splitNetwork(json))];
    const [xn, yn] = [prepNetwork(readNetwork()), prepNetwork(networkOf(json))];
    for (const [a, b] of [
      [x.sec, y.sec],
      [x.inSec, y.inSec],
      [xn, yn],
    ]) {
      expect(a.pts).toEqual(b.pts);
      expect(a.off).toEqual(b.off);
      expect(a.bb).toEqual(b.bb);
    }
    expect(x.extent).toEqual(y.extent);
    // The extent covers the network's lines, so the fit does not move when they land.
    for (let i = 0; i < xn.len.length; i++) {
      expect(xn.bb[i * 4]).toBeGreaterThanOrEqual(x.extent.lon0 + 1.2 - 1e-9);
      expect(xn.bb[i * 4 + 3]).toBeLessThanOrEqual(x.extent.lat1 - 1 + 1e-9);
    }
  });

  test("toPolyline is the pack's polyline encoding", () => {
    const json = loadJson<{ network: string[] }>("atlas-v2-shared.json");
    for (const g of [...json.network.slice(0, 500), "", "_p~iF~ps|U_ulLnnqC_mqNvxq`@"]) {
      expect(toPolyline(Int32Array.from(ints(g)))).toBe(g);
    }
  });

  test("malformed files fail as a FmtError", async () => {
    for (const [good, read, names] of [
      [bytes(), decodeSharedFile, ["sec", "in"]],
      [netBytes(), async (u8: Uint8Array) => decodeNetworkFile(u8), ["net"]],
    ] as const) {
      const hl = new DataView(good.buffer, good.byteOffset, 8).getUint32(0, true);
      const h = JSON.parse(new TextDecoder().decode(good.subarray(8, 8 + hl)));
      const at = (name: string) => 8 + hl + (h[name].data_offsets[0] as number);
      const end = (name: string) => 8 + hl + (h[name].data_offsets[1] as number);
      const cases: Uint8Array[] = [
        new Uint8Array(0),
        new TextEncoder().encode('{"fmt":6}'),
        good.subarray(0, good.length - 10), // a truncated stream
      ];
      // a stream with a nonzero first byte, and one with a flipped byte inside
      for (const [name, off] of [...names.map((n) => [n, 0] as const), [names[0], 2000] as const]) {
        const c = good.slice();
        c[at(name) + off] ^= 0x55;
        cases.push(c);
      }
      // a stream cut short in place (its tail zeroed)
      const z = good.slice();
      z.fill(0, end(names[0]) - 40, end(names[0]));
      cases.push(z);
      for (const c of cases) {
        let err: unknown = null;
        try {
          await read(c);
        } catch (e) {
          err = e;
        }
        expect(err instanceof Error && err.name === "FmtError" && /rebuild the data pack/.test(err.message)).toBe(true);
      }
    }
  });
});
