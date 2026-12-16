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
  /** National mode draws its flows (the toggle). */
  natFlowsOn: boolean;
  nationalFlowsLoaded: boolean;
  nationalFlowsFailed: boolean;
  nationalTrainsLoaded: boolean;
  nationalTrainsFailed: boolean;
  /** A starter atlas is drawn and the full data is on its way (atlasLoader). */
  fullPending?: boolean | undefined;
}

/** The animation's trains are asked for and not here yet. The origin view
    animates its departures (the out tables, which bring the track lengths
    with them); national mode its national trains. A failed load is not a
    wait (it has its own notice). */
export function timelineWaiting(i: WaitInput): boolean {
  if (!i.timelineOpen) return false;
  if (i.national) return !i.nationalTrainsLoaded && !i.nationalTrainsFailed;
  return i.direction === "out" && !i.outTablesReady;
}

/** The map's loading note, or null when nothing it was asked to draw is
    waiting: the full data behind a starter map, the animation's or an
    isolated train's trains, national flows. */
export function mapWaitNote(i: WaitInput): string | null {
  // Behind a starter map everything but that city's opening map waits.
  if (i.fullPending && !i.national) return "Loading every city…";
  if (!i.national) {
    const wantsTrains = i.timelineOpen || i.isolated;
    return wantsTrains && i.direction === "out" && !i.outTablesReady ? "Loading the trains…" : null;
  }
  const trains = (i.timelineOpen || i.isolated) && !i.nationalTrainsLoaded && !i.nationalTrainsFailed;
  const flows = i.natFlowsOn && !i.nationalFlowsLoaded && !i.nationalFlowsFailed;
  if (trains && flows) return "Loading the national trains and flows…";
  if (trains) return "Loading the national trains…";
  if (flows) return "Loading the national flows…";
  return null;
}
