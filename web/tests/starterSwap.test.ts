// The starter-to-full swap keeps the user's state (docs/PACK_FORMAT.md
// "Starter files"): it is not an origin switch. The loader calls onReady once
// and keeps the origin's index (useAtlasData.test.tsx); here, the pieces of the
// view that key on the origin. No DOM test environment, so the effects are
// pinned by their source, as in originReset.test.tsx; the browser check is
// the swap screencast in the PR.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mapWaitNote, timelineWaiting } from "../src/lib/loading";
import type { WaitInput } from "../src/lib/loading";

const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");

describe("the swap is not an origin switch", () => {
  test("MapHost tells origins apart by city, not by object (camera, hover, no fade)", () => {
    expect(src("components/MapHost.tsx")).toMatch(/props\.cur\.o\.zh === curRef\.current\.o\.zh/);
  });

  test("the selection clears on an origin index change only (the swap keeps the index)", () => {
    expect(src("App.tsx")).toMatch(/useEffect\(\(\) => \{\s*clearOriginSelection\([^)]*\);\s*\}, \[originIdx\b/);
  });

  test("the pinned destination follows rebuilds by city index", () => {
    expect(src("hooks/useSelection.ts")).toMatch(/list\.find\(\(c\) => c\.idx === panelCity\.idx\)/);
  });

  test("origin switches behind a starter wait (picker, URL, destination double-click)", () => {
    const app = src("App.tsx");
    expect(app).toMatch(/onCityFromUrl: \(idx\) => \{\s*if \(deferral\.defer\(idx\)\) return;/);
    expect(app).toMatch(/const selectOrigin = \(idx: number\) => \{\s*if \(deferral\.defer\(idx\)\) return;/);
    expect(app).toMatch(/if \(fullPending\) return;/);
    expect(app).toMatch(/originsWaiting=\{fullPending\}/);
  });
});

describe("what waits behind a starter map", () => {
  const base: WaitInput = {
    national: false,
    direction: "out",
    timelineOpen: true,
    isolated: false,
    outTablesReady: false,
    lengthsReady: false,
    outTablesFailed: false,
    lengthsFailed: false,
    natFlowsOn: true,
    nationalFlowsLoaded: false,
    nationalFlowsFailed: false,
    nationalTrainsLoaded: false,
    nationalTrainsFailed: false,
  };
  test("the map says every city is loading, and the animation waits", () => {
    expect(mapWaitNote({ ...base, fullPending: true })).toBe("Loading every city…");
    expect(mapWaitNote({ ...base, fullPending: true, timelineOpen: false })).toBe("Loading every city…");
    expect(timelineWaiting({ ...base, fullPending: true })).toBe(true);
    // National mode behind a starter waits for its own files, as it always does.
    expect(mapWaitNote({ ...base, fullPending: true, national: true })).toBe("Loading the national trains and flows…");
    expect(mapWaitNote({ ...base, fullPending: false })).toBe("Loading the trains…");
  });
});
