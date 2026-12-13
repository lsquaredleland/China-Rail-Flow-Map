/* The skin seam's types. A skin is presentation only: everything the map,
   legend, canvas labels, cards and tooltip need to look a certain way,
   resolved once per (skin, mode, fx) into one frozen MapStyle. Facts live in
   the pack; skins never add or change them. See docs/SKINS.md. */
import type { Palette } from "../../types";
import type { RGBA } from "../palette";
import type { LineColorEncoding, NodeColorEncoding, NodeSizeEncoding, SpeedRamp } from "./encodings";
import type { SKIN_MANIFEST } from "./manifest";

/** Light or dark: the day/night axis, independent of the skin. */
export type Mode = "light" | "dark";

/** A registered skin, a key of the manifest: "paper" (the original look,
    light and dark) or "terminal" (a vector-terminal look: dark only,
    speed-coloured lines, box cities, angular tracks). */
export type SkinId = keyof typeof SKIN_MANIFEST;

/** A screen effect over the whole page: "crt" (the CRT capture look:
    misconverged glyphs, bloom, a post pass over the map) or none. */
export type Fx = "crt" | null;

/** The track geometry a session draws: real (OSM) or the octi schematic. */
export type Geom = "real" | "octi";

/** One colour in both forms: `css` for Canvas 2D, SVG and HTML, `rgba` (0-255,
    from the same `rgba()` parse) for deck.gl. Never mutate `rgba`. */
export interface Ink {
  readonly css: string;
  readonly rgba: RGBA;
}

/** Named colours. Keys mirror the Palette where one exists; the rest name
    one use each. */
export interface Inks {
  // --- the Palette's colours (see types.ts Palette) ---
  readonly paper: Ink;
  readonly network: Ink;
  readonly graticule: Ink;
  readonly flow: Ink;
  readonly flowHi: Ink;
  readonly chord: Ink;
  readonly infraLine: Ink;
  readonly infraHsr: Ink;
  readonly infraConv: Ink;
  readonly dot: Ink;
  readonly dotEdge: Ink;
  readonly label: Ink;
  readonly labelHalo: Ink;
  readonly origin: Ink;
  readonly legendInk: Ink;
  readonly legendLine: Ink;
  readonly outline: Ink;
  readonly dashLine: Ink;
  readonly landFill: Ink;
  // --- colours with no Palette entry ---
  /** Dashed Qiongzhou ferry crossing (backdrop, flow and infra dashes). */
  readonly ferry: Ink;
  /** The hovered ferry section's open-water dash (flows highlightLayers). */
  readonly ferryHi: Ink;
  /** Golden arrival ripple around a city marker. */
  readonly ripple: Ink;
  /** Selection / hover ring around a city or the origin. */
  readonly ring: Ink;
  /** The origin disc's fill and edge (deck), and its diamond (label overlay). */
  readonly originFill: Ink;
  readonly originEdge: Ink;
  readonly originMark: Ink;
  /** Boxed labels (origin, selected city): fill, 1 px frame and text. */
  readonly labelBox: Ink;
  readonly labelBoxEdge: Ink;
  readonly labelBoxText: Ink;
  /** Train classes: high-speed (G D C), conventional (Z T K S), the rest (普). */
  readonly trainHs: Ink;
  readonly trainConv: Ink;
  readonly trainOther: Ink;
  /** A train dot's core and the plain (non-isolated) train ring. */
  readonly trainCore: Ink;
  /** Train code tags on the label overlay: dark plate and its text. */
  readonly tagPlate: Ink;
  readonly tagText: Ink;
  /** Tooltip train-code badge: high-speed / conventional. */
  readonly badgeHs: Ink;
  readonly badgeConv: Ink;
  /** Tooltip train-code badge text ("#fff", byte-identical to the tooltip golden). */
  readonly badgeText: Ink;
  /** Tooltip status lines: boarding (dwell), arrived (final stop), muted note. */
  readonly statusDwell: Ink;
  readonly statusArrived: Ink;
  readonly statusMuted: Ink;
  /** Timeline rush badge: rush hours, all arrived, night, later days, regular. */
  readonly rushPeak: Ink;
  readonly rushDone: Ink;
  readonly rushNight: Ink;
  readonly rushTail: Ink;
  readonly rushRegular: Ink;
  /** Legend time-bar label text on the petrol / saffron / ultramarine blocks. */
  readonly bandLabelOnDark: Ink;
  readonly bandLabelOnLight: Ink;
}

/** Alphas that differ by skin or mode. Each names its one use. */
export interface Alphas {
  /** Faded context flows and dimmed cities under a selected destination or
      filtered view; also the chords then (0.16 / 0.18). */
  readonly context: number;
  /** Flows an isolated train fades to (isoFlowAlpha). */
  readonly isoFlow: number;
  /** Chords while a train is isolated. */
  readonly isoChord: number;
  /** Infrastructure overlay while a train is isolated. */
  readonly isoInfra: number;
  /** Infrastructure overlay of the non-connected sections under a selected destination. */
  readonly contextInfra: number;
  /** National city circles' translucent fill. */
  readonly natCityFill: number;
}

