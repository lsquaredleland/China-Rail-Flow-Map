// The staged data loader (src/atlasLoader.ts) driven directly, with fetch
// stubbed to serve the committed pack: load order, retry, failure notices.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { createAtlasLoader, type AtlasLoader } from "../src/atlasLoader";
import type { DecodedAtlas } from "../src/types";
import { ASSETS } from "./fixture";
import { PHASE1_URLS } from "../src/phase1";

const quiet = { error: console.error, warn: console.warn };
beforeEach(() => {
  console.error = () => {};
  console.warn = () => {};
});
afterEach(() => {
  console.error = quiet.error;
  console.warn = quiet.warn;
});

/** The pack file a URL names ("assets/x.json.br" or the plain twin). */
const fileOf = (url: string) => url.replace(/^assets\//, "").replace(/\.br$/, "");

const cache = new Map<string, Uint8Array>();
function asset(name: string): Uint8Array | null {
  if (!cache.has(name)) {
    const p = join(ASSETS, name + ".br");
    if (!existsSync(p)) return null;
    cache.set(name, new Uint8Array(brotliDecompressSync(readFileSync(p))));
  }
  return cache.get(name) ?? null;
}

const respond = (bytes: Uint8Array | null, status = 200) =>
  bytes
    ? {
        ok: true,
        status,
        arrayBuffer: () => Promise.resolve(bytes.slice().buffer),
        json: () => Promise.resolve(JSON.parse(new TextDecoder().decode(bytes))),
      }
    : { ok: false, status: 404 };

/** A fetch over the committed pack. Each request's file is logged once per
    load (the .br twin and its plain fallback count once); `fail` names files
    whose next request is refused, `override` files served from given bytes. */
function stubFetch() {
  const log: string[] = [];
  const fail = new Set<string>();
  const override = new Map<string, Uint8Array>();
  const orig = globalThis.fetch;
  globalThis.fetch = ((input: string) => {
    const name = fileOf(input);
    if (input.endsWith(".br")) log.push(name);
    if (fail.has(name)) {
      // Both the .br and the plain twin fail, then the file serves again.
      if (!input.endsWith(".br")) fail.delete(name);
      return Promise.reject(new Error("network down: " + name));
    }
    return Promise.resolve(respond(override.get(name) ?? asset(name)));
  }) as unknown as typeof fetch;
  return { log, fail, override, restore: () => (globalThis.fetch = orig) };
}

async function until(cond: () => boolean, what: string, ms = 20000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timed out waiting for " + what);
    await new Promise((r) => setTimeout(r, 5));
  }
}
const settle = () => new Promise((r) => setTimeout(r, 30));

function newLoader() {
  const atlasRef: { current: DecodedAtlas | null } = { current: null };
  let changes = 0;
  const loader: AtlasLoader = createAtlasLoader({ atlasRef, onChange: () => changes++ });
  return { loader, atlasRef, changes: () => changes };
}

/** A tables file whose header names an unsupported format. */
function fmt999Tables(): Uint8Array {
  const h = new TextEncoder().encode(
    JSON.stringify({ __metadata__: { format: "crfm-tables-1", pack: "out-tables", fmt: "999" } }),
  );
  const b = new Uint8Array(8 + h.length);
  new DataView(b.buffer).setUint32(0, h.length, true);
  b.set(h, 8);
  return b;
}

let net: ReturnType<typeof stubFetch>;
beforeEach(() => {
  net = stubFetch();
});
afterEach(() => net.restore());

