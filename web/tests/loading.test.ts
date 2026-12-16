// The map's and the animation bar's waiting states (src/lib/loading.ts).
import { describe, expect, test } from "bun:test";
import { mapWaitNote, timelineWaiting, trainsLoadError, type WaitInput } from "../src/lib/loading";

const base: WaitInput = {
  national: false,
  direction: "out",
  timelineOpen: false,
  isolated: false,
  outTablesReady: false,
  lengthsReady: false,
  outTablesFailed: false,
  lengthsFailed: false,
  natFlowsOn: false,
  nationalFlowsLoaded: false,
  nationalFlowsFailed: false,
  nationalTrainsLoaded: false,
  nationalTrainsFailed: false,
};

describe("origin view", () => {
  test("nothing asked for: no wait, whatever is loaded", () => {
    expect(mapWaitNote(base)).toBeNull();
    expect(timelineWaiting(base)).toBe(false);
  });
  test("the animation opened before the out tables and the lengths waits until both land", () => {
    const i = { ...base, timelineOpen: true };
    expect(mapWaitNote(i)).toBe("Loading the trains…");
    expect(timelineWaiting(i)).toBe(true);
    // The tables alone (the departures table is usable) are not enough.
    expect(timelineWaiting({ ...i, outTablesReady: true })).toBe(true);
    expect(mapWaitNote({ ...i, outTablesReady: true, lengthsReady: true })).toBeNull();
    expect(timelineWaiting({ ...i, outTablesReady: true, lengthsReady: true })).toBe(false);
  });
  test("an isolated train (e.g. from the URL) waits for the out tables and the lengths", () => {
    expect(mapWaitNote({ ...base, isolated: true })).toBe("Loading the trains…");
    expect(mapWaitNote({ ...base, isolated: true, outTablesReady: true })).toBe("Loading the trains…");
    expect(mapWaitNote({ ...base, isolated: true, outTablesReady: true, lengthsReady: true })).toBeNull();
  });
  test("a failed timetable, tables or lengths load is an error with Retry, never a wait", () => {
    const i = { ...base, timelineOpen: true };
    for (const f of [{ outTablesFailed: true }, { outTablesReady: true, lengthsFailed: true }]) {
      expect(timelineWaiting({ ...i, ...f })).toBe(false);
      expect(mapWaitNote({ ...i, ...f })).toBeNull();
      expect(trainsLoadError({ ...i, ...f })).toBe("The train data could not be loaded.");
    }
    // Not asked for (no animation, no isolated train), or inbound: no error on the map.
    expect(trainsLoadError({ ...base, outTablesFailed: true })).toBeNull();
    expect(trainsLoadError({ ...i, direction: "in", outTablesFailed: true })).toBeNull();
    expect(trainsLoadError(i)).toBeNull();
  });
  test("inbound has no animation: nothing to wait for on the map", () => {
    const i = { ...base, direction: "in" as const, timelineOpen: true, isolated: true };
    expect(mapWaitNote(i)).toBeNull();
    expect(timelineWaiting(i)).toBe(false);
  });
});

describe("national view", () => {
  const nat = { ...base, national: true };
  test("flows on: waits for the flows file", () => {
    expect(mapWaitNote({ ...nat, natFlowsOn: true })).toBe("Loading the national flows…");
    expect(mapWaitNote({ ...nat, natFlowsOn: true, nationalFlowsLoaded: true })).toBeNull();
  });
  test("animation or isolation: waits for the national trains (with the lengths)", () => {
    const i = { ...nat, timelineOpen: true };
    expect(mapWaitNote(i)).toBe("Loading the national trains…");
    expect(timelineWaiting(i)).toBe(true);
    expect(mapWaitNote({ ...nat, isolated: true })).toBe("Loading the national trains…");
    expect(mapWaitNote({ ...i, nationalTrainsLoaded: true })).toBeNull();
    expect(timelineWaiting({ ...i, nationalTrainsLoaded: true })).toBe(false);
    // the out tables do not matter in national mode
    expect(timelineWaiting({ ...i, outTablesReady: true })).toBe(true);
  });
  test("both at once", () => {
    expect(mapWaitNote({ ...nat, timelineOpen: true, natFlowsOn: true })).toBe(
      "Loading the national trains and flows…",
    );
  });
  test("a failed file is not a wait (its notice says so)", () => {
    const i = { ...nat, timelineOpen: true, natFlowsOn: true, nationalTrainsFailed: true, nationalFlowsFailed: true };
    expect(mapWaitNote(i)).toBeNull();
    expect(timelineWaiting(i)).toBe(false);
  });
});
