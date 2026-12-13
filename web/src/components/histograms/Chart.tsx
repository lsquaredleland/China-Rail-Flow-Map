import { useState, type ReactNode } from "react";
import { BASE, H, PAD_L, PLOT_H, PLOT_W, W, type Tick } from "./model";

const FONT = 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans SC", sans-serif';

type BarClass = string | ((i: number) => string);

/** One bin's marks: the hover background, the bar, the overlaid sub bar and
    their count labels. The column `<g>` around them belongs to Chart. */
function BinMarks({
  c,
  sc,
  max,
  x,
  bw,
  gap,
  barW,
  hasSub,
  isPeak,
  isSubPeak,
  isSelected,
  isHovered,
  canClick,
  title,
  bCls,
  sbCls,
}: {
  c: number;
  sc: number;
  max: number;
  x: number;
  bw: number;
  gap: number;
  barW: number;
  hasSub: boolean;
  isPeak: boolean;
  isSubPeak: boolean;
  isSelected: boolean;
  isHovered: boolean;
  canClick: boolean;
  title: string;
  bCls: string;
  sbCls: string;
}) {
  const h = (c / max) * PLOT_H;
  const sh = (sc / max) * PLOT_H;
  const fullTitle = title + (canClick ? (isSelected ? " · Click to clear filter" : " · Click to filter table") : "");
  const showMainLabel = (isPeak || isSelected || isHovered) && (c > 0 || isHovered);
  const showSubLabel =
    hasSub &&
    (isSubPeak || isSelected || isHovered) &&
    sc > 0 &&
    !(isPeak && sc === c) &&
    !(isSelected && sc === c) &&
    !(isHovered && sc === c);
  return (
    <>
      <rect className="hist-col-bg" x={x} y={2} width={bw} height={BASE - 2} rx={2}>
        <title>{fullTitle}</title>
      </rect>
      {c > 0 ? (
        <rect
          className={"hist-bar " + (hasSub ? bCls + " muted" : bCls)}
          x={x + gap / 2}
          y={BASE - h}
          width={barW}
          height={h}
        >
          <title>{fullTitle}</title>
        </rect>
      ) : null}
      {hasSub && sc > 0 ? (
        <rect className={"hist-bar " + sbCls} x={x + gap / 2} y={BASE - sh} width={barW} height={sh}>
          <title>{fullTitle}</title>
        </rect>
      ) : null}
      {showMainLabel ? (
        <text
          className={
            (hasSub && !isSelected && !isHovered ? "hist-peak muted" : "hist-peak") + (isHovered ? " is-hover" : "")
          }
          x={x + bw / 2}
          y={Math.max(12, BASE - h - 4)}
          fontSize={isHovered ? 12 : 11.5}
          fontFamily={FONT}
          textAnchor="middle"
        >
          {c}
        </text>
      ) : null}
      {showSubLabel ? (
        <text
          className={"hist-peak-sub" + (isHovered ? " is-hover" : "")}
          x={x + bw / 2}
          y={showMainLabel && h - sh < 12 ? Math.max(11, BASE - h - 15) : Math.max(12, BASE - sh - 4)}
          fontSize={isHovered ? 11.5 : 11}
          fontFamily={FONT}
          textAnchor="middle"
        >
          {sc}
        </text>
      ) : null}
    </>
  );
}

/** The baseline and the axis ticks with their labels. */
function Axis({ ticks }: { ticks: Tick[] }) {
  return (
    <>
      <rect className="hist-base" x={PAD_L} y={BASE} width={PLOT_W} height={1} />
      {ticks.map((t, i) => (
        <g key={i}>
          <rect className="hist-tickmark" x={t.x - 0.5} y={BASE + 1} width={1} height={3} />
          <text
            className="hist-tick"
            x={t.x}
            y={BASE + 6}
            fontSize={10.5}
            fontFamily={FONT}
            textAnchor={t.anchor}
            dominantBaseline="hanging"
          >
            {t.label}
          </text>
        </g>
      ))}
    </>
  );
}