describe("atlas loader: staged load order", () => {
  test("starts clean", () => {
    const s = newLoader().loader.get();
    expect(s.atlas).toBeNull();
    expect(s.loadError).toBeNull();
    expect(s.outTablesReady).toBe(false);
    expect(s.inTablesReady).toBe(false);
    expect(s.dataRev).toBe(0);
    expect(s.nationalFlowsFailed).toBe(false);
    expect(s.nationalIndexFailed).toBe(false);
    expect(s.nationalTrainsFailed).toBe(false);
  });

  test("outbound: phase 1, then out tables with schedules; inbound and national files wait", async () => {
    const { loader, atlasRef } = newLoader();
    let ready = -1;
    loader.start({ persistedIn: false, cityParam: () => null, onReady: (i) => (ready = i) });
    await until(() => loader.get().outTablesReady, "out tables");
    const s = loader.get();
    expect(s.atlas).toBe(atlasRef.current);
    expect(s.atlas!.data.origins[ready].zh).toBe("广州");
    expect(s.schedulesData).not.toBeNull();
    expect(s.atlas!.schedules).toBe(s.schedulesData!.schedules);
    expect(s.dataRev).toBe(1);
    // Phase 1 asks for shared, out-map and the outline; phase 2 goes out after it.
    const phase1 = ["atlas-v2-out-map.bin", "atlas-v2-shared.safetensors", "china-outline.json"];
    const phase2 = ["atlas-v2-lengths.json", "atlas-v2-out-tables.safetensors", "atlas-v2-schedules.json"];
    expect(net.log.slice(0, 3).sort()).toEqual(phase1);
    // The page's preload hints (bundle.mjs) name exactly these files.
    expect([...PHASE1_URLS].map(fileOf).sort()).toEqual(phase1);
    expect(net.log.slice(3).sort()).toEqual(phase2);
    await until(() => loader.get().outline !== null, "outline");
    // The throats and track lengths merged with the out tables.
    const at = s.atlas!;
    expect(at.sec.cum?.length).toBe(at.sec.len.length);
    expect(at.thr.len.length).toBeGreaterThan(0);
    expect(at.thr.cum?.length).toBe(at.thr.len.length);
    expect(at.data.throats.length).toBe(at.thr.len.length);
    expect(at.data.origins[ready].deps?.length).toBeGreaterThan(0);

    // The first flip to inbound: its map file, then its tables behind it.
    loader.ensureInMap();
    expect(loader.get().inMapLoading).toBe(true);
    await until(() => loader.get().inTablesReady, "in tables");
    expect(net.log.slice(6)).toEqual(["atlas-v2-in-map.bin", "atlas-v2-in-tables.safetensors"]);
    expect(loader.get().inMapLoading).toBe(false);
    expect(loader.get().dataRev).toBe(3);

    // Re-ensuring merged files fetches nothing and keeps the data version.
    loader.ensureOutTables();
    loader.ensureInMap();
    await settle();
    expect(net.log.length).toBe(8);
    expect(loader.get().dataRev).toBe(3);
    expect(net.log.some((f) => f.includes("national"))).toBe(false);
  });

  test("persisted inbound: in-map in phase 1, its tables chained, out tables not asked for", async () => {
    const { loader } = newLoader();
    let ready = -1;
    loader.start({ persistedIn: true, cityParam: () => "Beijing", onReady: (i) => (ready = i) });
    await until(() => loader.get().inTablesReady, "in tables");
    expect(loader.get().atlas!.data.origins[ready].en).toBe("Beijing");
    expect(net.log).toContain("atlas-v2-in-map.bin");
    expect(net.log.indexOf("atlas-v2-in-tables.safetensors")).toBeGreaterThan(net.log.indexOf("atlas-v2-in-map.bin"));
    expect(net.log).not.toContain("atlas-v2-out-tables.safetensors");
    expect(net.log).not.toContain("atlas-v2-lengths.json");
    expect(loader.get().outTablesReady).toBe(false);
    expect(loader.get().dataRev).toBe(2);
    const at = loader.get().atlas!;
    expect(at.sec.cum).toBeNull();
    expect(at.thr.len.length).toBe(0); // the throats wait for the lengths file
  });

  test("a staged file that beats the atlas merges in when phase 1 lands", async () => {
    const { loader } = newLoader();
    loader.ensureOutTables(); // a direction flip during phase 1
    loader.start({ persistedIn: false, cityParam: () => null, onReady: () => {} });
    await until(() => loader.get().outTablesReady, "out tables");
    await settle();
    // Asked for once, though both the flip and phase 2 wanted it.
    expect(net.log.filter((f) => f === "atlas-v2-out-tables.safetensors").length).toBe(1);
    expect(loader.get().dataRev).toBe(1);
  });
});

