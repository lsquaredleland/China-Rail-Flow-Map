/* Schematic (octilinear) geometry: the offline LOOM octi layout of the whole
   network (scripts/octi, docs/OCTI.md), shipped as atlas-v2-octi.json. It is
   a geometry twin of the shared pack: the same section, throat, station and
   city ids with schematic positions, so flows, paths, trains and tables are
   untouched. The client only swaps the arrays before decoding. */
import type { LengthsData, NationalTrainsPack, NetworkData, OutlineData, RawOrigin, SharedData } from "../../types";
import { decodeFlat } from "../decode";
import type { Geom } from "../skin";

export const OCTI_URL = "assets/atlas-v2-octi.json";

/** A URL (path + query + hash) with `geom` set, for the toggle's reload. */
export function urlWithGeom(href: string, geom: Geom): string {
  const u = new URL(href);
  if (geom === "octi") u.searchParams.set("geom", "octi");
  else u.searchParams.delete("geom");
  return u.pathname + u.search + u.hash;
}

export interface OctiPack {
  fmt: number;
  build: unknown;
  layout: string;
  /** "lon-mercdeg": points are (lon, mercator y in degrees), so the layout's
      0/45/90 degree legs stay exact on the client's equirectangular plane. */
  plane: string;
  n_sec: number;
  n_in: number;
  n_thr: number;
  n_extra: number;
  n_station: number;
  n_city: number;
  sections: string[];
  in_sections: string[];
  network: string[];
  throats: string[];
  extra: string[];
  /** Cumulative track km at each point of each schematic section, throat and
      extra piece (as the decoded lengths file's `sec_cum`, but full
      precision), measured on the schematic points: the animation's distance
      space on this geometry. */
  sec_cum: number[][];
  thr_cum: number[][];
  extra_cum: number[][];
  station_pt: ([number, number] | null)[];
  city_pt: [number, number][];
  /** One point per out-map origin (same order): its city's schematic point. */
  origin_pt: [number, number][];
  /** The coastline outline on the schematic's plane, encoded like the outline pack. */
  outline: OutlineData;
  /** How the layout was built; the sha256 values are of the decompressed packs. */
  octi: {
    loom_rev: string;
    grid_m: number;
    seeds: number;
    stub_km: number;
    partition_sha256: string;
    shared_sha256: string;
    national_trains_sha256: string;
  };
}

/** Throw a FmtError unless `o` was built from this shared pack: same format,
    same build stamp, one entry per section, station and city. The throats
    are checked when the lengths file arrives (applyOctiLengths). */
export function requireOcti(o: OctiPack, shared: SharedData, url: string = OCTI_URL): void {
  const build = (shared as SharedData & { build?: unknown }).build;
  const ok =
    o.fmt === shared.fmt &&
    o.plane === "lon-mercdeg" &&
    JSON.stringify(o.build) === JSON.stringify(build) &&
    o.n_sec === shared.sections.length &&
    o.sections.length === o.n_sec &&
    o.n_in === shared.in_sections.length &&
    o.in_sections.length === o.n_in &&
    o.throats.length === o.n_thr &&
    o.extra.length === o.n_extra &&
    Array.isArray(o.sec_cum) &&
    o.sec_cum.length === o.n_sec &&
    Array.isArray(o.thr_cum) &&
    o.thr_cum.length === o.n_thr &&
    Array.isArray(o.extra_cum) &&
    o.extra_cum.length === o.n_extra &&
    o.n_station === shared.station_table.length &&
    o.station_pt.length === o.n_station &&
    o.n_city === shared.city_table.length &&
    o.city_pt.length === o.n_city;
  if (!ok) stale(url, "the shared pack");
}

function stale(url: string, what: string): never {
  const err = new Error(`${url}: schematic layout does not match ${what}; rebuild it (scripts/octi/build.sh)`);
  err.name = "FmtError";
  throw err;
}

/** The count and extent shared states for the schematic's network lines. */
function networkFacts(lines: string[]): Pick<SharedData, "network" | "network_extent"> {
  let e: SharedData["network_extent"] = null;
  for (const g of lines) {
    const f = decodeFlat(g);
    for (let j = 0; j < f.length; j += 2) {
      const x = Math.round(f[j] * 1e4);
      const y = Math.round(f[j + 1] * 1e4);
      e = e ? [Math.min(e[0], x), Math.min(e[1], y), Math.max(e[2], x), Math.max(e[3], y)] : [x, y, x, y];
    }
  }
  return { network: lines.length, network_extent: e };
}

/** The schematic's own backdrop network; it has no water leg. */
export function octiNetwork(o: OctiPack): NetworkData {
  return { fmt: o.fmt, network: o.network, ferry: [] };
}

/** A copy of `shared` drawn on the schematic: section, in-section and
    network geometry, station and city points swapped; everything else (ids,
    lines, speeds, tables) shared with the original. The schematic has no
    water leg (no ferry polylines). The throats and lengths: applyOctiLengths. */
export function applyOcti(shared: SharedData, o: OctiPack): SharedData {
  return {
    ...shared,
    sections: shared.sections.map((s, i) => ({ ...s, g: o.sections[i] })),
    in_sections: shared.in_sections.map((s, i) => ({ ...s, g: o.in_sections[i] })),
    ...networkFacts(o.network),
    ferry: { sections: [], in_sections: [], network: [] },
    station_table: shared.station_table.map((t, i) => {
      const p = o.station_pt[i];
      return p ? { ...t, pt: p } : t;
    }),
    city_table: shared.city_table.map((c, i) => ({ ...c, pt: o.city_pt[i] })),
  };
}

/** The lengths file on the schematic: its throats and the track lengths
    measured on the schematic points. Throws a FmtError when the counts
    disagree. */
export function applyOctiLengths(l: LengthsData, o: OctiPack, url: string = OCTI_URL): LengthsData {
  if (l.sec_cum.length !== o.n_sec || l.throats.length !== o.n_thr) stale(url, "the lengths file");
  return { ...l, throats: o.throats, sec_cum: o.sec_cum, thr_cum: o.thr_cum };
}

/** National trains with their extra throat pieces on the schematic. Throws
    a FmtError when the counts disagree. */
export function applyOctiTrains(t: NationalTrainsPack, o: OctiPack, url: string = OCTI_URL): NationalTrainsPack {
  if (t.extra.length !== o.n_extra) {
    const err = new Error(
      `${url}: schematic layout does not match the national trains; rebuild it (scripts/octi/build.sh)`,
    );
    err.name = "FmtError";
    throw err;
  }
  return { ...t, extra: o.extra, extra_cum: o.extra_cum };
}

/** The origins (out-map) on the schematic, in place: origin i takes
    origin_pt[i] (its city's schematic point), so markers, labels and the home
    view sit on the drawn hub. Throws a FmtError when the counts disagree. */
export function applyOctiOrigins(origins: RawOrigin[], o: OctiPack, url: string = OCTI_URL): void {
  if (o.origin_pt.length !== origins.length) {
    const err = new Error(`${url}: schematic layout does not match the origins; rebuild it (scripts/octi/build.sh)`);
    err.name = "FmtError";
    throw err;
  }
  origins.forEach((og, i) => {
    const p = o.origin_pt[i];
    og.pt = [p[0], p[1]];
  });
}
