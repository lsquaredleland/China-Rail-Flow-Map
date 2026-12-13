import { useMemo, useRef, type Dispatch } from "react";
import type { CityPointVM, Direction, DistBinFilter, DistUnit, DurBinFilter } from "../types";
import type { HistRow } from "../lib";
import { emptyFilters } from "../hooks/filters";
import type { FilterAction, FilterState } from "../hooks/filters";
import { Chart, HistFigure, TickPatterns } from "./histograms/Chart";
import { ariaLabels, binClick, durBarClass, histModel, subLabel as keyLabel } from "./histograms/model";

export type { DistBinFilter, DurBinFilter };
export type { Tick } from "./histograms/model";
export { Chart };

interface Props {
  /** The trains to bin: the origin's departures or arrivals, or every national train. */
  rows: HistRow[];
  /** The pinned city's calls, binned beside `rows` (given with `panelCity`). */
  subRows?: HistRow[] | undefined;
  /** The place the trains run from or to, for the captions ("Guangzhou", "China"). */
  where: string;
  unit: DistUnit;
  direction: Direction;
  panelCity?: Pick<CityPointVM, "en"> | null | undefined;
  /** The class and histogram filters (none when absent). */
  filters?: FilterState | undefined;
  /** Bar clicks dispatch the filter actions; without it the bars do nothing. */
  dispatch?: Dispatch<FilterAction> | undefined;
}

const NO_FILTERS: FilterState = emptyFilters();

export default function Histograms({
  rows,
  subRows,
  where,
  unit,
  direction,
  panelCity,
  filters = NO_FILTERS,
  dispatch,
}: Props) {
  const inbound = direction === "in";
  const { hours: activeHours, distBins: activeDistBins, durBins: activeDurBins } = filters;

  const lastHourRef = useRef<number | null>(null);
  const lastDistRef = useRef<number | null>(null);
  const lastDurRef = useRef<number | null>(null);

  const { hour, dist, dur } = useMemo(
    () => histModel({ rows, subRows, unit, direction, panelCity, filters }),
    [rows, subRows, unit, direction, panelCity, filters],
  );

  if (rows.length === 0) return null;

  const subLabel = keyLabel(direction, panelCity, filters.classes);
  const aria = ariaLabels(direction, where, panelCity, unit, hour.counts, dist.binSize);

  const handleHourClick = (h: number, e: React.MouseEvent) => {
    if (!dispatch) return;
    const c = binClick(h, e, lastHourRef, activeHours.length === 1 && activeHours[0] === h);
    if (c.op === "range") dispatch({ type: "setHours", hours: c.range });
    else if (c.op === "toggle") dispatch({ type: "toggleHour", hour: h });
    else dispatch({ type: "selectHour", hour: h });
  };

  const handleDistClick = (b: number, e: React.MouseEvent) => {
    if (!dispatch) return;
    const makeBin = (binIdx: number): DistBinFilter => ({
      bin: binIdx,
      nb: dist.nb,
      size: dist.binSize,
      label: dist.ranges[binIdx] || `${binIdx * dist.binSize}–${(binIdx + 1) * dist.binSize} ${unit}`,
    });
    const c = binClick(b, e, lastDistRef, activeDistBins.length === 1 && activeDistBins[0].bin === b);
    if (c.op === "range") dispatch({ type: "setDistBins", bins: c.range.map(makeBin) });
    else if (c.op === "toggle") dispatch({ type: "toggleDistBin", bin: makeBin(b) });
    else dispatch({ type: "selectDistBin", bin: makeBin(b) });
  };

  const handleDurClick = (b: number, e: React.MouseEvent) => {
    if (!dispatch) return;
    const makeBin = (binIdx: number): DurBinFilter => ({
      bin: binIdx,
      nb: dur.nb,
      size: dur.binSize,
      label: dur.ranges[binIdx] || `${binIdx}h–${binIdx + 1}h`,
    });
    const c = binClick(b, e, lastDurRef, activeDurBins.length === 1 && activeDurBins[0].bin === b);
    if (c.op === "range") dispatch({ type: "setDurBins", bins: c.range.map(makeBin) });
    else if (c.op === "toggle") dispatch({ type: "toggleDurBin", bin: makeBin(b) });
    else dispatch({ type: "selectDurBin", bin: makeBin(b) });
  };

  return (
    <div className="hist-strip">
      <TickPatterns />
      <HistFigure title={inbound ? "Arrivals by hour" : "Departures by hour"} subLabel={subLabel} swatch="h">
        <Chart
          counts={hour.counts}
          subCounts={hour.subCounts}
          ticks={hour.ticks}
          titles={hour.titles}
          barClass="bar-h"
          subBarClass="bar-h-sub"
          selectedBins={activeHours}
          onSelectBin={handleHourClick}
          ariaLabel={aria.hour}
        />
      </HistFigure>
      <HistFigure title="Trains by journey distance" subLabel={subLabel} swatch="d">
        <Chart
          counts={dist.counts}
          subCounts={dist.subCounts}
          ticks={dist.ticks}
          titles={dist.titles}
          barClass="bar-d"
          subBarClass="bar-d-sub"
          selectedBins={activeDistBins.map((b) => b.bin)}
          onSelectBin={handleDistClick}
          ariaLabel={aria.dist}
        />
      </HistFigure>
      <HistFigure title="Trains by journey time" subLabel={subLabel} swatch="t">
        <Chart
          counts={dur.counts}
          subCounts={dur.subCounts}
          ticks={dur.ticks}
          titles={dur.titles}
          barClass={(i) => durBarClass("bar-t", i, dur.binSize)}
          subBarClass={(i) => durBarClass("bar-t-sub", i, dur.binSize)}
          selectedBins={activeDurBins.map((b) => b.bin)}
          onSelectBin={handleDurClick}
          ariaLabel={aria.dur}
        />
      </HistFigure>
    </div>
  );
}
