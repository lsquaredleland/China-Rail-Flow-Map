// The flow-map decoder (src/lib/pack/flows.ts) against the committed pack:
// every value of atlas-v2-out-map.bin / atlas-v2-in-map.bin equals its JSON
// twin as fetchOutMap / fetchInMap returned it (flow section ids absolute),
// and a broken or foreign file throws a FmtError.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { DATA_FMT, decodeFlowMap, decodeFlows, isFlowMap } from "../src/lib";
import type { InMapData, OutMapData } from "../src/types";
import { ASSETS, loadJson } from "./fixture";

const bin = (name: string) => new Uint8Array(brotliDecompressSync(readFileSync(join(ASSETS, name + ".br"))));

/** `f()` throws a FmtError whose message matches `re`. */
function fmtError(f: () => void, re: RegExp) {
  try {
    f();
  } catch (e) {
    expect((e as Error).name).toBe("FmtError");
    expect((e as Error).message).toMatch(re);
    expect((e as Error).message).toMatch(/rebuild the data pack/);
    return;
  }
  throw new Error("expected a FmtError");
}

describe("flow maps", () => {
  test("out-map: every value equals the JSON", () => {
    const want = loadJson<OutMapData>("atlas-v2-out-map.json");
    for (const o of want.origins) decodeFlows(o.flows);
    const got = decodeFlowMap(bin("atlas-v2-out-map.bin"), "out-map", "out");
    expect(JSON.stringify(got)).toBe(JSON.stringify(want));
  });

  test("in-map: every value equals the JSON", () => {
    const want = loadJson<InMapData>("atlas-v2-in-map.json");
    for (const o of want.origins) decodeFlows(o.in_flows);
    const got = decodeFlowMap(bin("atlas-v2-in-map.bin"), "in-map", "in");
    expect(JSON.stringify(got)).toBe(JSON.stringify(want));
  });

  test("refuses other bytes, the other pack, and a cut or padded file", () => {
    const u8 = bin("atlas-v2-out-map.bin");
    expect(isFlowMap(u8)).toBe(true);
    const html = new TextEncoder().encode("<!doctype html>");
    expect(isFlowMap(html)).toBe(false);
    fmtError(() => decodeFlowMap(html, "out-map", "x"), /not a crfm-flows-1 file/);
    fmtError(() => decodeFlowMap(u8, "in-map", "x"), /expected in-map/);
    fmtError(() => decodeFlowMap(u8.subarray(0, u8.length - 1), "out-map", "x"), /stream lengths/);
    const padded = new Uint8Array(u8.length + 1);
    padded.set(u8);
    fmtError(() => decodeFlowMap(padded, "out-map", "x"), /stream lengths/);
  });

  test("refuses unreadable origin fields, naming the file", () => {
    const u8 = bin("atlas-v2-in-map.bin").slice();
    u8[u8.indexOf(0x7b)] = 0x78; // the first origin's "{"
    fmtError(() => decodeFlowMap(u8, "in-map", "x"), /unreadable origin fields/);
  });

  test("refuses another data format", () => {
    const u8 = bin("atlas-v2-in-map.bin").slice();
    // The header after the 12-byte name: tag, then fmt as one varint byte.
    expect(u8[13]).toBe(DATA_FMT);
    u8[13] = DATA_FMT + 1;
    fmtError(() => decodeFlowMap(u8, "in-map", "x"), /unsupported data format/);
  });
});
