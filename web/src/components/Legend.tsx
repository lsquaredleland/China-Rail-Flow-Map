import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { MapStyle } from "../lib";
import { InfraKey, RampDefs, SizeSamples, SpeedKey, TimeBar, TrainsKey, WidthSteps } from "./legend/parts";
import { W, drawLayout, initialLayout, scaleFor, stepHeight } from "./legend/scales";

/** The map's render loop redraws the legend scales through this handle:
    the stepped width bar's heights depend on the live zoom ratio and the
    resolved `MapStyle`. The Infrastructure overlay never changes what the
    widths mean (they still encode trains/day), so the legend keeps this
    normal form whether the toggle is on or off. */
export interface LegendHandle {
  draw: (
    style: MapStyle,
    zoomRatio: number,
    hasOrigin: boolean,
    showInfra?: boolean,
    showAnim?: boolean,
    stationT?: number,
  ) => void;
}

/* The legend card contains the three scales and nothing else: a 0–24h
   travel-time bar of three flat colour bands (always shown), a stepped
   width bar in the manner of the 1933 Hungarian freight legends: one
   ribbon on a shared baseline growing in discrete steps for 1, 10, 50,
   100 trains/day, each step's height exactly that value's stroke width
   on the map at the current zoom, with the value labels centred beneath
   their steps, and a circle-size scale of sample dots at the map's own
   dot sizes. The explanatory notes are the page's closing footnote,
   not part of the card.

   Everything here is resolution-independent vector content: real DOM
   text plus one inline SVG whose geometry is nudged imperatively when
   the map redraws (the stepped bar tracks the live zoom). Nothing is
   rasterised, so the card stays razor sharp at any device pixel ratio.
   The numbers live in ./legend/scales, the SVG pieces in ./legend/parts. */
interface LegendProps {
  // The time-band caption: "Fastest time from origin" outbound,
  // "Fastest time to <City>" inbound. The scales themselves are driven
  // through the imperative handle.
  title: string;
  // National mode: no travel-time bands (there is no origin), widths on the
  // national factor in steps of 10 / 100 / 300 / 500 trains/day, and circles
  // sized by a city's departures + arrivals.
  national?: boolean | undefined;
  // The resolved style, for what the legend shows rather than how it is
  // sized: a speedLimit line colour shows the speed bands (and no volume
  // ramp), a box marker shows box samples, a node colour other than
  // timeBand hides the travel-time bar.
  style: MapStyle;
}

/** Shows or hides an SVG group and moves it to y. */
function place(g: SVGGElement | null, shown: boolean, y: number) {
  if (!g) return;
  g.style.display = shown ? "" : "none";
  g.setAttribute("transform", "translate(0 " + y + ")");
}

