/* Starter files (docs/PACK_FORMAT.md "Starter files"): per configured city, a
   small file with only that city's opening outbound map, drawn before the
   full phase-1 files arrive; the full atlas then replaces it whole. Which
   cities have one is the pipeline's list (crfm_cn::STARTER_CITIES); the build
   (bundle.mjs) reads the starter files in public/assets and bakes their
   names and URLs into the bundle and into the page's pre-paint script, which
   preloads the one this visit will use. Pure: no React, no DOM. */
import { enName } from "./lib/format";

/** The origin a visit without ?city= starts on. */
export const DEFAULT_CITY = "广州";

/** One starter file: its origin's names and its (unhashed) URL. */
export interface StarterEntry {
  zh: string;
  en: string;
  url: string;
}

/** What decides whether a visit starts from a starter (read once at load). */
export interface StarterSession {
  /** The ?city= value (null when absent). */
  city: string | null;
  /** The visit starts in national mode (?national=1). */
  national: boolean;
  /** The visit draws the octi schematic (?geom=octi). */
  octi: boolean;
  /** The persisted direction is inbound. */
  inbound: boolean;
}

/* ---------- city matching (?city=) ----------
   A query names a city by its Chinese name (exact, trimmed) or by either
   English form (the pack's and the display one), ignoring case, spaces,
   hyphens, underscores and apostrophes. The pre-paint script matches the same
   way on the keys the build writes (cityKeys), so it can pick the starter
   before any data has loaded. */
const clean = (s: string) => s.replace(/[\s\-_'’]+/g, "");

/** The English keys a ?city= query is compared with (cleaned, lower case). */
function cityKeys(o: { en: string }): string[] {
  const a = clean(enName(o.en).toLowerCase());
  const b = clean(o.en.toLowerCase());
  return a === b ? [a] : [a, b];
}

export function matchesCity(o: { zh: string; en: string }, query: string): boolean {
  return o.zh === query.trim() || cityKeys(o).includes(clean(query.trim().toLowerCase()));
}

/** The starter this visit draws first, or null to load the full files directly:
    origin-view visits that start outbound on the real geometry, on the
    default city or on a ?city= that has a starter. */
export function pickStarter(list: readonly StarterEntry[], s: StarterSession): StarterEntry | null {
  if (s.national || s.octi || s.inbound) return null;
  const c = s.city;
  for (const e of list) {
    if (c ? matchesCity(e, c) : e.zh === DEFAULT_CITY) return e;
  }
  return null;
}

declare const __STARTERS__: string | undefined; // JSON text, written by bundle.mjs
/** The starter files of this build (none in tests and unbundled runs). */
export function starterList(): StarterEntry[] {
  if (typeof __STARTERS__ === "undefined") return [];
  // Build-time constant written by bundle.mjs from the starter files' own headers.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return JSON.parse(__STARTERS__) as StarterEntry[];
}

const PLACEHOLDER = "/*__STARTER_TABLES__*/";

/** `html` with the pre-paint script's starter tables in place of the
    placeholder line: STARTERS (per starter its zh, English keys and preload
    href), DEFAULT_CITY, FULL (the hrefs of the full phase-1 files, preloaded
    when the visit has no starter) and FULL_WITH_STARTER (whether they are
    preloaded beside a starter too). */
export function fillStarterTables(
  html: string,
  list: readonly StarterEntry[],
  href: (url: string) => string,
  full: readonly string[],
  fullWithStarter: boolean,
): string {
  const m = /^([ \t]*)\/\*__STARTER_TABLES__\*\/$/m.exec(html);
  if (!m) throw new Error(`template is missing the ${PLACEHOLDER} placeholder line`);
  const rows = list.map((e) => ({ zh: e.zh, keys: cityKeys(e), href: href(e.url) }));
  const lines = [
    `var STARTERS = ${JSON.stringify(rows)};`,
    `var DEFAULT_CITY = ${JSON.stringify(DEFAULT_CITY)};`,
    `var FULL = ${JSON.stringify(full.map(href))};`,
    `var FULL_WITH_STARTER = ${fullWithStarter ? "true" : "false"};`,
  ];
  return html.replace(m[0], () => lines.map((l) => m[1] + l).join("\n"));
}
