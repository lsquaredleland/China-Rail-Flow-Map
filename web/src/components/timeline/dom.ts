// The elements the timeline writes to directly on every animation tick
// (no React re-render), and the writes themselves.
import { createRef, useMemo, type RefObject } from "react";
import type { AnimState } from "../MapHost";
import type { MapStyle } from "../../lib";
import { clockOf, fmtTimelineClock, rushBadge, sliderPct, timeToSlider } from "./time";

export interface TimelineDom {
  day: RefObject<HTMLSpanElement | null>;
  clock: RefObject<HTMLSpanElement | null>;
  slider: RefObject<HTMLInputElement | null>;
  fill: RefObject<HTMLDivElement | null>;
  needle: RefObject<HTMLDivElement | null>;
  departed: RefObject<HTMLSpanElement | null>;
  arrived: RefObject<HTMLSpanElement | null>;
  total: RefObject<HTMLSpanElement | null>;
  badge: RefObject<HTMLDivElement | null>;
  badgeText: RefObject<HTMLSpanElement | null>;
  finishTick: RefObject<HTMLButtonElement | null>;
}

/** One stable set of element refs for the component's lifetime. */
export function useTimelineDom(): TimelineDom {
  return useMemo(
    () => ({
      day: createRef<HTMLSpanElement>(),
      clock: createRef<HTMLSpanElement>(),
      slider: createRef<HTMLInputElement>(),
      fill: createRef<HTMLDivElement>(),
      needle: createRef<HTMLDivElement>(),
      departed: createRef<HTMLSpanElement>(),
      arrived: createRef<HTMLSpanElement>(),
      total: createRef<HTMLSpanElement>(),
      badge: createRef<HTMLDivElement>(),
      badgeText: createRef<HTMLSpanElement>(),
      finishTick: createRef<HTMLButtonElement>(),
    }),
    [],
  );
}

/** Move the fill bar and the needle to `pct` (a CSS percentage without the %). */
export function paintTrack(dom: TimelineDom, pct: string): void {
  if (dom.fill.current) {
    dom.fill.current.style.width = `${pct}%`;
  }
  if (dom.needle.current) {
    dom.needle.current.style.left = `${pct}%`;
  }
}

/** Write one animation state into the DOM; returns the clamped time and the run length. */
export function paintFrame(
  dom: TimelineDom,
  state: AnimState,
  ink: MapStyle["ink"],
): { t: number; totM: number; totDays: number } {
  const totM = state.totalMins || 1440;
  const totDays = state.totalDays || Math.max(1, Math.ceil(totM / 1440));
  const t = Math.max(0, Math.min(totM, state.time));
  const { day, clock } = clockOf(t);

  // 1. Time display clock & day caption
  if (dom.day.current) {
    dom.day.current.textContent = `DAY ${day}`;
  }
  if (dom.clock.current) {
    dom.clock.current.textContent = clock;
  }
  if (dom.finishTick.current) {
    dom.finishTick.current.textContent = fmtTimelineClock(totM, totM);
  }

  // 2. Non-linear slider input value, fill progress bar, and custom needle handle
  const sliderVal = timeToSlider(t, totM);
  if (dom.slider.current) {
    dom.slider.current.value = String(Math.round(sliderVal));
  }
  paintTrack(dom, sliderPct(sliderVal));

  // 3. Train statistics (Departed, Arrived, Total)
  if (dom.departed.current) {
    dom.departed.current.textContent = (state.departed ?? 0).toLocaleString("en-US");
  }
  if (dom.arrived.current) {
    dom.arrived.current.textContent = (state.arrived ?? 0).toLocaleString("en-US");
  }
  if (dom.total.current) {
    dom.total.current.textContent = (state.total ?? 0).toLocaleString("en-US");
  }

  // 4. Time period / Rush hour badge
  if (dom.badge.current && dom.badgeText.current) {
    const b = rushBadge(t, totM, state.national);
    const color = ink[b.ink].css;
    dom.badgeText.current.textContent = b.text;
    dom.badge.current.style.borderColor = color;
    dom.badge.current.style.color = color;
  }

  return { t, totM, totDays };
}
