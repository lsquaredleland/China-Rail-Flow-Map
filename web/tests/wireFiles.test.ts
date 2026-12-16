// The wire files the client loads (docs/PACK_FORMAT.md "Timetable",
// "Tables") decode to every value of the JSON files the tools read: the
// timetable (crfm-timetable-1) and both tables (crfm-tables-2, read against
// the timetable). bun runs this on JavaScriptCore; the pipeline checks the
// same in Rust (atlaspack, audit). Malformed files fail with a FmtError.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { join } from "node:path";
import { decodeTables, decodeTimetable, isTimetable } from "../src/lib";
import type { InTablesPack, OutTablesPack, SchedulesData, SharedData } from "../src/types";
import { ASSETS, loadJson } from "./fixture";

const raw = (name: string) => new Uint8Array(brotliDecompressSync(readFileSync(join(ASSETS, name + ".br"))));
const shared = loadJson<SharedData>("atlas-v2-shared.json");
const timetableJson = loadJson<SchedulesData>("atlas-v2-schedules.json");
const TT = "atlas-v2-timetable.bin";
const decodeTT = (u8: Uint8Array) => decodeTimetable(u8, shared.train_table, shared.station_table.length, TT);

/** Every list of the JSON pack, flattened the way the columns store it. */
const flat = (lists: readonly (readonly unknown[])[]): number[] => lists.flat(2) as number[];

/** `f()` throws a FmtError ("rebuild the data pack"), never another error. */
function fmtError(f: () => unknown) {
  try {
    f();
  } catch (e) {
    expect((e as Error).name).toBe("FmtError");
    expect((e as Error).message).toContain("rebuild the data pack");
    return;
  }
  throw new Error("expected a FmtError");
}

describe("timetable (crfm-timetable-1)", () => {
  const u8 = raw(TT);

  test("decodes to every value of atlas-v2-schedules.json", () => {
    const d = decodeTT(u8);
    expect(d.extra_stations).toEqual(timetableJson.extra_stations);
    expect(d.schedules.length).toBe(timetableJson.schedules.length);
    for (let t = 0; t < d.schedules.length; t++) {
      const a = d.schedules[t];
      const b = timetableJson.schedules[t];
      expect(a.length).toBe(b.length);
      for (let k = 0; k < a.length; k++) for (let j = 0; j < 6; j++) expect(Object.is(a[k][j], b[k][j])).toBe(true);
    }
  });

  test("anything else fails cleanly", () => {
    expect(isTimetable(new TextEncoder().encode("<!doctype html>"))).toBe(false);
    fmtError(() => decodeTT(new TextEncoder().encode('{"fmt":6}')));
    // Truncated anywhere, one byte longer, another train table, too few stations.
    for (const n of [0, 16, 17, 100, u8.length >> 1, u8.length - 1]) fmtError(() => decodeTT(u8.subarray(0, n)));
    const longer = new Uint8Array(u8.length + 1);
    longer.set(u8);
    fmtError(() => decodeTT(longer));
    fmtError(() => decodeTimetable(u8, shared.train_table.slice(1), shared.station_table.length, TT));
    fmtError(() => decodeTimetable(u8, shared.train_table, 10, TT));
    // A changed byte either fails with a FmtError or decodes (never another error).
    for (let i = 16; i < u8.length; i += 9973) {
      const c = u8.slice();
      c[i] ^= 0x5a;
      try {
        decodeTT(c);
      } catch (e) {
        expect((e as Error).name).toBe("FmtError");
      }
    }
  });
});

