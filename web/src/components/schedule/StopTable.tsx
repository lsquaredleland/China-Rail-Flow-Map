// The timetable itself: one row per stop and, between the last stop passed
// and the next, a row showing where the train is on that leg.
import { Fragment } from "react";
import type { DistUnit } from "../../types";
import { fmtDurationWords, stationName } from "../../lib";
import type { AlignedStop } from "../../lib";
import type { ScheduleStop } from "../../types";
import { jumpTimeOf, legDist, type Status } from "./align";

interface TableProps {
  stops: AlignedStop[];
  originStop: ScheduleStop | null;
  st: Status;
  liveTime: number;
  legProgress: number;
  unit: DistUnit;
  onJumpToTime: ((mins: number) => void) | undefined;
}

export function StopTable(p: TableProps) {
  const { stops, originStop, st, liveTime } = p;
  const n = stops.length;
  return (
    <table className="sg-table">
      <thead>
        <tr>
          <th className="sg-c-idx">#</th>
          <th className="sg-c-st">Station</th>
          <th className="sg-c-n">Leg</th>
          <th className="sg-c-n">Arr</th>
          <th className="sg-c-n">Dep</th>
          <th className="sg-c-n">Stop</th>
        </tr>
      </thead>
      <tbody>
        {stops.map((s, idx) => {
          const isCurrent = st?.state === "stopped" && st.stopIdx === idx;
          const flags = {
            isOriginCity: !!originStop && s.stIdx === originStop.stIdx,
            isCurrent,
            isPast: s.simDepMins >= 0 ? liveTime > s.simDepMins : liveTime >= s.simArrMins,
            isNext: st?.state === "transit" && st.toIdx === idx,
          };
          return (
            <Fragment key={idx}>
              <StopRow s={s} idx={idx} {...flags} st={st} unit={p.unit} onJumpToTime={p.onJumpToTime} />
              {/* Between the last stop passed and the next: where the train is on this leg. */}
              {st?.state === "transit" && st.fromIdx === idx && idx < n - 1 && (
                <LegRow next={stops[idx + 1]} eta={st.eta} legProgress={p.legProgress} unit={p.unit} />
              )}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
}

interface RowProps {
  s: AlignedStop;
  idx: number;
  isOriginCity: boolean;
  isCurrent: boolean;
  isPast: boolean;
  isNext: boolean;
  st: Status;
  unit: DistUnit;
  onJumpToTime: ((mins: number) => void) | undefined;
}

function StopRow({ s, idx, isOriginCity, isCurrent, isPast, isNext, st, unit, onJumpToTime }: RowProps) {
  return (
    <tr
      data-stop={idx}
      className={
        "sg-row" +
        (onJumpToTime ? " is-jumpable" : "") +
        (isOriginCity ? " is-origin" : "") +
        (isCurrent ? " is-current" : "") +
        (isNext ? " is-next" : "") +
        (isPast && !isCurrent ? " is-past" : "")
      }
      onClick={() => {
        if (onJumpToTime) onJumpToTime(jumpTimeOf(s));
      }}
      title={
        onJumpToTime
          ? `Jump the simulation to ${stationName(s.stZh, s.stEn, "zh-paren")} (${s.arr !== "—" ? s.arr : s.dep})`
          : undefined
      }
    >
      <td className="sg-c-idx">
        {isNext ? (
          <span className="sg-next-mark">▶</span>
        ) : isPast || isCurrent ? (
          <span className="sg-check">✓</span>
        ) : (
          idx + 1
        )}
      </td>
      <td className="sg-c-st">
        <StationCell
          s={s}
          isOriginCity={isOriginCity}
          isCurrent={isCurrent}
          isNext={isNext}
          st={st}
          onJumpToTime={onJumpToTime}
        />
      </td>
      <td className="sg-c-n">{idx > 0 && (s.legKm ?? 0) > 0 ? legDist(s.legKm!, unit) : "—"}</td>
      <td className="sg-c-n">{s.arr}</td>
      <td className="sg-c-n is-dep">{s.dep}</td>
      <td className="sg-c-n sg-dwell">{s.dwellMins > 0 ? `${s.dwellMins} min` : "—"}</td>
    </tr>
  );
}

// The station name doubles as the keyboard path to "jump the
// simulation to this stop" (a real button; the row click stays).
function StationCell(p: Pick<RowProps, "s" | "isOriginCity" | "isCurrent" | "isNext" | "st" | "onJumpToTime">) {
  const { s, st, onJumpToTime } = p;
  const name = (
    <>
      <span className="sg-zh">
        {s.stZh}
        {p.isOriginCity && <span className="sg-chip is-solid">Your origin</span>}
        {p.isCurrent && <span className="sg-chip">At station</span>}
        {p.isNext && <span className="sg-chip">Next stop · {st?.state === "transit" ? st.eta : 0} min</span>}
      </span>
      {s.stEn && s.stEn !== s.stZh && <span className="sg-en">{s.stEn}</span>}
    </>
  );
  return onJumpToTime ? (
    <button
      type="button"
      className="sg-jump-btn"
      onClick={(e) => {
        e.stopPropagation();
        onJumpToTime(jumpTimeOf(s));
      }}
    >
      {name}
    </button>
  ) : (
    name
  );
}

function LegRow({
  next,
  eta,
  legProgress,
  unit,
}: {
  next: AlignedStop;
  eta: number;
  legProgress: number;
  unit: DistUnit;
}) {
  const lp = Math.round(legProgress * 100);
  return (
    <tr className="sg-legrow">
      <td colSpan={6}>
        <div className="sg-leg-head">
          <span className="sg-kicker is-red">
            Now{(next.legKm ?? 0) > 0 ? ` · ${legDist(next.legKm!, unit)} leg` : ""}
          </span>
          <span>
            <b>{lp}%</b> · {fmtDurationWords(eta)} to {next.stEn || next.stZh}
          </span>
        </div>
        <div className="sg-bar is-leg">
          <div className="sg-bar-fill" style={{ width: `${lp}%` }} />
          <i className="sg-bar-mark" style={{ left: `${lp}%` }} />
        </div>
      </td>
    </tr>
  );
}
