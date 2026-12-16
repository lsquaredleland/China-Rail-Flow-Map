// The pack's geometry facts (T2: the lengths file's track lengths, shared
// `ferry`, national trains `extra_cum`, map `crow_km` / `in_crow_km`, octi's
// own lengths) against the derivations the client ran before they were
// shipped, over the whole committed pack. The oracles below are those
// derivations, verbatim.
//
// Ferry flags and water steps must select exactly the same polylines and
// split points. Lengths: browsers' own Math.sin / cos / asin differ by one
// ulp between engines (V8 against JavaScriptCore) on about 1.5 % of these
// values, so bit equality with "the client" is not defined; the pipeline
// uses one platform-independent libm and every full-precision value must sit
// within MAX_REL of this engine's (docs/DECISIONS.md, 2026-12-13). The
// lengths file's values are rounded to the metre (2026-12-16): each must sit
// within MAX_ROUND_KM of this engine's.
import { describe, expect, test } from "bun:test";
import { decodeSet, expandInTables, haversineKm, isFerrySection, splitFerry } from "../src/lib";
import { ARR, DEP } from "../src/lib/pack/columns";
import { getSecGeometry } from "../src/lib/timeline";
import { applyOcti, applyOctiLengths, applyOctiTrains } from "../src/lib/geom/octi";
import type { OctiPack } from "../src/lib/geom/octi";
import type { DecodedSet, InMapData, InTablesPack, NationalTrainsPack, Polyline, SharedData } from "../src/types";
import { loadJson, nationalTrains, origin, pack } from "./fixture";

/** Largest relative difference allowed between a shipped and a derived length. */
const MAX_REL = 1e-15;
/** Largest difference allowed between a length from the lengths file (rounded
    to the metre) and a derived one: half a metre, plus 1 micrometre for the
    engines' one-ulp spread on a value that sits exactly half-way. */
const MAX_ROUND_KM = 0.0005 + 1e-9;

/* ---------- the client's derivations before T2 (oracles) ---------- */

/** getSecGeometry (web/src/lib/timeline.ts): haversine per step, summed in order. */
function oldCum(set: DecodedSet, s: number): Float64Array {
  const off = set.off[s];
  const cnt = set.len[s];
  const cum = new Float64Array(cnt);
  if (cnt <= 1) return cum;
  let sum = 0;
  for (let k = 0; k < cnt - 1; k++) {
    const p0x = set.pts[off + k * 2];
    const p0y = set.pts[off + k * 2 + 1];
    const p1x = set.pts[off + (k + 1) * 2];
    const p1y = set.pts[off + (k + 1) * 2 + 1];
    sum += haversineKm([p0x, p0y], [p1x, p1y]);
    cum[k + 1] = sum;
  }
  return cum;
}

/** isFerrySection (web/src/lib/ferry.ts): the bbox spans the Qiongzhou Strait. */
function oldIsFerry(bb: ArrayLike<number>, s: number): boolean {
  return bb[s * 4 + 1] < 20.15 && bb[s * 4 + 3] > 20.2 && bb[s * 4] > 110.0 && bb[s * 4 + 2] < 110.3;
}

function oldIsWaterCross(prevLon: number, prevLat: number, lon: number, lat: number): boolean {
  return (
    ((prevLat < 20.1 && lat > 20.18) || (prevLat > 20.18 && lat < 20.1)) &&
    prevLon > 109.9 &&
    prevLon < 110.4 &&
    lon > 109.9 &&
    lon < 110.4
  );
}

