/* Types for the China Rail Flow Atlas data model and view-models.
   The raw shapes mirror the v2 dataset (assets/atlas-v2-*.json)
   exactly: shared geometry/tables plus four staged per-origin files
   (outbound map + tables, inbound map + tables) merged by index. */

/** A track polyline: the pack's Google-polyline string (precision 1e4), or
    the same points already decoded, flat [lon0, lat0, lon1, ...] in 1e4
    units (the compact shared file's decoder hands them over as such). */
export type Polyline = string | Int32Array;

/** One shared track section: geometry plus optional HSR flag
    (v2 dropped the endpoint station indices). */
interface RawSection {
  g: Polyline; // track geometry
  h?: number; // 1 for high-speed rail (HSR), omitted/0 for conventional rail
  l?: number[]; // OSM line names it runs on: indices into `lines`, largest share first
  v?: number; // posted ("signed") speed limit (OSM maxspeed, km/h, > 0) over most of it; absent when untagged
}

export interface RawCity {
  zh: string;
  en: string;
  pt: [number, number]; // [lon, lat] of the city's principal station point
}

export interface RawStation {
  zh: string;
  en: string;
  /** [lon, lat]; absent when the station has no point (and in older packs). */
  pt?: [number, number];
  /** `city_table` index of the station's city; absent when that city is not in the table. */
  city?: number;
  /** A major station of an origin city that splits into its stations from z9 (the pipeline's rules). */
  closeup?: boolean;
}

export interface RawTrain {
  code: string;
  class: string; // "G" | "D" | "C" | "S" | "K" | ... | "plain"
  /** Bucket index into FLOW_CLASSES (0..=7: G D C S Z T K, else plain), from the pipeline. */
  ci: number;
  /** Train-export packs: one "0"/"1" per `calendar` date (runs that day). */
  days?: string;
  /** Train-export packs: "daily" | "weekday-set" | "date-specific" | "irregular" | "alternate-day". */
  pattern?: string;
}

/** A leg with no track routing, drawn straight. a/b are station-table indices. */
interface RawChord {
  a: number;
  b: number;
  n: number; // trains/day
  g: string; // encoded straight-line geometry
}

/** [section index, trains/day, then per-class trains/day g, d, c, s, z, t, k, plain]; column names in lib/pack/columns.ts. */
export type RawFlow = [
  sec: number,
  trains: number,
  g?: number,
  d?: number,
  c?: number,
  s?: number,
  z?: number,
  t?: number,
  k?: number,
  plain?: number,
];

/** One train calling at a destination city:
    [dep index into the same origin's deps, arrival minutes at the city,
     departure minutes from the city, arrival day offset from boarding day,
     1 if the train terminates in this city else 0,
     optional sec_cnt (number of section indices from origin to this stop)].
    Clock times are integer minutes since midnight. */
export type RawCall = [dep: number, arrMin: number, depMin: number, dayOff: number, term: number, secCnt?: number];

/** [city index, trains, fast, terminating, fastest min, median min, crow km, rail km]
    rail km is -1 when unknown (e.g. Hong Kong's unrouted tunnel leg). */
type RawDest = [number, number, number, number, number, number, number, number];

/** Parallel in shape to RawDest, for a city sending trains INTO the origin:
    [city index, trains, fast, originating, fastest min, median min, crow km, rail km]. */
type RawSrc = RawDest;

/** One train arriving in the origin city, as seen from a source city:
    [index into the origin's arrs, boarding minutes at the source city,
     arrival minutes in the origin city, arrival day offset from boarding day,
     1 if the train originates in the source city else 0, boarding-station index,
     optional sec_cnt (number of section indices from boarding stop to origin)]. */
export type RawInCall = [
  arr: number,
  boardMin: number,
  arrMin: number,
  dayOff: number,
  started: number,
  boardSta: number,
  secCnt?: number,
];

