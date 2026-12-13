// The timeline's side effects: following MapHost's animation ticks (direct DOM
// writes) and the global keyboard shortcuts.
import { useEffect, type RefObject } from "react";
import type { MapApi, AnimState } from "../MapHost";
import type { Direction } from "../../types";
import type { MapStyle } from "../../lib";
import { paintFrame, type TimelineDom } from "./dom";
import { stepTime } from "./time";

/** Un-rendered transient state kept in a ref for 60fps direct-DOM execution. */
export interface TimelineLive {
  playing: boolean;
  time: number;
  speed: number;
  totalMins: number;
  totalDays: number;
  national: boolean;
}

/** The React state a tick flips, only when its value changes. */
interface TimelineFlips {
  setIsPlaying: (v: boolean) => void;
  setIsNational: (v: boolean) => void;
  setSpeed: (v: number) => void;
}

/** Subscribe to MapHost animation ticks with direct DOM updates (0% React re-render overhead). */
export function useTimelineAnim(
  mapRef: RefObject<MapApi | null>,
  dom: TimelineDom,
  live: RefObject<TimelineLive>,
  flips: TimelineFlips,
  style: MapStyle,
  direction: Direction,
  isNational: boolean,
): void {
  const { setIsPlaying, setIsNational, setSpeed } = flips;
  useEffect(() => {
    const ink = style.ink;
    const handleAnimUpdate = (state: AnimState) => {
      const L = live.current;
      const { t, totM, totDays } = paintFrame(dom, state, ink);
      L.totalMins = totM;
      L.totalDays = totDays;
      L.time = t;

      // 5. Flip play button icon only when playing boolean state changes
      if (state.isPlaying !== L.playing) {
        L.playing = state.isPlaying;
        setIsPlaying(state.isPlaying);
      }

      // 6. Flip the national labels only when the mode changes
      if (state.national !== L.national) {
        L.national = state.national;
        setIsNational(state.national);
      }

      // 7. Sync speed preset button if changed externally
      const spd = state.speed;
      if (spd && spd !== L.speed) {
        L.speed = spd;
        setSpeed(spd);
      }
    };

    let unsub: (() => void) | undefined;
    let pollInterval: number | undefined;

    const tryAttach = () => {
      if (mapRef.current?.subscribeAnim) {
        unsub = mapRef.current.subscribeAnim(handleAnimUpdate);
        const cur = mapRef.current.getAnimState?.();
        if (cur) handleAnimUpdate(cur);
        return true;
      }
      return false;
    };

    if (!tryAttach()) {
      pollInterval = window.setInterval(() => {
        if (tryAttach()) {
          clearInterval(pollInterval);
        }
      }, 80);
    }

    return () => {
      if (pollInterval) clearInterval(pollInterval);
      if (unsub) unsub();
    };
    // a skin or mode flip remounts counters: re-pull the state
  }, [mapRef, dom, live, setIsPlaying, setIsNational, setSpeed, direction, style, isNational]);
}

/** Typing in another form control keeps its keys; the slider's own keys still scrub. */
function typingElsewhere(activeEl: Element | null, slider: HTMLInputElement | null): boolean {
  return (
    !!activeEl &&
    (activeEl.tagName === "INPUT" ||
      activeEl.tagName === "TEXTAREA" ||
      activeEl.tagName === "SELECT" ||
      (activeEl instanceof HTMLElement && activeEl.isContentEditable)) &&
    activeEl !== slider
  );
}

/** Global Keyboard Shortcuts (Space, ArrowLeft, ArrowRight, Home). */
export function useTimelineKeys(
  mapRef: RefObject<MapApi | null>,
  slider: RefObject<HTMLInputElement | null>,
  live: RefObject<TimelineLive>,
): void {
  useEffect(() => {
    const seek = (t: number) => {
      live.current.time = t;
      mapRef.current?.setTime?.(t);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      const activeEl = document.activeElement;
      if (typingElsewhere(activeEl, slider.current)) return;

      const totM = live.current.totalMins || 1440;
      // Plain arrows pan the map (MapHost); Shift+arrows step the timeline,
      // and so do plain arrows while the slider itself has focus.
      const scrub = e.shiftKey || activeEl === slider.current;

      if (e.code === "Space") {
        e.preventDefault();
        mapRef.current?.togglePlaying?.();
      } else if (e.code === "ArrowLeft" && scrub) {
        e.preventDefault();
        seek(stepTime(live.current.time, totM, -10));
      } else if (e.code === "ArrowRight" && scrub) {
        e.preventDefault();
        seek(stepTime(live.current.time, totM, 10));
      } else if (e.code === "Home") {
        e.preventDefault();
        seek(0);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [mapRef, slider, live]);
}
