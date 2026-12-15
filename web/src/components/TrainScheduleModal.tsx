import { useId, useState, type RefObject } from "react";
import type { DepVM, ArrVM, DistUnit, RawTrain, SchedulesData } from "../types";
import type { MapApi } from "./MapHost";
import type { MapStyle } from "../lib";
import { TrainCard, cardBand } from "./MapCards";
import { badgeAndNumber, cardSummary, journeyTicks, nowBlock, type TrainVM } from "./schedule/align";
import { useCloseWithTimeline, useEscape, useLiveAnim, useScheduleModel, useStopWindow } from "./schedule/hooks";
import { NowSection, OriginLine, ScheduleActions, ScheduleHeader } from "./schedule/Header";
import { ModalShell } from "./schedule/ModalShell";
import { LoadingIcon } from "./LoadingIcon";
import { StopTable } from "./schedule/StopTable";

interface Props {
  code: string | null;
  trainT: number | null; // train_table index; keys the schedules file
  trainRow?: RawTrain | null | undefined; // its train_table row (run days)
  calendar?: readonly string[] | undefined;
  onClose: () => void;
  schedulesData: SchedulesData | null;
  stationTable: { zh: string; en: string }[];
  /** The resolved map style (skin × mode). */
  style: MapStyle;
  unit?: DistUnit | undefined;
  trainVM?: DepVM | ArrVM | null | undefined;
  currentTime?: number | undefined;
  isIsolated?: boolean | undefined;
  onToggleIsolate?: ((code: string) => void) | undefined;
  onJumpToTime?: ((mins: number) => void) | undefined;
  /** "Play from origin": the clock at the train's departure, the animation open and running. */
  onPlayFrom?: ((mins: number) => void) | undefined;
  mapRef?: RefObject<MapApi | null> | undefined;
  originCityZh?: string | undefined;
  originCityEn?: string | undefined;
  direction?: string | undefined;
  /** National mode: no origin; the train's own first stop anchors the times and
      the clock wraps every 24 h, so the live time is folded into the train's run. */
  national?: boolean | undefined;
  /** The 24h animation bar is open; closing it removes a minimised card. */
  timelineOpen?: boolean | undefined;
}

export default function TrainScheduleModal({
  code,
  trainT,
  trainRow,
  calendar,
  onClose,
  schedulesData,
  stationTable,
  style,
  unit = "km",
  currentTime,
  isIsolated = false,
  onToggleIsolate,
  onJumpToTime,
  onPlayFrom,
  mapRef,
  originCityZh,
  originCityEn,
  direction,
  national = false,
  timelineOpen,
  trainVM: trainVMProp,
}: Props) {
  const titleId = useId();
  const [minimized, setMinimized] = useState(false);
  useCloseWithTimeline(timelineOpen, minimized, onClose);
  const { rawTime, isPlaying } = useLiveAnim(mapRef, currentTime);
  useEscape(onClose);
  const m = useScheduleModel({
    code,
    trainT,
    trainRow,
    schedulesData,
    stationTable,
    trainVMProp,
    national,
    originCityZh,
    originCityEn,
    rawTime,
  });
  const { trainVM, originStop, alignedStops, liveTime, currentStatus: st, startIdx } = m;
  const { scrollRef, win, updateWindow } = useStopWindow(code, alignedStops, st, minimized);

  if (!code) return null;

  const cls = trainVM ? trainVM.cls : code.charAt(0);

  // Minimized floating train card (not modal: the map stays usable)
  if (minimized) {
    const card = cardSummary(code, alignedStops, st, trainVM);
    return (
      <TrainCard
        code={code}
        route={card.route}
        state={card.state}
        leg={card.leg}
        band={cardBand(trainVM ? trainVM.dur : 0, style)}
        isolated={isIsolated}
        onTimetable={() => setMinimized(false)}
        onClose={onClose}
        closeLabel="Close timetable"
        ariaLabel={`Train ${code} schedule (minimized)`}
      />
    );
  }

  const n = alignedStops ? alignedStops.length : 0;
  const firstStop = alignedStops && n > 0 ? alignedStops[startIdx] : null;
  const lastStop = alignedStops && n > 0 ? alignedStops[n - 1] : null;
  const pct = Math.round(m.overallProgress * 100);
  const now = alignedStops && firstStop && lastStop ? nowBlock(alignedStops, lastStop, st, liveTime, pct) : null;
  // Jump-to-time: "Play from origin" opens the train card (the map stays unobscured).
  const playFrom = (vm: TrainVM) => () => {
    if (onPlayFrom) {
      onPlayFrom(vm.depMins);
      setMinimized(true);
    } else onJumpToTime?.(vm.depMins);
  };

  return (
    <ModalShell className={"tsm-dialog sg" + (isIsolated ? " is-isolated" : "")} titleId={titleId} onClose={onClose}>
      <ScheduleHeader
        code={code}
        titleId={titleId}
        trainVM={trainVM}
        trainRow={trainRow}
        calendar={calendar}
        n={n}
        {...badgeAndNumber(cls, code)}
        onMinimize={() => setMinimized(true)}
        onClose={onClose}
      />

      {(onToggleIsolate || (trainVM && (onPlayFrom || onJumpToTime))) && direction !== "in" && (
        <ScheduleActions
          isIsolated={isIsolated}
          onIsolate={onToggleIsolate ? () => onToggleIsolate(code) : undefined}
          playFrom={trainVM && (onPlayFrom || onJumpToTime) ? { dep: trainVM.dep, onPlay: playFrom(trainVM) } : null}
        />
      )}

      {originStop && <OriginLine originStop={originStop} />}

      {direction !== "in" && now && firstStop && lastStop && alignedStops && (
        <NowSection
          now={now}
          st={st}
          isPlaying={isPlaying}
          ticks={journeyTicks(alignedStops, startIdx)}
          firstStop={firstStop}
          lastStop={lastStop}
        />
      )}

      <div className="sg-scroll" ref={scrollRef} onScroll={updateWindow}>
        {!alignedStops ? (
          <div className="tsm-empty" role={schedulesData ? undefined : "status"}>
            {schedulesData ? (
              "Schedule not available for this service."
            ) : (
              <>
                <LoadingIcon />
                Loading the timetable…
              </>
            )}
          </div>
        ) : (
          <StopTable
            stops={alignedStops}
            originStop={originStop}
            st={st}
            liveTime={liveTime}
            legProgress={m.legProgress}
            unit={unit}
            onJumpToTime={onJumpToTime}
          />
        )}
      </div>

      <footer className="sg-foot">
        <span>{onJumpToTime ? "Select a station to jump the simulation to it" : ""}</span>
        <span>{n > 0 ? `Stops ${win[0]} to ${Math.min(win[1], n)} of ${n}` : ""}</span>
      </footer>
    </ModalShell>
  );
}
