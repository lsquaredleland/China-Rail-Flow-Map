// Starter files (src/starter.ts, docs/PACK_FORMAT.md "Starter files"): which
// visit uses one, that the page's pre-paint script preloads the same one, and
// that each committed starter draws exactly what the full files draw for its
// city (the pipeline's audit checks the rows; this checks the client's view).
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { join } from "node:path";
import { DEFAULT_CITY, fillStarterTables, matchesCity, pickStarter } from "../src/starter";
import type { StarterEntry, StarterSession } from "../src/starter";
import { buildOrigin, decodeFlows, enName, prepAtlas, requireOutMap, requireShared, requireStarter } from "../src/lib";
import { decodeStarterFile } from "../src/lib/pack/starterFile";
import { cityStations } from "../src/lib/closeups";
import { aboutText } from "../src/data";
import { FULL_PHASE1_URLS } from "../src/phase1";
import type { DecodedAtlas, OutMapData, SharedData } from "../src/types";
import { fillSkinTables } from "../src/lib/skin/prepaint";
import { ASSETS, jsonText, loadJson, splitNetwork } from "./fixture";
import type { SharedJson } from "./fixture";

const GZ: StarterEntry = { zh: "广州", en: "Guangzhou", url: "assets/atlas-v2-starter-guangzhou.safetensors" };
// A second city, as a fixture: modularity without shipping another starter.
const BJ: StarterEntry = { zh: "北京", en: "Beijing", url: "assets/atlas-v2-starter-beijing.safetensors" };
const LIST = [GZ, BJ];
const visit = (p: Partial<StarterSession>): StarterSession => ({
  city: null,
  national: false,
  octi: false,
  inbound: false,
  ...p,
});

