// The staged data loader (src/atlasLoader.ts) driven directly, with fetch
// stubbed to serve the committed pack: load order, retry, failure notices.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { createAtlasLoader, type AtlasLoader, type AtlasState } from "../src/atlasLoader";
import type { DecodedAtlas } from "../src/types";
import { ASSETS } from "./fixture";
import { ALWAYS_PRELOAD_URLS, FULL_PHASE1_URLS, PHASE1_URLS } from "../src/phase1";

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
    whose next request is refused, `override` files served from given bytes,
    `hold(name)` holds that file's answers until the returned release runs. */
function stubFetch() {
  const log: string[] = [];
  const fail = new Set<string>();
  const override = new Map<string, Uint8Array>();
  const held = new Map<string, Promise<void>>();
  const hold = (name: string) => {
    let release = () => {};
    held.set(name, new Promise<void>((r) => (release = r)));
    return () => {
      held.delete(name);
      release();
    };
  };
  const orig = globalThis.fetch;
  globalThis.fetch = (async (input: string) => {
    const name = fileOf(input);
    if (input.endsWith(".br")) log.push(name);
    await held.get(name);
    if (fail.has(name)) {
      // Both the .br and the plain twin fail, then the file serves again.
      if (!input.endsWith(".br")) fail.delete(name);
      return Promise.reject(new Error("network down: " + name));
    }
    return Promise.resolve(respond(override.get(name) ?? asset(name)));
  }) as unknown as typeof fetch;
  return { log, fail, override, hold, restore: () => (globalThis.fetch = orig) };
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
  const states: AtlasState[] = [];
  const loader: AtlasLoader = createAtlasLoader({ atlasRef, onChange: (st) => states.push(st) });
  return { loader, atlasRef, states, changes: () => states.length };
}

const OUT_T = "atlas-v2-out-tables-2.safetensors";
const IN_T = "atlas-v2-in-tables-2.safetensors";
const TT = "atlas-v2-timetable.bin";
const LEN = "atlas-v2-lengths.json";
const NETWORK = "atlas-v2-network.safetensors";

