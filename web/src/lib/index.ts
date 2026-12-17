/* Pure logic for the atlas: polyline decoding, per-origin view-models,
   palettes, the travel-time ramp, and value formatting. Re-exports the
   concern modules so callers import from "./lib". */
export {
  enName,
  fmtClock,
  fmtDist,
  fmtDurationWords,
  fmtTime,
  formatHoursLabel,
  formatScheduleStops,
  sourceRows,
  stationName,
  stationRows,
  trainOrigins,
} from "./format";
export {
  WIDTH_K,
  WIDTH_KNEE,
  flowColor,
  flowCommonWidth,
  flowUnits,
  flowWidth,
  palette,
  rampColor,
  rgba,
  stationR,
  NAT_CITY_R_MIN,
  natCityR,
  stationZoomK,
} from "./palette";
export type { RGBA } from "./palette";
export {
  DEFAULT_SKIN,
  LINE_COLOR,
  NODE_COLOR,
  NODE_SIZE,
  SPEED_BANDS,
  boxSide,
  legendTitle,
  mapStyle,
  parseSkin,
  registerFxFont,
  requestedMode,
  resolveMode,
  resolveSession,
  skinHasModeToggle,
  skinOffersGeom,
  speedBand,
} from "./skin";
export type {
  Alphas,
  Encodings,
  FontStyle,
  Fx,
  Geom,
  GlowStyle,
  Ink,
  Inks,
  LineFact,
  LineStyle,
  MapStyle,
  MarkerShape,
  MarkerStyle,
  Mode,
  Session,
  SkinId,
} from "./skin";
export {
  DATA_FMT,
  applyLengths,
  decodeLengths,
  decodeFlat,
  decodeFlows,
  decodeSecs,
  decodeSet,
  copyFields,
  expandInColumns,
  expandInTables,
  expandOutColumns,
  expandOutTables,
  isSafetensors,
  prepAtlas,
  prepNetwork,
  prepOutline,
  requireFmt,
} from "./decode";
export type { Columns, Tensors } from "./decode";
export { decodeTables } from "./pack/tables";
export { decodeTimetable, isTimetable } from "./pack/timetable";
export {
  requireInMap,
  requireInTables,
  requireLengths,
  requireLengthsFit,
  requireNetwork,
  requireOutMap,
  requireOutTables,
  requirePackHeader,
  requireShared,
  requireStarter,
} from "./pack/guards";
export { decodeFlowMap, isFlowMap } from "./pack/flows";
export { haversineKm } from "./geo";
export { FLOW_CLASSES, buildOrigin } from "./origin";
export { trainDistAt, trainSpeedFrac } from "./timeline";
export { buildNational, natMotion, natPositions, natState, natXY, requireNationalTrains } from "./national";
export type { NatMotion } from "./national";
export { natTrainVM } from "./natTrain";
export { buildNatRows, natHistRows, selectNatRows, sortNatRows } from "./natTable";
export type { HistRow, NatRow, NatSortKey } from "./natTable";
export { runRank, runDays } from "./runDays";

export {
  natFlowCounts,
  natCityCounts,
  natCityEvents,
  natCityEventsAt,
  natHistogram,
  natIndexActive,
  natSelect,
  requireNationalIndex,
} from "./nationalIndex";
export type { NatFilter, NatCityEvents } from "./nationalIndex";
export {
  nationalCounts,
  nationalCountsAt,
  nationalFlowPasses,
  nationalWidths,
  nationalCityCounts,
  natCityTier,
  NAT_CITY_TOP,
  NAT_CITY_ALL_ZOOM,
  NAT_WIDTH_FACTOR,
  requireNationalEntries,
  requireNationalFlows,
} from "./nationalFlows";
export { destWindow, stopArrivalTimes, trainShownAt } from "./stopEffects";
export type { DestWindow } from "./stopEffects";
export { filterOrigin, filterOriginByClasses } from "./filter";
export {
  fitCountryView,
  fitExtentView,
  fitGuangzhouInitialView,
  fitHomeView,
  stationT,
  viewStateToView,
  viewToViewState,
  zoomBounds,
} from "./camera";
export type { Extent, View } from "./camera";
export { isFerrySection, splitFerry } from "./ferry";

export { sectionInfo, tooltipHtml } from "./tooltip";

export {
  chordPlan,
  chordVisible,
  flowPasses,
  getDestSectionCounts,
  infraPasses,
  isFilteredView,
  isoFlowAlpha,
  isolatedCorridor,
  newModelCaches,
  pickableChords,
  pickableFlows,
} from "./mapModel";
export type { FlowItem, FlowPass, InfraPass, ModelCaches, ModelState } from "./mapModel";
export { getSelCache, isTrainShown, stationStates } from "./mapModel";
export type { SelCache, SelInput, StationInput, StationState } from "./mapModel";
export { asDest, asSrc } from "./cityPoint";
export { CLOSEUP_Z, cityStations, dotPlaces, retarget, scaleOfZoom, splitK, splitRadius } from "./closeups";
export type { CloseupStation, DotPlace, SplitAnim } from "./closeups";
export { placeLabels } from "./labels";
export type { CloseupLabel, LabelPoint } from "./labels";
export { TRAIN_RADIUS, distToLine, distToSeg, pickPriority } from "./pick";
export type { PickCandidate } from "./pick";
export { tripStatus, unrollStops } from "./tripStatus";
export type { AlignedStop } from "./tripStatus";
