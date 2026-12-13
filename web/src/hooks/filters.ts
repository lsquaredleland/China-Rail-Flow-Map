import type { DistBinFilter, DurBinFilter } from "../types";

/* The departures / histogram filter state and its reducer. One list per
   filter: an empty list means "no filter". The histograms' click gestures
   map onto the actions: a plain click is `select*` (pick that one bar, or
   clear it when it is already the only one), a Ctrl / Cmd click is
   `toggle*` (add or remove that bar, kept sorted), and a Shift click
   builds the range itself and sends `set*`. */

export interface FilterState {
  classes: string[];
  hours: number[];
  distBins: DistBinFilter[];
  durBins: DurBinFilter[];
  trainCodes: string[];
}

export type FilterAction =
  | { type: "toggleClass"; cls: string }
  | { type: "removeClass"; cls: string }
  | { type: "setClasses"; classes: string[] }
  /** Drop the classes the current origin / city does not have. */
  | { type: "retainClasses"; available: ReadonlySet<string> }
  | { type: "setHours"; hours: number[] }
  | { type: "selectHour"; hour: number }
  | { type: "toggleHour"; hour: number }
  | { type: "setDistBins"; bins: DistBinFilter[] }
  /** The km/mi unit changed: distance bins are sized in the old unit, so they no longer apply. */
  | { type: "unitChanged" }
  | { type: "selectDistBin"; bin: DistBinFilter }
  | { type: "toggleDistBin"; bin: DistBinFilter }
  | { type: "setDurBins"; bins: DurBinFilter[] }
  | { type: "selectDurBin"; bin: DurBinFilter }
  | { type: "toggleDurBin"; bin: DurBinFilter }
  | { type: "setTrainCodes"; codes: string[] }
  | { type: "clearAll" };

export const emptyFilters = (): FilterState => ({ classes: [], hours: [], distBins: [], durBins: [], trainCodes: [] });

/** A plain click: that one bin, or none when it is already the only one. */
function selectBin<T extends { bin: number }>(list: T[], b: T): T[] {
  return list.length === 1 && list[0].bin === b.bin ? [] : [b];
}

/** A Ctrl / Cmd click: add the bin (sorted by index) or remove it. */
function toggleBin<T extends { bin: number }>(list: T[], b: T): T[] {
  return list.some((x) => x.bin === b.bin)
    ? list.filter((x) => x.bin !== b.bin)
    : [...list, b].sort((x, y) => x.bin - y.bin);
}

export function filtersReducer(s: FilterState, a: FilterAction): FilterState {
  switch (a.type) {
    case "toggleClass":
      return {
        ...s,
        classes: s.classes.includes(a.cls) ? s.classes.filter((c) => c !== a.cls) : [...s.classes, a.cls],
      };
    case "removeClass":
      return { ...s, classes: s.classes.filter((c) => c !== a.cls) };
    case "setClasses":
      return { ...s, classes: a.classes };
    case "retainClasses": {
      const next = s.classes.filter((c) => a.available.has(c));
      return next.length === s.classes.length ? s : { ...s, classes: next };
    }
    case "setHours":
      return { ...s, hours: a.hours };
    case "selectHour":
      return { ...s, hours: s.hours.length === 1 && s.hours[0] === a.hour ? [] : [a.hour] };
    case "toggleHour":
      return {
        ...s,
        hours: s.hours.includes(a.hour)
          ? s.hours.filter((h) => h !== a.hour)
          : [...s.hours, a.hour].sort((x, y) => x - y),
      };
    case "setDistBins":
      return { ...s, distBins: a.bins };
    case "unitChanged":
      return s.distBins.length === 0 ? s : { ...s, distBins: [] };
    case "selectDistBin":
      return { ...s, distBins: selectBin(s.distBins, a.bin) };
    case "toggleDistBin":
      return { ...s, distBins: toggleBin(s.distBins, a.bin) };
    case "setDurBins":
      return { ...s, durBins: a.bins };
    case "selectDurBin":
      return { ...s, durBins: selectBin(s.durBins, a.bin) };
    case "toggleDurBin":
      return { ...s, durBins: toggleBin(s.durBins, a.bin) };
    case "setTrainCodes":
      return { ...s, trainCodes: a.codes };
    case "clearAll":
      return emptyFilters();
  }
}