describe("tables (crfm-tables-2)", () => {
  const sched = timetableJson.schedules;

  test("out tables: the rebuilt columns hold every value of the JSON tables", () => {
    const name = "atlas-v2-out-tables-2.safetensors";
    const t = decodeTables(raw(name), "out-tables", sched, name);
    const j = loadJson<OutTablesPack>("atlas-v2-out-tables.json");
    const offs = (lists: readonly (readonly unknown[])[]) => {
      const o = [0];
      for (const l of lists) o.push(o[o.length - 1] + l.length);
      return o;
    };
    expect(Array.from(t.cols["path_off"].v)).toEqual(offs(j.paths));
    expect(Array.from(t.cols["paths"].v)).toEqual(flat(j.paths));
    expect(Array.from(t.cols["stop_off"].v)).toEqual(offs(j.stop_pos));
    expect(Array.from(t.cols["stop_pos"].v)).toEqual(flat(j.stop_pos));
    expect(Array.from(t.cols["chord_train"].v)).toEqual(j.chords.map((c) => c[0]));
    expect(Array.from(t.cols["chord_off"].v)).toEqual(offs(j.chords.map((c) => c[1])));
    expect(Array.from(t.cols["chord_legs"].v)).toEqual(flat(j.chords.map((c) => c[1])));
    expect(Array.from(t.cols["row_off"].v)).toEqual(offs(j.origins.map((o) => o.deps)));
    expect(Array.from(t.cols["deps"].v)).toEqual(flat(j.origins.map((o) => o.deps)));
    expect(Array.from(t.cols["dep_off"].v)).toEqual(j.origins.flatMap((o) => o.dep_off));
    expect(Array.from(t.cols["list_off"].v)).toEqual(offs(j.origins.map((o) => o.calls)));
    expect(Array.from(t.cols["call_off"].v)).toEqual(offs(j.origins.flatMap((o) => o.calls)));
    expect(Array.from(t.cols["calls"].v)).toEqual(flat(j.origins.flatMap((o) => o.calls)));
  });

  test("in tables: the rebuilt columns hold every value of the JSON tables", () => {
    const name = "atlas-v2-in-tables-2.safetensors";
    const t = decodeTables(raw(name), "in-tables", sched, name);
    const j = loadJson<InTablesPack>("atlas-v2-in-tables.json");
    expect(Array.from(t.cols["paths"].v)).toEqual(flat(j.paths));
    const po = t.cols["path_off"].v;
    expect(po[po.length - 1]).toBe(flat(j.paths).length);
    expect(Array.from(t.cols["chord_legs"].v)).toEqual(flat(j.chords.map((c) => c[1])));
    expect(Array.from(t.cols["arrs"].v)).toEqual(flat(j.origins.map((o) => o.arrs)));
    expect(Array.from(t.cols["arr_len"].v)).toEqual(j.origins.flatMap((o) => o.arr_len));
    expect(Array.from(t.cols["in_calls"].v)).toEqual(flat(j.origins.flatMap((o) => o.in_calls)));
    const co = t.cols["call_off"].v;
    expect(co[co.length - 1]).toBe(flat(j.origins.flatMap((o) => o.in_calls)).length / 7);
  });

  test("read against the decoded timetable, the tables are the same", () => {
    const name = "atlas-v2-out-tables-2.safetensors";
    const a = decodeTables(raw(name), "out-tables", decodeTT(raw(TT)).schedules, name);
    const b = decodeTables(raw(name), "out-tables", sched, name);
    for (const k of Object.keys(b.cols)) expect(Array.from(a.cols[k].v)).toEqual(Array.from(b.cols[k].v));
  });

  test("anything else fails cleanly", () => {
    const name = "atlas-v2-in-tables-2.safetensors";
    const u8 = raw(name);
    fmtError(() => decodeTables(new TextEncoder().encode("<!doctype html>"), "in-tables", sched, name));
    for (const n of [0, 9, 100, u8.length - 1])
      fmtError(() => decodeTables(u8.subarray(0, n), "in-tables", sched, name));
    // Another timetable (a train short): refused, not misread.
    fmtError(() => decodeTables(u8, "in-tables", sched.slice(0, sched.length - 1), name));
    fmtError(() => decodeTables(u8, "out-tables", sched, name));
  });
});
