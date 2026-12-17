/* The deck.gl renderer (origin view and national mode), as an imperative module (C23): no React, no
   JSX, and no module state shared with the entry bundle (this file is the
   root of a separate lazy esbuild graph, so anything it imports from src/ is
   duplicated). Everything it needs comes in through MapCtx.

   DOM inside #mapwrap (host):
     canvas#deckcv   deck.gl, pointer-events: none, below
     canvas#map      transparent: label overlay and the pointer / wheel target
                     (D17), never touched here except by labelsOverlay.
   The camera stays S.current.view; deck is controlled (controller: false) and
   gets viewToViewState(view) on every render(). */
import { screenEffects } from "./fx";
import { Deck, OrthographicView } from "@deck.gl/core";
import type { Layer, PickingInfo } from "@deck.gl/core";
import { viewToViewState } from "../../../lib/camera";
import type { MapCtx } from "../context";
import { drawLabelsOverlay, remeasureLabels } from "./labelsOverlay";
import { backdropLayers } from "./layers/backdrop";
import { newLayerCaches } from "./layers/caches";
import type { LayerCaches } from "./layers/caches";
import { nationalBuildLayers } from "./layers/national";
import { originLayers } from "./layers/origin";
import { PICK_PREFIX } from "./layers/pickIds";

interface PickRectOptions {
  /** Left / top of the box, CSS px. */
  x: number;
  y: number;
  width: number;
  height: number;
  layerIds?: string[];
}

export interface DeckHandle {
  /** setProps(viewState, layers) + a synchronous redraw, then labels + frame tail. */
  render(): void;
  /** After a web font finished loading: re-measures the canvas labels and, only if a
      width changed, redraws the 2D overlays (labels, frame tail) on the frame already
      drawn. A font moves no WebGL pixel, so no deck frame is queued. */
  remeasureLabels(): void;
  /** Every distinct object with a visible pixel in the box, from ONE picking pass
      (deck's pickMultipleObjects peels one object per pass: far too slow for hover). */
  pickRect(opts: PickRectOptions): PickingInfo[];
  /** Re-measures the deck canvas after S.W / S.H / S.DPR changed. */
  resize(): void;
  destroy(): void;
}

export interface DeckStats {
  /** onAfterRender count, across re-creations. */
  afterRenders: number;
  /** True once two consecutive frames drew the same layer-id set with no pipeline compile pending (C22). */
  settled: boolean;
  /** Deck re-creations after a WebGL context loss (C18). */
  recreated: number;
  errors: string[];
  /** National mode: dots in the last frame, the timeline build time and
      the performance.now() of the first rendered frame with dots (M7n). */
  natDots: number;
  natBuildMs: number;
  natFirstFrameAt: number;
  /** National flows: sections drawn in the last frame, the last count
      update's ms (B pass build or A+B recount) and the number of updates. */
  natFlows: number;
  natFlowsMs: number;
  natFlowsUpdates: number;
}

/* The slice of Deck used here; layerManager / device are protected in the typings. */
interface DeckInternals {
  isInitialized: boolean;
  layerManager?: { getLayers(): { id: string }[] };
  setProps(p: object): void;
  redraw(reason?: string): void;
  finalize(): void;
  pickObjects(o: PickRectOptions & { maxObjects?: number | null }): PickingInfo[];
  _updateCanvasSize?: () => void;
  getViewports(): { width: number; height: number }[];
  deckPicker?: PickerInternals | null;
}

/* The slice of DeckPicker used by dropDepthPickBuffer. */
interface PickerInternals {
  device: { isTextureFormatRenderable(format: string): boolean };
  _resizeBuffer(canvasContext?: unknown): void;
}

/* deck 9.4.0's DeckPicker allocates, besides the rgba8unorm picking framebuffer, an rgba32float
   "depth" framebuffer the size of the drawing buffer. It only serves pickZ, which this app never
   uses, and costs 16 B per device pixel (42 MB at DPR 2 and 95 MB at DPR 3, 1280x800). deck has
   no option to skip it, so its creation is declined by reporting rgba32float as non-renderable
   for the one call that would make it (deck guards every use with `if (this.depthFBO)`). */
export function dropDepthPickBuffer(picker: PickerInternals | null | undefined): void {
  if (!picker) return;
  if (typeof picker._resizeBuffer !== "function" || typeof picker.device?.isTextureFormatRenderable !== "function") {
    // A deck upgrade renamed or removed the private hook: keep deck's default buffers.
    console.warn("deck picker has no _resizeBuffer; the pickZ depth buffer is not dropped");
    return;
  }
  const { device } = picker;
  const resize = picker._resizeBuffer.bind(picker);
  picker._resizeBuffer = (canvasContext) => {
    // Called with `device` as this below (real.call(device, f)).
    // oxlint-disable-next-line typescript/unbound-method
    const real = device.isTextureFormatRenderable;
    device.isTextureFormatRenderable = (f) => f !== "rgba32float" && real.call(device, f);
    try {
      resize(canvasContext);
    } finally {
      device.isTextureFormatRenderable = real;
    }
  };
}

