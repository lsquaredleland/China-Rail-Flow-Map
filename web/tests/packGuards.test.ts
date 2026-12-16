// The load-time guards of the origin pack files (src/lib/pack/guards.ts): each
// accepts the committed pack and throws a FmtError on a broken one.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { join } from "node:path";
import {
  decodeTables,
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
import type { LengthsFile, SchedulesData } from "../src/types";
import { ASSETS, loadJson, pack } from "./fixture";

const schedules = loadJson<SchedulesData>("atlas-v2-schedules.json").schedules;
const cols = (name: string) =>
  decodeTables(
    new Uint8Array(brotliDecompressSync(readFileSync(join(ASSETS, name + ".br")))),
    name.includes("-out-") ? "out-tables" : "in-tables",
    schedules,
    name,
  );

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
    expect(() => requireLengths(loadJson("atlas-v2-lengths.json"), "lengths")).not.toThrow();
    expect(() => requireLengthsFit(p.lengths, p.shared.sections.length, "lengths")).not.toThrow();
    expect(() => requireOutTables(cols("atlas-v2-out-tables-2.safetensors"), "out")).not.toThrow();
    expect(() => requireInTables(cols("atlas-v2-in-tables-2.safetensors"), "in")).not.toThrow();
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

  test("shared: rejects a pack from before the split, or without the ferry facts or the class order", () => {
    const sh = pack().shared;
    for (const moved of ["throats", "sec_cum", "thr_cum"])
      fmtError(() => requireShared({ ...sh, [moved]: [] }, "x"), /from before the split/);
    const { ferry: __, ...noFerry } = sh;
    fmtError(() => requireShared(noFerry, "x"), /ferry/);
    fmtError(() => requireShared({ ...sh, class_buckets: ["D", "G"] }, "x"), /class_buckets/);
  });

  test("maps: reject missing or empty origins and a missing origin field", () => {
    fmtError(() => requireOutMap({ fmt: 6 }, "x"), /every origin needs/);
    fmtError(() => requireOutMap({ fmt: 6, origins: [] }, "x"), /every origin needs/);
    fmtError(() => requireOutMap({ fmt: 6, origins: [{ dests: [], flows: [] }] }, "x"), /every origin needs/);
    fmtError(() => requireInMap({ fmt: 6, origins: [{ srcs: [] }] }, "x"), /every origin needs/);
    fmtError(
      () => requireOutMap({ fmt: 6, origins: [{ dests: [], flows: [], chords: [] }] }, "x"),
      /every origin needs dests, flows, chords, crow_km/,
    );
    fmtError(() => requireInMap({ fmt: 6, origins: [{ srcs: [], in_flows: [] }] }, "x"), /in_crow_km/);
    expect(() => requireInMap({ fmt: 6, origins: [{ srcs: [], in_flows: [], in_crow_km: [] }] }, "x")).not.toThrow();
  });

  test("lengths: reject a missing list, the older km lists, a throat without a length, or a section count that does not match", () => {
    const f = loadJson<LengthsFile>("atlas-v2-lengths.json");
    fmtError(
      () => requireLengths({ fmt: 6, sec_step_m: [], thr_step_m: [] }, "x"),
      /needs throats, sec_step_m and thr_step_m/,
    );
    // A file from before the 1 m rounding (full-precision km) asks for a rebuild.
    fmtError(() => requireLengths({ fmt: 6, throats: [], sec_cum: [], thr_cum: [] }, "x"), /sec_step_m/);
    fmtError(() => requireLengths({ ...f, fmt: 5 }, "x"), /unsupported data format 5/);
    fmtError(() => requireLengths({ ...f, thr_step_m: f.thr_step_m.slice(1) }, "x"), /one thr_step_m per throat/);
    const l = pack().lengths;
    fmtError(() => requireLengthsFit(l, l.sec_cum.length + 1, "x"), /do not match/);
  });

  test("tables: reject the other direction, a missing column and a short column", () => {
    const out = cols("atlas-v2-out-tables-2.safetensors");
    const inn = cols("atlas-v2-in-tables-2.safetensors");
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
