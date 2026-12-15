// lib/geom: real geometry passes every pack through; the octi schematic twin
// is checked against the shared pack, swaps only geometry (ids, lines, speeds
// kept), and the shipped asset matches the shipped shared pack and national
// trains (CI's staleness check: rebuild with scripts/octi/build.sh).
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import type {
  DecodedOutline,
  InMapData,
  LengthsData,
  NationalTrainsPack,
  OutlineData,
  RawOrigin,
  RawSection,
  SharedData,
} from "../src/types";
import {
  applyOcti,
  applyOctiInSections,
  applyOctiLengths,
  applyOctiOrigins,
  applyOctiTrains,
  requireOcti,
  urlWithGeom,
  type OctiPack,
} from "../src/lib/geom/octi";
import { decodeFlat } from "../src/lib/decode";
import { REAL_GEOM, octiGeom } from "../src/lib/geom";

const bytes = (f: string): Buffer => brotliDecompressSync(readFileSync(`public/assets/${f}.json.br`));
const load = <T>(f: string): T => JSON.parse(bytes(f).toString());
const sha256 = (f: string): string => createHash("sha256").update(bytes(f)).digest("hex");
const STALE = "stale schematic: rebuild with scripts/octi/build.sh";

const IN_SECTIONS: RawSection[] = [{ g: "_seK_gsR", l: [0], v: 300 }];
const LENGTHS: LengthsData = { fmt: 6, sec_cum: [[0, 1]], thr_cum: [[0, 2]] };

function tiny(): { shared: SharedData; octi: OctiPack } {
  const shared = {
    fmt: 6,
    build: { a: 1 },
    city_table: [{ zh: "甲", en: "A", pt: [100, 30] }],
    station_table: [
      { zh: "甲站", en: "A", pt: [100, 30], city: 0 },
      { zh: "乙站", en: "B", pt: [101, 30], city: 0 },
    ],
    train_table: [],
    sections: [{ g: "_seK_gsR", l: [0], v: 300, h: 1 }],
    lines: [["L", "L"]],
    network: ["_seK_gsR"],
    throats: ["_seK_gsR"],
  } as unknown as SharedData;
  const octi: OctiPack = {
    fmt: 6,
    build: { a: 1 },
    layout: "octi-stitched",
    plane: "lon-mercdeg",
    n_sec: 1,
    n_in: 1,
    n_thr: 1,
    n_extra: 1,
    n_station: 2,
    n_city: 1,
    sections: ["S"],
    in_sections: ["I"],
    network: ["N1", "N2"],
    throats: ["T"],
    extra: ["X"],
    sec_cum: [[0]],
    thr_cum: [[0]],
    extra_cum: [[0]],
    station_pt: [[100.5, 30.5], null],
    city_pt: [[100.4, 30.4]],
    origin_pt: [[100.4, 30.4]],
    outline: { rings: ["_}hQ_c`|@?_pR"], lines: [] },
    octi: {
      loom_rev: "r",
      grid_m: 21660,
      seeds: 4,
      stub_km: 60,
      partition_sha256: "p",
      shared_sha256: "s",
      national_trains_sha256: "n",
    },
  };
  return { shared, octi };
}

