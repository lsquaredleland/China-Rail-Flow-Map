import type {
  AtlasData,
  DecodedAtlas,
  DecodedOutline,
  DecodedSet,
  InMapData,
  InTablesData,
  LengthsData,
  NationalEntries,
  NationalFlowsPack,
  NationalIndex,
  OutTablesData,
  NationalTrainsData,
  OutlineData,
  SchedulesData,
} from "./types";
import {
  applyLengths,
  copyFields,
  decodeTables,
  decodeTimetable,
  expandInColumns,
  expandOutColumns,
  isSafetensors,
  isTimetable,
  prepAtlas,
  prepNetwork,
  prepOutline,
  requireInTables,
  requireLengthsFit,
  requireNationalEntries,
  requireNationalFlows,
  requireNationalIndex,
  requireNationalTrains,
  requireOutTables,
  requirePackHeader,
} from "./lib";
import {
  aboutText,
  IN_TABLES_URL,
  LENGTHS_URL,
  NATIONAL_ENTRIES_URL,
  NATIONAL_FLOWS_URL,
  NATIONAL_INDEX_URL,
  NATIONAL_TRAINS_URL,
  OUTLINE_URL,
  OUT_TABLES_URL,
  TIMETABLE_URL,
  fetchData,
  fetchInMap,
  fetchBytes,
  fetchNationalEntries,
  fetchNationalIndex,
  fetchNationalTrains,
  fetchLengths,
  fetchNetwork,
  fetchOutMap,
  fetchShared,
  fetchStarter,
  loadGeom,
} from "./data";
import type { AtlasFiles } from "./data";
import { createResource } from "./resource";
import { decodeNationalEntries, decodeNationalIndex, decodeNationalTrains } from "./lib/pack/national";
import { DEFAULT_CITY, matchesCity } from "./starter";
import type { StarterEntry } from "./starter";
import type { GeomAdapter } from "./lib/geom";

/** What the loader has: the atlas, the files merged into it, and the load notices. */
export interface AtlasState {
  atlas: DecodedAtlas | null;
  outline: DecodedOutline | null;
  /** The grey backdrop network; the map draws without it until it lands. */
  network: DecodedSet | null;
  loadError: string | null;
  outTablesReady: boolean;
  inTablesReady: boolean;
  /** The timetable or a direction's tables failed to load: the table and
      the animation say so with Retry (retryTables) instead of waiting. */
  outTablesFailed: boolean;
  inTablesFailed: boolean;
  /** The track lengths are merged: the timeline and the animation can be built. */
  lengthsReady: boolean;
  lengthsFailed: boolean;
  inMapLoading: boolean;
  schedulesData: SchedulesData | null;
  // National per-section flows (P3.2): only national mode asks for them.
  nationalFlows: NationalFlowsPack | null;
  // Their entry ticks (P3.3): only national Trains + flows asks for them.
  nationalEntries: NationalEntries | null;
  // Either flows file failed to load or to check: national mode says so and
  // keeps its trains (the origin view never uses these files).
  nationalFlowsFailed: boolean;
  // National trains (P2.2) with the schedules they are timed by: national mode only.
  nationalTrains: NationalTrainsData | null;
  nationalTrainsFailed: boolean;
  // The per-train index (hour / distance / duration / code filters): optional.
  nationalIndex: NationalIndex | null;
  nationalIndexFailed: boolean;
  /** A starter atlas is drawn and the full one has not replaced it yet:
      everything that needs the full data (other cities, inbound, national,
      the tables, the animation) waits. */
  fullPending: boolean;
  /** The full phase-1 files failed to load behind a starter: the starter map
      stays, with a notice and Retry (retryFull). */
  fullFailed: boolean;
  /** Bumped each time a staged file first merges into the origins in place
      (object identity is kept, so this is what tells the view-model to rebuild). */
  dataRev: number;
}

