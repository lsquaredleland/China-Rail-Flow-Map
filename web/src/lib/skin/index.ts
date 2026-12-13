/* The skin seam: the one place skins differ. See docs/SKINS.md. */
export { LINE_COLOR, NODE_COLOR, NODE_SIZE, SPEED_BANDS, boxSide, legendTitle, speedBand } from "./encodings";
export type { LineColorEncoding, LineFact, NodeColorEncoding, NodeSizeEncoding, SpeedRamp } from "./encodings";
export { registerFxFont } from "./fx";
export { DEFAULT_SKIN, HOST_SKINS, hostSkin, mapStyle, parseSkin, resolveMode, skinHasModeToggle, skinOffersGeom } from "./registry";
export { requestedMode, resolveSession } from "./session";
export type { Session } from "./session";
export type {
  Alphas,
  Encodings,
  FlowJoin,
  FontStyle,
  Fx,
  Geom,
  GlowStyle,
  Ink,
  Inks,
  LineStyle,
  MapStyle,
  MarkerShape,
  MarkerStyle,
  Mode,
  SkinDef,
  SkinId,
} from "./types";