describe("geomOcti", () => {
  test("REAL_GEOM is the identity; octiGeom checks and swaps", () => {
    const { shared, octi } = tiny();
    expect(REAL_GEOM.shared(shared)).toBe(shared);
    const t = { extra: ["E"] } as unknown as NationalTrainsPack;
    expect(REAL_GEOM.trains(t)).toBe(t);
    expect(REAL_GEOM.inSections(IN_SECTIONS)).toBe(IN_SECTIONS);
    expect(REAL_GEOM.lengths(LENGTHS)).toBe(LENGTHS);
    const g = octiGeom(octi);
    expect(g.shared(shared).sections[0].g).toBe("S");
    expect(g.inSections(IN_SECTIONS)[0].g).toBe("I");
    expect([g.lengths(LENGTHS).sec_cum, g.lengths(LENGTHS).thr_cum]).toEqual([[[0]], [[0]]]);
    expect(g.trains(t).extra).toEqual(["X"]);
    expect(() => g.shared({ ...shared, build: { a: 2 } } as unknown as SharedData)).toThrow(/does not match/);
    const origins = [{ zh: "甲", pt: [0, 0] }] as unknown as RawOrigin[];
    g.origins(origins, g.shared(shared));
    expect(origins[0].pt).toEqual([100.4, 30.4]);
    // the outline is the asset's own, whatever real outline comes in
    const real = { rings: { len: new Int32Array(0) } } as unknown as DecodedOutline;
    const o = g.outline(real);
    expect(o).not.toBe(real);
    expect(o.rings.len.length).toBe(1);
    expect(Array.from(o.rings.pts)).toEqual([100, 30, 101, 30]);
    expect(g.outline(real)).toBe(o); // decoded once
  });

  test("urlWithGeom", () => {
    expect(urlWithGeom("https://x.test/?skin=terminal&city=SZ#a", "octi")).toBe("/?skin=terminal&city=SZ&geom=octi#a");
    expect(urlWithGeom("https://x.test/?geom=octi&skin=terminal", "real")).toBe("/?skin=terminal");
  });

  test("applyOcti swaps geometry and points only", () => {
    const { shared, octi } = tiny();
    requireOcti(octi, shared);
    const s = applyOcti(shared, octi);
    expect(s.sections[0]).toEqual({ ...shared.sections[0], g: "S" });
    expect(s.network).toEqual(["N1", "N2"]);
    expect(s.throats).toEqual(["T"]);
    expect(s.ferry).toEqual({ sections: [], in_sections: [], network: [] }); // no water leg
    expect(s.station_table[0].pt).toEqual([100.5, 30.5]);
    expect(s.station_table[1]).toBe(shared.station_table[1]); // null: kept
    expect(s.city_table[0]).toEqual({ ...shared.city_table[0], pt: [100.4, 30.4] });
    expect(shared.sections[0].g).toBe("_seK_gsR"); // input untouched
    const t = applyOctiTrains({ extra: ["x"] } as NationalTrainsPack, octi);
    expect(t.extra).toEqual(["X"]);
    expect(t.extra_cum).toEqual([[0]]);
    // the inbound sections (in-map file) and the lengths (lengths file)
    const ins = applyOctiInSections(IN_SECTIONS, octi);
    expect(ins[0]).toEqual({ ...IN_SECTIONS[0], g: "I" });
    expect(IN_SECTIONS[0].g).toBe("_seK_gsR"); // input untouched
    const l = applyOctiLengths(LENGTHS, octi);
    expect([l.sec_cum, l.thr_cum]).toEqual([[[0]], [[0]]]); // the schematic's own lengths
  });

  test("applyOctiOrigins: origin i takes origin_pt[i]", () => {
    const { octi } = tiny();
    const origins = [{ zh: "甲", en: "A", pt: [100, 30] }] as unknown as RawOrigin[];
    applyOctiOrigins(origins, octi);
    expect(origins[0].pt).toEqual([100.4, 30.4]);
    expect(() => applyOctiOrigins([...origins, ...origins], octi)).toThrow(/origins/);
  });

  test("a layout from another pack is refused", () => {
    const { shared, octi } = tiny();
    expect(() => requireOcti({ ...octi, build: { a: 2 } }, shared)).toThrow(/does not match/);
    expect(() => requireOcti({ ...octi, n_sec: 2 }, shared)).toThrow(/does not match/);
    expect(() => requireOcti({ ...octi, sec_cum: [] }, shared)).toThrow(/does not match/);
    expect(() => applyOctiTrains({ extra: [] } as unknown as NationalTrainsPack, octi)).toThrow(/national trains/);
    expect(() => applyOctiInSections([...IN_SECTIONS, ...IN_SECTIONS], octi)).toThrow(/inbound sections/);
    expect(() => applyOctiLengths({ ...LENGTHS, thr_cum: [] }, octi)).toThrow(/track lengths/);
  });

  test("the shipped asset matches the shipped packs", () => {
    const shared = load<SharedData>("atlas-v2-shared");
    const octi = load<OctiPack>("atlas-v2-octi");
    const nat = load<NationalTrainsPack>("atlas-v2-national-trains");
    const out = load<{ origins: RawOrigin[] }>("atlas-v2-out-map");
    const outline = load<OutlineData>("china-outline");
    expect(octi.octi?.shared_sha256, STALE).toBe(sha256("atlas-v2-shared"));
    expect(octi.octi?.national_trains_sha256, STALE).toBe(sha256("atlas-v2-national-trains"));
    expect(octi.origin_pt?.length, STALE).toBe(out.origins.length);
    expect(octi.outline?.rings.length, STALE).toBe(outline.rings.length);
    expect(octi.outline?.lines.length, STALE).toBe(outline.lines.length);
    requireOcti(octi, shared);
    expect(applyOctiTrains(nat, octi).extra.length).toBe(nat.extra.length);
    expect(applyOctiInSections(load<InMapData>("atlas-v2-in-map").in_sections, octi).length).toBe(octi.n_in);
    expect(applyOctiLengths(load<LengthsData>("atlas-v2-lengths"), octi).sec_cum.length).toBe(octi.n_sec);
    // every section decodes to >= 2 points; most lie on octilinear legs
    let legs = 0,
      oct = 0;
    for (const g of octi.sections) {
      const f = decodeFlat(g);
      expect(f.length).toBeGreaterThanOrEqual(4);
      for (let i = 2; i < f.length; i += 2) {
        const dx = Math.abs(f[i] - f[i - 2]),
          dy = Math.abs(f[i + 1] - f[i - 1]);
        if (dx + dy < 0.05) continue; // short pieces: corner rounding
        legs++;
        if (Math.min(dx, dy, Math.abs(dx - dy)) < 0.02 * Math.max(dx, dy) + 2e-4) oct++;
      }
    }
    expect(oct / legs).toBeGreaterThan(0.9);
  });
});
