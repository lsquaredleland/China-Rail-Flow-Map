import type { ReactNode, RefObject } from "react";
import type {
  ActiveTrainVM,
  CityPointVM,
  DecodedAtlas,
  DecodedOutline,
  DecodedSet,
  DayTimelineVM,
  Direction,
  DistUnit,
  NatLayers,
  NationalEntries,
  NationalFlowsPack,
  NationalIndex,
  NationalTimeline,
  NationalTrainsData,
  FlowVM,
  Hit,
  OriginVM,
} from "../../types";
import { flowWidth, isFilteredView as isFilteredViewOf } from "../../lib";
import type { MapStyle, ModelCaches, NatFilter, SelCache } from "../../lib";
import type { LegendHandle } from "../Legend";
import type { DeckHandle } from "./deck/DeckHost";
import type { NationalCityDots } from "./deck/layers/national";

export interface AnimState {
  time: number; // minutes from midnight (0 up to totalMins)
  totalMins: number; // total duration until all trains arrive (e.g. 1440, 2880, 4320)
  totalDays: number; // number of 24h days needed for complete journeys
  isPlaying: boolean;
  speed: number; // seconds per 24h cycle (e.g. 15, 30, 60), default 30
  departed: number;
  arrived: number;
  total: number;
  enabled: boolean;
  /** National mode (D13): the clock spans one day and wraps; `departed` is `running`. */
  national: boolean;
  /** Distinct trains on the line at `time` in national mode (0 otherwise). */
  running: number;
}
export type AnimListener = (state: AnimState) => void;

/** Camera/tooltip controls the toolbar drives through a ref. */
export interface MapApi {
  fitCountry: () => void;
  fitHome: () => void;
  zoomCenter: (factor: number) => void;
  refreshTooltip: () => void;
  clearStationHover: () => void;
  selectDestByZh: (zh: string) => void;
  panZoomTo: (lon: number, lat: number, scale: number) => void;
  setTime: (tMins: number) => void;
  setPlaying: (playing: boolean) => void;
  togglePlaying: () => void;
  setSpeed: (secPerDay: number) => void;
  setAnimEnabled: (enabled: boolean) => void;
  getAnimState: () => AnimState;
  subscribeAnim: (listener: AnimListener) => () => void;
}

export interface Props {
  atlas: DecodedAtlas | null;
  outline?: DecodedOutline | null | undefined;
  /** The grey backdrop network; null until its file lands. */
  network?: DecodedSet | null | undefined;
  showOutline?: boolean | undefined;
  baseCur?: OriginVM | null | undefined;
  cur: OriginVM | null;
  direction: Direction;
  /** The resolved map style (skin × mode). */
  style: MapStyle;
  showNetwork: boolean;
  showLabels: boolean;
  /** Infrastructure overlay: the proportional flows stay as they are
      and every flow section's track geometry is stroked again on top
      as one uniform thin line in the theme's ink tone. */
  showInfra: boolean;
  distUnit: DistUnit;
  panelDest: CityPointVM | null;
  loadError: string | null;
  onRetry?: (() => void) | undefined;
  /** True while the lazily-fetched inbound map file is still in
      flight: the map shows the standard loading affordance over the
      canvas. */
  inLoading: boolean;
  /** National mode (D13, map-only): every national train, no origin state drawn. */
  national?: boolean | undefined;
  /** The national trains file and its schedules, once loaded. */
  nationalTrains?: NationalTrainsData | null | undefined;
  /** National mode: the day's flows (B), the trains (A), or both (A+B). */
  nationalLayers?: NatLayers | undefined;
  /** The national flows file (B) and its entry ticks (A+B), once loaded. */
  nationalFlows?: NationalFlowsPack | null | undefined;
  nationalEntries?: NationalEntries | null | undefined;
  /** The national filters (class, hour, distance, duration, train code) that
      the flows, city circles and dots follow; `nationalIndex` answers all but
      the class filter once loaded. */
  nationalFilter?: NatFilter | undefined;
  nationalIndex?: NationalIndex | null | undefined;
  onSelectDest: (d: CityPointVM | null) => void;
  selectedTrainCode?: string | null | undefined;
  onSelectTrain?: ((code: string | null) => void) | undefined;
  isolatedTrainCode?: string | null | undefined;
  onSelectIsolatedTrain?: ((code: string | null) => void) | undefined;
  /** National mode: a click on a city circle (null on empty map). */
  onSelectNatCity?: (c: { idx: number; dep: number; arr: number } | null) => void;
  legendRef: RefObject<LegendHandle | null>;
  initialCamera?: { lon: number; lat: number; zoom?: number; scale?: number } | null;
  onViewChange?: (view: { lon: number; lat: number; zoom: number; scale: number }) => void;
  children?: ReactNode | undefined;
}

