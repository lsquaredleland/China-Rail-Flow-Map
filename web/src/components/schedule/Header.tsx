// The timetable dialog's top: the title block, the action buttons, the
// origin line and the "now" block with the journey progress bar.
import type { RawTrain } from "../../types";
import { RunsLabel } from "../departures/RunsCell";
import { fmtDurationWords, stationName } from "../../lib";
import type { AlignedStop } from "../../lib";
import type { ScheduleStop } from "../../types";
import type { NowBlock, Status, TrainVM } from "./align";

export function ScheduleHeader(p: {
  code: string;
  titleId: string;
  trainVM: TrainVM | null | undefined;
  trainRow: RawTrain | null | undefined;
  calendar: readonly string[] | undefined;
  n: number;
  badge: string;
  number: string;
  isHighSpeed: boolean;
  onMinimize: () => void;
  onClose: () => void;
}) {
  const { trainVM, trainRow, n } = p;
  return (
    <header className="sg-head">
      <span className={"sg-badge" + (p.isHighSpeed ? " is-hs" : "")} aria-hidden="true">
        {p.badge}
      </span>
      <span className="sg-num">{p.number}</span>
      <div className="sg-title-block">
        <h2 className="sg-title" id={p.titleId}>
          {trainVM
            ? `${stationName(trainVM.fsZh, trainVM.fsEn, "en-zh")} → ${stationName(trainVM.tsZh, trainVM.tsEn, "en-zh")}`
            : `Train ${p.code}`}
        </h2>
        <p className="sg-sub">
          {trainVM ? (
            <>
              Dep <b>{trainVM.dep}</b> · Arr <b>{trainVM.arr}</b> · {fmtDurationWords(trainVM.dur)}
              {n > 0 ? ` · ${n} calling stops` : ""}
            </>
          ) : (
            "Full station timetable"
          )}
        </p>
        {trainRow?.days ? (
          <p className="sg-sub">
            Runs <RunsLabel days={trainRow.days} pattern={trainRow.pattern} calendar={p.calendar} />
          </p>
        ) : null}
      </div>
      <div className="sg-win">
        <button type="button" onClick={p.onMinimize} title="Minimize to floating HUD" aria-label="Minimize timetable">
          –
        </button>
        <button type="button" onClick={p.onClose} title="Close (Esc)" aria-label="Close timetable">
          ✕
        </button>
      </div>
    </header>
  );
}

export function ScheduleActions(p: {
  isIsolated: boolean;
  /** Isolate toggle, when offered. */
  onIsolate: (() => void) | undefined;
  /** "Play from origin" with its departure clock, when offered. */
  playFrom: { dep: string; onPlay: () => void } | null;
}) {
  return (
    <div className="sg-actions">
      {p.onIsolate && (
        <button type="button" className={"sg-btn" + (p.isIsolated ? " is-on" : "")} onClick={p.onIsolate}>
          {p.isIsolated ? "✕ Show all trains" : "◎ Isolate on map"}
        </button>
      )}
      {p.playFrom && (
        <button
          type="button"
          className="sg-btn is-primary"
          onClick={p.playFrom.onPlay}
          title={`Start the clock at ${p.playFrom.dep} and play`}
        >
          ▶ Play from origin · {p.playFrom.dep}
        </button>
      )}
    </div>
  );
}

export function OriginLine({ originStop }: { originStop: ScheduleStop }) {
  return (
    <div className="sg-origin">
      <span className="sg-kicker">Your origin</span>
      <span>
        <b>{stationName(originStop.stZh, originStop.stEn, "en-zh")}</b>
        {originStop.arr !== "—" ? ` · arr ${originStop.arr}` : ""} · dep {originStop.dep}
        {originStop.dwellMins > 0 ? ` · ${originStop.dwellMins} min dwell` : ""}
      </span>
    </div>
  );
}

export function NowSection(p: {
  now: NowBlock;
  st: Status;
  isPlaying: boolean;
  ticks: number[];
  firstStop: AlignedStop;
  lastStop: AlignedStop;
}) {
  const { now, firstStop, lastStop } = p;
  return (
    <section className={"sg-now is-" + (p.st?.state ?? "pre")} aria-live={p.isPlaying ? "off" : "polite"}>
      <div className="sg-now-row">
        <div className="sg-now-text">
          <div className="sg-kicker is-red">{now.label}</div>
          <div className="sg-now-title">{now.title}</div>
          <div className="sg-now-sub">{now.sub}</div>
        </div>
        <div className="sg-pct">
          <b>{now.pct}</b>
          <span>%</span>
          <small>of journey</small>
        </div>
      </div>
      <div className="sg-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={now.pct}>
        <div className="sg-bar-fill" style={{ width: `${now.pct}%` }} />
        <i className="sg-tick is-end" style={{ left: "0%" }} />
        {p.ticks.map((t, i) => (
          <i key={i} className="sg-tick" style={{ left: `${Math.max(0, Math.min(1, t)) * 100}%` }} />
        ))}
        <i className="sg-tick is-end" style={{ left: "100%" }} />
        <i className="sg-bar-mark" style={{ left: `${now.pct}%` }} />
      </div>
      <div className="sg-bar-labels">
        <span>
          {firstStop.dep} {firstStop.stEn || firstStop.stZh}
        </span>
        <span>
          {lastStop.stEn || lastStop.stZh} {lastStop.arr}
        </span>
      </div>
    </section>
  );
}
