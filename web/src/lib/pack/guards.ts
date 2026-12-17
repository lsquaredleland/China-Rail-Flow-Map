/* Structural guards for the origin pack files, run once per file at load.
   Each check is O(1) or O(origins): the required keys exist, the arrays
   have the lengths the format ties together, and `fmt` matches. No row is
   validated (the files are tens of MB). A failure throws a FmtError, the
   error the load path already reports as "rebuild the data pack". */
import type { InMapData, LengthsData, LengthsFile, NetworkData, OutMapData, SharedData } from "../../types";
import { requireFmt } from "../decode";
import type { Columns } from "../decode";
import { FLOW_CLASSES } from "../origin";
import { CALL, DEP, IN_CALL } from "./columns";

type Obj = Record<string, unknown>;

export function fail(url: string, what: string): never {
  const err = new Error(`${url}: ${what}; rebuild the data pack`);
  err.name = "FmtError";
  throw err;
}

function isObj(d: unknown): d is Obj {
  return typeof d === "object" && d !== null && !Array.isArray(d);
}

function arrays(o: Obj, keys: readonly string[]): boolean {
  return keys.every((k) => Array.isArray(o[k]));
}

/** An object whose `fmt` is the supported pack format. */
function header(d: unknown, url: string): Obj {
  if (!isObj(d)) fail(url, "not a pack object");
  requireFmt(d["fmt"], url);
  return d;
}

/** Throw a FmtError unless `d` is a JSON pack file of the supported format.
    Header only: the file's own guard (requireNational*, octi) checks the rest. */
// T names the file being loaded; only its header is checked here.
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters
export function requirePackHeader<T>(d: unknown, url: string): asserts d is T {
  header(d, url);
}

const SHARED_TABLES = ["city_table", "station_table", "train_table", "sections", "in_sections"] as const;
// Fields that moved out of shared into the lengths file (docs/PACK_FORMAT.md,
// first-paint split): a shared file that still carries them is from an older pack.
const MOVED_OUT = ["throats", "sec_cum", "thr_cum", "sec_step_m", "thr_step_m"] as const;

/** Throw a FmtError unless `d` is an atlas-v2-shared.json: every table
    present, none of the fields that moved to the lengths file,
    the ferry facts, and the class buckets in the order the client labels them. */
export function requireShared(d: unknown, url: string): asserts d is SharedData {
  const o = header(d, url);
  if (!arrays(o, SHARED_TABLES)) fail(url, `shared pack needs ${SHARED_TABLES.join(", ")}`);
  if (MOVED_OUT.some((k) => k in o)) fail(url, `shared pack from before the split (${MOVED_OUT.join(", ")} moved out)`);
  const e = o["network_extent"];
  if (typeof o["network"] !== "number" || !(e === null || (Array.isArray(e) && e.length === 4))) {
    fail(url, "shared pack needs the network's line count and network_extent");
  }
  const ferry = o["ferry"];
  if (!isObj(ferry) || !arrays(ferry, ["sections", "in_sections", "network"])) {
    fail(url, "shared pack needs ferry {sections, in_sections, network}");
  }
  if (JSON.stringify(o["class_buckets"]) !== JSON.stringify(FLOW_CLASSES)) {
    fail(url, `shared pack class_buckets must be ${FLOW_CLASSES.join(" ")}`);
  }
}

/** Throw a FmtError unless `d` is a decoded atlas-v2-network.safetensors. */
export function requireNetwork(d: unknown, url: string): asserts d is NetworkData {
  if (!arrays(header(d, url), ["network", "ferry"])) fail(url, "network file needs network, ferry");
}

/** `origins`: a non-empty array of objects that each carry `keys` as arrays. */
function requireOrigins(o: Obj, keys: readonly string[], url: string): void {
  const origins = o["origins"];
  const ok = Array.isArray(origins) && origins.length > 0 && origins.every((x) => isObj(x) && arrays(x, keys));
  if (!ok) fail(url, `every origin needs ${keys.join(", ")}`);
}

/** Throw a FmtError unless `d` is an atlas-v2-out-map.json. */
export function requireOutMap(d: unknown, url: string): asserts d is OutMapData {
  requireOrigins(header(d, url), ["dests", "flows", "chords", "crow_km"], url);
}

