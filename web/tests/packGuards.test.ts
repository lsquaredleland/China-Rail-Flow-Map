// The load-time guards of the origin pack files (src/lib/pack/guards.ts): each
// accepts the committed pack and throws a FmtError on a broken one.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { join } from "node:path";
import {
  readSafetensors,
  requireInMap,
  requireInTables,
  requireLengths,
  requireLengthsFit,
  requireOutMap,
  requireOutTables,
  requirePackHeader,
  requireShared,
} from "../src/lib";
import type { Columns } from "../src/lib";
import { ASSETS, loadJson, pack } from "./fixture";

const cols = (name: string) =>
  readSafetensors(new Uint8Array(brotliDecompressSync(readFileSync(join(ASSETS, name + ".br")))));

/** `f()` throws a FmtError whose message matches `re`. */
function fmtError(f: () => void, re: RegExp) {
  try {
    f();
  } catch (e) {
    expect((e as Error).name).toBe("FmtError");
    expect((e as Error).message).toMatch(re);
    return;
  }
  throw new Error("expected a FmtError");
}

/** `t` with column `name` cut short by one value. */
function shortened(t: Columns, name: string): Columns {
  const c = t.cols[name];
  return { ...t, cols: { ...t.cols, [name]: { ...c, v: c.v.subarray(0, c.v.length - 1) } } };
}

describe("pack guards", () => {
  test("accept the committed pack", () => {
    const p = pack();
    expect(() => requireShared(p.shared, "shared")).not.toThrow();
    expect(() => requireOutMap(p.map, "out-map")).not.toThrow();
    expect(() => requireInMap(loadJson("atlas-v2-in-map.json"), "in-map")).not.toThrow();
    expect(() => requireLengths(p.lengths, "lengths")).not.toThrow();
    expect(() =>
      requireLengthsFit(p.lengths, p.shared.sections.length, p.shared.throats.length, "lengths"),
    ).not.toThrow();
    expect(() => requireOutTables(cols("atlas-v2-out-tables.safetensors"), "out")).not.toThrow();
    expect(() => requireInTables(cols("atlas-v2-in-tables.safetensors"), "in")).not.toThrow();
    expect(() => requirePackHeader(p.tablesRaw, "tables")).not.toThrow();
  });

  test("reject a wrong fmt or a non-object", () => {
    fmtError(() => requirePackHeader({ fmt: 5 }, "x"), /unsupported data format 5/);
    fmtError(() => requireShared(null, "x"), /not a pack object/);
    fmtError(() => requireOutMap([], "x"), /not a pack object/);
    fmtError(() => requireInMap("<!doctype html>", "x"), /not a pack object/);
  });

  test("shared: rejects a missing table", () => {
    const { train_table: _, ...rest } = pack().shared;
    fmtError(() => requireShared(rest, "x"), /shared pack needs/);
  });

  test("shared: rejects a stale pack without the ferry facts or the class order, or from before the split", () => {
    const sh = pack().shared;
    for (const moved of ["in_sections", "sec_cum", "thr_cum"])
      fmtError(() => requireShared({ ...sh, [moved]: [] }, "x"), /from before the split/);
    const { ferry: __, ...noFerry } = sh;
    fmtError(() => requireShared(noFerry, "x"), /ferry/);
    fmtError(() => requireShared({ ...sh, class_buckets: ["D", "G"] }, "x"), /class_buckets/);
  });

  test("maps: reject missing or empty origins and a missing origin field", () => {
    fmtError(() => requireOutMap({ fmt: 6 }, "x"), /every origin needs/);
    fmtError(() => requireOutMap({ fmt: 6, origins: [] }, "x"), /every origin needs/);
    fmtError(() => requireOutMap({ fmt: 6, origins: [{ dests: [], flows: [] }] }, "x"), /every origin needs/);
    fmtError(
      () => requireOutMap({ fmt: 6, origins: [{ dests: [], flows: [], chords: [] }] }, "x"),
      /every origin needs dests, flows, chords, crow_km/,
    );
    fmtError(() => requireInMap({ fmt: 6, origins: [{ srcs: [], in_flows: [], in_crow_km: [] }] }, "x"), /in_sections/);
    const inMap = (origin: object) => ({ fmt: 6, in_sections: [], origins: [origin] });
    fmtError(() => requireInMap(inMap({ srcs: [] }), "x"), /every origin needs/);
    fmtError(() => requireInMap(inMap({ srcs: [], in_flows: [] }), "x"), /in_crow_km/);
    expect(() => requireInMap(inMap({ srcs: [], in_flows: [], in_crow_km: [] }), "x")).not.toThrow();
  });

  test("lengths: reject a missing list or a count that does not match the atlas", () => {
    const l = pack().lengths;
    fmtError(() => requireLengths({ fmt: 6, sec_cum: [] }, "x"), /needs sec_cum and thr_cum/);
    fmtError(() => requireLengths({ ...l, fmt: 5 }, "x"), /unsupported data format 5/);
    fmtError(() => requireLengthsFit(l, l.sec_cum.length + 1, l.thr_cum.length, "x"), /do not match/);
    fmtError(() => requireLengthsFit(l, l.sec_cum.length, l.thr_cum.length - 1, "x"), /do not match/);
  });

  test("tables: reject the other direction, a missing column and a short column", () => {
    const out = cols("atlas-v2-out-tables.safetensors");
    const inn = cols("atlas-v2-in-tables.safetensors");
    fmtError(() => requireOutTables(inn, "x"), /expected out-tables, got in-tables/);
    fmtError(() => requireInTables(out, "x"), /expected in-tables, got out-tables/);
    fmtError(() => requireOutTables({ ...out, fmt: 5 }, "x"), /unsupported data format 5/);
    const { stop_pos: _, ...noStop } = out.cols;
    fmtError(() => requireOutTables({ ...out, cols: noStop }, "x"), /no stop_pos column/);
    for (const name of ["deps", "dep_off", "calls", "paths", "stop_pos", "chord_legs", "call_off"])
      fmtError(() => requireOutTables(shortened(out, name), "x"), /lengths do not match|no \w+ column/);
    for (const name of ["arrs", "arr_len", "in_calls", "list_off"])
      fmtError(() => requireInTables(shortened(inn, name), "x"), /lengths do not match|no \w+ column/);
  });
});