/** One train arriving in the origin city, positional:
    [train-table index, origin-station index (where the train truly starts),
     origin-city index, departure minutes at the true origin,
     arrival-station index in this city, arrival minutes in this city,
     duration minutes origin to this city, stops before this city,
     rail journey km from the origin; -1 when unknown]. */
export type RawArr = [
  train: number,
  fromSta: number,
  fromCity: number,
  depMin: number,
  arrSta: number,
  arrMin: number,
  dur: number,
  stops: number,
  km: number,
];

/** One train departing the origin city, positional:
    [train-table index, from-station index, departure minutes,
     to-station index, to-city index, arrival minutes,
     duration minutes, stops,
     exact journey distance by rail to the final stop; -1 when any leg is unrouted]. */
export type RawDep = [
  train: number,
  fromSta: number,
  depMin: number,
  toSta: number,
  toCity: number,
  arrMin: number,
  dur: number,
  stops: number,
  km: number,
];

/** One origin city, assembled by merging four staged files by index:
    the identity + outbound map fields ship in atlas-v2-out-map.json,
    the outbound per-train tables in atlas-v2-out-tables.json, the
    inbound map fields in atlas-v2-in-map.json and the inbound tables
    in atlas-v2-in-tables.json. Until a file lands, its fields are
    absent (the optional markers below). */
export interface RawOrigin {
  zh: string;
  en: string;
  pt: [number, number];
  outbound: number;
  fully_tracked: number;
  dests: RawDest[];
  calls?: RawCall[][]; // parallel to dests: calls[i] = trains calling at dests[i]'s city
  flows: RawFlow[]; // fmt 5 on the wire: sorted by section, column 0 delta-coded; decoded at load
  chords: RawChord[];
  deps?: RawDep[];
  dep_secs?: number[][]; // travel order; ~s = walked in reverse; ids >= sections.length are throats
  dep_chord_legs?: ChordLeg[][];
  dep_stop_pos?: number[][]; // per dep row: path position of each stop after boarding
  inbound: number;
  srcs?: RawSrc[];
  in_calls?: RawInCall[][]; // parallel to srcs: in_calls[i] = trains arriving from srcs[i]'s city
  in_flows?: RawFlow[]; // [index into in_sections, trains/day]
  arrs?: RawArr[];
  arr_secs?: number[][];
  arr_chord_legs?: ChordLeg[][];
  /** out-map: `[city, km]`, the crow-flies km from this origin to each city
      that has a departure row without a known km (the row's distance). */
  crow_km?: [number, number][];
  /** in-map: the same for the source cities of arrival rows without a known km. */
  in_crow_km?: [number, number][];
}

/** Per polyline list, `[index, k...]` for each ferry corridor polyline: step
    k (point k - 1 to k) is the water leg (pipeline `cn::ferry`). */
export interface FerryFacts {
  sections: number[][];
  in_sections: number[][];
  network: number[][];
}

/** atlas-v2-shared.json: the tables and geometry every origin shares. */
export interface SharedData {
  fmt: number;
  city_table: RawCity[];
  station_table: RawStation[];
  train_table: RawTrain[];
  sections: RawSection[];
  in_sections: RawSection[];
  /** OSM line names `[name, name:en]` (en "" when OSM has none) that a
      section's `l` indexes. Absent in packs from before it existed. */
  lines?: [string, string][];
  /** How many lines the backdrop network has; the lines are in the network
      file (NetworkData), which lands after the first map. */
  network: number;
  /** `[lon0, lat0, lon1, lat1]` of those lines (1e4 units; null without a
      point): the map's fitted extent counts them before they are here. */
  network_extent: [number, number, number, number] | null;
  /** The ferry corridor polylines and their water legs. */
  ferry: FerryFacts;
  /** The class bucket names in index order (`ci`, the flow rows' class
      columns); the client checks it equals FLOW_CLASSES at load. */
  class_buckets: string[];
  /** Train-export packs only: the schedule window's dates (ISO, in order). */
  calendar?: string[];
  /** Train-export packs: the timetable source sentence and the schedule
      window (`from`/`to`, ISO), written by the pipeline. Optional. */
  about?: { source: string; from: string; to: string };
}

