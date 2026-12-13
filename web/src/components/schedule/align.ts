// The timetable modal's view maths on top of lib/tripStatus: the national
// stand-in for the origin row, aligning the stops to the simulation clock,
// the progress figures and the text of the "now" block and the train card.
import type { ArrVM, DepVM, DistUnit, RawTrain } from "../../types";
import { fmtDurationWords, stationName, tripStatus, unrollStops } from "../../lib";
import type { AlignedStop } from "../../lib";
import type { TrainCardState } from "../MapCards";

type Unrolled = ReturnType<typeof unrollStops>;
export type Status = ReturnType<typeof tripStatus>;
export type TrainVM = DepVM | ArrVM;
type Named = { stZh: string; stEn: string };

// National mode has no origin row: the train's own first and last stops stand
// in for it (the same fields the origin row gives the header, the route line
// and the jump button).
export function nationalTrainVM(unrolled: Unrolled, code: string, trainRow: RawTrain | null | undefined): DepVM {
  const first = unrolled.stops[0],
    last = unrolled.stops[unrolled.stops.length - 1];
  const arrAbs = unrolled.day * 1440 + (last.arrMins >= 0 ? last.arrMins : unrolled.prev);
  const dep = first.depMins >= 0 ? first.depMins : 0;
  // A partial DepVM: only the fields the modal reads for a national train (above).
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return {
    code,
    cls: trainRow?.class ?? code.charAt(0),
    ci: trainRow?.ci ?? 7,
    dep: first.dep,
    arr: last.arr,
    depMins: dep,
    arrMins: arrAbs,
    dur: Math.max(0, arrAbs - dep),
    fsZh: first.stZh,
    fsEn: first.stEn,
    tsZh: last.stZh,
    tsEn: last.stEn,
  } as unknown as DepVM;
}

/** Whether a stop is the selected origin: its station, or the city by name. */
export function matchesOrigin(
  s: Named,
  originStationZh: string,
  originCityZh: string | undefined,
  originCityEn: string | undefined,
): boolean {
  return !!(
    (originStationZh && (s.stZh === originStationZh || s.stEn === originStationZh)) ||
    (originCityZh && (s.stZh === originCityZh || s.stZh.startsWith(originCityZh))) ||
    (originCityEn &&
      (s.stEn.toLowerCase() === originCityEn.toLowerCase() ||
        s.stEn.toLowerCase().startsWith(originCityEn.toLowerCase())))
  );
}

// Align schedule stops chronologically and anchor to the selected trainVM's simulation departure/arrival
export function alignStops(
  unrolled: Unrolled,
  trainVM: TrainVM | null | undefined,
  isOrigin: (s: Named) => boolean,
): AlignedStop[] {
  const unrolledStops = unrolled.stops;

  // The anchor stop is the selected station/city
  const anchorIdx = trainVM ? unrolledStops.findIndex(isOrigin) : -1;

  let timeShift = 0;
  if (anchorIdx >= 0 && trainVM) {
    const anchor = unrolledStops[anchorIdx];
    const isArrVM = "fcIdx" in trainVM;
    if (isArrVM && anchor.unrolledArr >= 0) {
      timeShift = trainVM.arrMins - anchor.unrolledArr;
    } else if (anchor.unrolledDep >= 0) {
      timeShift = trainVM.depMins - anchor.unrolledDep;
    }
  }

  return unrolledStops.map((s) => ({
    ...s,
    simArrMins: s.unrolledArr >= 0 ? s.unrolledArr + timeShift : -1,
    simDepMins: s.unrolledDep >= 0 ? s.unrolledDep + timeShift : -1,
  }));
}

// The national clock wraps every 24 h: take the run's occurrence at or after
// its start (a run past midnight is then still on the line after 00:00);
// between the end and the next start the train waits for tomorrow's departure.
export function foldNationalTime(stops: readonly AlignedStop[], rawTime: number): number {
  const first = stops[0].simDepMins,
    last = stops[stops.length - 1].simArrMins;
  const t = rawTime + 1440 * Math.ceil((first - rawTime) / 1440);
  return t > last ? t - 1440 : t;
}

/** How far (0..1) `liveTime` is from stop `from`'s departure to stop `to`'s arrival. */
export function spanProgress(stops: readonly AlignedStop[], from: number, to: number, liveTime: number): number {
  const a = stops[from];
  const b = stops[to];
  const dur = Math.max(1, b.simArrMins - a.simDepMins);
  return Math.max(0, Math.min(1, (liveTime - a.simDepMins) / dur));
}

