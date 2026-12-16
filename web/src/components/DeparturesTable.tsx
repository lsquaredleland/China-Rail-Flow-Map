import { useEffect, useMemo, useRef, useState, type Dispatch, type MouseEvent } from "react";
import type { DecodedAtlas, CityPointVM, Direction, DistUnit, OriginVM } from "../types";
import { FLOW_CLASSES, asDest, asSrc, selectNatRows, sortNatRows } from "../lib";
import type { HistRow, NatSortKey } from "../lib";
import type { FilterAction, FilterState } from "../hooks/filters";
import Histograms from "./Histograms";
import FilterToolbar from "./departures/FilterToolbar";
import LoadingSection from "./departures/LoadingSection";
import StationLine from "./departures/StationLine";
import { matchCityFromQuery } from "./departures/helpers";
import { inArrivalsMode } from "./departures/inArrivals";
import { inCallsMode } from "./departures/inCalls";
import { outCallsMode } from "./departures/outCalls";
import { outDeparturesMode } from "./departures/outDepartures";
import { natTrainsMode } from "./departures/natTrains";
import type { NatData } from "./departures/types";
import type { ArrSortKey, CallSortKey, DepCtx, InCallSortKey, ModeView, SortKey, SortState } from "./departures/types";

interface Props {
  cur: OriginVM | null;
  /** National mode: the national trains stand in for the origin's rows, and
      every class button is enabled, as in the toolbar. */
  national?: NatData | undefined;
  unit: DistUnit;
  direction: Direction;
  /** The city pinned on the map: a DestVM outbound, a SrcVM inbound. */
  panelCity: CityPointVM | null;
  /** The class and histogram filters, and their reducer's dispatch. */
  filters: FilterState;
  dispatch: Dispatch<FilterAction>;
  /** Staged-loading readiness of each direction's per-train tables
      file. Until the active direction's tables land, the section
      shows its heading (from map-file aggregates) over a loading
      line instead of the histograms and table. */
  outTablesReady: boolean;
  inTablesReady: boolean;
  /** The active direction's tables (or the timetable they are read
      against) failed to load: an error with Retry replaces the loading line. */
  tablesFailed?: boolean | undefined;
  onRetryTables?: (() => void) | undefined;
  onClearFilter: () => void;
  /** Loaded atlas and the origin picker's callback; used only to point a
      train-code search at the origins that train actually serves. */
  atlas?: DecodedAtlas | null | undefined;
  onSelectOrigin?: ((idx: number) => void) | undefined;
  onSelectTrain?: ((code: string) => void) | undefined;
  /** Toggle single-train isolation (the timetable's "Isolate on map"); a plain row click calls it. */
  onToggleIsolate?: ((code: string) => void) | undefined;
  isolatedTrainCode?: string | null | undefined;
  onClearTrainIsolation?: (() => void) | undefined;
  onSelectCity?: ((city: CityPointVM | null) => void) | undefined;
}

/* The trains section below the map, in four modes. Outbound with no
   destination selected it lists every train departing the origin city;
   with a destination selected (either clicked on the map or matched by
   city name in the search box) it switches to calls mode: every train
   that calls at that city. Inbound mirrors both: every train arriving
   in the selected city, or, with a source selected, every train
   arriving from that source with its boarding time there, duration, and
   true origin. All modes share the text filter, train-class filter,
   histogram bar filters, and the 50dvh scroller with its sticky header.
   This component owns the filter / sort state; each mode (./departures)
   turns it into a heading, note and table. */