/** atlas-v2-out-map.json: every origin's identity + outbound map
    fields: the phase-1 file the first paint is built from. */
export interface OutMapData {
  fmt: number;
  origins: RawOrigin[];
}

/** A leg with no track geometry: [stop index, first section, last section]. */
export type ChordLeg = [number, number, number];

/** One origin's entry in atlas-v2-out-tables.json (fmt 6): the per-row
    paths are not stored; `dep_off` locates each dep row's slice of its
    train's full path. */
interface OutTablesPackOrigin {
  deps: RawDep[];
  calls: RawCall[][];
  dep_off: number[];
}

/** atlas-v2-out-tables.json (fmt 6), as shipped: per-train full paths,
    stop positions and chord legs (full-path coordinates). Origins are
    parallel by index. Expanded by expandOutTables at load. */
export interface OutTablesPack {
  fmt: number;
  paths: number[][];
  stop_pos: number[][];
  chords: [number, ChordLeg[]][];
  origins: OutTablesPackOrigin[];
}

/** atlas-v2-national-trains.json (P2.2 data source), as shipped: every
    national train's whole run, in the out-tables per-train shape.
    `paths[t]` / `stop_pos[t]` are indexed by train_table t (`[]` = not a
    national train); signed ids >= n_sec + n_thr are `extra` geometry pieces
    (polylines like the throats). `stop_pos[t]` has one entry per schedule
    stop after the first. `on_sec` ([piece, section]) is for counting only. */
export interface NationalTrainsPack {
  fmt: number;
  n_sec: number;
  n_thr: number;
  /** Arrays in the JSON; typed views from the compact file (lib/pack/national.ts). */
  paths: ArrayLike<number>[];
  stop_pos: ArrayLike<number>[];
  chords: [number, ChordLeg[]][];
  extra: string[];
  on_sec: [number, number][];
  /** Cumulative track km at each point of each extra piece (as the decoded
      lengths file's `sec_cum`, but full precision). */
  extra_cum: number[][];
}

/** What national mode loads: the trains file, checked against the shared
    pack, and the schedules that time it (`schedules[t]`, same t). */
export interface NationalTrainsData {
  trains: NationalTrainsPack;
  schedules: SchedulesData["schedules"];
}

/** One origin's out tables, expanded to per-row paths. */
interface OutTablesOrigin {
  deps: RawDep[];
  calls: RawCall[][];
  dep_secs: number[][];
  dep_chord_legs: ChordLeg[][];
  /** Per dep row: path position of every stop after boarding. */
  dep_stop_pos: number[][];
}

/** The out tables after expandOutTables. */
export interface OutTablesData {
  origins: OutTablesOrigin[];
}

/** One origin's entry in atlas-v2-in-map.json: inbound map fields. */
interface InMapOrigin {
  srcs: RawSrc[];
  in_flows: RawFlow[];
  in_crow_km: [number, number][];
}

/** atlas-v2-in-map.json: origins parallel by index. */
export interface InMapData {
  fmt: number;
  origins: InMapOrigin[];
}

/** atlas-v2-lengths.json as shipped: what only the animation reads, loaded
    behind first paint with the out tables (and the national trains).
    `decodeLengths` turns it into `LengthsData`. */
export interface LengthsFile {
  fmt: number;
  /** fmt 6 (O1): station-throat pieces, geometry only. Path entry `n + j`
      (n = that direction's section count) is throat j; never a flow. */
  throats: string[];
  /** Per section / throat, one whole-metre step per point (the first 0): the
      running sum is the cumulative track length rounded to the metre. */
  sec_step_m: number[][];
  thr_step_m: number[][];
}

/** The lengths file decoded: the throats and, per section / throat, the
    cumulative track km at each point (first 0), the animation's distance
    space. */
export interface LengthsData {
  fmt: number;
  throats: string[];
  sec_cum: number[][];
  thr_cum: number[][];
}

