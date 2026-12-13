/* The picking proxy layers' ids, shared by the layer builders and the hit test
   (interaction.ts). No imports: the entry bundle and the deck chunk both take it. */

/** Every picking proxy's id starts with this; DeckHost's layerFilter draws them in picking passes only. */
export const PICK_PREFIX = "pick-";

/** The flow proxy of a pass role ("all", "focus", "national", ...). */
export function pickFlowsId(role: string): string {
  return PICK_PREFIX + "flows-" + role;
}

export const PICK_CHORDS = PICK_PREFIX + "chords";
export const PICK_FLOWS_ALL = pickFlowsId("all");
export const PICK_FLOWS_FOCUS = pickFlowsId("focus");
export const PICK_FLOWS_NATIONAL = pickFlowsId("national");

/** The section a flow proxy's path `index` belongs to, read from the layer's `idxToSec`
    prop; undefined for a layer without one (e.g. the chord proxy). */
export function pickedSection(props: object, index: number): number | undefined {
  if (!("idxToSec" in props) || !(props.idxToSec instanceof Int32Array)) return undefined;
  return props.idxToSec[index];
}
