/* What the map and the animation bar are waiting for: data a user can ask
   for before it has loaded (docs/PACK_FORMAT.md "First-paint split"). The
   departures table, the schedule modal, the inbound flip and first paint
   have their own loading lines; these cover what the map draws on request. */
import type { Direction } from "../types";

export interface WaitInput {
  national: boolean;
  direction: Direction;
  /** The animation bar is open (the animation is on). */
  timelineOpen: boolean;
  /** A train is isolated (its path is drawn on its own). */
  isolated: boolean;
  outTablesReady: boolean;
  /** The track lengths are in (the timeline and the animation need them). */
  lengthsReady: boolean;
  /** The timetable, the out tables or the lengths failed: not a wait, an error (trainsLoadError). */
  outTablesFailed: boolean;
  lengthsFailed: boolean;
  /** National mode draws its flows (the toggle). */
  natFlowsOn: boolean;
  nationalFlowsLoaded: boolean;
  nationalFlowsFailed: boolean;
  nationalTrainsLoaded: boolean;
  nationalTrainsFailed: boolean;
  /** A starter atlas is drawn and the full data is on its way (atlasLoader). */
  fullPending?: boolean | undefined;
}

/** The origin view's animation data (the timetable, the out tables, then
    the track lengths) is not all here and nothing of it failed. */
function originTrainsWaiting(i: WaitInput): boolean {
  if (i.outTablesFailed || i.lengthsFailed) return false;
  return !i.outTablesReady || !i.lengthsReady;
}

/** The animation's trains are asked for and not here yet. The origin view
    animates its departures (the out tables and the track lengths); national
    mode its national trains. A failed load is not a wait (it has its own
    notice). */
export function timelineWaiting(i: WaitInput): boolean {
  if (!i.timelineOpen) return false;
  if (i.national) return !i.nationalTrainsLoaded && !i.nationalTrainsFailed;
  return i.direction === "out" && originTrainsWaiting(i);
}

/** The origin view's animation or isolated train was asked for and its
    data failed to load: the map says so, with Retry. */
export function trainsLoadError(i: WaitInput): string | null {
  if (i.national || i.direction !== "out" || !(i.timelineOpen || i.isolated)) return null;
  return i.outTablesFailed || i.lengthsFailed ? "The train data could not be loaded." : null;
}

/** The map's loading note, or null when nothing it was asked to draw is
    waiting: the full data behind a starter map, the animation's or an
    isolated train's trains, national flows. */
export function mapWaitNote(i: WaitInput): string | null {
  // Behind a starter map everything but that city's opening map waits.
  if (i.fullPending && !i.national) return "Loading every city…";
  if (!i.national) {
    const wantsTrains = i.timelineOpen || i.isolated;
    return wantsTrains && i.direction === "out" && originTrainsWaiting(i) ? "Loading the trains…" : null;
  }
  const trains = (i.timelineOpen || i.isolated) && !i.nationalTrainsLoaded && !i.nationalTrainsFailed;
  const flows = i.natFlowsOn && !i.nationalFlowsLoaded && !i.nationalFlowsFailed;
  if (trains && flows) return "Loading the national trains and flows…";
  if (trains) return "Loading the national trains…";
  if (flows) return "Loading the national flows…";
  return null;
}