const NOTICE_TEXT = "Map paused — tap to resume";

const GPU_TIME = typeof location !== "undefined" && new URLSearchParams(location.search).get("gputime") === "1";

/** Drawing-buffer DPR: up to 3; D8 caps it at 2 in national mode on a
    low-memory (deviceMemory <= 4, Chrome only) or touch device. */
function devicePixels(M: MapCtx): number {
  const dpr = window.devicePixelRatio || 1;
  if (!M.P.current.national) return Math.min(3, dpr);
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  const weak = (mem !== undefined && mem <= 4) || navigator.maxTouchPoints > 0;
  return Math.min(weak ? 2 : 3, dpr);
}

/** The backdrop, then the view's own layers (origin or national). */
function buildLayers(M: MapCtx, lc: LayerCaches, stats: DeckStats): Layer[] {
  const { P, S } = M;
  if (!P.current.atlas) return [];
  const viewLayers = P.current.national ? nationalBuildLayers : originLayers;
  return [
    ...backdropLayers({
      outline: P.current.outline ?? null,
      network: P.current.network ?? null,
      showOutline: !!P.current.showOutline,
      showNetwork: P.current.showNetwork,
      style: P.current.style,
      scale: S.current.view.scale,
    }),
    ...viewLayers(M, lc, stats),
  ];
}

/** True when every model of every layer has finished linking its pipeline
    (luma compiles asynchronously, so a new layer type's first frame can be empty). */
function pipelinesReady(deck: DeckInternals): boolean {
  try {
    for (const layer of deck.layerManager?.getLayers() ?? []) {
      const models =
        // deck types getModels as protected; read it for the link status only.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        (layer as unknown as { getModels?: () => { pipeline?: { linkStatus?: string } }[] }).getModels?.() ?? [];
      for (const m of models) if (m.pipeline && m.pipeline.linkStatus === "pending") return false;
    }
  } catch {
    // introspection only; treat as ready
  }
  return true;
}