/** One histogram: a column per bin (hoverable, clickable when it can filter) over the axis. */
export function Chart({
  counts,
  subCounts,
  ticks,
  titles,
  barClass,
  subBarClass,
  selectedBin,
  selectedBins,
  onSelectBin,
  ariaLabel,
}: {
  counts: number[];
  subCounts?: number[] | null | undefined;
  ticks: Tick[];
  titles: string[];
  barClass: BarClass;
  subBarClass?: BarClass | undefined;
  selectedBin?: number | null | undefined;
  selectedBins?: number[] | null | undefined;
  onSelectBin?: ((bin: number, e: React.MouseEvent) => void) | undefined;
  ariaLabel: string;
}) {
  const [hoveredBin, setHoveredBin] = useState<number | null>(null);
  const n = counts.length;
  const max = Math.max(1, ...counts);
  const peak = counts.indexOf(Math.max(...counts));
  const hasSub = !!subCounts && subCounts.length === n;
  const subMax = hasSub ? Math.max(0, ...subCounts) : 0;
  const subPeak = hasSub && subMax > 0 ? subCounts.indexOf(subMax) : -1;
  const bw = PLOT_W / n;
  const gap = n > 30 ? 1 : Math.min(2, bw * 0.18);
  const barW = Math.max(0.5, bw - gap);
  const hasSelection = (selectedBins && selectedBins.length > 0) || (selectedBin !== null && selectedBin !== undefined);

  return (
    <svg viewBox={"0 0 " + W + " " + H} role="img" aria-label={ariaLabel}>
      {counts.map((c, i) => {
        const isSelected = selectedBins ? selectedBins.includes(i) : selectedBin === i;
        const canClick = !!onSelectBin && (c > 0 || isSelected);
        const colClass =
          "hist-col" +
          (canClick ? " clickable" : "") +
          (isSelected ? " is-selected" : "") +
          (hasSelection && !isSelected ? " is-dimmed" : "");
        const bCls = typeof barClass === "function" ? barClass(i) : barClass;
        const sbCls = typeof subBarClass === "function" ? subBarClass(i) : subBarClass || bCls;
        return (
          <g
            key={i}
            className={colClass}
            onMouseEnter={() => setHoveredBin(i)}
            onMouseLeave={() => setHoveredBin((prev) => (prev === i ? null : prev))}
            onClick={canClick ? (e) => onSelectBin(i, e) : undefined}
          >
            <BinMarks
              c={c}
              sc={hasSub ? subCounts[i] : 0}
              max={max}
              x={PAD_L + i * bw}
              bw={bw}
              gap={gap}
              barW={barW}
              hasSub={hasSub}
              isPeak={i === peak}
              isSubPeak={i === subPeak}
              isSelected={isSelected}
              isHovered={hoveredBin === i}
              canClick={canClick}
              title={titles[i]}
              bCls={bCls}
              sbCls={sbCls}
            />
          </g>
        );
      })}
      <Axis ticks={ticks} />
    </svg>
  );
}

/** Tick-fill patterns a skin's CSS may fill the bars with (styles/skins/terminal:
    `fill: url(#histTick)`); paper never references them. Zero-size and out
    of the flex flow, so they change no layout. */
export function TickPatterns() {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width="0"
      height="0"
      style={{ position: "absolute", width: 0, height: 0, overflow: "hidden" }}
    >
      <defs>
        <pattern id="histTick" width="4" height="4" patternUnits="userSpaceOnUse">
          <rect className="hist-tick-on" width="4" height="2" y="2" />
        </pattern>
        <pattern id="histTickDim" width="4" height="4" patternUnits="userSpaceOnUse">
          <rect className="hist-tick-dim" width="4" height="2" y="2" />
        </pattern>
      </defs>
    </svg>
  );
}

/** One chart's figure: the caption (title, then the overlay key or the click hint) and the chart. */
export function HistFigure({
  title,
  subLabel,
  swatch,
  children,
}: {
  title: string;
  subLabel: string | null;
  /** The swatch letter in the key's classes: h(our), d(istance), t(ime). */
  swatch: "h" | "d" | "t";
  children: ReactNode;
}) {
  return (
    <figure className="hist">
      <figcaption>
        <span>{title}</span>
        {subLabel ? (
          <span className="hist-key">
            <span className={"swatch swatch-" + swatch + "-sub"} />
            {subLabel}
            <span className={"swatch swatch-" + swatch + "-muted"} />
            All
          </span>
        ) : (
          <span className="hist-hint">Click a bar to filter</span>
        )}
      </figcaption>
      {children}
    </figure>
  );
}