export const INITIAL_ATLAS_STATE: AtlasState = {
  atlas: null,
  outline: null,
  network: null,
  loadError: null,
  outTablesReady: false,
  inTablesReady: false,
  outTablesFailed: false,
  inTablesFailed: false,
  lengthsReady: false,
  lengthsFailed: false,
  inMapLoading: false,
  schedulesData: null,
  nationalFlows: null,
  nationalEntries: null,
  nationalFlowsFailed: false,
  nationalTrains: null,
  nationalTrainsFailed: false,
  nationalIndex: null,
  nationalIndexFailed: false,
  fullPending: false,
  fullFailed: false,
  dataRev: 0,
};

/** Behind a starter map the full files wait this long at most for the
    backdrop network (1.2 s on slow 4G). Sharing the link with them it would
    land 1.2 s later; docs/PACK_FORMAT.md "The network file". */
const NETWORK_HEAD_START_MS = 3000;

export interface AtlasLoaderDeps {
  /** The loader writes the built atlas here (the URL sync reads it). */
  atlasRef: { current: DecodedAtlas | null };
  /** Called with the new state whenever it changes. */
  onChange?: (s: AtlasState) => void;
}

export interface StartOptions {
  /** The persisted direction is inbound: in-map paints in phase 1 too. */
  persistedIn: boolean;
  /** The ?city= parameter, read once the atlas is built. */
  cityParam: () => string | null;
  /** The first atlas is built (the starter's, else the full one);
      `defaultIdx` is the origin to start on. Called once. */
  onReady: (defaultIdx: number) => void;
  /** The starter file to draw first (pickStarter), or null to build the
      atlas from the full files directly. */
  starter?: StarterEntry | null;
  /** The visit opens in national mode: the out tables (and the lengths
      behind them) are held until the national index has landed or failed,
      or national mode is left (releaseOutTables), so the national files
      the map and its filters need do not share the link with them. */
  national?: boolean;
}

/* Staged data loading (see the phase notes in ./data.ts). Each staged file
   merges into the origins in place once fetched (object identity is
   preserved, so a merge never looks like an origin switch to the map), then
   dataRev is bumped so the view-model rebuilds. Out-map needs no resource:
   the atlas itself is built from it in phase 1. A fetch that beats the atlas
   (a flip during phase 1) is applied by mergeEarly instead. Failures clear
   the in-flight mark and leave the ready flag false; the next direction
   switch retries. */
