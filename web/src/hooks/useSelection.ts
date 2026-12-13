import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Dispatch, RefObject } from "react";
import type { CityPointVM, DestVM, Direction, DistUnit, OriginVM, SrcVM } from "../types";
import { FLOW_CLASSES, filterOrigin } from "../lib";
import type { MapApi } from "../components/MapHost";
import { emptyFilters, filtersReducer } from "./filters";
import type { FilterAction } from "./filters";

/* Selection state: the selected / isolated train, the class + histogram
   filters, and the pinned city panel. */

/** What a new origin clears: the selected / isolated train and the selected
    destination belong to the previous origin (filters reset separately). */
export function clearOriginSelection(s: {
  setSelectedTrainCode: (c: string | null) => void;
  setIsolatedTrainCode: (c: string | null) => void;
  setPanelCity: (c: null) => void;
}): void {
  s.setSelectedTrainCode(null);
  s.setIsolatedTrainCode(null);
  s.setPanelCity(null);
}

export function useTrainSelection() {
  const [selectedTrainCode, setSelectedTrainCode] = useState<string | null>(null);
  const [isolatedTrainCode, setIsolatedTrainCode] = useState<string | null>(null);
  return {
    selectedTrainCode,
    setSelectedTrainCode,
    isolatedTrainCode,
    setIsolatedTrainCode,
  };
}

/* Class and histogram filters: one `FilterState` behind a reducer
   (./filters). `hours` / `distBins` / `durBins` are the lists the map and
   filter bar read; `viewCur` is the current origin with the filters applied. */
export function useFilters(cur: OriginVM | null, distUnit: DistUnit) {
  const [filters, dispatch] = useReducer(filtersReducer, undefined, emptyFilters);
  const { classes, hours, distBins, durBins, trainCodes } = filters;

  const viewCur: OriginVM | null = useMemo(
    () => (cur ? filterOrigin(cur, { classes, hours, distBins, durBins, trainCodes, unit: distUnit }) : null),
    [cur, classes, hours, distBins, durBins, trainCodes, distUnit],
  );

  const hasHistFilter = hours.length > 0 || distBins.length > 0 || durBins.length > 0 || trainCodes.length > 0;

  return { filters, dispatch, hours, distBins, durBins, viewCur, hasHistFilter };
}

/* The pinned city panel (destinations outbound, sources inbound). Pinning
   a city also filters the table below the map to it; the filter lives
   exactly as long as the panel does. Also derives which train classes the
   current origin / pinned city actually has. */
export function useCityPanel({
  cur,
  viewCur,
  direction,
  outTablesReady,
  inTablesReady,
  dispatchFilters,
  mapRef,
  national = false,
}: {
  cur: OriginVM | null;
  viewCur: OriginVM | null;
  direction: Direction;
  outTablesReady: boolean;
  inTablesReady: boolean;
  dispatchFilters: Dispatch<FilterAction>;
  mapRef: RefObject<MapApi | null>;
  national?: boolean | undefined;
}) {
  const [panelCity, setPanelCity] = useState<CityPointVM | null>(null);

  const availableClasses: Set<string> = useMemo(() => {
    // National mode: the filter drives the national flows, which carry every
    // class; leaving it drops what the origin does not have (effect below).
    if (!cur || national) return new Set(FLOW_CLASSES);

    const originClasses = new Set<string>();
    const flows = direction === "out" ? cur.flows : cur.inFlows;
    for (const f of flows) {
      for (let i = 0; i < FLOW_CLASSES.length; i++) {
        if (f.byClass[i] > 0) originClasses.add(FLOW_CLASSES[i]);
      }
    }
    if (direction === "out" && outTablesReady && cur.deps) {
      for (const d of cur.deps) {
        originClasses.add(FLOW_CLASSES[d.ci]);
      }
    } else if (direction === "in" && inTablesReady && cur.arrs) {
      for (const a of cur.arrs) {
        originClasses.add(FLOW_CLASSES[a.ci]);
      }
    }

    if (panelCity) {
      const baseList: CityPointVM[] = direction === "out" ? cur.dests : cur.srcs;
      const baseCity = baseList.find((c) => c.idx === panelCity.idx);
      if (direction === "out" && outTablesReady && baseCity) {
        const set = new Set<string>();
        for (const c of (baseCity as DestVM).calls) {
          if (c.dep) set.add(FLOW_CLASSES[c.dep.ci]);
        }
        return set;
      } else if (direction === "in" && inTablesReady && baseCity) {
        const set = new Set<string>();
        for (const c of (baseCity as SrcVM).inCalls) {
          if (c.arr) set.add(FLOW_CLASSES[c.arr.ci]);
        }
        return set;
      }
      return originClasses;
    }

    return originClasses;
  }, [cur, direction, panelCity, outTablesReady, inTablesReady, national]);

  // A class that the new origin / city does not have drops out of the filter.
  useEffect(() => {
    dispatchFilters({ type: "retainClasses", available: availableClasses });
  }, [availableClasses, dispatchFilters]);

  /* ---------- pinned city follows view-model rebuilds ---------- */
  // Pinning a city keeps that city's view-model object; when a staged
  // merge or class filter rebuilds the current origin, re-point the pin
  // at the fresh object for the same city.
  useEffect(() => {
    if (!viewCur || !panelCity) return;
    const list: CityPointVM[] = direction === "out" ? viewCur.dests : viewCur.srcs;
    const fresh = list.find((c) => c.idx === panelCity.idx);
    if (fresh) {
      if (fresh !== panelCity) setPanelCity(fresh);
    } else if (cur && panelCity.trains !== 0) {
      const baseList: CityPointVM[] = direction === "out" ? cur.dests : cur.srcs;
      const base = baseList.find((c) => c.idx === panelCity.idx);
      if (base) {
        setPanelCity(
          direction === "out"
            ? ({
                ...(base as DestVM),
                trains: 0,
                fast: 0,
                endpoint: 0,
                terminating: 0,
                calls: [],
              } as CityPointVM)
            : ({
                ...(base as SrcVM),
                trains: 0,
                fast: 0,
                endpoint: 0,
                originating: 0,
                inCalls: [],
              } as CityPointVM),
        );
      }
    }
  }, [viewCur, cur, panelCity, direction]);

  const closePanel = useCallback(() => {
    setPanelCity(null);
    if (mapRef.current) mapRef.current.clearStationHover();
  }, [mapRef]);

  // Esc dismisses the city panel (and its table filter).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && panelCity) closePanel();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [panelCity, closePanel]);

  return { panelCity, setPanelCity, availableClasses, closePanel };
}
