import type { InMapData, LengthsData, NetworkData, OutMapData, SharedData } from "./types";
import {
  decodeFlowMap,
  decodeLengths,
  isFlowMap,
  isSafetensors,
  requireInMap,
  requireLengths,
  requireNetwork,
  requireOutMap,
  requireShared,
  requireStarter,
} from "./lib";
import { maybeReloadForStale } from "./staleReload";
import { decodeNetworkFile, decodeSharedFile } from "./lib/pack/geomCodec";
import { decodeStarterFile } from "./lib/pack/starterFile";
import { isNationalEntries, isNationalIndex, isNationalTrains } from "./lib/pack/national";
import { OCTI_URL, REAL_GEOM, octiGeom } from "./lib/geom";
import type { GeomAdapter, OctiPack } from "./lib/geom";
import { pageSession } from "./session";
import { OUT_MAP_URL, SHARED_URL } from "./phase1";

// The v2 atlas dataset ships in split files (same origin order
// throughout): the shared tables and geometry, the animation's geometry
// (throats and track lengths), and per direction a map file (identity,
// aggregates, flows) and a tables file (the per-train rows). Loading is
// staged so the map paints before the table data arrives:
//   phase 0 (a visit on a city with a starter file, src/starter.ts): the
//     starter (one city's opening map) and the outline; the map draws, and
//     what needs the other cities waits; the full atlas of phase 1 then
//     replaces the starter's whole (nothing merges into it);
//   the backdrop: the grey rail network (network file) goes out right
//     behind the first map, ahead of the full files when a starter drew it;
//     those wait for it, 3 s at most; the swap to the full atlas keeps it;
//   phase 1: shared + out-map + outline in parallel (plus in-map when the
//     persisted direction is inbound): the map renders and is fully
//     interactive on this data alone;
//   phase 2: the active direction's tables, fetched immediately behind
//     phase 1: the timetable first, then the tables file (read against the
//     timetable), then the track lengths (owner, 2026-12-16; docs/
//     DECISIONS.md). The departures table and histograms fill in once the
//     timetable and the tables are in; the timeline and the animation once
//     the lengths are too;
//   phase 3: the other direction loads the same way on the first
//     flip: its map file (paint), then its tables behind it.
//   A visit that opens in national mode holds phase 2's tables back until
//   the national index (with the timetable it refers to) has landed or
//   failed, so the national map and its filters do not share the link
//   with them.
// Every file is fetched at most once and cached for the session; each
// merge goes into the origins in place, by index.
export { SHARED_URL, OUT_MAP_URL, OUTLINE_URL } from "./phase1";
// The tables and the timetable ship coded for the wire (docs/PACK_FORMAT.md,
// layouts crfm-tables-2 and crfm-timetable-1): the same content as the JSON
// files, smaller. The tables are read against the timetable.
export const OUT_TABLES_URL = "assets/atlas-v2-out-tables-2.safetensors";
export const IN_MAP_URL = "assets/atlas-v2-in-map.bin";
export const IN_TABLES_URL = "assets/atlas-v2-in-tables-2.safetensors";
export const TIMETABLE_URL = "assets/atlas-v2-timetable.bin";
// Every data file carries the pack format (fmt 6: renumbered sections,
// delta-coded map flows, per-train paths with station throats); older packs would draw wrong,
// so each file is checked on load and refused otherwise.
/** What an atlas is built from: the shared file and the out-map, full or a starter's. */
export interface AtlasFiles {
  shared: SharedData;
  outMap: OutMapData;
}

/* A starter file (src/starter.ts, docs/PACK_FORMAT.md "Starter files"): one
   city's opening map in the shapes of the shared and out-map files, stored
   in their compact formats (lib/pack/starterFile) and checked by their
   guards. The one reader of the format. */
export async function fetchStarter(url: string): Promise<AtlasFiles> {
  const [u8, geom] = await Promise.all([fetchBytes(url, isSafetensors), loadGeom()]);
  const { shared, outMap } = requireStarter(await decodeStarterFile(u8, url), url);
  return { shared: geom.shared(shared), outMap };
}

// Fetch the out/in map files (compact flow maps, docs/PACK_FORMAT.md "Flow
// maps"), decoded with absolute flow section ids and format checked.
export async function fetchOutMap(): Promise<OutMapData> {
  const d = decodeFlowMap(await fetchBytes(OUT_MAP_URL, isFlowMap), "out-map", OUT_MAP_URL);
  requireOutMap(d, OUT_MAP_URL);
  return d;
}
export async function fetchInMap(): Promise<InMapData> {
  const d = decodeFlowMap(await fetchBytes(IN_MAP_URL, isFlowMap), "in-map", IN_MAP_URL);
  requireInMap(d, IN_MAP_URL);
  return d;
}