/** One origin's entry in atlas-v2-in-tables.json (fmt 6): `arr_len` is
    the length of each arr row's prefix of its train's full path. */
interface InTablesPackOrigin {
  arrs: RawArr[];
  in_calls: RawInCall[][];
  arr_len: number[];
}

/** atlas-v2-in-tables.json (fmt 6), as shipped. Expanded by expandInTables. */
export interface InTablesPack {
  fmt: number;
  paths: number[][];
  chords: [number, ChordLeg[]][];
  origins: InTablesPackOrigin[];
}

/** One origin's in tables, expanded to per-row paths. */
interface InTablesOrigin {
  arrs: RawArr[];
  in_calls: RawInCall[][];
  arr_secs: number[][];
  arr_chord_legs: ChordLeg[][];
}

/** The in tables after expandInTables. */
export interface InTablesData {
  origins: InTablesOrigin[];
}

export interface AtlasData extends Omit<SharedData, "about"> {
  about: string;
  /** The lengths file's station throats: empty until it merges (applyLengths). */
  throats: string[];
  origins: RawOrigin[];
}

/** A set of polylines decoded once into one typed array + offsets + bboxes. */
export interface DecodedSet {
  pts: Float32Array; // flat [lon0, lat0, lon1, lat1, ...]
  off: Int32Array; // float offset of each polyline
  len: Int32Array; // point count of each polyline
  bb: Float32Array; // [x0, y0, x1, y1] per polyline
  hsr: Uint8Array; // 1 for high-speed rail (HSR), 0 for conventional rail
  /** Posted speed limit per polyline, km/h (the pack's `v`); 0 = untagged. */
  speed: Uint16Array;
  /** Cumulative track km at each point of each polyline, from the pack; null
      for sets the animation never measures (backdrop, outline) and, for the
      sections and throats, until the lengths file merges. */
  cum: Float64Array[] | null;
  /** Ferry corridor polylines: index -> water-leg steps (step k runs from
      point k - 1 to k), from the pack. */
  ferry: Map<number, number[]>;
}

export interface Extent {
  lon0: number;
  lat0: number;
  lon1: number;
  lat1: number;
}

/** atlas-v2-network.safetensors: the grey backdrop network. */
export interface NetworkData {
  fmt: number;
  network: Polyline[];
  /** Its ferry corridor lines and their water legs (FerryFacts.network). */
  ferry: number[][];
}

export interface OutlineData {
  rings: string[];
  lines: string[];
}

export interface DecodedOutline {
  rings: DecodedSet;
  lines: DecodedSet;
}

export interface DecodedAtlas {
  data: AtlasData;
  sec: DecodedSet;
  inSec: DecodedSet;
  /** Station-throat geometry (O1): only the dot animation reads it. Empty
      until the lengths file merges (applyLengths). */
  thr: DecodedSet;
  extent: Extent;
  /** schedules[t] once the schedules asset has loaded (station-level dwells). */
  schedules?: SchedulesData["schedules"];
}

export type AtlasVM = DecodedAtlas;

export interface BBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface FlowVM {
  s: number; // section index
  n: number; // trains/day
  byClass: number[]; // [G, D, C, S, Z, T, K, plain]
}

/** A city drawn as a dot on the map, in either direction. `endpoint`
    is the count the label pass treats as route ends: trains terminating
    there outbound, trains originating there inbound. */
export interface CityPointVM {
  idx: number; // city-table index
  zh: string;
  en: string;
  pt: [number, number];
  trains: number;
  fast: number;
  endpoint: number;
  fastest: number; // minutes
  median: number; // minutes
  crow: number; // crow-flies km
  rail: number; // rail km, -1 when unknown
  nn: number; // nearest-neighbour distance in degrees (label placement order)
  arrTimes?: number[]; // sorted arrival minutes for dynamic circle expansion
}

export interface DestVM extends CityPointVM {
  terminating: number;
  calls: CallVM[]; // every train calling at this city, pre-sorted by arrival
}

