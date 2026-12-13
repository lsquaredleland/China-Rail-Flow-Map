/* A city point is a DestVM in the outbound view (OriginVM.dests) and a SrcVM in
   the inbound one (OriginVM.srcs): the direction, not a tag, says which. These
   two are the one place that narrowing is asserted. A panel point in neither
   list (a picked city with no trains) lacks the list fields, so callers read
   `calls` / `inCalls` with a fallback, and the destination panel passes only
   a point's id fields (national mode), hence the Pick. */
import type { CityPointVM, DestVM, SrcVM } from "../types";

/** The point as the outbound view's destination (call only when the direction is "out"). */
export function asDest(c: Pick<CityPointVM, "idx">): DestVM {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the direction decides the type (above)
  return c as DestVM;
}

/** The point as the inbound view's source (call only when the direction is "in"). */
export function asSrc(c: Pick<CityPointVM, "idx">): SrcVM {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the direction decides the type (above)
  return c as SrcVM;
}
