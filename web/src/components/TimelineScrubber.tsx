import { useRef, useState, type FC, type RefObject } from "react";
import type { MapApi } from "./MapHost";
import type { Direction } from "../types";
import type { MapStyle } from "../lib";
import { paintTrack, useTimelineDom } from "./timeline/dom";
import { useTimelineAnim, useTimelineKeys, type TimelineLive } from "./timeline/hooks";
import { sliderPct, sliderToTime } from "./timeline/time";
import { TimelineTopRow } from "./timeline/TopRow";
import { TimelineTicks, TimelineTrack, TimelineZones } from "./timeline/Track";

export interface TimelineScrubberProps {
  mapRef: RefObject<MapApi | null>;
  /** The resolved map style (skin × mode). */
  style: MapStyle;
  direction: Direction;
  /** Its trains are still loading (lib/loading timelineWaiting). */
  waiting?: boolean;
  originZh?: string | undefined;
  onCollapse?: (() => void) | undefined;
}

export const TimelineScrubber: FC<TimelineScrubberProps> = ({ mapRef, style, direction, waiting, onCollapse }) => {
  const dom = useTimelineDom();
  const live = useRef<TimelineLive>({
    playing: false,
    time: 360,
    speed: 30,
    totalMins: 1440,
    totalDays: 1,
    national: false,
  });

  // Minimal React state: only toggled on user interactions or discrete state flips
  const [isPlaying, setIsPlaying] = useState(false);
  const [speed, setSpeed] = useState(30);
  const [isCollapsed, setIsCollapsed] = useState(true);
  // National mode (D13): Running / Trains counters, a one-day clock with no finish.
  const [isNational, setIsNational] = useState(false);

  useTimelineAnim(mapRef, dom, live, { setIsPlaying, setIsNational, setSpeed }, style, direction, isNational);
  useTimelineKeys(mapRef, dom.slider, live);

  const map = () => mapRef.current;
  const handleSliderInput = (val: number) => {
    const tMins = sliderToTime(val, live.current.totalMins || 1440);
    live.current.time = tMins;
    map()?.setTime?.(tMins);
    paintTrack(dom, sliderPct(val));
  };
  const handleSetSpeed = (s: number) => {
    setSpeed(s);
    live.current.speed = s;
    map()?.setSpeed?.(s);
  };
  const handleJumpToFinish = () => {
    const totM = live.current.totalMins || 1440;
    live.current.time = totM;
    map()?.setPlaying?.(false);
    map()?.setTime?.(totM);
    if (dom.slider.current) {
      dom.slider.current.value = "1000";
    }
    paintTrack(dom, "100");
  };
  const handleCollapse = () => {
    if (onCollapse) {
      onCollapse();
    } else {
      setIsCollapsed(true);
    }
    map()?.setPlaying?.(false);
    map()?.setAnimEnabled?.(false);
  };
  const handleExpand = () => {
    setIsCollapsed(false);
    // Turning the animation on sets its start time (anim.ts animStartMins).
    map()?.setAnimEnabled?.(true);
    map()?.setSpeed?.(30);
    map()?.setPlaying?.(true);
  };

  // If user collapsed the timeline in-place without parent controlling collapse
  if (isCollapsed && !onCollapse) return <CollapsedBar onExpand={handleExpand} />;

  return (
    <div className="timeline-bar-dock" aria-busy={waiting || undefined}>
      <TimelineTopRow
        dom={dom}
        isPlaying={isPlaying}
        isNational={isNational}
        direction={direction}
        waiting={waiting === true}
        speed={speed}
        onTogglePlay={() => map()?.togglePlaying?.()}
        onSetSpeed={handleSetSpeed}
        onFinish={handleJumpToFinish}
        onCollapse={handleCollapse}
      />

      {/* Bottom Scrubber: Zones Header + Track with Hatched Tail + Tick Labels */}
      <div className="tb-scrub">
        <TimelineZones />
        <TimelineTrack dom={dom} onSliderInput={handleSliderInput} />
        <TimelineTicks
          dom={dom}
          isNational={isNational}
          onSliderInput={handleSliderInput}
          onFinish={handleJumpToFinish}
        />
      </div>
    </div>
  );
};

function CollapsedBar({ onExpand }: { onExpand: () => void }) {
  return (
    <div className="timeline-collapsed-bar">
      <button
        type="button"
        className="tl-expand-btn"
        onClick={onExpand}
        title="Expand 24h train flow animation controls"
      >
        <span className="tl-expand-dot" />
        <span>24h Flow Animation · Expand ▴</span>
      </button>
    </div>
  );
}