/** A tables file whose header names an unsupported format. */
function fmt999Tables(): Uint8Array {
  const h = new TextEncoder().encode(
    JSON.stringify({ __metadata__: { format: "crfm-tables-2", pack: "out-tables", fmt: "999" } }),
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
    expect(s.outTablesFailed).toBe(false);
    expect(s.inTablesFailed).toBe(false);
    expect(s.lengthsReady).toBe(false);
    expect(s.dataRev).toBe(0);
    expect(s.nationalFlowsFailed).toBe(false);
    expect(s.nationalIndexFailed).toBe(false);
    expect(s.nationalTrainsFailed).toBe(false);
  });

  test("outbound: phase 1, then the timetable, the out tables and the lengths; inbound and national files wait", async () => {
    const { loader, atlasRef, states } = newLoader();
    let ready = -1;
    loader.start({ persistedIn: false, cityParam: () => null, onReady: (i) => (ready = i) });
    await until(() => loader.get().lengthsReady, "lengths");
    // The departures table was usable before the lengths were in.
    const first = states.find((st) => st.outTablesReady)!;
    expect(first.lengthsReady).toBe(false);
    const s = loader.get();
    expect(s.atlas).toBe(atlasRef.current);
    expect(s.atlas!.data.origins[ready].zh).toBe("广州");
    expect(s.schedulesData).not.toBeNull();
    expect(s.atlas!.schedules).toBe(s.schedulesData!.schedules);
    expect(s.dataRev).toBe(2);
    // Phase 1 asks for shared, out-map and the outline; phase 2 goes out after
    // it: the timetable first, then the tables, then the lengths.
    const phase1 = ["atlas-v2-out-map.bin", "atlas-v2-shared.safetensors", "china-outline.json"];
    expect(net.log.slice(0, 3).sort()).toEqual(phase1);
    // The page's preload hints for a visit without a starter (bundle.mjs: the
    // outline statically, shared + out-map from the pre-paint script) name
    // exactly these files. A starter visit's order is tested below.
    expect([...PHASE1_URLS].map(fileOf).sort()).toEqual(phase1);
    expect([...FULL_PHASE1_URLS, ...ALWAYS_PRELOAD_URLS].map(fileOf).sort()).toEqual(phase1);
    // The grey backdrop goes out right behind the first map, then phase 2.
    expect(net.log.slice(3)).toEqual([NETWORK, TT, OUT_T, LEN]);
    expect(s.network!.len.length).toBe(s.atlas!.data.network);
    await until(() => loader.get().outline !== null, "outline");
    // The throats and track lengths merged after the out tables.
    const at = s.atlas!;
    expect(at.sec.cum?.length).toBe(at.sec.len.length);
    expect(at.thr.len.length).toBeGreaterThan(0);
    expect(at.thr.cum?.length).toBe(at.thr.len.length);
    expect(at.data.throats.length).toBe(at.thr.len.length);
    expect(at.data.origins[ready].deps?.length).toBeGreaterThan(0);

    // The first flip to inbound: its map file, then its tables behind it
    // (the timetable is already in).
    loader.ensureInMap();
    expect(loader.get().inMapLoading).toBe(true);
    await until(() => loader.get().inTablesReady, "in tables");
    expect(net.log.slice(7)).toEqual(["atlas-v2-in-map.bin", IN_T]);
    expect(loader.get().inMapLoading).toBe(false);
    expect(loader.get().dataRev).toBe(4);

    // Re-ensuring merged files fetches nothing and keeps the data version.
    loader.ensureOutTables();
    loader.ensureInMap();
    await settle();
    expect(net.log.length).toBe(9);
    expect(loader.get().dataRev).toBe(4);
    expect(net.log.some((f) => f.includes("national"))).toBe(false);
    expect(net.log).not.toContain("atlas-v2-schedules.json");
  });

  test("persisted inbound: in-map in phase 1, the timetable and its tables chained, out tables not asked for", async () => {
    const { loader } = newLoader();
    let ready = -1;
    loader.start({ persistedIn: true, cityParam: () => "Beijing", onReady: (i) => (ready = i) });
    await until(() => loader.get().inTablesReady, "in tables");
    expect(loader.get().atlas!.data.origins[ready].en).toBe("Beijing");
    expect(net.log).toContain("atlas-v2-in-map.bin");
    expect(net.log.indexOf(TT)).toBeGreaterThan(net.log.indexOf("atlas-v2-in-map.bin"));
    expect(net.log.indexOf(IN_T)).toBeGreaterThan(net.log.indexOf(TT));
    expect(net.log).not.toContain(OUT_T);
    expect(net.log).not.toContain(LEN);
    expect(loader.get().outTablesReady).toBe(false);
    expect(loader.get().schedulesData).not.toBeNull();
    expect(loader.get().dataRev).toBe(2);
    const at = loader.get().atlas!;
    expect(at.sec.cum).toBeNull();
    expect(at.thr.len.length).toBe(0); // the throats wait for the lengths file
  });

  test("a staged file that beats the atlas merges in when phase 1 lands", async () => {
    const { loader } = newLoader();
    loader.ensureOutTables(); // a direction flip during phase 1
    loader.start({ persistedIn: false, cityParam: () => null, onReady: () => {} });
    await until(() => loader.get().lengthsReady, "out tables and lengths");
    await settle();
    // Asked for once, though both the flip and phase 2 wanted it.
    expect(net.log.filter((f) => f === OUT_T).length).toBe(1);
    expect(net.log.filter((f) => f === TT).length).toBe(1);
    expect(loader.get().dataRev).toBe(2);
  });
});