/** The stop the timetable opens on: where the train is now. */
export function focusIndex(status: Status, stops: readonly AlignedStop[] | null): number {
  if (!status) return 0;
  if (status.state === "stopped") return status.stopIdx;
  if (status.state === "transit") return status.fromIdx;
  if (status.state === "post" && stops) return stops.length - 1;
  return 0;
}

/** Where each stop sits along the journey (0..1), for the progress bar ticks. */
export function journeyTicks(stops: readonly AlignedStop[], startIdx: number): number[] {
  const first = stops[startIdx];
  const last = stops[stops.length - 1];
  const total = Math.max(1, last.simArrMins - first.simDepMins);
  return stops.slice(startIdx + 1, -1).map((s) => (Math.max(s.simArrMins, s.simDepMins) - first.simDepMins) / total);
}

const nameOf = (s: Named) => stationName(s.stZh, s.stEn, "en-zh");

export interface NowBlock {
  label: string;
  title: string;
  sub: string;
  pct: number;
}

// The "now" block's state, honestly: before departure, at a station, between stops, arrived.
export function nowBlock(
  stops: readonly AlignedStop[],
  lastStop: AlignedStop,
  st: Status,
  liveTime: number,
  pct: number,
): NowBlock {
  const dest = `Arrives ${lastStop.stEn || lastStop.stZh} ${lastStop.arr}`;
  if (!st || st.state === "pre") {
    const run0 = stops[0];
    const wait = Math.max(0, Math.round(run0.simDepMins - liveTime));
    return {
      label: "Not yet departed",
      title: nameOf(run0),
      sub: `Leaves ${run0.dep} · in ${fmtDurationWords(wait)}`,
      pct: 0,
    };
  }
  if (st.state === "post")
    return { label: "Arrived", title: nameOf(lastStop), sub: `Arrived ${lastStop.arr}`, pct: 100 };
  if (st.state === "stopped") {
    const s = stops[st.stopIdx];
    return { label: "At station", title: nameOf(s), sub: `${st.text.split(" · ")[1] ?? ""} · ${dest}`, pct };
  }
  const a = stops[st.fromIdx],
    b = stops[st.toIdx];
  return { label: "En route", title: `${nameOf(a)} → ${nameOf(b)}`, sub: `${dest} · in ${st.finalEtaStr}`, pct };
}

/** The minimised train card's state, current leg and route line. */
export function cardSummary(
  code: string,
  st: readonly AlignedStop[] | null,
  status: Status,
  trainVM: TrainVM | null | undefined,
): { state: TrainCardState; leg: string; route: string } {
  const nm = (i: number) => (st ? stationName(st[i].stZh, st[i].stEn, "zh-en") : "");
  let state: TrainCardState = "en-route";
  let leg = "";
  if (status && st) {
    if (status.state === "transit") {
      leg = `${nm(status.fromIdx)} → ${nm(status.toIdx)}`;
    } else if (status.state === "stopped") {
      state = "stopped";
      leg = nm(status.stopIdx);
    } else if (status.state === "pre") {
      state = "not-departed";
      leg = `departs ${st[0].dep}`;
    } else {
      state = "arrived";
      leg = nm(st.length - 1);
    }
  }
  const route = trainVM
    ? `${stationName(trainVM.fsZh || "", trainVM.fsEn, "zh-en")} → ${stationName(trainVM.tsZh || "", trainVM.tsEn, "zh-en")}`
    : st && st.length > 1
      ? `${nm(0)} → ${nm(st.length - 1)}`
      : code;
  return { state, leg, route };
}

/** The sim time a stop row jumps to: its arrival, else its departure. */
export function jumpTimeOf(s: AlignedStop): number {
  return Math.max(0, s.simArrMins >= 0 ? s.simArrMins : s.simDepMins);
}

/** A leg's length in the chosen unit. */
export function legDist(km: number, unit: DistUnit): string {
  return unit === "mi" ? `${(km * 0.621371).toFixed(1)} mi` : `${km} km`;
}

/** The class badge and the number: "T145" -> T + 145; a plain train has no letter. */
export function badgeAndNumber(cls: string, code: string): { badge: string; number: string; isHighSpeed: boolean } {
  return {
    badge: cls === "plain" ? "普" : cls,
    number: code.startsWith(cls) && cls !== "plain" ? code.slice(cls.length) : code,
    isHighSpeed: cls === "G" || cls === "D" || cls === "C",
  };
}
