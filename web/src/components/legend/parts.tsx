import type { RefObject } from "react";
import type { MapStyle } from "../../lib";
import { SPEED_BANDS, boxSide } from "../../lib";
import { BAND_HEX, BAND_LABELS, BAND_STOPS, BAR_H, SPEED_LABELS, SPEED_ROW, TIMESEC_H, W } from "./scales";

/* The legend card's SVG pieces. Each takes the refs draw() nudges; the
   geometry they render first is the initial layout (./scales). */

const FONT = 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans SC", sans-serif';

type Refs<T> = RefObject<(T | null)[]>;

/** A plain caption line in the card's type. */
function Caption({ x, y, children }: { x: number; y: number; children: string }) {
  return (
    <text x={x} y={y} fontSize={10.5} fontFamily={FONT} fill="currentColor" dominantBaseline="middle">
      {children}
    </text>
  );
}

/** The time bar's gradient: one stop per band edge, recoloured by draw(). */
export function RampDefs({ stopRefs }: { stopRefs: Refs<SVGStopElement> }) {
  return (
    <defs>
      <linearGradient id="legendRamp" x1="0" y1="0" x2="1" y2="0">
        {BAND_STOPS.map((t, i) => (
          <stop
            key={t}
            offset={t / 1440}
            stopColor={BAND_HEX[i]}
            ref={(el) => {
              stopRefs.current[i] = el;
            }}
          />
        ))}
      </linearGradient>
    </defs>
  );
}

/** Travel-time band bar (hidden until an origin loads): three flat blocks
    (0–4h green, 4–12h amber, 12–24h purple) with the labels inside their
    blocks and only a slight blend where the blocks meet. */
export function TimeBar({ groupRef }: { groupRef: RefObject<SVGGElement | null> }) {
  return (
    <g ref={groupRef}>
      <rect
        x={4}
        y={8}
        width={W - 8}
        height={BAR_H}
        fill="url(#legendRamp)"
        stroke="currentColor"
        strokeOpacity={0.55}
        strokeWidth={0.5}
      />
      {BAND_LABELS.map((b) => (
        <text
          key={b.label}
          className="lg-band-label"
          x={4 + (b.mid / 1440) * (W - 8)}
          y={8 + BAR_H / 2}
          fontSize={10}
          fontFamily={FONT}
          fill={b.ink}
          textAnchor="middle"
          dominantBaseline="central"
        >
          {b.label}
        </text>
      ))}
    </g>
  );
}

/** Speed-band key (speedLimit lines only; draw() shows and places it). */
export function SpeedKey({ groupRef, look }: { groupRef: RefObject<SVGGElement | null>; look: MapStyle }) {
  return (
    <g ref={groupRef} style={{ display: "none" }}>
      <Caption x={4} y={6}>
        Section speed limit · km/h
      </Caption>
      {SPEED_LABELS.map((label, i) => {
        const x = 4 + (i < 3 ? 0 : (W - 8) / 2);
        const y = 18 + (i % 3) * SPEED_ROW;
        const color = i < SPEED_BANDS.length ? look.speedBands.bands[i] : look.speedBands.untagged;
        return (
          <g key={label}>
            <rect x={x} y={y - 2} width={16} height={4} fill={color} />
            <Caption x={x + 22} y={y}>
              {label}
            </Caption>
          </g>
        );
      })}
    </g>
  );
}

/** Stepped width bar: its heading, then the steps, baseline and value
    labels in one group whose origin is the shared baseline. */
export function WidthSteps({
  headRef,
  groupRef,
  stepRefs,
  steps,
  heights,
  base,
}: {
  headRef: RefObject<SVGTextElement | null>;
  groupRef: RefObject<SVGGElement | null>;
  stepRefs: Refs<SVGRectElement>;
  steps: number[];
  /** Each step's initial height. */
  heights: number[];
  base: number;
}) {
  const stepW = (W - 8) / steps.length;
  return (
    <>
      <text
        ref={headRef}
        x={4}
        y={TIMESEC_H + 2}
        fontSize={10.5}
        fontFamily={FONT}
        fill="currentColor"
        dominantBaseline="middle"
      >
        Line width = trains/day
      </text>
      <g ref={groupRef} transform={"translate(0 " + base + ")"}>
        {/* The samples, baseline and value labels, as one group. */}
        <g>
          {steps.map((s, i) => (
            <rect
              key={s}
              x={4 + i * stepW}
              y={-heights[i]}
              width={stepW}
              height={heights[i]}
              className="lg-steps"
              ref={(el) => {
                stepRefs.current[i] = el;
              }}
            />
          ))}
          <rect x={4} y={0} width={W - 8} height={1} fill="currentColor" />
          {steps.map((s, i) => (
            <text
              key={s}
              x={4 + (i + 0.5) * stepW}
              y={8}
              fontSize={10.5}
              fontFamily={FONT}
              fill="currentColor"
              textAnchor="middle"
              dominantBaseline="middle"
            >
              {s}
            </text>
          ))}
        </g>
      </g>
    </>
  );
}

/** Circle-size scale: the group origin is its shared baseline; the heading
    rides inside the group at a fixed offset above it (baseline − 8 −
    largest diameter = the old base + 24). Box markers show boxes of the
    circles' area instead. */