export interface View {
  scale: number;
  tx: number;
  ty: number;
}

export interface Pt {
  x: number;
  y: number;
}

/* Engine state: one mutable object per MapHost, read and written in place so a
   render() is synchronous. Its type is split into the slices below; a function
   that touches only one slice takes (or declares) that slice. */

/** The camera and the canvas size. */
export interface CameraState {
  view: View;
  /** View scale of the national fit (zoom bounds, flow widths and station sizes are relative to it). */
  fitScale: number;
  /** The view of the last reported frame ("scale|tx|ty"), so only a moved view re-arms the report. */
  viewKey: string;
  W: number;
  H: number;
  DPR: number;
  interacted: boolean;
  initialViewApplied: boolean;
}

/** Pointer input, hover and the tooltip. */
export interface PointerState {
  hover: Hit | null;
  pinned: boolean;
  pointers: Map<number, Pt>;
  dragStart: Pt | null;
  moved: number;
  pinchDist: number;
  lastTip: { hit: Hit; x: number; y: number } | null;
}

/** The animation clock and its listeners. */
export interface ClockState {
  animTime: number;
  animPlaying: boolean;
  animSpeed: number;
  animEnabled: boolean;
  animListeners: Set<AnimListener>;
  lastRafTimestamp: number | null;
  animRafId: number | null;
}

/** What the last national frame drew (set by the deck host), for the clock, hover and picking. */
export interface NatFrameState {
  /** Trains in the timeline and distinct trains among the last frame's dots. */
  natN: number;
  natRunning: number;
  /** The last national frame's dots for picking (CPU scan, P2.3). */
  natPick: { tl: NationalTimeline; count: number; buf: Float32Array; qOf: Int32Array; m: number } | null;
  /** The isolated national train's run (boarding minute, minutes to its last stop), for the clock loop. */
  natLoop: { start: number; dur: number } | null;
  /** The last national frame's flow counts per section, for hover. */
  natCounts: ArrayLike<number> | null;
  /** The last national frame's city circles, for hover. */
  natCities: NationalCityDots | null;
}

/** Frame scheduling and what the last origin frame left for labels and picking. */
export interface FrameState {
  rafPending: boolean;
  labelWidthCache: Map<string, number>;
  /** Origin-view cities not yet lit by the animation (null when not animating). */
  unlitCities: Set<number> | null;
  /** City close-ups (origin view): the split animation, its progress in the
      last frame (0 merged .. 1 split) and the frame it has requested. */
  closeup: { from: number; to: number; at: number };
  closeupK: number;
  closeupRaf: number;
}

/** The model memo slots (lib/mapModel reads and fills them) plus the selection
    and per-minute active-train memos. */
export interface MapCaches extends ModelCaches {
  selCache: SelCache | null;
  activeTrainsMemo: { tl: DayTimelineVM; t: number; list: ActiveTrainVM[] } | null;
}

type MapState = CameraState & PointerState & ClockState & NatFrameState & FrameState & MapCaches;

function createMapState(): MapState {
  return {
    view: { scale: 10, tx: 0, ty: 0 },
    fitScale: 10,
    viewKey: "",
    W: 0,
    H: 0,
    DPR: 1,
    interacted: false,
    initialViewApplied: false,
    hover: null,
    pinned: false,
    pointers: new Map<number, Pt>(),
    dragStart: null,
    moved: 0,
    pinchDist: 0,
    rafPending: false,
    lastTip: null,
    labelWidthCache: new Map<string, number>(),
    destSecCountsCache: null,
    activeDestCache: null,
    selCache: null,
    activeTrainsMemo: null,
    chordDepCache: null,
    animTime: 360,
    natN: 0,
    natRunning: 0,
    natPick: null,
    natLoop: null,
    natCounts: null,
    natCities: null,
    unlitCities: null,
    closeup: { from: 0, to: 0, at: 0 },
    closeupK: 0,
    closeupRaf: 0,
    animPlaying: false,
    animSpeed: 30,
    animEnabled: false,
    animListeners: new Set<AnimListener>(),
    lastRafTimestamp: null,
    animRafId: null,
  };
}