describe("choosing a starter", () => {
  test("the default city's starter, or the ?city= one when it has one", () => {
    expect(pickStarter(LIST, visit({}))).toBe(GZ);
    expect(GZ.zh).toBe(DEFAULT_CITY);
    expect(pickStarter(LIST, visit({ city: "Beijing" }))).toBe(BJ);
    expect(pickStarter(LIST, visit({ city: " 北京 " }))).toBe(BJ);
    expect(pickStarter(LIST, visit({ city: "guang zhou" }))).toBe(GZ);
    expect(pickStarter([GZ], visit({ city: "Beijing" }))).toBeNull();
    expect(pickStarter(LIST, visit({ city: "Atlantis" }))).toBeNull();
    expect(pickStarter([BJ], visit({}))).toBeNull();
    // An empty ?city= is no city (the loader reads it the same way).
    expect(pickStarter(LIST, visit({ city: "" }))).toBe(GZ);
  });

  test("national, schematic and inbound visits skip the starter", () => {
    expect(pickStarter(LIST, visit({ national: true }))).toBeNull();
    expect(pickStarter(LIST, visit({ octi: true }))).toBeNull();
    expect(pickStarter(LIST, visit({ inbound: true }))).toBeNull();
  });

  test("matchesCity matches as it did before it moved here (useUrlState)", () => {
    const old = (o: { zh: string; en: string }, query: string) => {
      const q = query.trim().toLowerCase();
      const qClean = q.replace(/[\s\-_'’]+/g, "");
      const enFixed = enName(o.en).toLowerCase();
      const enRaw = o.en.toLowerCase();
      return (
        o.zh === query.trim() ||
        enFixed === q ||
        enRaw === q ||
        enFixed.replace(/[\s\-_'’]+/g, "") === qClean ||
        enRaw.replace(/[\s\-_'’]+/g, "") === qClean
      );
    };
    const origins = loadJson<OutMapData>("atlas-v2-out-map.json").origins;
    const queries = [
      "Lhasa",
      "lasa",
      "Hong Kong",
      "hongkong",
      "Xi'an",
      "xian",
      "Ürümqi",
      "WULUMUQI",
      " 广州 ",
      "Guang-Zhou",
      "x",
    ];
    for (const o of origins) {
      for (const q of [...queries, o.zh, o.en, enName(o.en)]) expect(matchesCity(o, q)).toBe(old(o, q));
    }
  });
});

describe("the pre-paint script preloads what the loader will fetch", () => {
  const tpl = fillSkinTables(
    readFileSync(new URL("../index.template.html", import.meta.url), "utf8"),
    (id) => `assets/${id}.css`,
  );
  const href = (u: string) => u + ".br";
  const run = (search: string, dir: string | null, fullWithStarter: boolean, list = LIST) => {
    const html = fillStarterTables(tpl, list, href, FULL_PHASE1_URLS, fullWithStarter);
    const body = /<script>\s*([\s\S]*?)<\/script>/.exec(html)![1];
    const links: { rel: string; as: string; crossOrigin: string; href: string }[] = [];
    const win = { location: { search, hostname: "" }, matchMedia: () => ({ matches: false }) };
    const doc = {
      documentElement: { setAttribute: () => {} },
      write: () => {},
      createElement: () => ({}) as { rel: string; as: string; crossOrigin: string; href: string },
      head: { appendChild: (l: (typeof links)[number]) => links.push(l) },
    };
    const ls = { getItem: (k: string) => (k === "crfa-direction" ? dir : null) };
    new Function("window", "document", "sessionStorage", "localStorage", body)(win, doc, { getItem: () => null }, ls);
    for (const l of links) expect([l.rel, l.as, l.crossOrigin]).toEqual(["preload", "fetch", "anonymous"]);
    return links.map((l) => l.href);
  };
  const cases: [string, string | null][] = [
    ["", null],
    ["?theme=light", null],
    ["?city=Beijing", null],
    ["?city=beijing&theme=dark", null],
    ["?city=%E5%8C%97%E4%BA%AC", null],
    ["?city=Chengdu", null],
    ["?city=", null],
    ["?national=1", null],
    ["?geom=octi", null],
    ["", "in"],
    ["?city=Beijing", "in"],
    ["", "out"],
  ];
  for (const fullWithStarter of [false, true]) {
    test(`same choice as pickStarter (full files beside a starter: ${fullWithStarter})`, () => {
      for (const [search, dir] of cases) {
        const q = new URLSearchParams(search);
        const s = pickStarter(LIST, {
          city: q.get("city"),
          national: q.get("national") === "1",
          octi: q.get("geom") === "octi",
          inbound: dir === "in",
        });
        const full = FULL_PHASE1_URLS.map(href);
        const want = s ? [href(s.url), ...(fullWithStarter ? full : [])] : full;
        expect([search, dir, run(search, dir, fullWithStarter)]).toEqual([search, dir, want]);
      }
    });
  }
  test("no starter files: every visit preloads the full files", () => {
    expect(run("", null, false, [])).toEqual(FULL_PHASE1_URLS.map(href));
  });
});

/* ---------- each committed starter against the full files ---------- */

const starterFiles = readdirSync(ASSETS).filter((f) => /^atlas-v2-starter-.*\.br$/.test(f));
const readStarter = (f: string) =>
  decodeStarterFile(new Uint8Array(brotliDecompressSync(readFileSync(join(ASSETS, f)))), f);

function atlasOf(shared: SharedData, outMap: OutMapData): DecodedAtlas {
  return prepAtlas({ ...shared, throats: [], about: aboutText(shared), origins: outMap.origins });
}

/** Section `s`'s decoded points (prepAtlas's Float32Array). */
const sectionPts = (at: DecodedAtlas, s: number) =>
  at.sec.pts.subarray(at.sec.off[s], at.sec.off[s] + at.sec.len[s] * 2);

function fullAtlas(): DecodedAtlas {
  const shared: unknown = splitNetwork(loadJson<SharedJson>("atlas-v2-shared.json"));
  const outMap = loadJson<unknown>("atlas-v2-out-map.json");
  requireShared(shared, "shared");
  requireOutMap(outMap, "out-map");
  for (const o of outMap.origins) decodeFlows(o.flows);
  return atlasOf(shared, outMap);
}

describe("committed starter files", () => {
  test("the default city has one", () => {
    expect(starterFiles).toContain("atlas-v2-starter-guangzhou.safetensors.br");
  });

  const full = fullAtlas();
  for (const f of starterFiles) {
    test(`${f} draws what the full files draw for its city`, async () => {
      const raw = await readStarter(f);
      const { shared, outMap } = requireStarter(raw, f);
      const st = atlasOf(shared, outMap);
      // The header the bundle reads.
      const zh = (raw as { starter: { zh: string } }).starter.zh;
      const i = st.data.origins.findIndex((o) => o.zh === zh);
      expect(i).toBe(full.data.origins.findIndex((o) => o.zh === zh));
      // Every id the UI keeps across the swap means the same.
      expect(st.data.origins.map((o) => [o.zh, o.en, o.outbound, o.inbound])).toEqual(
        full.data.origins.map((o) => [o.zh, o.en, o.outbound, o.inbound]),
      );
      expect(st.data.city_table.length).toBe(full.data.city_table.length);
      expect(st.data.sections.length).toBe(full.data.sections.length);
      // The camera fit and the header figures.
      expect(st.extent).toEqual(full.extent);
      expect(st.data.train_table.length).toBe(full.data.train_table.length);
      expect(st.data.about).toBe(full.data.about);
      // The opening outbound map: flows, destinations, chords, maximum.
      const a = buildOrigin(st, i);
      const b = buildOrigin(full, i);
      expect(a.en).toBe(b.en);
      expect(a.maxFlow).toBe(b.maxFlow);
      expect(a.flows).toEqual(b.flows);
      expect(a.dests).toEqual(b.dests);
      expect(a.chords).toEqual(b.chords);
      // Their geometry and the line names they show.
      for (const fl of a.flows) {
        expect(jsonText(st.data.sections[fl.s])).toBe(jsonText(full.data.sections[fl.s]));
        for (const l of st.data.sections[fl.s].l ?? []) expect(st.data.lines![l]).toEqual(full.data.lines![l]);
      }
      // The backdrop network is in its own file; what it covers is not.
      expect(st.data.network).toBe(full.data.network);
      expect(st.data.network_extent).toEqual(full.data.network_extent);
      for (const fl of a.flows) expect(Array.from(sectionPts(st, fl.s))).toEqual(Array.from(sectionPts(full, fl.s)));
      expect(st.data.ferry.network).toEqual(full.data.ferry.network);
      // The close-ups of the origin and of every destination it can select.
      const cs = cityStations(st.data.station_table, st.data.city_table);
      const cf = cityStations(full.data.station_table, full.data.city_table);
      for (const z of [zh, ...a.dests.map((d) => d.zh)]) expect([z, cs.get(z)]).toEqual([z, cf.get(z)]);
    });

    // The browser decoder against the JSON files: every value is the full
    // file's, or the table's placeholder (starter.rs `check`, client side).
    test(`${f} decodes to the full files' values or placeholders`, async () => {
      const raw = (await readStarter(f)) as {
        fmt: number;
        starter: { origin: number; zh: string; en: string };
        shared: Record<string, unknown>;
        out_map: OutMapData;
      };
      const shared: Record<string, unknown> = { ...splitNetwork(loadJson<SharedJson>("atlas-v2-shared.json")) };
      const outMap = loadJson<OutMapData>("atlas-v2-out-map.json");
      for (const o of outMap.origins) decodeFlows(o.flows);
      const oi = raw.starter.origin;
      expect(raw.fmt).toBe(shared["fmt"] as number);
      expect(outMap.origins[oi].zh).toBe(raw.starter.zh);
      expect(outMap.origins[oi].en).toBe(raw.starter.en);
      expect(Object.keys(raw.shared)).toEqual(Object.keys(shared));
      const ph: Record<string, (full: { pt?: unknown }) => unknown> = {
        sections: () => ({ g: "" }),
        in_sections: () => ({ g: "" }),
        lines: () => ["", ""],
        station_table: () => ({ zh: "", en: "" }),
        train_table: () => ({ code: "", class: "", ci: 0 }),
        city_table: (full) => ({ zh: "", en: "", pt: full.pt }),
      };
      let kept = 0;
      for (const [k, v] of Object.entries(shared)) {
        const got = raw.shared[k];
        if (k === "ferry") {
          for (const [list, rows] of Object.entries(got as Record<string, unknown[]>)) {
            const all = (v as Record<string, unknown[]>)[list].map((r) => JSON.stringify(r));
            for (const r of rows) expect(all).toContain(JSON.stringify(r));
          }
        } else if (ph[k]) {
          const a = got as { pt?: unknown }[];
          const b = v as { pt?: unknown }[];
          expect([k, a.length]).toEqual([k, b.length]);
          for (let i = 0; i < b.length; i++) {
            const x = jsonText(a[i]);
            if (x === JSON.stringify(b[i])) kept++;
            else expect([k, i, x]).toEqual([k, i, JSON.stringify(ph[k](b[i]))]);
          }
        } else expect([k, jsonText(got)]).toEqual([k, JSON.stringify(v)]);
      }
      expect(kept).toBeGreaterThan(1000);
      expect(raw.out_map.fmt).toBe(outMap.fmt);
      expect(raw.out_map.origins.length).toBe(outMap.origins.length);
      raw.out_map.origins.forEach((o, i) => {
        const want =
          i === oi ? outMap.origins[i] : { ...outMap.origins[i], dests: [], flows: [], chords: [], crow_km: [] };
        expect([i, o]).toEqual([i, want]);
      });
    });
  }
});

test("a starter file passes requireStarter only with both parts", () => {
  expect(() => requireStarter({ fmt: 6 }, "x")).toThrow("starter file needs");
  const shared: unknown = splitNetwork(loadJson<SharedJson>("atlas-v2-shared.json"));
  expect(() => requireStarter({ fmt: 6, starter: { zh: "广州" }, shared, out_map: { fmt: 6 } }, "x")).toThrow(
    "every origin needs",
  );
});

test("the starter reader refuses another file, naming it", async () => {
  const sharedFile = new Uint8Array(brotliDecompressSync(readFileSync(join(ASSETS, "atlas-v2-shared.safetensors.br"))));
  const err = await decodeStarterFile(sharedFile, "x.safetensors").catch((e: unknown) => e);
  expect(err).toBeInstanceOf(Error);
  expect((err as Error).name).toBe("FmtError");
  expect((err as Error).message).toMatch(/^x\.safetensors: .*not a crfm-starter-1 file/);
});