describe("atlas loader: retry and failures", () => {
  test("concurrent ensures share one fetch; a failed fetch is retried by the next ensure", async () => {
    const { loader } = newLoader();
    net.fail.add("atlas-v2-national-index.json");
    loader.ensureNationalIndex();
    loader.ensureNationalIndex();
    await until(() => loader.get().nationalIndexFailed, "index failure");
    expect(net.log.filter((f) => f === "atlas-v2-national-index.json").length).toBe(1);
    // The retry clears the notice while it runs and, with no atlas yet, holds the file.
    loader.ensureNationalIndex();
    expect(loader.get().nationalIndexFailed).toBe(false);
    await settle();
    expect(net.log.filter((f) => f === "atlas-v2-national-index.json").length).toBe(2);
    expect(loader.get().nationalIndexFailed).toBe(false);
    expect(loader.get().nationalIndex).toBeNull();
  });

  test("a failed lengths fetch leaves the tables on their loading state; the next ensure loads both", async () => {
    const { loader } = newLoader();
    net.fail.add("atlas-v2-lengths.json");
    loader.start({ persistedIn: false, cityParam: () => null, onReady: () => {} });
    await until(() => loader.get().atlas !== null, "atlas");
    await until(() => net.log.includes("atlas-v2-lengths.json"), "lengths fetch");
    await settle();
    expect(loader.get().outTablesReady).toBe(false);
    expect(loader.get().loadError).toBeNull();
    expect(loader.get().atlas!.sec.cum).toBeNull();
    loader.ensureOutTables();
    await until(() => loader.get().outTablesReady, "out tables");
    expect(loader.get().atlas!.sec.cum).not.toBeNull();
  });

  test("a failed out-tables fetch leaves the map usable and the next ensure loads them", async () => {
    const { loader } = newLoader();
    net.fail.add("atlas-v2-out-tables.safetensors");
    loader.start({ persistedIn: false, cityParam: () => null, onReady: () => {} });
    await until(() => loader.get().atlas !== null, "atlas");
    await settle();
    expect(loader.get().outTablesReady).toBe(false);
    expect(loader.get().loadError).toBeNull();
    loader.ensureOutTables();
    await until(() => loader.get().outTablesReady, "out tables");
    expect(loader.get().dataRev).toBe(1);
  });

  test("national flows and trains: a failed fetch sets their notice, not the map error", async () => {
    const { loader } = newLoader();
    net.fail.add("atlas-v2-national.json");
    net.fail.add("atlas-v2-national-trains.json");
    loader.ensureNationalFlows();
    loader.ensureNationalTrains();
    await until(() => loader.get().nationalFlowsFailed && loader.get().nationalTrainsFailed, "national failures");
    expect(loader.get().loadError).toBeNull();
  });

  test("a wrong data format in a staged tables file is the map's load error", async () => {
    const { loader } = newLoader();
    net.override.set("atlas-v2-out-tables.safetensors", fmt999Tables());
    loader.ensureOutTables();
    await until(() => loader.get().loadError !== null, "load error");
    expect(loader.get().loadError).toContain("unsupported data format 999");
    expect(loader.get().outTablesReady).toBe(false);
    // A later good load of the same file clears its error.
    net.override.delete("atlas-v2-out-tables.safetensors");
    loader.ensureOutTables();
    await until(() => loader.get().loadError === null, "error cleared");
  });

  test("a national file that does not match the atlas only turns the flows off", async () => {
    const { loader } = newLoader();
    loader.start({ persistedIn: false, cityParam: () => null, onReady: () => {} });
    await until(() => loader.get().atlas !== null, "atlas");
    // A good header (the pack's own fmt) over one section too few.
    const fmt = (JSON.parse(new TextDecoder().decode(asset("atlas-v2-shared.json")!)) as { fmt: number }).fmt;
    const n = loader.get().atlas!.data.sections.length - 1;
    const bad = { fmt, total: new Array(n).fill(0), by_class: Array.from({ length: 8 }, () => new Array(n).fill(0)) };
    net.override.set("atlas-v2-national.json", new TextEncoder().encode(JSON.stringify(bad)));
    const errors: string[] = [];
    console.error = (m: string) => errors.push(m);
    loader.ensureNationalFlows();
    await until(() => loader.get().nationalFlowsFailed, "flows failure");
    expect(errors.join()).toContain("national flows do not match the shared sections");
    expect(loader.get().nationalFlows).toBeNull();
    expect(loader.get().loadError).toBeNull();
    // The dropped file is fetched again on the next ensure.
    net.override.delete("atlas-v2-national.json");
    loader.ensureNationalFlows();
    await until(() => loader.get().nationalFlows !== null, "flows");
    expect(loader.get().nationalFlowsFailed).toBe(false);
  });
});