const Legend = forwardRef<LegendHandle, LegendProps>(function Legend(props, ref) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const gradGroupRef = useRef<SVGGElement | null>(null);
  const stopRefs = useRef<(SVGStopElement | null)[]>([]);
  const stepRefs = useRef<(SVGRectElement | null)[]>([]);
  const widthGroupRef = useRef<SVGGElement | null>(null);
  const widthHeadRef = useRef<SVGTextElement | null>(null);
  const circleRefs = useRef<(SVGCircleElement | null)[]>([]);
  const boxRefs = useRef<(SVGRectElement | null)[]>([]);
  const speedGroupRef = useRef<SVGGElement | null>(null);
  const circleLabelRefs = useRef<(SVGTextElement | null)[]>([]);
  const circleHeadRef = useRef<SVGTextElement | null>(null);
  const circleGroupRef = useRef<SVGGElement | null>(null);
  const infraGroupRef = useRef<SVGGElement | null>(null);
  const infraHsrLineRef = useRef<SVGLineElement | null>(null);
  const infraConvLineRef = useRef<SVGLineElement | null>(null);
  const animGroupRef = useRef<SVGGElement | null>(null);
  const national = !!props.national;
  const look = props.style;
  const box = look.marker.shape === "box";
  // The draw handle reads the current scale (it is created once).
  const scaleRef = useRef(scaleFor(national));
  scaleRef.current = scaleFor(national);
  const [collapsed, setCollapsed] = useState<boolean>(
    () => typeof window !== "undefined" && !!window.matchMedia && window.matchMedia("(max-width: 640px)").matches,
  );

  // Phones start with the legend hidden; also when the window narrows to phone
  // width after load (e.g. a desktop browser switched to a mobile viewport).
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(max-width: 640px)");
    const onChange = (e: MediaQueryListEvent) => {
      if (e.matches) setCollapsed(true);
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      draw(
        style: MapStyle,
        zoomRatio: number,
        hasOrigin: boolean,
        showInfra?: boolean,
        showAnim?: boolean,
        stationT = 0,
      ) {
        const svg = svgRef.current;
        if (!svg) return;
        const L = drawLayout(scaleRef.current, style, zoomRatio, hasOrigin, showInfra, showAnim, stationT);
        L.stopColors.forEach((c, i) => stopRefs.current[i]?.setAttribute("stop-color", c));
        if (gradGroupRef.current) gradGroupRef.current.style.display = L.showTime ? "" : "none";
        place(speedGroupRef.current, L.speed, L.speedY);
        L.steps.forEach(({ h, fill }, i) => {
          const rect = stepRefs.current[i];
          if (!rect) return;
          rect.setAttribute("y", String(-h));
          rect.setAttribute("height", String(h));
          rect.style.fill = fill;
        });
        widthHeadRef.current?.setAttribute("y", String(L.widthHeadY));
        widthGroupRef.current?.setAttribute("transform", "translate(0 " + L.base + ")");
        L.samples.forEach(({ cx, r, side }, i) => {
          circleRefs.current[i]?.setAttribute("cx", String(cx));
          circleRefs.current[i]?.setAttribute("cy", String(-r));
          circleRefs.current[i]?.setAttribute("r", String(r));
          boxRefs.current[i]?.setAttribute("x", String(cx - side / 2));
          boxRefs.current[i]?.setAttribute("y", String(-side));
          boxRefs.current[i]?.setAttribute("width", String(side));
          boxRefs.current[i]?.setAttribute("height", String(side));
          circleLabelRefs.current[i]?.setAttribute("x", String(cx));
        });
        circleHeadRef.current?.setAttribute("y", String(L.circleHeadY));
        circleGroupRef.current?.setAttribute("transform", "translate(0 " + L.cbase + ")");
        place(animGroupRef.current, !!showAnim, L.animY);
        place(infraGroupRef.current, !!showInfra, L.infraY);
        infraHsrLineRef.current?.setAttribute("stroke", style.ink.infraHsr.css);
        infraConvLineRef.current?.setAttribute("stroke", style.ink.infraConv.css);
        svg.setAttribute("viewBox", "0 0 " + W + " " + L.height);
        svg.setAttribute("height", String(L.height));
      },
    }),
    [],
  );

  const scale = scaleRef.current;
  const init = initialLayout(scale);

  return (
    <div id="legend">
      <div className="lg-head">
        <h2 id="legendTitle">{props.title}</h2>
        <button
          id="legendToggle"
          type="button"
          aria-expanded={collapsed ? "false" : "true"}
          aria-label={collapsed ? "Show legend" : "Hide legend"}
          onClick={() => setCollapsed((c) => !c)}
        >
          {collapsed ? "Key" : "Hide"}
        </button>
      </div>
      <div id="legendBody" className={collapsed ? "collapsed" : undefined}>
        <svg
          id="legendSvg"
          ref={svgRef}
          width={W}
          height={init.height}
          viewBox={"0 0 " + W + " " + init.height}
          role="img"
          aria-label={
            national
              ? "Legend: line width in trains per day, circle size in a city's departures plus arrivals per day"
              : "Legend: fastest-time bands 0 to 4 hours, 4 to 12 hours and 12 to 24 hours, line width in trains per day, circle size in direct trains per day"
          }
        >
          <RampDefs stopRefs={stopRefs} />
          <TimeBar groupRef={gradGroupRef} />
          <SpeedKey groupRef={speedGroupRef} look={look} />
          <WidthSteps
            headRef={widthHeadRef}
            groupRef={widthGroupRef}
            stepRefs={stepRefs}
            steps={scale.steps}
            heights={scale.steps.map((s) => stepHeight(scale, s, 1))}
            base={init.base}
          />
          <SizeSamples
            groupRef={circleGroupRef}
            headRef={circleHeadRef}
            circleRefs={circleRefs}
            boxRefs={boxRefs}
            labelRefs={circleLabelRefs}
            circles={init.circles}
            circD={init.circD}
            cbase={init.cbase}
            box={box}
            national={national}
            look={look}
          />
          <TrainsKey groupRef={animGroupRef} y={init.cbase + 24} look={look} />
          <InfraKey
            groupRef={infraGroupRef}
            hsrRef={infraHsrLineRef}
            convRef={infraConvLineRef}
            y={init.cbase + 24}
            look={look}
          />
        </svg>
      </div>
    </div>
  );
});

export default Legend;