export function createAtlasLoader({ atlasRef, onChange }: AtlasLoaderDeps) {
  let state = INITIAL_ATLAS_STATE;
  const set = (patch: Partial<AtlasState>) => {
    // Object.keys is typed string[]; patch is a Partial<AtlasState>, so its keys are AtlasState keys.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const keys = Object.keys(patch) as (keyof AtlasState)[];
    if (keys.every((k) => Object.is(patch[k], state[k]))) return;
    state = { ...state, ...patch };
    onChange?.(state);
  };
  // The lib's require* guards only throw; the error is logged and shown here.
  const failLoad = (msg: string) => {
    console.error(msg);
    set({ loadError: msg });
  };
  // A file that loads clears the error an earlier attempt at it left.
  const clearError = (url: string) => {
    if (state.loadError && state.loadError.startsWith(url)) set({ loadError: null });
  };
  // Only a wrong data format blocks the map; a failed fetch leaves it usable.
  const failOnFmt = (err: Error) => {
    if (err.name === "FmtError") failLoad(err.message);
  };
  // The full atlas: what every staged file merges into. A starter atlas is
  // drawn (atlasRef) but never merged into; a file that lands while it is up
  // waits, and merges when the full atlas replaces it (mergeEarly).
  let full: DecodedAtlas | null = null;
  const atlas = () => full;
  // Resolves with the full atlas once phase 1 has built it. The timetable is
  // decoded against its train table (a starter's holds placeholders), so
  // nothing timed by it is handed out before the full atlas is in.
  let resolveAtlas: (at: DecodedAtlas) => void = () => {};
  const atlasReady = new Promise<DecodedAtlas>((r) => (resolveAtlas = r));
  // dataRev moves on a file's first merge only: a re-apply merges the same data.
  const rev = (merged: boolean) => (merged ? state.dataRev : state.dataRev + 1);

  // Phase 2 (owner, 2026-12-16; docs/DECISIONS.md): the timetable first,
  // then the tables (read against it), then the track lengths. The
  // timetable and tables requests overlap; the lengths go out once the
  // tables are merged (measured against strictly one after the other and
  // all three at once: docs/THIN_CLIENT.md "Phase 2 order"). The departures
  // table is usable once the timetable and the tables are in; the timeline
  // and the animation wait for the lengths too.

  // The timetable (atlas-v2-timetable.bin): fetched once, decoded against
  // the train table; the tables need it, and so do the national trains,
  // the national table and an opened schedule modal. A failed fetch or
  // decode is retried by the next load that needs it.
  let timetablePromise: Promise<SchedulesData> | null = null;
  let schedData: SchedulesData | null = null;
  const loadTimetable = (): Promise<SchedulesData> => {
    if (!timetablePromise) {
      // Decoded against the atlas's train table, once the atlas is built.
      timetablePromise = Promise.all([fetchBytes(TIMETABLE_URL, isTimetable), atlasReady]).then(([u8, at]) =>
        decodeTimetable(u8, at.data.train_table, at.data.station_table.length, TIMETABLE_URL),
      );
      timetablePromise.catch(() => {
        timetablePromise = null;
      });
    }
    return timetablePromise;
  };
  /** The timetable, or null when it failed to load (logged; the next call retries). */
  const loadSchedules = (): Promise<SchedulesData | null> =>
    loadTimetable().catch((err: unknown) => {
      console.warn("Failed to load the timetable:", err);
      return null;
    });

  // The throats and track lengths (lengths file): not part of first paint. Every
  // reader of them (the out timeline, the national trains) merges them before
  // it builds a timeline, so no timeline is built without them. A failed
  // fetch is retried by the next load that needs them.
  let lengthsPromise: Promise<LengthsData> | null = null;
  let lengthsData: LengthsData | null = null;
  const loadLengths = () => {
    if (!lengthsPromise) {
      lengthsPromise = fetchLengths().then((d) => (lengthsData = d));
      lengthsPromise.catch(() => {
        lengthsPromise = null;
      });
    }
    return lengthsPromise;
  };
  const fitLengths = (at: DecodedAtlas) => {
    if (lengthsData) requireLengthsFit(lengthsData, at.sec.len.length, LENGTHS_URL);
  };
  const mergeLengths = (at: DecodedAtlas) => {
    if (lengthsData) applyLengths(at, lengthsData);
  };

  /** A tables file read against the timetable (asked for first; the two overlap). */
  const loadTables = (url: string, pack: "out-tables" | "in-tables") => {
    const timetable = loadTimetable();
    return Promise.all([fetchBytes(url, isSafetensors), timetable]).then(([u8, sched]) => {
      const cols = decodeTables(u8, pack, sched.schedules, url);
      schedData = sched;
      set({ schedulesData: sched });
      return cols;
    });
  };

  // A national visit holds the out tables back (StartOptions.national) until
  // releaseOutTables: the index landed or failed, or national mode was left.
  let holdForNational = false;
  let tablesHeld = false;
  const releaseOutTables = () => {
    holdForNational = false;
    if (!tablesHeld) return;
    tablesHeld = false;
    outTables.ensure();
  };

  /* ---------- staged loads (phases 2 and 3) ---------- */
  // The origin view's lengths: asked for once the out tables are merged.
  const lengths = createResource<LengthsData, DecodedAtlas>({
    fetch: loadLengths,
    context: atlas,
    check: (_d, at) => fitLengths(at),
    onApply: (_d, at) => {
      mergeLengths(at);
      set({ lengthsReady: true, lengthsFailed: false, dataRev: rev(state.lengthsReady) });
    },
    onStart: () => set({ lengthsFailed: false }),
    onLoaded: () => clearError(LENGTHS_URL),
    onError: (err) => {
      failOnFmt(err);
      set({ lengthsFailed: true });
    },
    onCheckFail: (err) => failLoad(err.message),
  });
  const outTables = createResource<OutTablesData, DecodedAtlas>({
    fetch: () =>
      loadTables(OUT_TABLES_URL, "out-tables").then((d) => {
        requireOutTables(d, OUT_TABLES_URL);
        return expandOutColumns(d);
      }),
    context: atlas,
    onApply: (d, at) => {
      if (schedData) at.schedules = schedData.schedules;
      // copyFields keeps the tables' per-origin fields lazy (decode.ts).
      for (let i = 0; i < d.origins.length; i++) copyFields(at.data.origins[i], d.origins[i]);
      set({ outTablesReady: true, outTablesFailed: false, dataRev: rev(state.outTablesReady) });
      // The lengths last: only the timeline and the animation read them.
      lengths.ensure();
    },
    onStart: () => set({ outTablesFailed: false }),
    onLoaded: () => clearError(OUT_TABLES_URL),
    // A failed load (the timetable or the tables) shows an error with Retry.
    onError: (err) => {
      failOnFmt(err);
      set({ outTablesFailed: true });
    },
    onCheckFail: (err) => failLoad(err.message),
  });
  const inTables = createResource<InTablesData, DecodedAtlas>({
    fetch: () =>
      loadTables(IN_TABLES_URL, "in-tables").then((d) => {
        requireInTables(d, IN_TABLES_URL);
        return expandInColumns(d);
      }),
    context: atlas,
    onApply: (d, at) => {
      for (let i = 0; i < d.origins.length; i++) copyFields(at.data.origins[i], d.origins[i]);
      set({ inTablesReady: true, inTablesFailed: false, dataRev: rev(state.inTablesReady) });
    },
    onStart: () => set({ inTablesFailed: false }),
    onLoaded: () => clearError(IN_TABLES_URL),
    onError: (err) => {
      failOnFmt(err);
      set({ inTablesFailed: true });
    },
  });
  // Phase 3 for inbound: the map file first (paint), and only once it
  // has landed do its tables follow behind it, as in phases 1–2.
  let inMapMerged = false;
  const inMap = createResource<InMapData, DecodedAtlas>({
    fetch: fetchInMap,
    context: atlas,
    onApply: (d, at) => {
      for (let i = 0; i < d.origins.length; i++) Object.assign(at.data.origins[i], d.origins[i]);
      set({ inMapLoading: false, dataRev: rev(inMapMerged) });
      inMapMerged = true;
      // The tables follow the map file, as in every stage.
      inTables.ensure();
    },
    onStart: () => set({ inMapLoading: true }),
    onError: (err) => {
      set({ inMapLoading: false });
      failOnFmt(err);
    },
  });
  // National flows and their entry ticks: on request only, never part of
  // the origin view's loads. The arrays index the shared sections, so they
  // are checked against the atlas once both exist. A failed fetch or check
  // only turns the flows off (nationalFlowsFailed): the trains keep going.
  const flowsCheckFail = (err: Error) => {
    console.error(err.message);
    set({ nationalFlowsFailed: true });
  };
  const nationalFlows = createResource<NationalFlowsPack, DecodedAtlas>({
    fetch: () =>
      fetchData(NATIONAL_FLOWS_URL).then((d) => {
        requirePackHeader<NationalFlowsPack>(d, NATIONAL_FLOWS_URL);
        return d;
      }),
    context: atlas,
    check: (d, at) => requireNationalFlows(d, at.data.sections.length, NATIONAL_FLOWS_URL),
    onApply: (d) => set({ nationalFlows: d }),
    onStart: () => set({ nationalFlowsFailed: false }),
    onError: (err) => {
      console.warn("Failed to load national flows:", err);
      set({ nationalFlowsFailed: true });
    },
    onCheckFail: flowsCheckFail,
  });
  // The compact national files refer to the timetable: each fetch waits
  // for it, and a file is decoded once it and what it refers to are in (the
  // index: the shared station table; the entries: the decoded index), at
  // most once per fetched file.
  interface NatBytes {
    u8: Uint8Array;
    sched: SchedulesData["schedules"];
  }
  const withTimetable = (bytes: Promise<Uint8Array>): Promise<NatBytes> =>
    Promise.all([bytes, loadTimetable()]).then(([u8, sched]) => ({ u8, sched: sched.schedules }));
  let entriesDecoded: { src: NatBytes; d: NationalEntries } | null = null;
  const nationalEntries = createResource<NatBytes, { at: DecodedAtlas; ix: NationalIndex }>({
    fetch: () => withTimetable(fetchNationalEntries()),
    // The entries are aligned with the index's sections: they wait for it.
    context: () => (full && state.nationalIndex ? { at: full, ix: state.nationalIndex } : null),
    check: (b, { at, ix }) => {
      if (entriesDecoded?.src === b) return;
      const ci = Uint8Array.from(at.data.train_table, (r) => r.ci);
      const d = decodeNationalEntries(b.u8, ix, b.sched, ci, NATIONAL_ENTRIES_URL);
      requireNationalEntries(d, at.data.sections.length, NATIONAL_ENTRIES_URL);
      entriesDecoded = { src: b, d };
    },
    onApply: (b) => {
      if (entriesDecoded?.src === b) set({ nationalEntries: entriesDecoded.d });
    },
    onStart: () => set({ nationalFlowsFailed: false }),
    onError: (err) => {
      console.warn("Failed to load national flow entries:", err);
      set({ nationalFlowsFailed: true });
    },
    onCheckFail: flowsCheckFail,
  });
  // The per-train index: on request (a national filter), checked against the
  // atlas; a missing or mismatched file only turns those filters off.
  let indexDecoded: { src: NatBytes; d: NationalIndex } | null = null;
  const nationalIndex = createResource<NatBytes, DecodedAtlas>({
    fetch: () => withTimetable(fetchNationalIndex()),
    context: atlas,
    check: (b, at) => {
      if (indexDecoded?.src === b) return;
      const d = decodeNationalIndex(b.u8, b.sched, at.data.station_table, NATIONAL_INDEX_URL);
      requireNationalIndex(d, at.data.sections.length, at.data.train_table.length, NATIONAL_INDEX_URL);
      indexDecoded = { src: b, d };
    },
    onApply: (b) => {
      if (indexDecoded?.src !== b) return;
      set({ nationalIndex: indexDecoded.d });
      // Entries that landed first were waiting for the index.
      nationalEntries.apply();
      releaseOutTables();
    },
    onStart: () => set({ nationalIndexFailed: false }),
    onError: (err) => {
      console.warn("Failed to load the national index:", err);
      set({ nationalIndexFailed: true });
      releaseOutTables();
    },
    onCheckFail: (err) => {
      console.error(err.message);
      set({ nationalIndexFailed: true });
      releaseOutTables();
    },
  });
  // National trains: on entering national mode only. The ids index the
  // shared sections and throats and the rows the train table, so they are
  // checked against the atlas once both exist; the schedules time them.
  const nationalTrains = createResource<NationalTrainsData, DecodedAtlas>({
    fetch: () =>
      Promise.all([fetchNationalTrains(), loadSchedules(), loadGeom(), loadLengths()]).then(([u8, sched, geom]) => {
        if (!sched) throw new Error(TIMETABLE_URL + ": not loaded");
        const d = geom.trains(decodeNationalTrains(u8, sched.schedules, NATIONAL_TRAINS_URL));
        set({ schedulesData: sched });
        return { trains: d, schedules: sched.schedules };
      }),
    context: atlas,
    check: (d, at) => {
      fitLengths(at);
      // The throats arrive with the lengths file, merged in onApply.
      requireNationalTrains(
        d.trains,
        at.sec.len.length,
        lengthsData?.throats.length ?? at.thr.len.length,
        at.data.train_table.length,
        NATIONAL_TRAINS_URL,
      );
    },
    onApply: (d, at) => {
      mergeLengths(at);
      set({ nationalTrains: d, lengthsReady: true, lengthsFailed: false });
    },
    onStart: () => set({ nationalTrainsFailed: false }),
    onLoaded: () => clearError(NATIONAL_TRAINS_URL),
    // Only a wrong format blocks the map; a failed fetch leaves the
    // origin view as it is and national mode says so.
    onError: (err) => {
      if (err.name === "FmtError") failLoad(err.message);
      else set({ nationalTrainsFailed: true });
    },
    onCheckFail: (err) => failLoad(err.message),
  });

  const ensureInMap = () => {
    inMap.ensure();
    if (inMap.has()) inTables.ensure();
  };

  /** Phase 1 finished: merge any staged file that beat the atlas. */
  const mergeEarly = (early: InMapData | null) => {
    if (early) inMap.set(early);
    inMap.apply();
    outTables.apply();
    lengths.apply();
    inTables.apply();
    nationalFlows.apply();
    nationalEntries.apply();
    nationalIndex.apply();
    nationalTrains.apply();
  };

  /* ---------- load (phase 1) ----------
     One path builds an atlas from a set of files (buildAtlas). A visit with
     a starter runs it twice: the starter file first (one city's opening
     map, drawn at once), then the full shared + out-map files, whose atlas
     replaces the starter's whole; nothing merges into a starter atlas.
     Without a starter it runs once, on the full files.
     Returns a cancel function: a cancelled start applies nothing. */
  let restartFull: (() => void) | null = null;
  const start = ({ persistedIn, cityParam, onReady, starter = null, national = false }: StartOptions) => {
    holdForNational = national;
    let cancelled = false;
    let readyIdx = -1;
    // Pack boundary: the outline has no fmt header; prepOutline decodes what it reads.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    Promise.all([fetchData(OUTLINE_URL) as Promise<OutlineData>, loadGeom()])
      .then(([d, geom]) => {
        if (!cancelled) set({ outline: geom.outline(prepOutline(d)) });
      })
      .catch(() => {});

    // The grey backdrop, behind the first map. Asked for again when the full
    // atlas is in: nothing to do by then, unless the first try failed.
    let networkAsked = false;
    const loadNetwork = (geom: GeomAdapter): Promise<void> => {
      if (networkAsked) return Promise.resolve();
      networkAsked = true;
      return fetchNetwork(geom)
        .then((d) => {
          if (!cancelled) set({ network: prepNetwork(d) });
        })
        .catch((err: unknown) => {
          networkAsked = false;
          console.warn("Failed to load the backdrop network:", err);
        });
    };

    /** Build an atlas from a set of files (the starter's or the full ones). */
    const buildAtlas = ({ shared, outMap }: AtlasFiles, geom: GeomAdapter): DecodedAtlas => {
      // The origins' own points follow the geometry too.
      geom.origins(outMap.origins, shared);
      const data: AtlasData = {
        ...shared,
        throats: [], // the lengths file's, merged with it
        about: aboutText(shared),
        origins: outMap.origins,
      };
      return prepAtlas(data);
    };
    /** The origin to start on: ?city= when it names an origin, else the default city. */
    const defaultOrigin = (at: DecodedAtlas): number => {
      const origins = at.data.origins;
      const city = cityParam();
      const i = city ? origins.findIndex((o) => matchesCity(o, city)) : origins.findIndex((o) => o.zh === DEFAULT_CITY);
      return Math.max(0, i);
    };
    /** Draw `at`; the first atlas drawn picks the origin (onReady). */
    const show = (at: DecodedAtlas, patch: Partial<AtlasState>) => {
      atlasRef.current = at;
      const first = readyIdx < 0;
      if (first) readyIdx = defaultOrigin(at);
      set({ atlas: at, ...patch });
      if (first) onReady(readyIdx);
    };

    // The full phase-1 files. A persisted inbound direction paints its map
    // in phase 1 too, so in-map joins the parallel fetch; identity fields
    // still come from out-map, which always loads.
    let starterShown = false;
    const loadFull = () => {
      const phase1: [Promise<AtlasFiles>, Promise<InMapData | null>, Promise<GeomAdapter>] = [
        Promise.all([fetchShared(), fetchOutMap()]).then(([shared, outMap]) => ({ shared, outMap })),
        // A failed in-map fetch must not sink phase 1: it resolves to
        // null here and the staged loader retries it below.
        persistedIn ? fetchInMap().catch(() => null) : Promise.resolve(null),
        loadGeom(),
      ];
      Promise.all(phase1)
        .then(([files, early, geom]) => {
          if (cancelled) return;
          full = buildAtlas(files, geom);
          // Held before the merge: an index that applies there releases them.
          tablesHeld = holdForNational && !persistedIn && !state.nationalIndex && !state.nationalIndexFailed;
          resolveAtlas(full);
          // Any staged file that beat the atlas (or arrived while the
          // starter was up) merges in now, before anything draws it.
          mergeEarly(early);
          show(full, { fullPending: false, fullFailed: false });
          void loadNetwork(geom);
          restartFull = null;
          // Phase 2: the active direction's tables go out immediately
          // behind phase 1, no user action needed. (A persisted-inbound
          // session's tables were already chained by the in-map merge above;
          // only a failed phase-1 in-map fetch retries, the staged way.)
          // A national visit's tables wait for the national index
          // (releaseOutTables), unless it has already landed or failed.
          if (persistedIn) {
            if (!early && !inMap.has()) ensureInMap();
          } else if (!tablesHeld) outTables.ensure();
        })
        .catch((err: Error) => {
          if (cancelled) return;
          // Behind a starter the city's map stays usable: a notice and Retry.
          if (starterShown) {
            console.error(err.message);
            set({ fullFailed: true });
          } else failLoad(err.message);
        });
    };
    restartFull = () => {
      set({ fullFailed: false });
      loadFull();
    };

    if (starter) {
      // The starter first; the full files go out once it has landed (or
      // failed: then the visit goes on as one without a starter).
      Promise.all([fetchStarter(starter.url), loadGeom()])
        .then(([files, geom]) => {
          if (cancelled || full) return;
          starterShown = true;
          show(buildAtlas(files, geom), { fullPending: true });
          // Ahead of the full files, so it follows the map closely; they
          // wait for it, but not for a request that hangs.
          return Promise.race([loadNetwork(geom), new Promise<void>((r) => setTimeout(r, NETWORK_HEAD_START_MS))]);
        })
        .catch((err: unknown) => console.warn("Starter file failed; loading the full files:", err))
        .finally(() => {
          if (!cancelled) loadFull();
        });
    } else loadFull();
    return () => {
      cancelled = true;
    };
  };

  return {
    get: () => state,
    start,
    /** Fetch the full phase-1 files again after they failed behind a starter. */
    retryFull: () => restartFull?.(),
    loadSchedules,
    /** Load the schedules asset into the state; `live` false drops a late answer. */
    ensureSchedules: (live: () => boolean = () => true) => {
      // Fire and forget: loadSchedules never rejects (a failed fetch resolves null).
      void loadSchedules().then((d) => {
        if (live() && d) set({ schedulesData: d });
      });
    },
    ensureOutTables: outTables.ensure,
    /** National mode was left: out tables held for it load now. */
    releaseOutTables,
    /** Load again what failed of the timetable, the tables and the lengths. */
    retryTables: () => {
      if (state.outTablesFailed) outTables.ensure();
      if (state.inTablesFailed) inTables.ensure();
      if (state.lengthsFailed) lengths.ensure();
    },
    ensureInMap,
    ensureNationalFlows: nationalFlows.ensure,
    ensureNationalEntries: nationalEntries.ensure,
    ensureNationalTrains: nationalTrains.ensure,
    ensureNationalIndex: nationalIndex.ensure,
  };
}

export type AtlasLoader = ReturnType<typeof createAtlasLoader>;