export function SizeSamples({
  groupRef,
  headRef,
  circleRefs,
  boxRefs,
  labelRefs,
  circles,
  circD,
  cbase,
  box,
  national,
  look,
}: {
  groupRef: RefObject<SVGGElement | null>;
  headRef: RefObject<SVGTextElement | null>;
  circleRefs: Refs<SVGCircleElement>;
  boxRefs: Refs<SVGRectElement>;
  labelRefs: Refs<SVGTextElement>;
  circles: { cx: number; r: number; label: string }[];
  circD: number;
  cbase: number;
  box: boolean;
  national: boolean;
  look: MapStyle;
}) {
  return (
    <g ref={groupRef} transform={"translate(0 " + cbase + ")"}>
      <text
        ref={headRef}
        x={4}
        y={-(8 + circD)}
        fontSize={10.5}
        fontFamily={FONT}
        fill="currentColor"
        dominantBaseline="middle"
      >
        {(box ? "Box" : "Circle") + (national ? " size = departures + arrivals/day" : " size = direct trains/day")}
      </text>
      <rect x={4} y={0} width={W - 8} height={1} fill="currentColor" />
      {circles.map((c, i) => (
        <g key={c.label}>
          {box ? (
            <rect
              ref={(el) => {
                boxRefs.current[i] = el;
              }}
              x={c.cx - boxSide(c.r) / 2}
              y={-boxSide(c.r)}
              width={boxSide(c.r)}
              height={boxSide(c.r)}
              fill={look.ink.dot.css}
              stroke={look.ink.dotEdge.css}
              strokeWidth={0.8}
            />
          ) : (
            <circle
              ref={(el) => {
                circleRefs.current[i] = el;
              }}
              cx={c.cx}
              cy={-c.r}
              r={c.r}
              className="lg-dot"
              strokeWidth={0.8}
            />
          )}
          <text
            ref={(el) => {
              labelRefs.current[i] = el;
            }}
            x={c.cx}
            y={8}
            fontSize={10.5}
            fontFamily={FONT}
            fill="currentColor"
            textAnchor="middle"
            dominantBaseline="middle"
          >
            {c.label}
          </text>
        </g>
      ))}
    </g>
  );
}

/** One trains-key row: a short trail, the train dot and its label. */
function TrainRow({ y, color, core, label }: { y: number; color: string; core: string; label: string }) {
  return (
    <g transform={"translate(0, " + y + ")"}>
      <line x1={4} y1={0} x2={16} y2={0} stroke={color} strokeWidth={2.5} strokeLinecap="round" opacity={0.65} />
      <circle cx={18} cy={0} r={4.5} fill={color} />
      <circle cx={18} cy={0} r={2} fill={core} />
      <Caption x={28} y={0}>
        {label}
      </Caption>
    </g>
  );
}

/** Animated trains key (shown when Flow Animation is running): colour
    swatches for High-speed (G/D/C) vs. Conventional (K/T/Z/S). */
export function TrainsKey({
  groupRef,
  y,
  look,
}: {
  groupRef: RefObject<SVGGElement | null>;
  y: number;
  look: MapStyle;
}) {
  return (
    <g ref={groupRef} transform={"translate(0 " + y + ")"} style={{ display: "none" }}>
      <Caption x={4} y={0}>
        Trains in motion = train class
      </Caption>
      <TrainRow y={16} color={look.ink.trainHs.css} core={look.ink.trainCore.css} label="High-speed (G / D / C)" />
      <TrainRow
        y={32}
        color={look.ink.trainConv.css}
        core={look.ink.trainCore.css}
        label="Conventional (K / T / Z / S)"
      />
    </g>
  );
}

/** One infrastructure-key row: a track swatch and its label. */
function InfraRow({
  lineRef,
  y,
  color,
  label,
}: {
  lineRef: RefObject<SVGLineElement | null>;
  y: number;
  color: string;
  label: string;
}) {
  return (
    <>
      <line ref={lineRef} x1={4} y1={y} x2={24} y2={y} stroke={color} strokeWidth={2.2} strokeLinecap="round" />
      <Caption x={30} y={y}>
        {label}
      </Caption>
    </>
  );
}

/** Infrastructure overlay key (shown when Infrastructure is active): two
    colour swatches for high-speed rail (HSR) vs. conventional rail. */
export function InfraKey({
  groupRef,
  hsrRef,
  convRef,
  y,
  look,
}: {
  groupRef: RefObject<SVGGElement | null>;
  hsrRef: RefObject<SVGLineElement | null>;
  convRef: RefObject<SVGLineElement | null>;
  y: number;
  look: MapStyle;
}) {
  return (
    <g ref={groupRef} transform={"translate(0 " + y + ")"} style={{ display: "none" }}>
      <Caption x={4} y={0}>
        Infrastructure = track class
      </Caption>
      <InfraRow lineRef={hsrRef} y={14} color={look.ink.infraHsr.css} label="High-speed rail (HSR)" />
      <InfraRow lineRef={convRef} y={28} color={look.ink.infraConv.css} label="Conventional rail" />
    </g>
  );
}