export interface SrcVM extends CityPointVM {
  originating: number;
  inCalls: InCallVM[]; // every train arriving from this city
}

export interface ChordVM {
  a: number;
  b: number;
  n: number;
  flat: number[]; // decoded [lon, lat, ...]
  count: number;
  bb: BBox;
}

export interface DepVM {
  code: string;
  cls: string;
  ci: number;
  dep: string; // "HH:MM" (zero-padded, formatted from minutes at build time)
  arr: string; // "HH:MM"
  depMins: number;
  arrMins: number;
  dur: number;
  stops: number;
  tcIdx: number;
  fsZh: string;
  fsEn: string;
  tsZh: string;
  tsEn: string;
  tcZh: string;
  tcEn: string;
  km: number; // rail journey distance to the final stop, -1 when unrouted
  distKm: number; // journey distance for binning: km when routed, else the pack's crow-flies km to the terminus city (`crow_km`)
  hay: string; // lowercase search haystack
  secs: number[]; // flow section ids traversed by this train, in travel order (no throats)
  secRevs: Uint8Array; // 1 where the section is walked end to start
  t: number; // train_table index (keys the schedules file)
  path: number[]; // the raw path: flow sections and throats (fmt 6), signed
  chordLegs: ChordLeg[]; // positions in `path`
  stopPos: number[]; // `path` position of each stop after boarding (dep_stop_pos)
}

/** One train calling at a destination city, joined to its departure row. */
export interface CallVM {
  dep: DepVM; // the train's row in the origin's departures (code, boarding, terminus)
  arr: string; // arrival at this city, "HH:MM"
  depAt: string; // departure from this city, "HH:MM"
  dur: number; // minutes from origin boarding to arrival at this city
  dayOff: number; // arrival day offset relative to the boarding day
  term: boolean; // true when the train's final destination is this city
  secCnt: number; // number of section indices from origin to this stop
  arrMins?: number; // total arrival minutes from midnight including dayOff
}

/** One train arriving in the selected city, joined to its tables. */
export interface ArrVM {
  code: string;
  cls: string;
  ci: number;
  dep: string; // departure "HH:MM" at the true origin
  arr: string; // arrival "HH:MM" in the selected city
  depMins: number;
  arrMins: number;
  dur: number; // minutes
  stops: number; // stops before the selected city
  dayOff: number; // arrival day offset from the departure day
  fcIdx: number; // origin-city index
  fcZh: string;
  fcEn: string;
  fsZh: string; // origin station
  fsEn: string;
  tsZh: string; // arrival station in the selected city
  tsEn: string;
  km: number; // rail journey km from the origin; -1 when unknown
  distKm: number; // journey distance for binning: km when known, else the pack's crow-flies km from the source city (`in_crow_km`)
  hay: string; // lowercase search haystack
  secs: number[]; // flow section ids traversed by this train, in travel order (no throats)
  secRevs: Uint8Array; // 1 where the section is walked end to start
  t: number; // train_table index (keys the schedules file)
  path: number[]; // the raw path: flow sections and throats (fmt 6), signed
  chordLegs: ChordLeg[]; // positions in `path`
}

/** One train arriving from a source city, joined to its arrival row. */
export interface InCallVM {
  arr: ArrVM; // the train's row in the origin's arrivals
  board: string; // boarding "HH:MM" at the source city
  arrTime: string; // arrival "HH:MM" in the selected city
  dur: number; // minutes from boarding at the source city to arrival in the selected city
  dayOff: number; // arrival day offset from the boarding day
  started: boolean; // true when the train originates in the source city
  bsZh: string; // boarding station in the source city
  bsEn: string;
  secCnt: number; // number of section indices from arrival back to boarding stop
  arrMins?: number; // total arrival minutes in selected city
  boardMins?: number; // boarding minutes in source city
}

