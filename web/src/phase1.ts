// The data files the first paint cannot happen without (see the staged
// loader in data.ts / atlasLoader.ts): shared + out-map in parallel, plus
// the outline. bundle.mjs reads this list to write the page's preload
// hints, so a change here moves the hints with it; a test keeps it equal
// to what the loader really fetches.
// The shared file ships with its geometry as compact streams
// (docs/PACK_FORMAT.md "Compact geometry"); data.ts fetchShared decodes it.
export const SHARED_URL = "assets/atlas-v2-shared.safetensors";
// The flow maps ship as compact streams (docs/PACK_FORMAT.md "Flow maps").
export const OUT_MAP_URL = "assets/atlas-v2-out-map.bin";
export const OUTLINE_URL = "assets/china-outline.json";
export const PHASE1_URLS: readonly string[] = [SHARED_URL, OUT_MAP_URL, OUTLINE_URL];
