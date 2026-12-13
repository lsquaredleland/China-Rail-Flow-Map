import type { Deck } from "@deck.gl/core";
import type { MapApi, MapCtx } from "./components/map/context";
import type { DeckHandle, DeckStats } from "./components/map/deck/DeckHost";

declare global {
  interface Window {
    /** Test/perf handle (web/tools): the imperative map API. Set in App.tsx. */
    __mapApi?: MapApi | null | undefined;
    /** Test handle: select an origin city by its Chinese name. Set in App.tsx. */
    __selectOrigin?: (zh: string) => void;
    /** Test handle: toggle the outline layer. Set in App.tsx. */
    __setShowOutline?: (show: boolean) => void;
    /** Test handle: switch dark mode. Set in App.tsx. */
    __setDark?: (dark: boolean) => void;
    /** Test/perf handle: the map engine context. Set in MapHost.tsx. */
    __M?: MapCtx;
    /** Test/perf handle: a synchronous draw. Set in MapHost.tsx. */
    __draw?: () => void;
    /** Perf handle: deck.gl render counters. Set in DeckHost.ts, read by fpsMeter.ts. */
    __deckStats?: DeckStats;
    /** Test handle: the live deck.gl instance. Set in DeckHost.ts. */
    __deck?: Deck;
    /** Test handle: the deck host handle. Set in DeckHost.ts. */
    __deckHost?: DeckHandle;
    /** Google Analytics command queue. Set in analytics.ts. */
    dataLayer?: unknown[];
    /** Google Analytics tag function. Set in analytics.ts. */
    gtag?: (...args: unknown[]) => void;
  }
}

export {};