describe("atlas loader: retry and failures", () => {
  test("concurrent ensures share one fetch; a failed fetch is retried by the next ensure", async () => {
    const { loader } = newLoader();
    net.fail.add("atlas-v2-national-index.bin");
    loader.ensureNationalIndex();
    loader.ensureNationalIndex();
    await until(() => loader.get().nationalIndexFailed, "index failure");
    expect(net.log.filter((f) => f === "atlas-v2-national-index.bin").length).toBe(1);
    // The retry clears the notice while it runs and, with no atlas yet, holds the file.
    loader.ensureNationalIndex();
    expect(loader.get().nationalIndexFailed).toBe(false);
    await settle();
    expect(net.log.filter((f) => f === "atlas-v2-national-index.bin").length).toBe(2);
    expect(loader.get().nationalIndexFailed).toBe(false);
    expect(loader.get().nationalIndex).toBeNull();
  });

  test("a failed lengths fetch leaves the tables usable and says so; Retry loads the lengths", async () => {
    const { loader } = newLoader();
    net.fail.add(LEN);
    loader.start({ persistedIn: false, cityParam: () => null, onReady: () => {} });
    await until(() => loader.get().lengthsFailed, "lengths failure");
    expect(loader.get().outTablesReady).toBe(true);
    expect(loader.get().lengthsReady).toBe(false);
    expect(loader.get().loadError).toBeNull();
    expect(loader.get().atlas!.sec.cum).toBeNull();
    loader.retryTables();
    expect(loader.get().lengthsFailed).toBe(false);
    await until(() => loader.get().lengthsReady, "lengths");
    expect(loader.get().atlas!.sec.cum).not.toBeNull();
  });

  test("a failed out-tables fetch leaves the map usable, says so, and Retry loads them", async () => {
    const { loader } = newLoader();
    net.fail.add(OUT_T);
    loader.start({ persistedIn: false, cityParam: () => null, onReady: () => {} });
    await until(() => loader.get().outTablesFailed, "tables failure");
    expect(loader.get().atlas).not.toBeNull();
    expect(loader.get().outTablesReady).toBe(false);
    expect(loader.get().loadError).toBeNull();
    // The lengths wait for the tables.
    expect(net.log).not.toContain(LEN);
    loader.retryTables();
    expect(loader.get().outTablesFailed).toBe(false);
    await until(() => loader.get().outTablesReady && loader.get().lengthsReady, "out tables and lengths");
    expect(loader.get().dataRev).toBe(2);
  });

  test("a failed timetable fetch fails both directions' tables (never an endless wait); Retry loads it", async () => {
    const { loader } = newLoader();
    net.fail.add(TT);
    loader.start({ persistedIn: false, cityParam: () => null, onReady: () => {} });
    await until(() => loader.get().outTablesFailed, "tables failure");
    expect(loader.get().loadError).toBeNull();
    expect(loader.get().schedulesData).toBeNull();
    // The inbound flip: its map paints, its tables fail the same way.
    net.fail.add(TT);
    loader.ensureInMap();
    await until(() => loader.get().inTablesFailed, "in tables failure");
    expect(loader.get().inMapLoading).toBe(false);
    loader.retryTables();
    await until(() => loader.get().outTablesReady && loader.get().inTablesReady, "both tables");
    expect(loader.get().schedulesData).not.toBeNull();
    expect(net.log.filter((f) => f === TT).length).toBe(3);
  });

  test("national flows and trains: a failed fetch sets their notice, not the map error", async () => {
    const { loader } = newLoader();
    net.fail.add("atlas-v2-national.json");
    net.fail.add("atlas-v2-national-trains.bin");
    loader.ensureNationalFlows();
    loader.ensureNationalTrains();
    await until(() => loader.get().nationalFlowsFailed && loader.get().nationalTrainsFailed, "national failures");
    expect(loader.get().loadError).toBeNull();
  });

  test("national flow entries that failed are fetched again, and their notice clears", async () => {
    const { loader } = newLoader();
    const ENTRIES = "atlas-v2-national-entries.bin";
    net.fail.add(ENTRIES);
    loader.start({ persistedIn: false, cityParam: () => null, onReady: () => {} });
    loader.ensureNationalIndex();
    loader.ensureNationalFlows();
    loader.ensureNationalEntries();
    await until(() => loader.get().nationalFlowsFailed && loader.get().nationalFlows !== null, "entries failure");
    // What Retry asks for (useNationalMode retryNatLoad): the totals are in already.
    loader.ensureNationalFlows();
    expect(loader.get().nationalFlowsFailed).toBe(true);
    loader.ensureNationalEntries();
    await until(() => loader.get().nationalEntries !== null, "entries");
    expect(loader.get().nationalFlowsFailed).toBe(false);
  });

  test("a wrong data format in a staged tables file is the map's load error", async () => {
    const { loader } = newLoader();
    net.override.set(OUT_T, fmt999Tables());
    loader.start({ persistedIn: false, cityParam: () => null, onReady: () => {} });
    await until(() => loader.get().loadError !== null, "load error");
    expect(loader.get().loadError).toContain("unsupported data format 999");
    expect(loader.get().outTablesReady).toBe(false);
    expect(loader.get().outTablesFailed).toBe(true);
    // A later good load of the same file clears its error.
    net.override.delete(OUT_T);
    loader.retryTables();
    await until(() => loader.get().loadError === null, "error cleared");
    await until(() => loader.get().outTablesReady, "out tables");
  });

  test("a timetable that does not decode is the map's load error, naming the file", async () => {
    const { loader } = newLoader();
    const tt = asset(TT)!;
    net.override.set(TT, tt.subarray(0, tt.length - 1));
    loader.start({ persistedIn: false, cityParam: () => null, onReady: () => {} });
    await until(() => loader.get().loadError !== null, "load error");
    expect(loader.get().loadError).toMatch(/atlas-v2-timetable\.bin: .*rebuild the data pack/);
    expect(loader.get().outTablesFailed).toBe(true);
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

/* ---------- a national visit holds the out tables back ---------- */
const NAT_IX = "atlas-v2-national-index.bin";

describe("atlas loader: a national visit holds the out tables until the national index", () => {
  test("the index lands first (decoded from its compact file), then the tables; entries follow the index", async () => {
    const { loader } = newLoader();
    const releaseIx = net.hold(NAT_IX);
    loader.start({ persistedIn: false, national: true, cityParam: () => null, onReady: () => {} });
    loader.ensureNationalIndex();
    await until(() => loader.get().atlas !== null, "atlas");
    await settle();
    expect(net.log).not.toContain(OUT_T);
    releaseIx();
    await until(() => loader.get().nationalIndex !== null, "national index");
    const ix = loader.get().nationalIndex!;
    expect(ix.n_train).toBe(loader.get().atlas!.data.train_table.length);
    expect(ix.secOff[ix.n_train]).toBe(ix.secs.length);
    await until(() => loader.get().outTablesReady, "out tables after the index");
    loader.ensureNationalEntries();
    await until(() => loader.get().nationalEntries !== null, "national entries");
    expect(loader.get().nationalEntries!.ticks.length).toBe(8);
  });

  test("the index fails to load: the held tables load", async () => {
    const { loader } = newLoader();
    net.fail.add(NAT_IX);
    loader.start({ persistedIn: false, national: true, cityParam: () => null, onReady: () => {} });
    loader.ensureNationalIndex();
    await until(() => loader.get().nationalIndexFailed, "index failure");
    await until(() => loader.get().outTablesReady, "out tables after the failure");
    expect(loader.get().nationalIndex).toBeNull();
  });

  test("national mode left before the index lands: the held tables load", async () => {
    const { loader } = newLoader();
    const releaseIx = net.hold(NAT_IX);
    loader.start({ persistedIn: false, national: true, cityParam: () => null, onReady: () => {} });
    loader.ensureNationalIndex();
    await until(() => loader.get().atlas !== null, "atlas");
    await settle();
    expect(net.log).not.toContain(OUT_T);
    loader.releaseOutTables();
    await until(() => loader.get().outTablesReady, "out tables");
    releaseIx();
  });

  test("failed full files behind a starter, then Retry: the tables are held for the index, and load after it", async () => {
    const { loader } = newLoader();
    net.fail.add("atlas-v2-shared.safetensors");
    const releaseIx = net.hold(NAT_IX);
    loader.start({ persistedIn: false, national: true, cityParam: () => null, onReady: () => {}, starter: GZ_STARTER });
    loader.ensureNationalIndex();
    await until(() => loader.get().fullFailed, "full failure");
    loader.retryFull();
    await until(() => !loader.get().fullPending, "full atlas after retry");
    await settle();
    expect(net.log).not.toContain(OUT_T);
    releaseIx();
    await until(() => loader.get().outTablesReady, "out tables after the index");
  });

  test("failed full files behind a starter, national mode left, then Retry: the tables load without waiting", async () => {
    const { loader } = newLoader();
    net.fail.add("atlas-v2-shared.safetensors");
    const releaseIx = net.hold(NAT_IX);
    loader.start({ persistedIn: false, national: true, cityParam: () => null, onReady: () => {}, starter: GZ_STARTER });
    loader.ensureNationalIndex();
    await until(() => loader.get().fullFailed, "full failure");
    loader.releaseOutTables();
    loader.retryFull();
    await until(() => loader.get().outTablesReady, "out tables after retry");
    expect(loader.get().nationalIndex).toBeNull();
    releaseIx();
  });
});

/* ---------- starter files (src/starter.ts) ---------- */

const GZ_STARTER = { zh: "广州", en: "Guangzhou", url: "assets/atlas-v2-starter-guangzhou.safetensors" };
const STARTER_FILE = "atlas-v2-starter-guangzhou.safetensors";
const FULL = ["atlas-v2-out-map.bin", "atlas-v2-shared.safetensors"];

/** A second city's starter, as a fixture (no second city ships): a starter
    container (docs/PACK_FORMAT.md "Starter files") around the full compact
    shared and out-map files, with 北京 as its origin. */
function beijingStarter(): Uint8Array {
  const outMap = JSON.parse(new TextDecoder().decode(asset("atlas-v2-out-map.json")!));
  const i = outMap.origins.findIndex((o: { zh: string }) => o.zh === "北京");
  const parts: [string, Uint8Array][] = [
    ["shared", asset("atlas-v2-shared.safetensors")!],
    ["out_map", asset("atlas-v2-out-map.bin")!],
  ];
  const header: Record<string, unknown> = {
    __metadata__: { format: "crfm-starter-1", fmt: String(outMap.fmt), origin: String(i), zh: "北京", en: "Beijing" },
  };
  let at = 0;
  for (const [name, b] of parts) {
    header[name] = { dtype: "U8", shape: [b.length], data_offsets: [at, at + b.length] };
    at += b.length;
  }
  const h = new TextEncoder().encode(JSON.stringify(header));
  const out = new Uint8Array(8 + h.length + at);
  new DataView(out.buffer).setUint32(0, h.length, true);
  out.set(h, 8);
  let p = 8 + h.length;
  for (const [, b] of parts) {
    out.set(b, p);
    p += b.length;
  }
  return out;
}

describe("atlas loader: starter first, then the full files swapped in whole", () => {
  test("load order: starter (+ outline), then shared + out-map, then phase 2; one onReady", async () => {
    const { loader, atlasRef, states } = newLoader();
    const ready: number[] = [];
    const release = net.hold("atlas-v2-shared.safetensors");
    loader.start({ persistedIn: false, cityParam: () => null, onReady: (i) => ready.push(i), starter: GZ_STARTER });
    await until(() => loader.get().fullPending, "starter atlas");
    const starter = loader.get().atlas!;
    expect(atlasRef.current).toBe(starter);
    release();
    expect(ready).toEqual([starter.data.origins.findIndex((o) => o.zh === "广州")]);
    // Header figures: the same as the full files give.
    expect(starter.data.train_table.length).toBeGreaterThan(10000);
    await until(() => loader.get().outTablesReady, "out tables");
    const s = loader.get();
    expect(s.fullPending).toBe(false);
    expect(s.atlas).not.toBe(starter);
    expect(s.atlas!.data.train_table.length).toBe(starter.data.train_table.length);
    expect(s.atlas!.data.origins[ready[0]].outbound).toBe(starter.data.origins[ready[0]].outbound);
    expect(ready.length).toBe(1);
    // Published atlases: the starter's (pending), then the full one, never back.
    const atlases = states.filter((x, i) => x.atlas && x.atlas !== states[i - 1]?.atlas);
    expect(atlases.map((x) => [x.atlas === starter, x.fullPending])).toEqual([
      [true, true],
      [false, false],
    ]);
    // The starter (and the outline beside it), the grey backdrop, the full files, then phase 2.
    expect(net.log.slice(0, 2).sort()).toEqual([STARTER_FILE, "china-outline.json"].sort());
    expect(net.log[2]).toBe(NETWORK);
    expect(net.log.slice(3, 5).sort()).toEqual(FULL);
    expect(net.log.slice(5)).toEqual([TT, OUT_T, LEN]);
    // The backdrop came once, over the starter map, and the swap kept it.
    const nets = states.filter((x, i) => x.network && x.network !== states[i - 1]?.network);
    expect(nets.map((x) => [x.atlas === starter, x.network === s.network])).toEqual([[true, true]]);
    // Nothing merged into the starter atlas: the tables went into the full one.
    expect(starter.data.origins[ready[0]].deps).toBeUndefined();
    expect(s.atlas!.data.origins[ready[0]].deps?.length).toBeGreaterThan(0);
  });

  test("a file asked for behind the starter waits and merges into the full atlas; schedules wait too", async () => {
    const { loader } = newLoader();
    const release = net.hold("atlas-v2-shared.safetensors");
    loader.start({ persistedIn: false, cityParam: () => null, onReady: () => {}, starter: GZ_STARTER });
    await until(() => loader.get().fullPending, "starter atlas");
    const starter = loader.get().atlas!;
    loader.ensureInMap(); // an inbound flip behind the starter map
    loader.ensureSchedules();
    expect(loader.get().inMapLoading).toBe(true);
    await until(() => net.log.includes("atlas-v2-in-map.bin"), "in-map fetch");
    await settle();
    await settle();
    // Landed, but held for the full atlas: nothing reads the starter's placeholders.
    expect(loader.get().fullPending).toBe(true);
    expect(loader.get().schedulesData).toBeNull();
    expect(loader.get().inMapLoading).toBe(true);
    release();
    await until(() => loader.get().inTablesReady, "in tables");
    expect(loader.get().inMapLoading).toBe(false);
    expect(loader.get().schedulesData).not.toBeNull();
    expect(starter.data.origins[0].srcs).toBeUndefined();
    expect(loader.get().atlas!.data.origins[0].srcs).toBeDefined();
  });

  test("a failed backdrop holds nothing up and is asked for again with the full atlas", async () => {
    const { loader } = newLoader();
    net.fail.add(NETWORK);
    loader.start({ persistedIn: false, cityParam: () => null, onReady: () => {}, starter: GZ_STARTER });
    await until(() => loader.get().outTablesReady && !!loader.get().network, "tables and backdrop");
    expect(loader.get().loadError).toBeNull();
    expect(net.log.filter((f) => f === NETWORK).length).toBe(2);
  });

  test("a backdrop request that hangs holds the full files for a few seconds only", async () => {
    const { loader } = newLoader();
    const release = net.hold(NETWORK);
    loader.start({ persistedIn: false, cityParam: () => null, onReady: () => {}, starter: GZ_STARTER });
    await until(() => loader.get().fullPending, "starter atlas");
    await settle();
    expect(net.log).not.toContain("atlas-v2-shared.safetensors");
    await until(() => loader.get().outTablesReady, "full atlas and tables without the backdrop");
    expect(loader.get().network).toBeNull();
    release();
    await until(() => !!loader.get().network, "the late backdrop");
    expect(net.log.filter((f) => f === NETWORK).length).toBe(1);
  }, 20000);

  test("a failed starter: the full files load as without one", async () => {
    const { loader } = newLoader();
    net.fail.add(STARTER_FILE);
    const ready: number[] = [];
    loader.start({ persistedIn: false, cityParam: () => null, onReady: (i) => ready.push(i), starter: GZ_STARTER });
    await until(() => loader.get().outTablesReady, "out tables");
    expect(loader.get().fullPending).toBe(false);
    expect(loader.get().fullFailed).toBe(false);
    expect(loader.get().loadError).toBeNull();
    expect(ready.length).toBe(1);
    expect(loader.get().atlas!.data.origins[ready[0]].zh).toBe("广州");
    expect(net.log).toContain("atlas-v2-shared.safetensors");
  });

  test("failed full files behind a starter: the starter map stays, with Retry", async () => {
    const { loader } = newLoader();
    net.fail.add("atlas-v2-shared.safetensors");
    loader.start({ persistedIn: false, cityParam: () => null, onReady: () => {}, starter: GZ_STARTER });
    await until(() => loader.get().fullFailed, "full failure");
    const s = loader.get();
    expect(s.fullPending).toBe(true);
    expect(s.loadError).toBeNull();
    expect(s.atlas!.data.train_table[0].code).toBe(""); // still the starter
    expect(net.log).not.toContain(OUT_T);
    loader.retryFull();
    expect(loader.get().fullFailed).toBe(false);
    await until(() => loader.get().outTablesReady, "out tables after retry");
    expect(loader.get().fullPending).toBe(false);
    expect(loader.get().atlas!.data.train_table[0].code).not.toBe("");
  });

  test("a second city: ?city= picks its starter, which draws that city first", async () => {
    const { loader } = newLoader();
    net.override.set("atlas-v2-starter-beijing.safetensors", beijingStarter());
    const release = net.hold("atlas-v2-shared.safetensors");
    const ready: number[] = [];
    const starter = { zh: "北京", en: "Beijing", url: "assets/atlas-v2-starter-beijing.safetensors" };
    loader.start({ persistedIn: false, cityParam: () => "Beijing", onReady: (i) => ready.push(i), starter });
    await until(() => loader.get().fullPending, "starter atlas");
    expect(loader.get().atlas!.data.origins[ready[0]].zh).toBe("北京");
    expect(net.log.slice(0, 2)).toContain("atlas-v2-starter-beijing.safetensors");
    release();
    await until(() => !loader.get().fullPending, "full atlas");
    expect(ready.length).toBe(1);
    expect(loader.get().atlas!.data.origins[ready[0]].zh).toBe("北京");
  });
});
