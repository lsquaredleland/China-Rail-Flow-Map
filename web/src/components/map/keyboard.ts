/* Keyboard map control: arrows or W/A/S/D pan, + / - zoom, unless typing in
   a field or a dialog (the train schedule) is open; Shift+arrows belong to the
   timeline. Every held key is one motion: it accelerates for RAMP ms, then
   runs at full speed, and after release (never before RAMP) it glides to rest
   with time constant GLIDE. So a tap is one smooth glide of about `tap` (a
   fifth of the view's shorter side, or one zoom step), a hold is a steady pan
   or zoom, and keys combine (diagonals, pan while zooming). Positions are a
   closed-form function of time, so the frame rate does not change the
   distance. */
import { nudgeView } from "./camera";
import type { MapCtx } from "./context";

/** Keyboard map control: arrows or W/A/S/D pan (the same speed on both axes), +/- zoom.
    Null when the key is not a map key (or carries a modifier: Shift+arrows scrub
    the 24h timeline). */
export function mapKeyAction(
  e: Pick<KeyboardEvent, "key" | "shiftKey" | "altKey" | "ctrlKey" | "metaKey">,
): { pan: [number, number] } | { zoom: number } | null {
  if (e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) {
    // "+" is Shift+"=" on most layouts
    return e.key === "+" && e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey ? { zoom: 1.45 } : null;
  }
  switch (e.key) {
    case "ArrowLeft":
    case "a":
    case "A":
      return { pan: [-1, 0] };
    case "ArrowRight":
    case "d":
    case "D":
      return { pan: [1, 0] };
    case "ArrowUp":
    case "w":
    case "W":
      return { pan: [0, -1] };
    case "ArrowDown":
    case "s":
    case "S":
      return { pan: [0, 1] };
    case "+":
    case "=":
      return { zoom: 1.45 };
    case "-":
    case "_":
      return { zoom: 1 / 1.45 };
    default:
      return null;
  }
}

export const RAMP = 150;
export const GLIDE = 120;

/** Distance travelled `t` ms after the key went down, released at `tr` ms
    (null while held), for a motion whose tap covers `tap`. */
export function motionAt(t: number, tr: number | null, tap: number): number {
  // tap = V*RAMP/2 + V*GLIDE  ->  full speed V (per ms)
  const V = tap / (RAMP / 2 + GLIDE);
  const te = tr === null ? Infinity : Math.max(tr, RAMP);
  const ramp = (u: number) => (u <= RAMP ? (V * u * u) / (2 * RAMP) : (V * RAMP) / 2 + V * (u - RAMP));
  if (t <= te) return ramp(t);
  return ramp(te) + V * GLIDE * (1 - Math.exp(-(t - te) / GLIDE));
}

/** True once a released motion has (visibly) come to rest. */
export function motionDone(t: number, tr: number | null): boolean {
  return tr !== null && t - Math.max(tr, RAMP) > 6 * GLIDE;
}

export interface Motion {
  /** Pan direction (unit steps of x, y) or zoom (log factor per tap). */
  dir: [number, number];
  zoom: number;
  t0: number;
  tr: number | null;
  /** Distance already applied (pan: in taps, zoom: in log units). */
  applied: number;
}

/** Listens for map keys on the window and moves M's view, one nudge per
    animation frame while any motion runs. Returns the detach function. */
export function attachKeyboard(M: MapCtx): () => void {
  const motions = new Map<string, Motion>();
  let raf = 0;
  const frame = () => {
    raf = 0;
    const st = M.S.current;
    const now = performance.now();
    let dx = 0;
    let dy = 0;
    let dz = 0;
    for (const [code, m] of motions) {
      const t = now - m.t0;
      const tr = m.tr === null ? null : m.tr - m.t0;
      const d = motionAt(t, tr, 1);
      const delta = d - m.applied;
      m.applied = d;
      if (m.zoom) dz += delta * m.zoom;
      else {
        // one distance for both axes (the view is wider than tall)
        const tap = Math.min(st.W, st.H) / 5;
        dx += delta * m.dir[0] * tap;
        dy += delta * m.dir[1] * tap;
      }
      if (motionDone(t, tr)) motions.delete(code);
    }
    // diagonals at the same speed as straight moves
    if (dx && dy) {
      dx *= Math.SQRT1_2;
      dy *= Math.SQRT1_2;
    }
    if (dx || dy || dz) nudgeView(M, dx, dy, dz);
    if (motions.size) raf = requestAnimationFrame(frame);
  };
  const onDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented) return;
    const a = mapKeyAction(e);
    if (!a) return;
    const el = document.activeElement;
    if (
      el &&
      (el.tagName === "INPUT" ||
        el.tagName === "TEXTAREA" ||
        el.tagName === "SELECT" ||
        (el instanceof HTMLElement && el.isContentEditable))
    )
      return;
    if (document.querySelector('[aria-modal="true"]')) return;
    const st = M.S.current;
    if (st.W <= 0 || st.H <= 0) return;
    e.preventDefault();
    const live = motions.get(e.code);
    if (e.repeat && live && live.tr === null) return; // held: the motion already runs
    motions.set(e.code, {
      dir: "pan" in a ? a.pan : [0, 0],
      zoom: "zoom" in a ? Math.log(a.zoom) : 0,
      t0: performance.now(),
      tr: null,
      applied: 0,
    });
    if (!raf) raf = requestAnimationFrame(frame);
  };
  const release = (code: string) => {
    const m = motions.get(code);
    if (m && m.tr === null) m.tr = performance.now();
  };
  const onUp = (e: KeyboardEvent) => release(e.code);
  const onBlur = () => {
    for (const code of motions.keys()) release(code);
  };
  window.addEventListener("keydown", onDown);
  window.addEventListener("keyup", onUp);
  window.addEventListener("blur", onBlur);
  return () => {
    window.removeEventListener("keydown", onDown);
    window.removeEventListener("keyup", onUp);
    window.removeEventListener("blur", onBlur);
    if (raf) cancelAnimationFrame(raf);
  };
}
