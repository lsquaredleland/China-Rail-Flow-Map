// The filter reducer: every action, and the histograms' click semantics (a
// plain click selects one bar or clears it when it is the only one; a Ctrl /
// Cmd click adds or removes a bar, kept sorted; a Shift range is a `set*`).
import { describe, expect, test } from "bun:test";
import { emptyFilters, filtersReducer, type FilterAction, type FilterState } from "../src/hooks/filters";
import type { DistBinFilter } from "../src/types";

const run = (s: FilterState, ...actions: FilterAction[]) => actions.reduce(filtersReducer, s);
const bin = (b: number): DistBinFilter => ({ bin: b, nb: 10, size: 100, label: `${b * 100}–${(b + 1) * 100} km` });
const full = (): FilterState => ({
  classes: ["G", "D"],
  hours: [7, 8],
  distBins: [bin(1)],
  durBins: [{ bin: 2, nb: 24, size: 60, label: "2h–3h" }],
  trainCodes: ["G1"],
});

describe("filtersReducer: classes", () => {
  test("toggleClass adds a class at the end, then removes it", () => {
    const s = run(emptyFilters(), { type: "toggleClass", cls: "G" }, { type: "toggleClass", cls: "D" });
    expect(s.classes).toEqual(["G", "D"]);
    expect(run(s, { type: "toggleClass", cls: "G" }).classes).toEqual(["D"]);
  });
  test("removeClass drops a class and leaves the others", () => {
    expect(run(full(), { type: "removeClass", cls: "G" }).classes).toEqual(["D"]);
    expect(run(full(), { type: "removeClass", cls: "K" }).classes).toEqual(["G", "D"]);
  });
  test("setClasses replaces the list", () => {
    expect(run(full(), { type: "setClasses", classes: [] }).classes).toEqual([]);
    expect(run(emptyFilters(), { type: "setClasses", classes: ["Z"] }).classes).toEqual(["Z"]);
  });
  test("retainClasses drops unavailable classes and keeps the same state when nothing drops", () => {
    const s = full();
    expect(run(s, { type: "retainClasses", available: new Set(["D", "K"]) }).classes).toEqual(["D"]);
    expect(run(s, { type: "retainClasses", available: new Set(["G", "D"]) })).toBe(s);
  });
  test("class actions leave the other filters alone", () => {
    const s = run(full(), { type: "toggleClass", cls: "K" });
    expect({ ...s, classes: [] }).toEqual({ ...full(), classes: [] });
  });
});

describe("filtersReducer: hours", () => {
  test("selectHour (plain click) picks that one hour, replacing a multi-selection", () => {
    expect(run(emptyFilters(), { type: "selectHour", hour: 8 }).hours).toEqual([8]);
    expect(run(full(), { type: "selectHour", hour: 8 }).hours).toEqual([8]);
    expect(run(full(), { type: "selectHour", hour: 12 }).hours).toEqual([12]);
  });
  test("selectHour on the only selected hour clears it", () => {
    expect(run(emptyFilters(), { type: "selectHour", hour: 8 }, { type: "selectHour", hour: 8 }).hours).toEqual([]);
  });
  test("toggleHour (Ctrl / Cmd click) adds sorted, removes when present", () => {
    const s = run(emptyFilters(), { type: "toggleHour", hour: 9 }, { type: "toggleHour", hour: 3 });
    expect(s.hours).toEqual([3, 9]);
    expect(run(s, { type: "toggleHour", hour: 6 }).hours).toEqual([3, 6, 9]);
    expect(run(s, { type: "toggleHour", hour: 9 }).hours).toEqual([3]);
    expect(run(s, { type: "toggleHour", hour: 9 }, { type: "toggleHour", hour: 3 }).hours).toEqual([]);
  });
  test("setHours (Shift range, chip clear) replaces the list", () => {
    expect(run(full(), { type: "setHours", hours: [5, 6, 7] }).hours).toEqual([5, 6, 7]);
    expect(run(full(), { type: "setHours", hours: [] }).hours).toEqual([]);
  });
});

describe("filtersReducer: distance and duration bins", () => {
  test("unitChanged drops the distance bins (sized in the old unit) and nothing else", () => {
    const s = full();
    const after = run(s, { type: "unitChanged" });
    expect(after.distBins).toEqual([]);
    expect({ ...after, distBins: s.distBins }).toEqual(s);
    // nothing to drop: the same state object, so no re-render
    const none = { ...s, distBins: [] };
    expect(run(none, { type: "unitChanged" })).toBe(none);
  });
  test("selectDistBin picks one bin, or clears the only one (matched by index)", () => {
    expect(run(emptyFilters(), { type: "selectDistBin", bin: bin(3) }).distBins).toEqual([bin(3)]);
    expect(run(full(), { type: "selectDistBin", bin: bin(1) }).distBins).toEqual([]);
    const two = run(emptyFilters(), { type: "setDistBins", bins: [bin(1), bin(2)] });
    expect(run(two, { type: "selectDistBin", bin: bin(1) }).distBins).toEqual([bin(1)]);
  });
  test("toggleDistBin adds sorted by bin index, removes when present", () => {
    const s = run(emptyFilters(), { type: "toggleDistBin", bin: bin(4) }, { type: "toggleDistBin", bin: bin(2) });
    expect(s.distBins.map((b) => b.bin)).toEqual([2, 4]);
    expect(run(s, { type: "toggleDistBin", bin: bin(4) }).distBins).toEqual([bin(2)]);
  });
  test("setDistBins replaces the list", () => {
    expect(run(full(), { type: "setDistBins", bins: [] }).distBins).toEqual([]);
  });
  test("duration bins follow the same rules", () => {
    const d = (b: number) => ({ bin: b, nb: 24, size: 60, label: `${b}h–${b + 1}h` });
    let s = run(emptyFilters(), { type: "selectDurBin", bin: d(5) });
    expect(s.durBins).toEqual([d(5)]);
    expect(run(s, { type: "selectDurBin", bin: d(5) }).durBins).toEqual([]);
    s = run(s, { type: "toggleDurBin", bin: d(1) });
    expect(s.durBins.map((b) => b.bin)).toEqual([1, 5]);
    expect(run(s, { type: "toggleDurBin", bin: d(1) }).durBins).toEqual([d(5)]);
    expect(run(s, { type: "setDurBins", bins: [d(7)] }).durBins).toEqual([d(7)]);
  });
});

describe("filtersReducer: trains and clearing", () => {
  test("setTrainCodes replaces the selected trains", () => {
    expect(run(full(), { type: "setTrainCodes", codes: ["D2", "G3"] }).trainCodes).toEqual(["D2", "G3"]);
    expect(run(full(), { type: "setTrainCodes", codes: [] }).trainCodes).toEqual([]);
  });
  test("clearAll empties every filter", () => {
    expect(run(full(), { type: "clearAll" })).toEqual(emptyFilters());
  });
  test("the reducer never mutates its input", () => {
    const s = full();
    const snap = JSON.stringify(s);
    run(s, { type: "toggleHour", hour: 1 }, { type: "toggleDistBin", bin: bin(0) }, { type: "toggleClass", cls: "G" });
    expect(JSON.stringify(s)).toBe(snap);
  });
});