/** How paths are stroked. The two flags are deck PathLayer props, so a solid
    path layer may spread `...style.line`. Dashed layers keep flat caps
    (`capRounded: false`) in every skin and take only `jointRounded`. */
export interface LineStyle {
  readonly capRounded: boolean;
  readonly jointRounded: boolean;
}

/** How flows are drawn: one path per section ("section", paper), or consecutive
    sections of the same colour and width chained into one path with mitred
    joints and square-cut ends ("chain": angular, no round caps or seams). */
export type FlowJoin = "section" | "chain";

/** City marker shape: discs, or squares of the same area (boxSide). */
export type MarkerShape = "circle" | "box";

/** City markers. */
export interface MarkerStyle {
  readonly shape: MarkerShape;
  /** Edge stroke of a city marker in CSS px (origin dots; the national
      circles cap at it). */
  readonly edgeWidth: number;
  /** Origin-view city markers drawn smaller than this radius (CSS px, the
      circle-equivalent radius after zoom growth) are left out, so a busy
      view keeps its lines readable; they appear as the map zooms in. 0 draws
      every city (paper). Presentation only: picking and labels are unchanged. */
  readonly minRadius: number;
}

/** Fonts for Canvas 2D and SVG text. */
export interface FontStyle {
  /** City labels (canvas) and the legend (SVG). */
  readonly family: string;
  /** Train code tags on the label overlay (canvas). */
  readonly tag: string;
  /** Canvas labels are drawn in capitals (the page's CSS cannot reach them). */
  readonly caps: boolean;
  /** Web font faces (CSS font shorthands, for document.fonts.load) the canvas
      text needs before it is measured and drawn. Empty when the faces are
      already in use by the page (paper: Inter). */
  readonly load: readonly string[];
}

/** A wide translucent underlay drawn beneath the full-opacity flow passes, in
    each line's own colour, so lines read as lit traces. */
export interface GlowStyle {
  /** Underlay width as a multiple of the line's width. */
  readonly widthScale: number;
  /** Underlay minimum width, CSS px (thin lines still get a halo). */
  readonly minPixels: number;
  /** Underlay opacity (0..1), applied to the line colour. */
  readonly alpha: number;
}

/** The encodings a skin draws with, resolved from the registries. */
export interface Encodings {
  readonly lineColor: LineColorEncoding;
  readonly nodeColor: NodeColorEncoding;
  /** National city circles' fill. */
  readonly natNodeColor: NodeColorEncoding;
  readonly nodeSize: NodeSizeEncoding;
  readonly natNodeSize: NodeSizeEncoding;
}

/** Everything presentation needs for one (skin, mode, fx). Built by mapStyle. */
export interface MapStyle {
  readonly skin: SkinId;
  /** The resolved mode (resolveMode), not necessarily the requested one. */
  readonly mode: Mode;
  /** The screen effect drawn (the session's, see resolveSession). */
  readonly fx: Fx;
  /** `skin|mode|fx`: a stable string for keys that cannot hold an object. */
  readonly key: string;
  /** The palette, for the palette.ts helpers (flowColor, rampColor) and
      encodings. Prefer `ink` everywhere else. */
  readonly pal: Palette;
  /** The palette with the card's lifted ramp (MapCards cardBand): at night the
      saffron band lifts to #F0B85A; by day it is `pal`. */
  readonly cardPal: Palette;
  readonly ink: Inks;
  /** The speed-band ramp the speedLimit line colour reads (SPEED_BANDS order). */
  readonly speedBands: SpeedRamp;
  readonly alpha: Alphas;
  readonly line: LineStyle;
  readonly flowJoin: FlowJoin;
  /** Flow glow underlay; null draws none (paper). */
  readonly glow: GlowStyle | null;
  readonly marker: MarkerStyle;
  readonly font: FontStyle;
  readonly enc: Encodings;
}

/** A skin's declaration: which modes it supports and how to build each. */
export interface SkinDef {
  readonly id: SkinId;
  /** Supported modes, non-empty. A single-mode skin hides the day/night toggle. */
  readonly modes: readonly Mode[];
  /** Used when the requested mode is not in `modes`. */
  readonly defaultMode: Mode;
  /** The screen effect this skin draws unless the URL turns it off (?fx=off). */
  readonly fx: Fx;
  /** The toolbar offers the real / schematic geometry toggle. */
  readonly offersGeom: boolean;
  /** Builds the style for a supported mode (called once per mode, memoised). */
  build(mode: Mode): Omit<MapStyle, "skin" | "mode" | "fx" | "key">;
}

/** What a skin's file in skins/ declares; the rest of its SkinDef comes from
    the manifest (registry.ts). */
export type SkinLook = Pick<SkinDef, "offersGeom" | "build">;