/* Everything the layer modules share: the latest props (`P`), the engine
   state (`S`), the DOM refs and the camera / view-model helpers. One stable
   object per MapHost, so every layer is a plain function of `(M, ...)`
   and nothing closes over a stale render. */
export interface MapCtx {
  P: { current: Props };
  S: { current: MapState };
  wrapRef: RefObject<HTMLDivElement | null>;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  tooltipRef: RefObject<HTMLDivElement | null>;
  scaleWrapRef: RefObject<HTMLDivElement | null>;
  scaleLabelRef: RefObject<HTMLDivElement | null>;
  scaleBarRef: RefObject<HTMLDivElement | null>;
  viewReportTimerRef: { current: number | null };
  X: (lon: number) => number;
  Y: (lat: number) => number;
  toLon: (px: number) => number;
  toLat: (py: number) => number;
  widthOf: (n: number) => number;
  points: () => CityPointVM[];
  flowsList: () => FlowVM[];
  activeTimeline: () => DayTimelineVM | undefined;
  activeTrainsAt: (tl: DayTimelineVM, t: number) => ActiveTrainVM[];
  isFilteredView: () => boolean;
  flowsSet: () => DecodedSet | null;
  /* The single way to request a frame. MapHost installs it (the deck host's
     render once mounted); until then it is a no-op. */
  render: () => void;
  /* What every frame ends with: the Legend, the scale bar and the debounced
     view report. Installed by MapHost; the lazily loaded deck host calls it
     instead of importing map/ modules. */
  frameTail: () => void;
  /* Tells the deck host the canvas size / DPR changed (resize() calls it just
     before the render() that follows). Installed by MapHost. */
  syncRendererSize: () => void;
  /* The deck renderer's handle while it is mounted (the host sets and clears
     it); interaction.ts pick() asks it for GPU candidates. */
  deck?: DeckHandle | undefined;
}

type MapRefs = Pick<
  MapCtx,
  "wrapRef" | "canvasRef" | "tooltipRef" | "scaleWrapRef" | "scaleLabelRef" | "scaleBarRef" | "viewReportTimerRef"
>;

export function createMapCtx(P: MapCtx["P"], refs: MapRefs): MapCtx {
  const S = { current: createMapState() };
  return {
    P,
    S,
    ...refs,
    render: () => {},
    frameTail: () => {},
    syncRendererSize: () => {},
    /* ---------- camera helpers ---------- */
    X: (lon) => lon * S.current.view.scale + S.current.view.tx,
    Y: (lat) => -lat * S.current.view.scale + S.current.view.ty,
    toLon: (px) => (px - S.current.view.tx) / S.current.view.scale,
    toLat: (py) => (S.current.view.ty - py) / S.current.view.scale,
    widthOf: (n) => flowWidth(n, S.current.view.scale, S.current.fitScale),

    /* ---------- direction-aware views of the current origin ---------- */
    points: () => {
      const cur = P.current.cur;
      if (!cur) return [];
      return P.current.direction === "out" ? cur.dests : cur.srcs;
    },
    flowsList: () => {
      const cur = P.current.cur;
      if (!cur) return [];
      return P.current.direction === "out" ? cur.flows : cur.inFlows;
    },
    // Inbound has no timeline: the animation is outbound-only. National mode
    // has none either: its clock is one day (1440) and wraps.
    activeTimeline: () => {
      const cur = P.current.cur;
      return cur && P.current.direction === "out" && !P.current.national ? cur.timeline : undefined;
    },
    // The dots at minute t, computed once per frame however many passes ask.
    activeTrainsAt: (tl, t) => {
      const m = S.current.activeTrainsMemo;
      if (m && m.tl === tl && m.t === t) return m.list;
      const list = tl.getActiveTrains(t);
      S.current.activeTrainsMemo = { tl, t, list };
      return list;
    },
    /* A filtered view (class, histogram or train filter) is a subset of the
       full origin `baseCur`; selecting a city alone is not a filter. */
    isFilteredView: () => isFilteredViewOf(P.current.cur, P.current.baseCur),
    flowsSet: () => {
      const atlas = P.current.atlas;
      if (!atlas) return null;
      return P.current.direction === "out" ? atlas.sec : atlas.inSec;
    },
  };
}