export function mountDeck(M: MapCtx, host: HTMLDivElement, onFatal?: () => void): DeckHandle {
  const w = window;
  const stats: DeckStats = (w.__deckStats = {
    afterRenders: 0,
    settled: false,
    recreated: 0,
    errors: [],
    natDots: 0,
    natBuildMs: 0,
    natFirstFrameAt: 0,
    natFlows: 0,
    natFlowsMs: 0,
    natFlowsUpdates: 0,
  });

  // The layers' single-slot memos and buffer pools, for this host's lifetime.
  const caches = newLayerCaches();
  let canvas: HTMLCanvasElement;
  let deck: DeckInternals;
  let destroyed = false;
  let lost = false; // a loss is pending recovery
  let layerSig = ""; // layer-id set of the last render()
  let sigStreak = 0; // consecutive afterRenders with that set
  let settleRaf = 0;
  let dpr = devicePixels(M); // useDevicePixels of the current Deck
  let notice: HTMLDivElement | null = null;
  let loaded = false; // the first onLoad has fired

  const showNotice = () => {
    if (!notice) {
      notice = document.createElement("div");
      notice.className = "deck-notice";
      notice.setAttribute("role", "button");
      notice.tabIndex = 0;
      notice.textContent = NOTICE_TEXT;
      const resume = () => recreate();
      notice.addEventListener("click", resume);
      notice.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") resume();
      });
      host.appendChild(notice);
    }
    notice.style.display = "";
  };
  const hideNotice = () => {
    if (notice) notice.style.display = "none";
  };

  function create() {
    const cv = document.createElement("canvas");
    cv.id = "deckcv";
    cv.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none";
    host.insertBefore(cv, M.canvasRef.current ?? host.firstChild);
    canvas = cv;
    // luma registers webglcontextlost without preventDefault, and deck 9.4.0's
    // onError never sees a loss (C18): own listeners, so the browser may restore.
    cv.addEventListener("webglcontextlost", (e) => {
      if (cv !== canvas || destroyed) return;
      e.preventDefault();
      lost = true;
      stats.settled = false;
      showNotice();
    });
    cv.addEventListener("webglcontextrestored", () => {
      if (cv === canvas) recreate();
    });
    const { S } = M;
    const st = S.current;
    // DeckProps types `layerFilter` and the callbacks narrowly; DeckInternals is the
    // protected slice of Deck used here (see its comment).
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    deck = new Deck({
      canvas: cv,
      width: null,
      height: null,
      views: [new OrthographicView({ id: "map", flipY: false })],
      viewState: viewToViewState(st.view, st.W || 1, st.H || 1),
      controller: false,
      useDevicePixels: (dpr = devicePixels(M)),
      // the style's screen effect (fixed per page load)
      effects: screenEffects(M.P.current.style.fx, typeof dpr === "number" ? dpr : window.devicePixelRatio || 1),
      deviceProps: GPU_TIME ? { debugGPUTime: true } : {},
      pickingRadius: 14,
      // Picking proxies exist for the picking passes only.
      layerFilter: ({ layer, isPicking }: { layer: Layer; isPicking: boolean }) =>
        isPicking || !layer.id.startsWith(PICK_PREFIX),
      layers: [],
      onLoad: () => {
        loaded = true;
        dropDepthPickBuffer(deck.deckPicker);
        if (cv === canvas) render(); // the device initialises asynchronously; draw once it is up
      },
      // luma re-measures the canvas from a ResizeObserver, later than resize(M) runs; redraw when
      // deck's viewport actually changes so render() projects with the new size.
      onResize: () => {
        if (cv === canvas) render();
      },
      onError: (err: Error) => {
        // Defensive: deck may hand over a non-Error despite the type.
        // oxlint-disable-next-line typescript/no-unnecessary-type-conversion
        stats.errors.push(String(err && err.message));
        // The getContext probe passed but device creation failed: no frame will ever come.
        if (!loaded && !destroyed) onFatal?.();
      },
      onAfterRender: () => {
        stats.afterRenders++;
        if (stats.natDots > 0 && !stats.natFirstFrameAt && M.P.current.national)
          stats.natFirstFrameAt = performance.now();
        const sig =
          deck.layerManager
            ?.getLayers()
            .map((l) => l.id)
            .join("|") ?? "";
        sigStreak = sig === layerSig ? sigStreak + 1 : 1;
        stats.settled = sigStreak >= 2 && pipelinesReady(deck);
      },
    } as ConstructorParameters<typeof Deck>[0]) as unknown as DeckInternals;
    // The debug handle is the real Deck instance behind the DeckInternals view.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    w.__deck = deck as unknown as Deck;
  }

  /* At most once per loss: `lost` is the guard, cleared by the first caller
     (restored event or tap), so the other path is a no-op. */
  function recreate() {
    if (destroyed || !lost) return;
    lost = false;
    try {
      deck.finalize();
    } catch {
      // the context is gone; nothing to release
    }
    canvas.remove();
    create();
    stats.recreated++;
    hideNotice();
    render();
  }

  /** Redraws until `settled` (a new layer type's pipeline may compile asynchronously). */
  function settleLoop(n: number) {
    cancelAnimationFrame(settleRaf);
    if (destroyed || lost || stats.settled || n <= 0) return;
    settleRaf = requestAnimationFrame(() => {
      if (destroyed || lost) return;
      deck.redraw("settle");
      settleLoop(n - 1);
    });
  }

  function render() {
    if (destroyed || lost) return;
    const { S, P } = M;
    const st = S.current;
    // No frame at all before the first origin is built, in either view: the labels
    // overlay and frameTail (legend, scale bar, view report) wait for it too.
    if (!P.current.atlas || !P.current.cur || !deck.isInitialized) return;
    canvas.style.background = P.current.style.ink.paper.css;
    const layers = buildLayers(M, caches, stats);
    const sig = layers.map((l) => l.id).join("|");
    if (sig !== layerSig) {
      layerSig = sig;
      sigStreak = 0;
      stats.settled = false;
    }
    // S.W x S.H is the #mapwrap padding box (the canvas CSS box), so the viewport is square-pixel
    // by construction: one scalar zoom, no per-axis correction (P1c.3).
    const vs = viewToViewState(st.view, st.W, st.H);
    const dp = devicePixels(M);
    if (dp !== dpr) {
      dpr = dp; // D8: entering / leaving national mode on a weak device
      deck.setProps({ useDevicePixels: dp });
    }
    deck.setProps({ viewState: vs, layers });
    deck.redraw("render"); // synchronous (C22)
    drawLabelsOverlay(M);
    M.frameTail();
    if (!stats.settled) settleLoop(60);
  }

  create();
  const handle: DeckHandle = {
    render,
    remeasureLabels() {
      if (destroyed || lost || !M.P.current.atlas || !M.P.current.cur || !deck.isInitialized) return;
      if (!remeasureLabels(M)) return;
      drawLabelsOverlay(M);
      M.frameTail();
    },
    pickRect: (opts) => (lost || destroyed || !deck.isInitialized ? [] : deck.pickObjects(opts)),
    resize() {
      if (destroyed || lost) return;
      // luma owns the drawing buffer and re-measures from a ResizeObserver
      // (async, then redraws by itself); pull the CSS size into deck now so the
      // render() that follows already projects with it.
      deck._updateCanvasSize?.();
    },
    destroy() {
      destroyed = true;
      cancelAnimationFrame(settleRaf);
      cancelAnimationFrame(M.S.current.closeupRaf);
      M.S.current.closeupRaf = 0;
      try {
        deck.finalize();
      } catch {
        // already lost
      }
      canvas.remove();
      notice?.remove();
      if ((w.__deck as unknown) === deck) delete w.__deck;
      if (w.__deckHost === handle) delete w.__deckHost;
      if (M.deck === handle) M.deck = undefined;
    },
  };
  w.__deckHost = handle;
  M.deck = handle;
  return handle;
}