export interface ActiveTrainVM {
  lon: number;
  lat: number;
  heading: number; // in radians
  cls: string; // train class e.g. "G", "D", "K", etc.
  code: string;
  fromStation: string;
  fromStationEn?: string | undefined;
  toStation: string;
  toStationEn?: string | undefined;
  depTime: string;
  arrTime: string;
  durMins: number;
  progressPct: number;
  isDwelling?: boolean | undefined;
  dwellStation?: string | undefined;
  dwellStationEn?: string | undefined;
  dwellStatus?: "origin" | "stop" | "dest" | undefined;
  dwellDetail?: string | undefined;
  speedFrac?: number | undefined;
  /** Moving: the current leg's timetable average speed, km/h. */
  legKmh?: number | undefined;
  /** On a flow section: its signed speed limit (OSM maxspeed), km/h. */
  trackKmh?: number | undefined;
  curDist?: number | undefined;
  onChord?: boolean | undefined; // on a leg with no track geometry (straight-line stand-in)
}

export interface ScheduleStop {
  stIdx: number;
  stZh: string;
  stEn: string;
  arr: string;
  dep: string;
  arrMins: number;
  depMins: number;
  dayOff: number;
  dwellMins: number;
  legKm?: number;
}

export interface SchedulesData {
  extra_stations: string[];
  schedules: [number, number, number, number, number?, number?][][]; // indexed by train_table index; [5] = arriving leg's average km/h
}

export interface PrepTrainStop {
  cityZh: string;
  cityEn?: string;
  arrMins: number;
  depMins: number | null;
  dist: number;
  isTerm: boolean;
  legKmh: number; // the arriving leg's timetable average, km/h (0 unknown)
}

/** A station-throat piece on a train's route (O1): the dot runs along throat
    `thr` (reversed when `rev`) between route distances d0 and d1. */
export interface ThroatSpan {
  d0: number;
  d1: number;
  thr: number;
  rev: boolean;
}

/** A stretch of a train's route with no track geometry, drawn as a straight line. */
export interface ChordSpan {
  d0: number; // route distance where the span starts
  d1: number; // route distance where it ends
  lon0: number;
  lat0: number;
  lon1: number;
  lat1: number;
}

export interface PrepTrain {
  code: string;
  cls: string;
  fromStation: string;
  fromStationEn?: string | undefined;
  toStation: string;
  toStationEn?: string | undefined;
  depTime: string;
  arrTime: string;
  depMins: number;
  arrMins: number;
  dur: number;
  totalDist: number;
  secs: number[]; // flow sections only, as DepVM.secs
  secStarts: Float64Array; // route distance where each of `secs` starts
  secRevs: Uint8Array;
  stops?: PrepTrainStop[] | undefined;
  chordSpans?: ChordSpan[] | undefined;
  throatSpans?: ThroatSpan[] | undefined;
}

export interface DayTimelineVM {
  stepMins: number; // 5
  numSteps: number; // total steps across all days
  totalMins: number; // total duration until all trains arrive (e.g. 1440, 2880, 4320)
  totalDays: number; // number of 24h cycles needed for all trains to complete
  firstDepMins: number; // the earliest departure (where the animation starts), 0 with no trains
  secFlowSteps: Map<number, Uint16Array>; // sectionId -> Uint16Array(numSteps) of cumulative train count
  maxFlowSteps: Uint16Array; // length numSteps: max flow count across all sections at each step
  getActiveTrains: (tMins: number) => ActiveTrainVM[];
  getPrepTrain: (code: string) => PrepTrain | undefined;
  totalTrains: number;
  getDepartedCount: (tMins: number) => number;
  getArrivedCount: (tMins: number) => number;
  /** The same timeline restricted to the trains in `codes` (a filtered view). */
  subset: (codes: Set<string>) => DayTimelineVM;
}

export interface DistBinFilter {
  bin: number;
  nb: number;
  size: number;
  label: string;
}

export interface DurBinFilter {
  bin: number;
  nb: number;
  size: number; // in minutes (60 = 1h)
  label: string;
}