/** Throw a FmtError unless `d` is a starter file (docs/PACK_FORMAT.md
    "Starter files"): its own header, a shared part and an out-map part that
    pass their files' guards. Returns the two parts. */
export function requireStarter(d: unknown, url: string): { shared: SharedData; outMap: OutMapData } {
  const o = header(d, url);
  const st = o["starter"];
  if (!isObj(st) || typeof st["zh"] !== "string") fail(url, "starter file needs starter {origin, zh, en}");
  const shared = o["shared"];
  const outMap = o["out_map"];
  requireShared(shared, url);
  requireOutMap(outMap, url);
  return { shared, outMap };
}

/** Throw a FmtError unless `d` is an atlas-v2-in-map.json. */
export function requireInMap(d: unknown, url: string): asserts d is InMapData {
  requireOrigins(header(d, url), ["srcs", "in_flows", "in_crow_km"], url);
}

/** Throw a FmtError unless `d` is an atlas-v2-lengths.json: the throats and
    one whole-metre step list per throat. The sections' lists are checked
    against the atlas once both are in (requireLengthsFit). A file with the
    older full-precision `sec_cum` / `thr_cum` fails here. */
export function requireLengths(d: unknown, url: string): asserts d is LengthsFile {
  const o = header(d, url);
  if (!arrays(o, ["throats", "sec_step_m", "thr_step_m"])) {
    fail(url, "lengths pack needs throats, sec_step_m and thr_step_m");
  }
  const n = (k: string) => {
    const v = o[k];
    return Array.isArray(v) ? v.length : -1;
  };
  if (n("thr_step_m") !== n("throats")) fail(url, "lengths pack needs one thr_step_m per throat");
}

/** Throw a FmtError unless `l` has one length list per section. */
export function requireLengthsFit(l: LengthsData, nSec: number, url: string): void {
  if (l.sec_cum.length !== nSec) fail(url, `lengths do not match the shared pack (${nSec} sections)`);
}

/** Throw a FmtError unless `t` is the `pack` tables file ("out-tables" or
    "in-tables"): its columns present with their widths, and every offset
    column as long as the table it indexes (docs/PACK_FORMAT.md). */
function requireTables(t: Columns, pack: "out-tables" | "in-tables", url: string): void {
  requireFmt(t.fmt, url);
  if (t.pack !== pack) fail(url, `expected ${pack}, got ${t.pack}`);
  const out = pack === "out-tables";
  const [rowsKey, markKey, listsKey] = out ? ["deps", "dep_off", "calls"] : ["arrs", "arr_len", "in_calls"];
  const rowWidth = Object.keys(DEP).length; // RawDep and RawArr are both 9 wide
  const callWidth = Object.keys(out ? CALL : IN_CALL).length;
  const col = (name: string, width = 1) => {
    const c = t.cols[name];
    if (!c || c.width !== width) fail(url, `no ${name} column of width ${width}`);
    return c.v;
  };
  const last = (v: ArrayLike<number>) => v[v.length - 1];
  const pathOff = col("path_off");
  const rowOff = col("row_off");
  const listOff = col("list_off");
  const callOff = col("call_off");
  const chordOff = col("chord_off");
  const rows = col(rowsKey, rowWidth);
  const lists = col(listsKey, callWidth);
  const legs = col("chord_legs", 3);
  const nRows = last(rowOff);
  const ok =
    rowOff.length > 1 &&
    listOff.length === rowOff.length &&
    rows.length === nRows * rowWidth &&
    col(markKey).length === nRows &&
    callOff.length === last(listOff) + 1 &&
    lists.length === last(callOff) * callWidth &&
    col("paths").length === last(pathOff) &&
    chordOff.length === col("chord_train").length + 1 &&
    legs.length === last(chordOff) * 3 &&
    (!out || (col("stop_off").length === pathOff.length && col("stop_pos").length === last(col("stop_off"))));
  if (!ok) fail(url, "column lengths do not match their offsets");
}

/** Throw a FmtError unless `t` holds the out tables' columns. */
export function requireOutTables(t: Columns, url: string): void {
  requireTables(t, "out-tables", url);
}

/** Throw a FmtError unless `t` holds the in tables' columns. */
export function requireInTables(t: Columns, url: string): void {
  requireTables(t, "in-tables", url);
}
