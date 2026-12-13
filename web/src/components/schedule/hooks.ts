// The timetable modal's state and effects: the live clock, Esc, closing a
// minimised card with the animation bar, the derived timetable model and the
// scroll window the footer reports.
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { RawTrain, ScheduleStop, SchedulesData } from "../../types";
import type { MapApi } from "../MapHost";
import { formatScheduleStops, tripStatus, unrollStops } from "../../lib";
import type { AlignedStop } from "../../lib";
import {
  alignStops,
  focusIndex,
  foldNationalTime,
  matchesOrigin,
  nationalTrainVM,
  spanProgress,
  type Status,
  type TrainVM,
} from "./align";

/** The simulation clock and play state, following live ticks. */
export function useLiveAnim(mapRef: RefObject<MapApi | null> | undefined, currentTime: number | undefined) {
  const [rawTime, setLiveTime] = useState<number>(() => currentTime ?? 360);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);

  // Subscribe to live simulation ticks
  useEffect(() => {
    if (!mapRef?.current?.subscribeAnim) return;
    const unsub = mapRef.current.subscribeAnim((st) => {
      setLiveTime(st.time);
      setIsPlaying(st.isPlaying);
    });
    return unsub;
  }, [mapRef]);

  return { rawTime, isPlaying };
}

/** Esc closes the modal. */
export function useEscape(onClose: () => void): void {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);
}

/** Closing the animation bar closes a minimised card (it tracks the clock). */
export function useCloseWithTimeline(timelineOpen: boolean | undefined, minimized: boolean, onClose: () => void): void {
  const prevTimelineOpen = useRef(timelineOpen);
  useEffect(() => {
    const was = prevTimelineOpen.current;
    prevTimelineOpen.current = timelineOpen;
    if (was && !timelineOpen && minimized) onClose();
  }, [timelineOpen, minimized, onClose]);
}

interface ModelInput {
  code: string | null;
  trainT: number | null;
  trainRow: RawTrain | null | undefined;
  schedulesData: SchedulesData | null;
  stationTable: { zh: string; en: string }[];
  trainVMProp: TrainVM | null | undefined;
  national: boolean;
  originCityZh: string | undefined;
  originCityEn: string | undefined;
  rawTime: number;
}

export interface ScheduleModel {
  trainVM: TrainVM | null | undefined;
  originStop: ScheduleStop | null;
  alignedStops: AlignedStop[] | null;
  liveTime: number;
  currentStatus: Status;
  startIdx: number;
  overallProgress: number;
  legProgress: number;
}

/** The train's stops on the simulation clock and where the train is on them. */
export function useScheduleModel(p: ModelInput): ScheduleModel {
  const { code, trainT, trainRow, schedulesData, stationTable, trainVMProp, national, rawTime } = p;
  const stops = useMemo(() => {
    if (!code || trainT === null || !schedulesData) return null;
    return formatScheduleStops(schedulesData, stationTable, trainT);
  }, [code, trainT, schedulesData, stationTable]);

  // The stops on one monotonic clock, unrolled once (midnight rollovers).
  const unrolled = useMemo(() => (stops ? unrollStops(stops) : null), [stops]);

  const trainVM = useMemo<TrainVM | null | undefined>(() => {
    if (trainVMProp || !national || !unrolled || unrolled.stops.length < 2 || !code) return trainVMProp;
    return nationalTrainVM(unrolled, code, trainRow);
  }, [trainVMProp, national, unrolled, code, trainRow]);

  // Identify the station corresponding to the currently selected city (e.g. Guangzhou, Wuhan, Beijing)
  const originStationZh = trainVM ? trainVM.fsZh || trainVM.tsZh || "" : "";
  const { originCityZh, originCityEn } = p;
  const isOrigin = useCallback(
    (s: { stZh: string; stEn: string }) => matchesOrigin(s, originStationZh, originCityZh, originCityEn),
    [originStationZh, originCityZh, originCityEn],
  );

  const originStop = useMemo(() => {
    if (!stops || national) return null; // national mode has no selected origin
    return stops.find(isOrigin) || null;
  }, [stops, national, isOrigin]);

  const alignedStops = useMemo<AlignedStop[] | null>(() => {
    if (!unrolled || unrolled.stops.length === 0) return null;
    return alignStops(unrolled, trainVM, isOrigin);
  }, [unrolled, trainVM, isOrigin]);

  const liveTime = useMemo(() => {
    if (!national || !alignedStops || alignedStops.length === 0) return rawTime;
    return foldNationalTime(alignedStops, rawTime);
  }, [national, alignedStops, rawTime]);

  // Determine current active trip status
  const currentStatus = useMemo(() => tripStatus(alignedStops, liveTime), [alignedStops, liveTime]);

  // In the origin view the journey runs from the selected origin's stop (the
  // stops before it are still listed); in national mode, from the first stop.
  const startIdx =
    originStop && alignedStops
      ? Math.max(
          0,
          alignedStops.findIndex((s) => s.stIdx === originStop.stIdx),
        )
      : 0;
  const overallProgress = useMemo(() => {
    if (!alignedStops || alignedStops.length === 0) return 0;
    return spanProgress(alignedStops, startIdx, alignedStops.length - 1, liveTime);
  }, [alignedStops, liveTime, startIdx]);

  const legProgress = useMemo(() => {
    if (!currentStatus || currentStatus.state !== "transit" || !alignedStops) return 0;
    return spanProgress(alignedStops, currentStatus.fromIdx, currentStatus.toIdx, liveTime);
  }, [currentStatus, alignedStops, liveTime]);

  return { trainVM, originStop, alignedStops, liveTime, currentStatus, startIdx, overallProgress, legProgress };
}

const rowTop = (el: HTMLElement, r: HTMLElement) =>
  r.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;

// The timetable scrolls; the footer says which stops are in view, and the
// list opens on the train's current position.
export function useStopWindow(
  code: string | null,
  alignedStops: AlignedStop[] | null,
  currentStatus: Status,
  minimized: boolean,
) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [win, setWin] = useState<[number, number]>([1, 1]);
  const updateWindow = () => {
    const el = scrollRef.current;
    if (!el) return;
    const head = el.querySelector("thead")?.getBoundingClientRect().height ?? 0;
    let a = 0,
      b = 0;
    el.querySelectorAll<HTMLElement>("tr[data-stop]").forEach((r) => {
      const mid = rowTop(el, r) + r.offsetHeight / 2;
      if (mid >= el.scrollTop + head && mid <= el.scrollTop + el.clientHeight) {
        const i = Number(r.dataset["stop"]) + 1;
        if (!a) a = i;
        b = i;
      }
    });
    if (a) setWin((w) => (w[0] === a && w[1] === b ? w : [a, b]));
  };
  const openedOn = useRef<string | null>(null);
  const focusIdx = focusIndex(currentStatus, alignedStops);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !alignedStops || openedOn.current === code) {
      updateWindow();
      return;
    }
    openedOn.current = code;
    // Start the window two stops above the current one, its first row flush
    // under the sticky column header (not cut by it).
    const row = el.querySelector<HTMLElement>(`tr[data-stop="${Math.max(0, focusIdx - 2)}"]`);
    const head = el.querySelector("thead")?.getBoundingClientRect().height ?? 0;
    if (row) el.scrollTop = Math.max(0, rowTop(el, row) - head);
    updateWindow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, alignedStops, minimized]);

  return { scrollRef, win, updateWindow };
}
