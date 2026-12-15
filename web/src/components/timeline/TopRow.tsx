// The timeline's top row: play, clock and rush badge; the train counters;
// speed, Finish and collapse. The clock, badge and counters are written by
// the animation ticks through `dom` (their rendered text is the initial state).
import SpeedSelect from "../SpeedSelect";
import { LoadingIcon } from "../LoadingIcon";
import type { Direction } from "../../types";
import type { TimelineDom } from "./dom";

interface TopRowProps {
  dom: TimelineDom;
  isPlaying: boolean;
  isNational: boolean;
  direction: Direction;
  /** The trains are still loading: a loading line instead of the counters. */
  waiting: boolean;
  speed: number;
  onTogglePlay: () => void;
  onSetSpeed: (s: number) => void;
  onFinish: () => void;
  onCollapse: () => void;
}

/* Top Row: Play / Clock / Rush Badge / Stats / Speed / Finish / Collapse */
export function TimelineTopRow(p: TopRowProps) {
  return (
    <div className="tb-row">
      <TopLeft dom={p.dom} isPlaying={p.isPlaying} onTogglePlay={p.onTogglePlay} />
      {p.waiting && (
        <div className="tb-loading" role="status">
          <LoadingIcon />
          Loading the trains…
        </div>
      )}
      <TopMetrics dom={p.dom} isNational={p.isNational} direction={p.direction} hidden={p.waiting} />
      <TopRight speed={p.speed} onSetSpeed={p.onSetSpeed} onFinish={p.onFinish} onCollapse={p.onCollapse} />
    </div>
  );
}

/* Left: Play button + Clock + Rush Badge */
function TopLeft({ dom, isPlaying, onTogglePlay }: { dom: TimelineDom; isPlaying: boolean; onTogglePlay: () => void }) {
  return (
    <div className="tb-left">
      <button
        type="button"
        className="tb-play"
        onClick={onTogglePlay}
        aria-label={isPlaying ? "Pause timeline" : "Play timeline"}
        title={isPlaying ? "Pause (Space)" : "Play (Space)"}
      >
        {isPlaying ? (
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
            <rect x="6" y="4" width="4" height="16" />
            <rect x="14" y="4" width="4" height="16" />
          </svg>
        ) : (
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
            <polygon points="7,4 20,12 7,20" />
          </svg>
        )}
      </button>

      <div className="tb-time">
        <span ref={dom.day} className="tb-day-label">
          DAY 1
        </span>
        <span ref={dom.clock} className="tb-clock">
          00:00
        </span>
      </div>

      <div ref={dom.badge} className="tb-badge">
        <span className="tb-badge-icon">■</span>
        <span ref={dom.badgeText}>DAY 1 REGULAR</span>
      </div>
    </div>
  );
}

/* Center: Departed / Arrived / Total columnar stats */
function TopMetrics(p: { dom: TimelineDom; isNational: boolean; direction: Direction; hidden: boolean }) {
  const { dom, isNational, direction } = p;
  // Kept mounted while hidden: the animation ticks write into its refs.
  return (
    <div className="tb-metrics-group" hidden={p.hidden}>
      <div className="tb-metric-col">
        <span ref={dom.departed} className="tb-metric-val is-accent">
          0
        </span>
        <span className="tb-metric-lbl">{isNational ? "RUNNING" : direction === "out" ? "DEPARTED" : "BOARDED"}</span>
      </div>

      {!isNational && (
        <div className="tb-metric-col">
          <span ref={dom.arrived} className="tb-metric-val is-ink">
            0
          </span>
          <span className="tb-metric-lbl">ARRIVED</span>
        </div>
      )}

      <div className="tb-metric-col">
        <span ref={dom.total} className="tb-metric-val is-total">
          0
        </span>
        <span className="tb-metric-lbl">{isNational ? "TRAINS" : "TOTAL"}</span>
      </div>
    </div>
  );
}

/* Right: speed / Finish / Collapse */
function TopRight(p: { speed: number; onSetSpeed: (s: number) => void; onFinish: () => void; onCollapse: () => void }) {
  return (
    <div className="tb-right">
      <SpeedSelect speed={p.speed} onSetSpeed={p.onSetSpeed} />

      <button
        type="button"
        className="tb-btn-action is-text"
        onClick={p.onFinish}
        title="Jump simulation to finish when all trains have arrived"
      >
        Finish
      </button>

      <button type="button" className="tb-btn-action is-icon" onClick={p.onCollapse} title="Collapse animation bar">
        <svg viewBox="0 0 24 24" width="16" height="16">
          <polyline
            points="6 9 12 15 18 9"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
    </div>
  );
}