/** splitFerry (web/src/lib/ferry.ts) on the bbox rule. */
function oldSplitFerry(set: DecodedSet) {
  const landPieces: { s: number; pts: number[] }[] = [];
  const waterPieces: { s: number; pts: number[] }[] = [];
  for (let s = 0; s < set.len.length; s++) {
    if (!oldIsFerry(set.bb, s)) continue;
    const off = set.off[s];
    let cur: number[] = [];
    for (let i = 0; i < set.len[s]; i++) {
      const lon = set.pts[off + i * 2];
      const lat = set.pts[off + i * 2 + 1];
      if (i > 0) {
        const pLon = set.pts[off + (i - 1) * 2];
        const pLat = set.pts[off + (i - 1) * 2 + 1];
        if (oldIsWaterCross(pLon, pLat, lon, lat)) {
          if (cur.length >= 4) landPieces.push({ s, pts: cur });
          cur = [];
          waterPieces.push({ s, pts: [pLon, pLat, lon, lat] });
        }
      }
      cur.push(lon, lat);
    }
    if (cur.length >= 4) landPieces.push({ s, pts: cur });
  }
  return { landPieces, waterPieces };
}

/* ---------- comparisons ---------- */

/** Every shipped cumulative length of `set` against the oracle; returns the
    value count, how many are bit-identical and the largest relative and
    absolute (km) gaps. */
function compareLengths(set: DecodedSet) {
  const { secCumLens, secLengths } = getSecGeometry(set);
  let n = 0;
  let same = 0;
  let maxRel = 0;
  let maxAbs = 0;
  for (let s = 0; s < set.len.length; s++) {
    const want = oldCum(set, s);
    const got = secCumLens[s];
    expect(got.length).toBe(want.length);
    expect(secLengths[s]).toBe(want.length > 1 ? got[got.length - 1] : 0);
    for (let k = 0; k < want.length; k++) {
      n++;
      if (got[k] === want[k]) same++;
      else {
        maxRel = Math.max(maxRel, Math.abs(got[k] - want[k]) / Math.abs(want[k]));
        maxAbs = Math.max(maxAbs, Math.abs(got[k] - want[k]));
      }
    }
  }
  return { n, same, maxRel, maxAbs };
}

/** Full-precision lengths (national trains, octi): within MAX_REL. */
function expectLengths(label: string, set: DecodedSet): void {
  const r = compareLengths(set);
  console.log(`${label}: ${r.n} lengths, ${r.same} bit-identical, ${r.n - r.same} within ${r.maxRel.toExponential(2)}`);
  expect(r.maxRel).toBeLessThanOrEqual(MAX_REL);
}

/** The lengths file's lengths (rounded to the metre): within MAX_ROUND_KM. */
function expectRounded(label: string, set: DecodedSet): void {
  const r = compareLengths(set);
  console.log(`${label}: ${r.n} lengths, worst ${(r.maxAbs * 1000).toFixed(4)} m from the derived value`);
  expect(r.maxAbs).toBeLessThanOrEqual(MAX_ROUND_KM);
}

const polys = (secs: { g: Polyline }[]) => secs.map((s) => s.g);

describe("track lengths", () => {
  test("sections and throats", () => {
    const { atlas } = pack();
    expectRounded("sections", atlas.sec);
    expectRounded("throats", atlas.thr);
  });

  test("throats plus the national trains' extra pieces", () => {
    const { atlas, lengths } = pack();
    const nt = nationalTrains().data as NationalTrainsPack;
    expect(nt.extra_cum.length).toBe(nt.extra.length);
    // Joined as buildNational joins them; the throats' part is rounded, the
    // extra pieces' part full precision.
    const thr = decodeSet([...lengths.throats, ...nt.extra], undefined, undefined, {
      cum: [...lengths.thr_cum, ...nt.extra_cum],
    });
    expectRounded(`throats + extra (${nationalTrains().source})`, thr);
    expectLengths(
      `extra (${nationalTrains().source})`,
      decodeSet(nt.extra, undefined, undefined, { cum: nt.extra_cum }),
    );
    expect(atlas.thr.len.length).toBe(lengths.throats.length);
  });

  test("the octi schematic's own lengths", () => {
    const { shared, lengths } = pack();
    const octi = loadJson<OctiPack>("atlas-v2-octi.json");
    const s = applyOcti(shared, octi);
    const l = applyOctiLengths(lengths, octi);
    expectLengths("octi sections", decodeSet(polys(s.sections), undefined, undefined, { cum: l.sec_cum }));
    expectLengths("octi throats", decodeSet(l.throats, undefined, undefined, { cum: l.thr_cum }));
    const nt = applyOctiTrains(nationalTrains().data as NationalTrainsPack, octi);
    expectLengths("octi extra", decodeSet(nt.extra, undefined, undefined, { cum: nt.extra_cum }));
  });

  test("a set without lengths is a stale pack", () => {
    const set = decodeSet(["_seK_gsR"]);
    expect(() => getSecGeometry(set)).toThrow(/rebuild the data pack/);
  });
});

