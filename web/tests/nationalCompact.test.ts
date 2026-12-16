// The compact national files (lib/pack/national.ts, docs/PACK_FORMAT.md
// "National files") decode to exactly what their JSON twins hold: every
// path, stop position, bin, city, minute and tick (the trains' extra_cum in
// whole metres, the approved rounding), and a corrupt file fails as
// "rebuild the data pack".
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { decodeNationalEntries, decodeNationalIndex, decodeNationalTrains } from "../src/lib/pack/national";
import { nationalEntriesFromPack } from "../src/lib/nationalFlows";
import { nationalIndexFromPack } from "../src/lib/nationalIndex";
import type {
  NationalEntriesPack,
  NationalIndexPack,
  NationalTrainsPack,
  SchedulesData,
  SharedData,
} from "../src/types";
import { ASSETS, loadJson } from "./fixture";

const bin = (n: string) => new Uint8Array(brotliDecompressSync(readFileSync(join(ASSETS, n + ".br"))));
const have = ["index", "entries", "trains"].every((n) => existsSync(join(ASSETS, `atlas-v2-national-${n}.bin.br`)));

describe.skipIf(!have)("compact national files equal their JSON", () => {
  const shared = loadJson<SharedData>("atlas-v2-shared.json");
  const sched = loadJson<SchedulesData>("atlas-v2-schedules.json").schedules;
  const ixBytes = bin("atlas-v2-national-index.bin");
  const ix = decodeNationalIndex(ixBytes, sched, shared.station_table, "ix");
  const ci = Uint8Array.from(shared.train_table, (r) => r.ci);

  test("index: bins, sections, cities and minutes", () => {
    const want = nationalIndexFromPack(loadJson<NationalIndexPack>("atlas-v2-national-index.json"));
    for (const k of ["fmt", "n_sec", "n_train"] as const) expect(ix[k]).toBe(want[k]);
    for (const k of ["hour", "dist_km", "dist_mi", "dur"] as const)
      expect(Array.from(ix[k])).toEqual(Array.from(want[k]));
    for (const k of ["secOff", "depOff", "dep", "arrOff", "arr", "depMin", "arrMin"] as const)
      expect(ix[k]).toEqual(want[k]);
    // Sections come in first-reach order; as sets they are the JSON's.
    for (let t = 0; t < ix.n_train; t++) {
      const got = Array.from(ix.secs.subarray(ix.secOff[t], ix.secOff[t + 1])).sort((a, b) => a - b);
      expect(got).toEqual(Array.from(want.secs.subarray(want.secOff[t], want.secOff[t + 1])));
    }
  });

  test("entries: every tick of every class and section", () => {
    const got = decodeNationalEntries(bin("atlas-v2-national-entries.bin"), ix, sched, ci, "en");
    const want = nationalEntriesFromPack(loadJson<NationalEntriesPack>("atlas-v2-national-entries.json"));
    expect(got).toEqual(want);
  });

  test("trains: paths, stop positions, chords, pieces; lengths in whole metres", () => {
    const got = decodeNationalTrains(bin("atlas-v2-national-trains.bin"), sched, "nt");
    const want = loadJson<NationalTrainsPack>("atlas-v2-national-trains.json");
    for (const k of ["fmt", "n_sec", "n_thr", "chords", "extra", "on_sec"] as const) expect(got[k]).toEqual(want[k]);
    expect(got.paths.length).toBe(want.paths.length);
    for (let t = 0; t < want.paths.length; t++) {
      expect(Array.from(got.paths[t])).toEqual(Array.from(want.paths[t]));
      expect(Array.from(got.stop_pos[t])).toEqual(Array.from(want.stop_pos[t]));
    }
    expect(got.extra_cum).toEqual(want.extra_cum.map((c) => c.map((km) => Math.round(km * 1000) / 1000)));
  });

  test("a corrupt or truncated file fails as rebuild the data pack", () => {
    const fmtError = (f: () => unknown) => {
      try {
        f();
      } catch (e) {
        return (e as Error).name === "FmtError";
      }
      return false;
    };
    const tr = bin("atlas-v2-national-trains.bin");
    expect(fmtError(() => decodeNationalTrains(tr.subarray(0, tr.length - 1), sched, "nt"))).toBe(true);
    expect(
      fmtError(() => decodeNationalIndex(ixBytes.subarray(0, ixBytes.length - 3), sched, shared.station_table, "ix")),
    ).toBe(true);
    expect(fmtError(() => decodeNationalTrains(ixBytes, sched, "nt"))).toBe(true);
    expect(fmtError(() => decodeNationalIndex(ixBytes, sched.slice(1), shared.station_table, "ix"))).toBe(true);
    const en = bin("atlas-v2-national-entries.bin");
    expect(fmtError(() => decodeNationalEntries(en, ix, sched, ci.subarray(1), "en"))).toBe(true);
    // Flipped bytes in the header and stream lengths: a clean FmtError or a
    // file that decodes to something (never a hang or another error).
    for (let i = 14; i < 60; i++) {
      const x = tr.slice();
      x[i] ^= 0x5a;
      try {
        decodeNationalTrains(x, sched, "nt");
      } catch (e) {
        expect((e as Error).name).toBe("FmtError");
      }
    }
  });
});
