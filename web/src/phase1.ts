// The data files the first paint cannot happen without (see the staged
// loader in data.ts / atlasLoader.ts): shared + out-map in parallel, plus
// the outline. A visit with a starter file (src/starter.ts) draws from the
// starter first and fetches shared + out-map after it. bundle.mjs reads
// these lists to write the page's preload hints, so a change here moves the
// hints with it; a test keeps them equal to what the loader really fetches.
// The shared file ships with its geometry as compact streams
// (docs/PACK_FORMAT.md "Compact geometry"); data.ts fetchShared decodes it.
export const SHARED_URL = "assets/atlas-v2-shared.safetensors";
// The flow maps ship as compact streams (docs/PACK_FORMAT.md "Flow maps").
export const OUT_MAP_URL = "assets/atlas-v2-out-map.bin";
export const OUTLINE_URL = "assets/china-outline.json";
/** The full files a starter stands in for: preloaded by the pre-paint
    script when the visit has no starter (and beside one only if measured to
    help, bundle.mjs FULL_WITH_STARTER). */
export const FULL_PHASE1_URLS: readonly string[] = [SHARED_URL, OUT_MAP_URL];
/** Preloaded on every visit (a static hint): every first map draws the outline. */
export const ALWAYS_PRELOAD_URLS: readonly string[] = [OUTLINE_URL];
export const PHASE1_URLS: readonly string[] = [...FULL_PHASE1_URLS, ...ALWAYS_PRELOAD_URLS];