// The throats and the track lengths (whole-metre steps, decoded to the
// cumulative km sec_cum / thr_cum): the 24h animation's geometry and
// distance space, read only by the timeline and the national trains, so not
// first paint.
export const LENGTHS_URL = "assets/atlas-v2-lengths.json";
export async function fetchLengths(): Promise<LengthsData> {
  const [d, geom] = await Promise.all([fetchData(LENGTHS_URL), loadGeom()]);
  requireLengths(d, LENGTHS_URL);
  return geom.lengths(decodeLengths(d));
}

// National per-section flows (P3.1/P3.2): fetched only when national flows
// are requested, never for the origin view.
export const NATIONAL_FLOWS_URL = "assets/atlas-v2-national.json";
// The three files below ship as compact streams (docs/PACK_FORMAT.md
// "National files", lib/pack/national.ts); each refers to the timetable,
// which national mode loads anyway, and is decoded once it and what it
// refers to are in.
// National flow entry ticks (P3.3): fetched only for national Trains + flows.
export const NATIONAL_ENTRIES_URL = "assets/atlas-v2-national-entries.bin";
// National per-train index: the hour / distance / duration / code
// filters and their histograms; fetched only when national mode asks for it.
export const NATIONAL_INDEX_URL = "assets/atlas-v2-national-index.bin";
// National trains (P2.2): every national train's whole run, fetched only
// when national mode turns the animation on, never for the origin view.
export const NATIONAL_TRAINS_URL = "assets/atlas-v2-national-trains.bin";
export const fetchNationalIndex = () => fetchBytes(NATIONAL_INDEX_URL, isNationalIndex);
export const fetchNationalEntries = () => fetchBytes(NATIONAL_ENTRIES_URL, isNationalEntries);
export const fetchNationalTrains = () => fetchBytes(NATIONAL_TRAINS_URL, isNationalTrains);

// The session's geometry adapter (lib/geom). Real geometry needs nothing;
// the schematic (?geom=octi) fetches its pack once (a failed fetch retries).
let geomLoad: Promise<GeomAdapter> | null = null;
export function loadGeom(): Promise<GeomAdapter> {
  if (pageSession().geom !== "octi") return Promise.resolve(REAL_GEOM);
  if (!geomLoad) {
    // requireOcti checks the pack against the shared file once both are in.
    // Pack boundary: requireOcti checks the file against the pack once both are in.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    geomLoad = fetchData(OCTI_URL).then((d) => octiGeom(d as OctiPack));
    geomLoad.catch(() => {
      geomLoad = null;
    });
  }
  return geomLoad;
}

// The footer's ABOUT text: fixed prose plus the timetable source sentence.
// The source sentence and the schedule window are pack facts: the pipeline
// writes them into `shared.about` (train-export packs); a pack without it
// derives the window from `shared.calendar`, and a pack with neither (a
// 12306 build) names the source only.
const ABOUT_PROSE =
  "Minard-style passenger rail flow maps for China's top rail cities. " +
  "Flow line width reflects daily train frequency along each railway corridor. " +
  "In the outbound view, trains are traced from the origin city outward to their destinations; " +
  "in the inbound view, trains are traced from their starting stations through all intermediate calls into the selected city. ";

const MONTHS_LONG = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function longDate(iso: string, year: boolean): string | undefined {
  const [y, m, d] = iso.split("-").map(Number);
  const month = MONTHS_LONG[m - 1];
  if (!month || !d || !y) return undefined;
  return year ? `${d} ${month} ${y}` : `${d} ${month}`;
}

/** The timetable source sentence for a calendar (ISO dates in order); the
    same wording the pipeline writes (`provenance::about_block`). */
function sourceSentence(calendar: readonly string[] | undefined): string {
  const base = "Timetable data is sourced from China Railway (12306)";
  if (!calendar || calendar.length === 0) return `${base}.`;
  const from = calendar[0];
  const to = calendar[calendar.length - 1];
  const sameYear = from.slice(0, 4) === to.slice(0, 4);
  const a = longDate(from, from === to || !sameYear);
  const b = longDate(to, true);
  if (!a || !b) return `${base}.`;
  const window = from === to ? `on ${a}` : `from ${a} to ${b}`;
  return `${base}, covering the passenger trains listed as running on at least one date ${window}.`;
}

