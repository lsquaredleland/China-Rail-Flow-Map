/* The deck layers' single-slot memos and buffer pools, in one object the deck
   host creates once (mountDeck) and passes down, so each layer is a function of
   its inputs plus these slots. Each slot's key and invalidation stay with the
   module that reads it. WeakMap caches keyed by an input's identity stay in
   their modules. */
import type { FlowLayerCache } from "./flows";
import type { NatFlowCache } from "./national/flows";
import type { NatTimelineCache } from "./national/timeline";
import type { NatFramePool } from "./national/trains";
import type { TrainPool } from "./trains";

export interface LayerCaches {
  /** Origin flow passes, infra passes and the visible chord list (./flows). */
  flows: FlowLayerCache;
  /** Origin train buffers (./trains). */
  trains: TrainPool;
  /** National timeline, filter view, keep mask and isolated train (./national/timeline). */
  natTimeline: NatTimelineCache;
  /** National day pass and A+B recount (./national/flows). */
  natFlows: NatFlowCache;
  /** National frame buffers (./national/trains). */
  natFrame: NatFramePool;
}

export function newLayerCaches(): LayerCaches {
  return {
    flows: { passes: null, infra: null, chords: [] },
    trains: { cap: 0, pool: null },
    natTimeline: { built: null, view: null, keep: null, iso: null },
    natFlows: { day: null, at: null },
    natFrame: { pool: null },
  };
}
