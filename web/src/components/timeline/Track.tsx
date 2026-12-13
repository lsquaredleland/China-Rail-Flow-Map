// The scrubber under the top row: the rush zones, the track (fill, needle and
// the range input) and the tick labels. The fill, needle, slider and the
// finish tick are written by the animation ticks through `dom`.
import type { ReactNode } from "react";
import type { TimelineDom } from "./dom";

/* Zones row (Morning Rush, Evening Rush, Arrivals Only) */
export function TimelineZones() {
  return (
    <div className="tb-zones">
      <div className="tb-zone is-rush is-morning">
        <span className="tb-zone-label">MORNING RUSH</span>
      </div>
      <div className="tb-zone is-rush is-evening">
        <span className="tb-zone-label">EVENING RUSH</span>
      </div>
      <div className="tb-zone is-tail">
        <span className="tb-zone-label">ARRIVALS ONLY</span>
      </div>
    </div>
  );
}

/* Track Bar */
export function TimelineTrack({ dom, onSliderInput }: { dom: TimelineDom; onSliderInput: (val: number) => void }) {
  return (
    <div className="tb-track">
      {/* Track Background: Day 1 (0-75%) + Diagonally Hatched Tail (75-100%) */}
      <div className="tb-track-bg">
        <div className="tb-track-tail" />
        {/* Red Filled Progress */}
        <div ref={dom.fill} className="tb-track-fill" style={{ width: "0%" }} />
      </div>

      {/* Vertical Divider Line at 75% (24:00 Day 1 ends) */}
      <div className="tb-day-end" />

      {/* Needle & Square Thumb Handle */}
      <div ref={dom.needle} className="tb-needle" style={{ left: "0%" }}>
        <div className="tb-needle-head" />
        <div className="tb-needle-stem" />
      </div>

      {/* Interactive Range Input on top */}
      <input
        ref={dom.slider}
        className="tb-slider"
        type="range"
        min="0"
        max="1000"
        step="1"
        defaultValue="0"
        aria-label="Timeline scrubber"
        onInput={(e) => onSliderInput(Number(e.currentTarget.value))}
        onChange={(e) => onSliderInput(Number(e.currentTarget.value))}
      />
    </div>
  );
}

/** The fixed Day 1 ticks: class suffix, slider value (of 1000), title, label. */
const DAY1_TICKS: { at: string; val: number; title: string; label: ReactNode }[] = [
  { at: "0", val: 0, title: "Day 1 00:00", label: "00:00" },
  { at: "6", val: 188, title: "Day 1 06:00", label: "06:00" },
  { at: "12", val: 375, title: "Day 1 12:00", label: "12:00" },
  { at: "18", val: 562, title: "Day 1 18:00", label: "18:00" },
  {
    at: "24",
    val: 750,
    title: "Day 1 24:00 (Day 1 departures complete)",
    label: (
      <>
        24:00<span className="tb-tick-long"> · Day 1 ends</span>
      </>
    ),
  },
];

/* Ticks & Labels Row */
export function TimelineTicks(p: {
  dom: TimelineDom;
  isNational: boolean;
  onSliderInput: (val: number) => void;
  onFinish: () => void;
}) {
  return (
    <div className="tb-ticks">
      {DAY1_TICKS.map((k) => (
        <button
          key={k.at}
          type="button"
          className={`tb-tick-item at-${k.at}`}
          onClick={() => p.onSliderInput(k.val)}
          title={k.title}
        >
          {k.label}
        </button>
      ))}
      {!p.isNational && (
        <button
          type="button"
          ref={p.dom.finishTick}
          className="tb-tick-item at-end"
          onClick={p.onFinish}
          title="All trains arrived"
        >
          All arrived
        </button>
      )}
    </div>
  );
}