describe("ferry", () => {
  const sets = (s: SharedData) => ({
    sections: decodeSet(polys(s.sections), undefined, undefined, { ferry: s.ferry.sections }),
    in_sections: decodeSet(polys(s.in_sections), undefined, undefined, { ferry: s.ferry.in_sections }),
    network: decodeSet(s.network, undefined, undefined, { ferry: s.ferry.network }),
  });

  test("the shipped flags and water steps split exactly as the bbox rule did", () => {
    const { atlas } = pack();
    for (const [label, set] of [
      ["sections", atlas.sec],
      ["in_sections", atlas.inSec],
      ["network", atlas.net],
    ] as const) {
      const want: number[] = [];
      for (let s = 0; s < set.len.length; s++) if (oldIsFerry(set.bb, s)) want.push(s);
      const got: number[] = [];
      for (let s = 0; s < set.len.length; s++) if (isFerrySection(set, s)) got.push(s);
      expect(got, label).toEqual(want);
      expect(want.length, label).toBeGreaterThan(0);
      expect(splitFerry(set), label).toEqual(oldSplitFerry(set));
    }
  });

  test("octi: no schematic polyline is a ferry, before or after", () => {
    const { shared } = pack();
    const octi = applyOcti(shared, loadJson<OctiPack>("atlas-v2-octi.json"));
    for (const set of Object.values(sets(octi))) {
      for (let s = 0; s < set.len.length; s++) expect(oldIsFerry(set.bb, s)).toBe(false);
      expect(set.ferry.size).toBe(0);
    }
  });
});

describe("row distances", () => {
  test("crow_km covers exactly the rows without a km, as the fallback measured them", () => {
    const { atlas } = pack();
    const cities = atlas.data.city_table;
    const inMap = loadJson<InMapData>("atlas-v2-in-map.json");
    const inTables = expandInTables(loadJson<InTablesPack>("atlas-v2-in-tables.json"));
    let rows = 0;
    atlas.data.origins.forEach((o, i) => {
      const want = new Map<number, number>();
      for (const d of o.deps || []) {
        if (!(d[DEP.km] > 0)) want.set(d[DEP.toCity], haversineKm(o.pt, cities[d[DEP.toCity]].pt));
      }
      const wantIn = new Map<number, number>();
      for (const a of inTables.origins[i].arrs || []) {
        if (!(a[ARR.km] > 0)) wantIn.set(a[ARR.fromCity], haversineKm(cities[a[ARR.fromCity]].pt, o.pt));
      }
      rows += want.size + wantIn.size;
      const pairs: [Map<number, number>, Map<number, number>][] = [
        [new Map(o.crow_km), want],
        [new Map(inMap.origins[i].in_crow_km), wantIn],
      ];
      for (const [got, exp] of pairs) {
        expect([...got.keys()].sort((a, b) => a - b)).toEqual([...exp.keys()].sort((a, b) => a - b));
        for (const [c, km] of exp) expect(Math.abs(got.get(c)! - km) / km).toBeLessThanOrEqual(MAX_REL);
      }
    });
    expect(rows).toBeGreaterThan(0);
  });

  test("buildOrigin reads them: Kunming's Vientiane trains", () => {
    const km = origin("昆明");
    const laos = km.deps.filter((d) => !(d.km > 0));
    expect(laos.length).toBeGreaterThan(0);
    for (const d of laos) {
      const tc = pack().atlas.data.city_table[d.tcIdx];
      expect(Math.abs(d.distKm - haversineKm(km.o.pt, tc.pt)) / d.distKm).toBeLessThanOrEqual(MAX_REL);
    }
  });
});