export default function DeparturesTable({
  cur,
  national,
  unit,
  direction,
  panelCity,
  filters,
  dispatch,
  outTablesReady,
  inTablesReady,
  tablesFailed = false,
  onRetryTables,
  onClearFilter,
  atlas,
  onSelectOrigin,
  onSelectTrain,
  onToggleIsolate,
  isolatedTrainCode,
  onClearTrainIsolation,
  onSelectCity,
}: Props) {
  const [query, setQuery] = useState("");
  const { classes: selectedClasses, hours: activeHours, distBins: activeDistBins, durBins: activeDurBins } = filters;
  const selectedTrainCodes = filters.trainCodes;
  const onSelectTrainCodes = (codes: string[]) => dispatch({ type: "setTrainCodes", codes });

  const lastClickedRowIdxRef = useRef<number | null>(null);

  const handleRowClick = (code: string, idx: number, e: MouseEvent, currentList: { code: string }[]) => {
    const plain = !e.shiftKey && !e.metaKey && !e.ctrlKey;
    // Isolation belongs to the outbound animation and national mode.
    if (plain && onToggleIsolate && (national || direction === "out")) {
      onToggleIsolate(code);
      return;
    }
    if (e.shiftKey && lastClickedRowIdxRef.current !== null) {
      const start = Math.min(lastClickedRowIdxRef.current, idx);
      const end = Math.max(lastClickedRowIdxRef.current, idx);
      const rangeCodes = currentList.slice(start, end + 1).map((item) => item.code);
      const merged = Array.from(new Set([...selectedTrainCodes, ...rangeCodes]));
      onSelectTrainCodes(merged);
    } else if (e.metaKey || e.ctrlKey) {
      const next = selectedTrainCodes.includes(code)
        ? selectedTrainCodes.filter((c) => c !== code)
        : [...selectedTrainCodes, code];
      onSelectTrainCodes(next);
      lastClickedRowIdxRef.current = idx;
    } else {
      if (selectedTrainCodes.length === 1 && selectedTrainCodes[0] === code) {
        onSelectTrainCodes([]);
        lastClickedRowIdxRef.current = null;
      } else {
        onSelectTrainCodes([code]);
        lastClickedRowIdxRef.current = idx;
      }
    }
  };
  const [sort, setSort] = useState<SortState<SortKey>>({
    key: "dep",
    dir: 1,
  });
  const [natSort, setNatSort] = useState<SortState<NatSortKey>>({
    key: "dep",
    dir: 1,
  });
  const [callSort, setCallSort] = useState<SortState<CallSortKey>>({
    key: "arr",
    dir: 1,
  });
  const [arrSort, setArrSort] = useState<SortState<ArrSortKey>>({
    key: "arr",
    dir: 1,
  });
  const [inCallSort, setInCallSort] = useState<SortState<InCallSortKey>>({
    key: "arr",
    dir: 1,
  });

  const rawQ = query.trim().toLowerCase();
  const matched = useMemo(
    () => (panelCity ? { city: null, restQuery: rawQ } : matchCityFromQuery(cur, direction, rawQ)),
    [cur, direction, panelCity, rawQ],
  );

  const activeCity: CityPointVM | null = useMemo(() => {
    const raw = panelCity || matched.city;
    if (!raw || !cur) return raw;
    const list: CityPointVM[] = direction === "out" ? cur.dests : cur.srcs;
    return list.find((c) => c.idx === raw.idx) || raw;
  }, [cur, direction, panelCity, matched.city]);
  const q = panelCity ? rawQ : matched.restQuery;

  const destFilter = direction === "out" && activeCity ? asDest(activeCity) : null;
  const srcFilter = direction === "in" && activeCity ? asSrc(activeCity) : null;

  // Available train classes for the current origin/direction (or active city pair).
  const classCounts = useMemo(() => {
    if (!cur) return {};
    if (national) return national.classCounts;
    const counts: Record<string, number> = {};
    if (destFilter) {
      for (const c of destFilter.calls) {
        if (!c.dep) continue;
        const cls = FLOW_CLASSES[c.dep.ci];
        counts[cls] = (counts[cls] || 0) + 1;
      }
    } else if (srcFilter) {
      for (const c of srcFilter.inCalls) {
        if (!c.arr) continue;
        const cls = FLOW_CLASSES[c.arr.ci];
        counts[cls] = (counts[cls] || 0) + 1;
      }
    } else if (direction === "in") {
      for (const a of cur.arrs) {
        const cls = FLOW_CLASSES[a.ci];
        counts[cls] = (counts[cls] || 0) + 1;
      }
    } else {
      for (const d of cur.deps) {
        const cls = FLOW_CLASSES[d.ci];
        counts[cls] = (counts[cls] || 0) + 1;
      }
    }
    return counts;
  }, [cur, direction, destFilter, srcFilter, national]);

  // Helper predicate for class + histogram filters on a train row.
  const matchesRowFilters = (timeStr: string, distKm: number, durMins: number, cls: string, code?: string) => {
    if (isolatedTrainCode && (!code || code !== isolatedTrainCode)) {
      return false;
    }
    if (selectedClasses.length > 0 && !selectedClasses.includes(cls)) {
      return false;
    }
    if (activeHours.length > 0) {
      const h = parseInt(timeStr.slice(0, 2), 10);
      if (!activeHours.includes(h)) return false;
    }
    if (activeDistBins.length > 0) {
      const v = unit === "km" ? distKm : distKm * 0.621371;
      const inDist = activeDistBins.some((bin) => {
        const b = Math.min(bin.nb - 1, Math.max(0, Math.floor(v / bin.size)));
        return b === bin.bin;
      });
      if (!inDist) return false;
    }
    if (activeDurBins.length > 0) {
      if (durMins < 0) return false;
      const inDur = activeDurBins.some((bin) => {
        const b = Math.min(bin.nb - 1, Math.max(0, Math.floor(durMins / bin.size)));
        return b === bin.bin;
      });
      if (!inDur) return false;
    }
    return true;
  };

  // National mode: the selected, searched trains, sorted (memoised: 11k rows).
  const natRows = national?.rows ?? null;
  const natSel = national?.sel ?? null;
  const natList = useMemo(() => {
    if (!natRows) return [];
    // An isolated train narrows the table to that train, as in the origin view.
    const picked = isolatedTrainCode
      ? natRows.filter((r) => r.code === isolatedTrainCode)
      : selectNatRows(natRows, natSel);
    const found = q ? picked.filter((r) => r.hay.indexOf(q) !== -1) : picked;
    return sortNatRows(found, natSort.key, natSort.dir);
  }, [natRows, natSel, q, natSort, isolatedTrainCode]);

  const hasExtraFilters =
    !!q ||
    Boolean(isolatedTrainCode) ||
    selectedClasses.length > 0 ||
    activeHours.length > 0 ||
    activeDistBins.length > 0 ||
    activeDurBins.length > 0 ||
    selectedTrainCodes.length > 0;

  // A fresh selection starts from its pre-sorted arrival order.
  useEffect(() => {
    setCallSort({ key: "arr", dir: 1 });
  }, [destFilter]);
  useEffect(() => {
    setInCallSort({ key: "arr", dir: 1 });
  }, [srcFilter]);

  // The swipe hint shows only when the table is wider than its box.
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [overflowsX, setOverflowsX] = useState(false);
  const measureOverflow = () => {
    const el = wrapRef.current?.querySelector<HTMLElement>(".dep-scroll");
    const over = !!el && el.scrollWidth > el.clientWidth + 1;
    setOverflowsX((v) => (v === over ? v : over));
  };
  useEffect(measureOverflow);
  useEffect(() => {
    window.addEventListener("resize", measureOverflow);
    return () => window.removeEventListener("resize", measureOverflow);
  }, []);

  const tablesReady = direction === "out" ? outTablesReady : inTablesReady;
  // The histograms bin the origin's departures (outbound) or arrivals (inbound);
  // in national mode every national train. A pinned city adds its own calls.
  const hist = useMemo(() => {
    if (cur) {
      if (!tablesReady) return null;
      const rows: HistRow[] =
        direction === "in"
          ? cur.arrs.map((a) => ({ time: a.arr, distKm: a.distKm, dur: a.dur, cls: a.cls }))
          : cur.deps.map((d) => ({ time: d.dep, distKm: d.distKm, dur: d.dur, cls: d.cls }));
      let subRows: HistRow[] | undefined;
      if (activeCity) {
        subRows =
          direction === "in"
            ? ((cur.srcs.find((s) => s.idx === activeCity.idx) || asSrc(activeCity)).inCalls || []).map((c) => ({
                time: c.arr.arr,
                distKm: c.arr.distKm,
                dur: c.arr.dur,
                cls: c.arr.cls,
              }))
            : ((cur.dests.find((d) => d.idx === activeCity.idx) || asDest(activeCity)).calls || []).map((c) => ({
                time: c.dep.dep,
                distKm: c.dep.distKm,
                dur: c.dep.dur,
                cls: c.dep.cls,
              }));
      }
      return { rows, subRows, where: cur.en };
    }
    return national ? { rows: national.histRows, subRows: undefined, where: "China" } : null;
  }, [cur, direction, activeCity, national, tablesReady]);

  const handleClearChip = () => {
    setQuery("");
    onClearFilter();
    onSelectCity?.(null);
  };

  /* ---------------- tables still in flight ---------------- */
  if (cur && !tablesReady) {
    return (
      <LoadingSection
        cur={cur}
        direction={direction}
        destFilter={destFilter}
        srcFilter={srcFilter}
        failed={tablesFailed}
        onRetry={onRetryTables}
      />
    );
  }

  const ctx: DepCtx = {
    cur,
    atlas,
    unit,
    q,
    hasExtraFilters,
    matchesRowFilters,
    selectedClasses,
    selectedTrainCodes,
    handleRowClick,
    onSelectTrain,
    onToggleIsolate,
    handleClearChip,
    emptyProps: {
      atlas,
      cur,
      direction,
      query,
      tablesLoaded: tablesReady,
      onSelectOrigin,
    },
    natSort,
    setNatSort,
    sort,
    setSort,
    callSort,
    setCallSort,
    arrSort,
    setArrSort,
    inCallSort,
    setInCallSort,
  };

  const view: ModeView = national
    ? natTrainsMode(ctx, national, natList)
    : cur && destFilter
      ? outCallsMode(ctx, cur, destFilter)
      : cur && srcFilter
        ? inCallsMode(ctx, cur, srcFilter)
        : cur && direction === "in"
          ? inArrivalsMode(ctx, cur)
          : outDeparturesMode(ctx);

  return (
    <section id="departures">
      <h2>{view.heading}</h2>
      <StationLine stations={view.stations} />
      <p className="dep-note">{view.depNote}</p>
      {hist && (
        <Histograms
          rows={hist.rows}
          subRows={hist.subRows}
          where={hist.where}
          unit={unit}
          direction={national ? "out" : direction}
          panelCity={cur ? activeCity : null}
          filters={filters}
          dispatch={dispatch}
        />
      )}
      <FilterToolbar
        cur={cur}
        activeCity={activeCity}
        query={query}
        onQueryChange={setQuery}
        filters={filters}
        dispatch={dispatch}
        classCounts={classCounts}
        isolatedTrainCode={isolatedTrainCode}
        onClearTrainIsolation={onClearTrainIsolation}
        chipNode={view.chipNode ?? null}
        showingNote={view.showingNote}
        allClasses={!!national}
      />
      {overflowsX && <p className="dep-swipe">Swipe sideways for all columns &rarr;</p>}
      <div className="dep-scrollwrap" ref={wrapRef}>
        {view.tableNode}
        <div className="dep-fade" aria-hidden="true"></div>
      </div>
    </section>
  );
}