export function aboutText(shared: Pick<SharedData, "about" | "calendar">): string {
  return ABOUT_PROSE + (shared.about?.source ?? sourceSentence(shared.calendar));
}

/* Fetch one binary pack file, as fetchData: the Brotli twin (vercel.json
   sends it with Content-Encoding: br, so the bytes are the file itself) when
   `isFile` accepts it, else the plain file. The caller's reader throws on a
   plain file it cannot read (not a fallback). */
export async function fetchBytes(url: string, isFile: (u8: Uint8Array) => boolean): Promise<Uint8Array> {
  let u8: Uint8Array | null = null;
  try {
    const u = brUrl(url);
    const res = await fetch(u);
    if (!res.ok && maybeReloadForStale(res.status, u)) {
      return new Promise<Uint8Array>(() => {}); // the page is about to reload
    }
    if (res.ok) u8 = new Uint8Array(await res.arrayBuffer());
  } catch {
    /* fall through to the plain file */
  }
  if (u8 && isFile(u8)) return u8;
  const r = await fetch(url);
  if (!r.ok) throw new Error("HTTP " + r.status);
  return new Uint8Array(await r.arrayBuffer());
}

/* Fetch the shared file (atlas-v2-shared.safetensors: the shared JSON with
   its geometry as compact streams, docs/PACK_FORMAT.md): decoded, format
   checked, in the session's geometry (lib/geom swaps the shared geometry
   before anything reads it). A file that does not decode throws a FmtError
   naming it ("rebuild the data pack"). */
export async function fetchShared(): Promise<SharedData> {
  const [u8, geom] = await Promise.all([fetchBytes(SHARED_URL, isSafetensors), loadGeom()]);
  let d: unknown;
  try {
    d = await decodeSharedFile(u8);
  } catch (e) {
    if (e instanceof Error) e.message = `${SHARED_URL}: ${e.message}`;
    throw e;
  }
  requireShared(d, SHARED_URL);
  return geom.shared(d);
}

/* Fetch the grey backdrop network (docs/PACK_FORMAT.md "The network file"),
   or the session geometry's own (the schematic needs no fetch). The request
   goes out in the call itself, so the caller decides what it is ahead of. */
const NETWORK_URL = "assets/atlas-v2-network.safetensors";
export async function fetchNetwork(geom: GeomAdapter): Promise<NetworkData> {
  const own = geom.network();
  if (own) return own;
  const u8 = await fetchBytes(NETWORK_URL, isSafetensors);
  let d: unknown;
  try {
    d = decodeNetworkFile(u8);
  } catch (e) {
    if (e instanceof Error) e.message = `${NETWORK_URL}: ${e.message}`;
    throw e;
  }
  requireNetwork(d, NETWORK_URL);
  return d;
}

/* Fetch one dataset file, preferring its Brotli twin (the .br asset).
   The host (vercel.json) sends the .br with Content-Encoding: br +
   Content-Type: application/json, so the browser has already decompressed
   it and the bytes are JSON ("{"). Anything else (header missing, SPA
   fallback HTML) falls back to the plain .json split. */
declare const __ASSET_MANIFEST__: string | undefined; // JSON text (a string define keeps esbuild from hoisting it into a shared chunk)
/* The build content-hashes the .br packs (web/bundle.mjs) and bakes the
   name -> hashed-path map into the bundle; unhashed names (dev, or a
   missing entry) resolve to the plain twin path. */
function brUrl(jsonUrl: string): string {
  const m: Record<string, string> | undefined =
    typeof __ASSET_MANIFEST__ === "undefined" ? undefined : JSON.parse(__ASSET_MANIFEST__);
  return (m && m[jsonUrl]) || jsonUrl + ".br";
}
/** The parsed file, unchecked: each caller narrows it through its guard
    (lib/pack/guards.ts, requireNational*). */
export async function fetchData(jsonUrl: string): Promise<unknown> {
  try {
    const url = brUrl(jsonUrl);
    const res = await fetch(url);
    if (!res.ok && maybeReloadForStale(res.status, url)) {
      return new Promise<never>(() => {}); // the page is about to reload
    }
    if (res.ok) {
      const buf = await res.arrayBuffer();
      const u8 = new Uint8Array(buf);
      if (u8[0] === 0x7b) {
        return JSON.parse(new TextDecoder().decode(u8));
      }
    }
  } catch {
    /* fall through to the plain split */
  }
  const r = await fetch(jsonUrl);
  if (!r.ok) throw new Error("HTTP " + r.status);
  return await r.json();
}