export interface OriginFilterCriteria {
  classes?: string[];
  hour?: number | null;
  hours?: number[] | null;
  distBin?: DistBinFilter | null;
  distBins?: DistBinFilter[] | null;
  durBin?: DurBinFilter | null;
  durBins?: DurBinFilter[] | null;
  trainCodes?: string[] | null;
  unit?: DistUnit;
}

export interface OriginVM {
  o: RawOrigin;
  en: string; // display English name (romanization fixes applied)
  flows: FlowVM[]; // sorted widest first
  dests: DestVM[]; // sorted by trains/day desc
  chords: ChordVM[];
  deps: DepVM[];
  maxFlow: number;
  inFlows: FlowVM[]; // sorted widest first
  srcs: SrcVM[]; // sorted by trains/day desc
  arrs: ArrVM[];
  maxInFlow: number;
  timeline?: DayTimelineVM;
}

export type DistUnit = "km" | "mi";
export type Direction = "out" | "in";
/** Which national layers are drawn: the day's flows and city circles (B), the
    trains (A), both (A+B) or neither. The Flows and Animation toggles set it; the
    `?natLayer=none` URL param only restores the Flows toggle (`useUrlState.ts`). */
export interface NatLayers {
  flows: boolean;
  trains: boolean;
}

/** What the pointer is over on the map. */
export type Hit =
  | { kind: "origin" }
  | { kind: "station"; station: CityPointVM }
  | { kind: "seg"; s: number; n: number; subN?: number | undefined }
  | { kind: "chord"; chord: ChordVM }
  | { kind: "train"; train: ActiveTrainVM }
  | { kind: "natCity"; idx: number; dep: number; arr: number };

export type RampStop = [number, [number, number, number]];

export interface Palette {
  paper: string;
  network: string;
  graticule: string;
  flow: string;
  flowHi: string;
  /** Flow-colour ramp stops [t, rgb] with t = sqrt(n / N) in 0..1 (both
      schemes have four). With none, flows keep the flat `flow` colour. */
  flowStops: [number, [number, number, number]][];
  chord: string;
  /** Infrastructure overlay strokes: distinct colours for high-speed rail
      (HSR) vs. conventional rail when the Infrastructure toggle is on. */
  infraLine: string;
  infraHsr: string;
  infraConv: string;
  dot: string;
  dotEdge: string;
  label: string;
  labelHalo: string;
  origin: string;
  legendInk: string;
  legendLine: string;
  ramp: RampStop[];
  outline: string;
  dashLine: string;
  landFill: string;
}

/** Every train's full run as references into the shared section geometry
    (no per-train vertices). Train q's path entries are
    [pOff[q], pOff[q+1]): signed ids as in the path tables (< 0 = reversed;
    ids >= the section count are station throats) and the route distance at
    which each entry's own track starts. Minutes are on the boarding day's
    frame, so `end` may pass 1440. */
export interface NationalTimeline {
  n: number;
  tIdx: Int32Array; // train_table index
  cls: Uint8Array; // 0 high-speed (G/D/C), 1 conventional (Z/T/K/S), 2 other
  start: Float32Array; // minute of boarding
  end: Float32Array; // minute of arrival
  total: Float64Array; // route length (km)
  pOff: Int32Array; // n + 1
  pId: Int32Array; // signed path entry ids
  pStart: Float64Array; // route distance where each entry's track starts
  sOff: Int32Array; // n + 1
  sDist: Float64Array;
  sArr: Float32Array;
  sDep: Float32Array; // -1 = no dwell (terminus)
  thr: DecodedSet; // the shared throats, then the file's extra pieces (ids n_sec + n_thr + j)
  skipped: { emptyPath: number; noStops: number; schedMismatch: number; badTime: number };
}

/** atlas-v2-national.json (P3.1), as shipped: national per-section flow
    counts, every train counted once. Section-parallel in the shared file's
    `sections` order (so it carries the shared file's `fmt`): `total[s]` is
    the distinct trains/day on section `s`; `by_class[c][s]` splits it into
    the 8 flow-row class buckets (FLOW_CLASSES order) and sums to `total`. */
