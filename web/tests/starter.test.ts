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
import { cityStations } from "../src/lib/closeups";
import { aboutText } from "../src/data";
import { FULL_PHASE1_URLS } from "../src/phase1";
import type { DecodedAtlas, OutMapData, SharedData } from "../src/types";
import { fillSkinTables } from "../src/lib/skin/prepaint";
import { ASSETS, loadJson } from "./fixture";

const GZ: StarterEntry = { zh: "广州", en: "Guangzhou", url: "assets/atlas-v2-starter-guangzhou.json" };
// A second city, as a fixture: modularity without shipping another starter.
const BJ: StarterEntry = { zh: "北京", en: "Beijing", url: "assets/atlas-v2-starter-beijing.json" };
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

const starterFiles = readdirSync(ASSETS).filter((f) => /^atlas-v2-starter-.*\.json\.br$/.test(f));

function atlasOf(shared: SharedData, outMap: OutMapData): DecodedAtlas {
  return prepAtlas({ ...shared, throats: [], about: aboutText(shared), origins: outMap.origins });
}

function fullAtlas(): DecodedAtlas {
  const shared = loadJson<unknown>("atlas-v2-shared.json");
  const outMap = loadJson<unknown>("atlas-v2-out-map.json");
  requireShared(shared, "shared");
  requireOutMap(outMap, "out-map");
  for (const o of outMap.origins) decodeFlows(o.flows);
  return atlasOf(shared, outMap);
}

describe("committed starter files", () => {
  test("the default city has one", () => {
    expect(starterFiles).toContain("atlas-v2-starter-guangzhou.json.br");
  });

  const full = fullAtlas();
  for (const f of starterFiles) {
    test(`${f} draws what the full files draw for its city`, () => {
      const raw: unknown = JSON.parse(brotliDecompressSync(readFileSync(join(ASSETS, f))).toString("utf8"));
      const { shared, outMap } = requireStarter(raw, f);
      for (const o of outMap.origins) decodeFlows(o.flows);
      const st = atlasOf(shared, outMap);
      // Raw JSON: the header the bundle reads.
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
      // Their geometry, the backdrop network and the line names they show.
      for (const fl of a.flows) {
        expect(st.data.sections[fl.s]).toEqual(full.data.sections[fl.s]);
        for (const l of st.data.sections[fl.s].l ?? []) expect(st.data.lines![l]).toEqual(full.data.lines![l]);
      }
      expect(st.data.network).toEqual(full.data.network);
      expect(st.data.ferry.network).toEqual(full.data.ferry.network);
      // The close-ups of the origin and of every destination it can select.
      const cs = cityStations(st.data.station_table, st.data.city_table);
      const cf = cityStations(full.data.station_table, full.data.city_table);
      for (const z of [zh, ...a.dests.map((d) => d.zh)]) expect([z, cs.get(z)]).toEqual([z, cf.get(z)]);
    });
  }
});

test("a starter file passes requireStarter only with both parts", () => {
  expect(() => requireStarter({ fmt: 6 }, "x")).toThrow("starter file needs");
  const shared = loadJson<unknown>("atlas-v2-shared.json");
  expect(() => requireStarter({ fmt: 6, starter: { zh: "广州" }, shared, out_map: { fmt: 6 } }, "x")).toThrow(
    "every origin needs",
  );
});
