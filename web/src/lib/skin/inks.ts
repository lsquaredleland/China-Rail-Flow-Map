/* Ink helpers for the skin definitions. */
import type { Palette } from "../../types";
import { rgba } from "../palette";
import type { Ink, Inks, Mode } from "./types";

/** One colour in both forms (css and the parsed RGBA). */
export const ink = (css: string): Ink => ({ css, rgba: rgba(css) });

/** The light or the dark colour, by mode. */
export const pick = (mode: Mode, light: string, dark: string): Ink => ink(mode === "dark" ? dark : light);

/** The inks that mirror a Palette entry of the same name. */
export type PaletteInks = Pick<Inks, (typeof PALETTE_KEYS)[number]>;

const PALETTE_KEYS = [
  "paper",
  "network",
  "graticule",
  "flow",
  "flowHi",
  "chord",
  "infraLine",
  "infraHsr",
  "infraConv",
  "dot",
  "dotEdge",
  "label",
  "labelHalo",
  "origin",
  "legendInk",
  "legendLine",
  "outline",
  "dashLine",
  "landFill",
] as const satisfies readonly (keyof Palette & keyof Inks)[];

/** Every Palette colour as an ink of the same name, so `ink.x` and `pal.x`
    can never disagree. */
export function palInks(pal: Palette): PaletteInks {
  // Object.fromEntries is typed by string keys; PALETTE_KEYS covers every PaletteInks key.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return Object.fromEntries(PALETTE_KEYS.map((k) => [k, ink(pal[k])])) as unknown as PaletteInks;
}