export interface NationalFlowsPack {
  fmt: number;
  /** Distinct trains on at least one section. */
  trains: number;
  total: number[];
  by_class: number[][];
  /** Trains starting / ending at each city (optional: older packs lack it). */
  cities?: NationalCities | undefined;
}

/** Per-city departures and arrivals of the national flows file: `idx[i]` is a
    `city_table` index; `dep[i]` / `arr[i]` the day's totals and
    `dep_by_class[c][i]` / `arr_by_class[c][i]` their split over the 8 class
    buckets (FLOW_CLASSES order, as `by_class`). */
interface NationalCities {
  idx: number[];
  dep: number[];
  arr: number[];
  dep_by_class: number[][];
  arr_by_class: number[][];
}

/** atlas-v2-national-index.json (optional): per-train facts the national
    view filters and sums over, every array one row per `shared.train_table`
    train. `hour` (0-23), `dist_km` / `dist_mi` / `dur` are the origin
    filters' bin indices over the train's whole run (-1 = unknown). `secs`,
    `dep`, `arr` = the train's distinct section ids / departure city ids /
    arrival city ids, each ascending and delta-coded (first id, then gaps).
    Summing the selected trains' rows gives flows and city counts; all trains
    selected = `total` / `cities.dep` / `cities.arr`. */
export interface NationalIndexPack {
  fmt: number;
  n_sec: number;
  n_train: number;
  hour: number[];
  dist_km: number[];
  dist_mi: number[];
  dur: number[];
  secs: number[][];
  dep: number[][];
  arr: number[][];
  /** Optional (newer packs): per train, aligned with `dep` / `arr` (so not
      delta-coded), the minute of day 0..1439 of its departure from / arrival
      at that city. */
  dep_min?: number[][] | undefined;
  arr_min?: number[][] | undefined;
}

/** The national index as the client holds it (decoded from
    atlas-v2-national-index.bin, lib/pack/national.ts; or from the JSON by
    nationalIndexFromPack): the bins as in NationalIndexPack, and per train
    `t` its sections `secs[secOff[t] .. secOff[t + 1]]` (distinct, in the
    order the train first reaches them), its departure cities
    `dep[depOff[t] .. depOff[t + 1]]` (ascending) with their minutes of day
    in `depMin` at the same places, and its arrivals likewise. */
export interface NationalIndex {
  fmt: number;
  n_sec: number;
  n_train: number;
  hour: ArrayLike<number>;
  dist_km: ArrayLike<number>;
  dist_mi: ArrayLike<number>;
  dur: ArrayLike<number>;
  secOff: Uint32Array;
  secs: Uint32Array;
  depOff: Uint32Array;
  dep: Uint32Array;
  arrOff: Uint32Array;
  arr: Uint32Array;
  /** Absent for an older pack without event minutes. */
  depMin?: Uint16Array | undefined;
  arrMin?: Uint16Array | undefined;
}

/** The national entries as the client holds them (decoded from
    atlas-v2-national-entries.bin, or from the JSON by
    nationalEntriesFromPack): class c's ticks on section s are
    `ticks[c][off[c][s] .. off[c][s + 1]]`, ascending (the JSON's
    `by_class[c][s]`). */
export interface NationalEntries {
  fmt: number;
  n_sec: number;
  trains: number;
  ticks_per_min: number;
  off: Uint32Array[];
  ticks: Uint16Array[];
}

/** atlas-v2-national-entries.json (P3.3), as shipped: when each national
    train's dot first reaches each section it counts on (the set
    atlas-v2-national counts). `by_class[c][s]` is the sorted list of entry
    ticks (1 / ticks_per_min min of the day, rounded up, in [0, 1440 x
    ticks_per_min)) of class bucket c (FLOW_CLASSES order) on section s, so
    the trains entered by a minute are an upper bound per class, summed. */
export interface NationalEntriesPack {
  fmt: number;
  n_sec: number;
  trains: number;
  ticks_per_min: number;
  by_class: number[][][];
}
