/* The screen effects (MapStyle.fx), one factory per effect: a new effect is a new entry
   here, not a DeckHost edit. */
import type { Effect } from "@deck.gl/core";
import type { Fx } from "../../../../lib/skin/types";
import { crtEffect } from "./crtEffect";

const EFFECTS: Record<NonNullable<Fx>, (dpr: number) => Effect> = {
  crt: crtEffect,
};

/** The deck effects for the style's screen effect, scaled to the device pixel ratio. */
export function screenEffects(fx: Fx, dpr: number): Effect[] {
  return fx ? [EFFECTS[fx](dpr)] : [];
}
