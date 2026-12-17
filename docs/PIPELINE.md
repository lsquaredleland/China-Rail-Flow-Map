# Data pipeline: rebuilding the pack

**Status:** current: the recipe for the committed pack (`fmt` 6, the 11k train export of 2026-10-25).

How the data pack in `web/public/assets/` is built from OpenStreetMap and a
timetable, and how to check a rebuild. The maintained parts are **§3 (the
recipe, especially step 5)** and **§7 (the goldens)**. Binaries:
`pipeline/analyze/src/bin/{atlas,atlaspack,audit}.rs`,
`pipeline/pack/src/bin/{secdiff,geompack}.rs`,
`pipeline/filter` (main, `probe`), `pipeline/router`
(main, `cordcheck`, `splitcheck`) and `pipeline/outline` (main), over
`pipeline/core` (`crfm-core`: the polyline codec and the `LatLon` / `LonLat`
coordinate types they share). Every program prints its flags, positionals,
environment variables and defaults with `--help` (`clap`), and stops with
an error naming the file when an input is missing or unparsable (exit 1; a
bad argument exits 2; `audit` keeps exit 1 for a failed gate).

Engineering rules:

- **All data-processing code is Rust**: `rustfmt`-formatted, `cargo clippy
  --all-targets` at **zero warnings** (fix properly or annotate with a
  justified `#[allow]`). Python only if essential.
- **Staged rebuilds.** Algorithm changes build into a scratch directory
  first, never over `web/public/assets/`; a new pack lands in its own PR
  after `audit` passes against the goldens (§7) and `secdiff` explains every
  changed flow. Judge rebuilds by **flow identity** (per-origin summaries and
  atomic edge counts); since O17/O18 the build is also byte-reproducible.

---

## 1. What the pipeline produces

The atlas behind the flow map: for each of the 102 origin cities, the
distinct trains/day on every shared track section, outbound and inbound, plus
per-train paths, stops and schedules for the tables and the animation, and the
national files for national mode. A train that re-covers the same track (e.g.
土溪→平昌→达州) counts once in the static flows while the animation shows each
pass, so static < animated there by design (成都 out, 达州 side: static 1,
animated 2). What the web app does with it is in `README.md`.

## 2. Inputs

Every input the pack build (`scripts/rebuild_pack.sh`) reads is committed or
pinned by sha256 in `data/INPUTS.sha256`, which the rebuild checks first
(decided 2026-12-13, `docs/DECISIONS.md`).

Tracked in git:
- the curated `data/*.json` files (stations, gazetteers, English names,
  `leg_overrides.json`, `pair_path_fixes.json`, `station_fixes.json`), the
  analyzer's station picks `data/station_resolution.json` and
  `data/station_resolution_cs.json` (intercity run), the GTFS stop points
  `data/gtfs-2026-10-21/stops.txt` (atlas places stations with them; written
  by the retired `osm_export`, §3 steps 3 and 4) and `pipeline/router/recipe.toml`;
- the frozen router baseline `data/baseline/{national,cs}/pair_{distances,paths}.json.br`
  (provenance in `data/baseline/PROVENANCE.md`);
- the train export `data/timetables/train-exports-2026-10-25/*.json.br`
  (12306, delivered 2026-10-25; its `README.md`).

Large inputs are stored as `<name>.br`; the loaders
(`crfm_schedule::read_text`) read it when `<name>` is absent, so recipes keep
naming the `.json` files.

**Not** tracked:
- the OpenStreetMap rail extract `data/osm/china-rail.osm` (536 MB, filtered
  from Geofabrik's 1.7 GB China extract, §3 step 1): too large for git, so
  `data/INPUTS.sha256` pins it, and the only line there. Nothing in
  `staging/inputs` is read any more.
- inputs of the retired older analyzer only (§3 steps 2 to 4): the 12306
  `stops*.jsonl` / `trains*.jsonl` snapshots in `data/raw/`, and everything
  derived (`data/derived/`, build directories). The pack build does not read
  them.

Their formats are in `README.md`.

## 3. Recreate everything

Prerequisites: Rust toolchain, Node 22+ (for the web build), `brotli` CLI for packing.
All commands run from the repo root unless stated. Timings are rough, from a
2-vCPU Linux VM.

### Step 1: rail geometry (the base layer)
```bash
curl -O https://download.geofabrik.de/asia/china-latest.osm.pbf
cd pipeline/filter && cargo run --release -- ../../china-latest.osm.pbf ../../data/osm/china-rail.osm
#   → china-rail.osm (513 MB; 3,068,371 nodes, 499,557 ways)   [~156 s]
```

### Step 2: timetable datasets
The 12306 snapshots (`data/raw/stops*.jsonl`, `data/raw/trains*.jsonl`; not in git) are
the original input format; the committed pack is built from the train export instead
(step 5). The snapshot schema is in [Timetable input format](#timetable-input-format)
at the end of this document.

### Steps 3 and 4: the older analyzer (retired)

The older analyzer (`analyze-rs`, `chainfill`, `paths`, `osm_export`,
`legclass` and their own rail graph) resolved stations, routed every station
pair and wrote the GTFS stop points. It was deleted on 2026-12-14
(`docs/STATION_MATCHING.md` PR 7). Its outputs are frozen, committed inputs
of the corridor router and of atlas, and nothing regenerates them:
- `data/baseline/{national,cs}/` hold the router's production baseline
  (`[baseline] source = "frozen"` in `recipe.toml`; `router/src/china.rs`
  `load_baseline`). Atlas reads these only when `ATLAS_PAIR_PATHS` is
  unset (`analyze/src/inputs.rs`), which the recipe never does.
- `data/station_resolution.json` and `data/station_resolution_cs.json` (the
  analyzer's cluster picks) and `osm_stations.json` give the router its
  station points (`load_stations`; a missing file stops the router).
- `data/gtfs-2026-10-21/stops.txt` places atlas's stations.
- `data/leg_overrides.json` (§4) is curated data with no generator.
  (`data/pair_path_fixes.json` keeps its generator, `scripts/o9_fix_paths.py`,
  which reads the router's outputs, not the analyzer's.)

What the steps did, their commands and numbers:
[`docs/history/older-analyzer.md`](history/older-analyzer.md). Re-deriving
these inputs on the router's graph would route pairs differently and change
flows: that is a data change (staged rebuild, `secdiff`, owner approval), not
a cleanup. Decided 2026-10-29 (TODO item 8).

### Step 5: the flow-atlas dataset (what the live artifact serves)
**Since 2026-10-22 the live atlas is the corridor-v3 build** (owner's
go-ahead; `docs/corridor-v3-report.md`): per-train corridor
routing + double track merged into one corridor. The router's two outputs
live in `data/derived/corridor-v3/` (or regenerate with `pipeline/router`,
~20 s; modules, `--config` TOML thresholds and how to plug in another
schedule or OSM network: `pipeline/router/README.md`). The live pack is built WITH `data/leg_overrides.json` (see "Actual
live recipe" below); an empty-overrides build does not reproduce it. A bare
`atlas` run loads `leg_overrides.json` (§4) by default.
```bash
./target/release/atlas        # → china-flow-atlas-data.json (v1 combined)
./target/release/atlaspack    # → the v2 pack + combined v2:
#   atlas-v2-{shared,out-map,out-tables,in-map,in-tables,lengths,schedules}.json(.br)
#   atlas-v2-timetable.bin(.br), atlas-v2-{out,in}-tables-2.safetensors(.br)
#     (the timetable and the tables coded for the wire, what the client loads)
#   atlas-v2-{out-map,in-map}.bin(.br)  (the flow maps as compact streams)
#   atlas-v2-shared.safetensors(.br)  (the shared file, geometry as compact streams)
#   atlas-v2-network.safetensors(.br)  (its grey backdrop network, loaded behind the first map)
#   atlas-v2-{national,national-trains,national-entries,national-index}.json(.br)
#   atlas-v2-{national-trains,national-entries,national-index}.bin(.br)
#     (the national files as compact streams, docs/PACK_FORMAT.md "National files")
#   china-flow-atlas-data-v2.json(.br)  (original section numbering)
./target/release/starters --pack <dir>  # the starter files, from the pack alone:
#   atlas-v2-starter-<city>.safetensors.br (docs/PACK_FORMAT.md "Starter files")
./target/release/audit        # the audit gate, must report:
                              # dropped chains 0, flow lost 0
```

**Asset swap (deploying a rebuilt pack).** `web/public/assets/` carries only
the `.json.br` files the web app fetches: `atlas-v2-{shared,out-map,out-tables,in-map,in-tables,lengths,schedules}.json.br`,
the national files `atlas-v2-{national,national-trains,national-entries}.json.br`
(fetched only in national mode; shipped since 2026-10-25) and
`china-outline.json.br`, plus `atlas-v2-timetable.bin.br`, `atlas-v2-{out,in}-tables-2.safetensors.br`,
`atlas-v2-{shared,network}.safetensors.br`, `atlas-v2-{out-map,in-map}.bin.br` and the starter files
`atlas-v2-starter-*.safetensors.br`. Copy just those.
The client loads the timetable, the tables, the shared file and the flow maps from these twins
(layouts in `docs/PACK_FORMAT.md`); `atlas-v2-{out-tables,in-tables,shared,out-map,in-map,schedules}.json.br`
stay in the directory for `audit`, the tests and the tools, and `bundle.mjs` leaves them out of
`dist/` (`TOOLS_ONLY`). `atlaspack` refuses to write, and `audit` fails, a pack whose twins do not
decode to their JSON; `audit` also fails a pack that still carries the replaced
`atlas-v2-{out,in}-tables.safetensors`. The combined `atlas-v2-{out,in}.json.br`
and the plain `.json` copies (`atlas-v2-schedules.json`, `china-outline.json`)
are not fetched by the app (it loads `<url>.br`, with a plain `.json` fallback
that is not deployed) and only add to the deploy size.
Format (fmt 6, current pack of 2026-10-26, 11,248 trains): shared + per-direction map/tables
files (`atlas-v2-{shared,out-map,out-tables,in-map,in-tables}.json(.br)`) plus the schedules and
national files above, array rows, integer-minute times, geometry at 1e4. The out-map carries
102 origin cities; the busiest is 广州 with 1,498 outbound trains/day, and the smallest in the
file are 宜昌 174, 香港 110 and 拉萨 12. (The earlier 12306-era pack was a strict top-100 cut,
#1 广州 1,201/day … #100 麻城 137/day.)
- **Infrastructure (`atlas-v2-shared.json`; the station throats in `atlas-v2-lengths.json` since 2026-12-15, [`PACK_FORMAT.md`](PACK_FORMAT.md) "First-paint split")**: `sections` (4,519 HSR / 4,587 conv, current pack; 12306-era: 4,274 / 3,257) and `in_sections` (4,495 HSR / 4,560 conv; 12306-era: 4,146 / 3,116) carry `h: 1` when OSM ways have `highspeed=yes` or `maxspeed >= 200` km/h.
- **Line names and speed limits (shared, since 2026-10-28)**: `lines` is a table of OSM line names `[name, name:en]` (`""` when OSM has no English name), in order of first use. A section's `l` lists the indices of the lines holding at least 20% of its named length, largest share first; its `v` is the OSM `maxspeed` (km/h) over most of its tagged length, omitted when under half of it is tagged. Both come from non-`service` rail ways (`osm::scan_ways`; `atlas/sections.rs` `chain_lines` / `chain_speed`). Current pack: 814 lines, 96% of sections named, 88% with a `v`. The client shows them on the section card, and the limit of the section under a moving train.
- **8-Class Flow Breakdown (`out-map` / `in-map`)**: `flows` and `in_flows` rows pack `[sec_idx, total, g, d, c, s, z, t, k, plain]` (trailing zero counts stripped).
- **National table (`atlas-v2-national.json`, P3.1; shipped since 2026-10-25)**: `{fmt, trains, total, by_class}`, arrays parallel to `sections`: distinct trains/day per section, every train counted once nationally, split into the same 8 classes. Format and rule: `atlaspack.rs` header and `docs/history/DECKGL_MIGRATION.md` (P3.1 as built).
- **City close-ups (`station_table` `pt` / `city` / `closeup`)**: each station's `[lon, lat]` and `city_table` index (a point over 60 km from its city takes the name's OSM candidate nearest the city; one still that far keeps no `city`), and `closeup: true` on the major stations of the origin cities, which the client splits a city's dot into from z9. The rules (owner-approved 2026-10-27) are in `atlas/closeup.rs` `closeup_stations`: 20+ trains/day, and named after the city or the city + 东/西/南/北, or (at 3%+ of the city's station calls) 30+ long-distance (not C / S) trains starting or ending there, or 100+ stopping from 3+ neighbouring stations; at most 8 per city, a city with fewer than two splits into none. `data/closeup_stations.json` `include` / `exclude` win over the rules (the airport stations are included). `atlas` prints a `closeup` line per origin city (kept with their rule, dropped with trains/day); goldens gate `closeup_cities` / `closeup_stations`.
- **Per-Train Section Indices (`out-tables` / `in-tables`)**: packs ordered section index lists (`dep_secs` / `arr_secs`) and per-call section cutoff counts (`sec_cnt`), allowing the client to highlight exact city-pair train corridors at 100% opacity over ~18% ghosted trunks.
**Actual live recipe (verified 2026-10-25: the train-export pack).** The
committed pack is built from the train export (`data/timetables/train-exports-2026-10-25`,
see "Train export" below) with PR #55's atlas and router fixes, and
WITH `data/leg_overrides.json` (44 variant legs). Build it from a clean
export of the committed tree (`git archive HEAD | tar -x` into a scratch dir,
then `cargo build --release` there), so `shared.build.pipeline_tree` is the
committed `pipeline/` tree and there is no `dirty` key; outside a git checkout
pass `CRFM_PIPELINE_TREE=$(git rev-parse HEAD:pipeline)`. Make every
`pipeline/` commit (goldens included) before the build that ships, because
any of them changes the tree hash.

**One command:** `scripts/rebuild_pack.sh <out_dir> --audit` (`just
pack-rebuild <out_dir>`) checks `data/INPUTS.sha256` (it stops on "missing or
changed input: X"), then runs the corridor-router → atlas → atlaspack → starters → audit
block below on the committed inputs, the router into `<out_dir>/router`
(`R=<dir>` reuses an earlier router run instead). `node scripts/cmp_pack.mjs web/public/assets <out_dir>` then checks
the result byte for byte, ignoring the `build` provenance block. A refactor must
print `PASS: pack identical`. Local paths in scripts stay repo-relative, so a
moved checkout keeps working.

**Fonts follow the pack.** The site's web fonts are subsets of the characters
the pack and the UI can show (`scripts/fonts/build_fonts.py`,
`web/public/fonts/README.md`). A pack that gains a station name can gain a
character: when `web/tests/fonts.test.ts` fails after copying a new pack in,
run `just fonts` and commit the regenerated `web/public/fonts/*.woff2` and
`web/src/styles/fonts.css` with the pack.

Rebuild staged:
```bash
# From pipeline/. Every input is committed (data/) except the OSM extract
# (data/INPUTS.sha256). The loaders read trains-all.json.br etc. when the plain
# file is absent. CRFM_OUTPUT_DIR is not read by this recipe; point it at the
# build directory so nothing falls back to output/.
export CRFM_DATA_DIR=$PWD/../data
export CRFM_OSM_PATH=$CRFM_DATA_DIR/osm/china-rail.osm
export ATLAS_OVERRIDES=$CRFM_DATA_DIR/leg_overrides.json
O=$PWD/../staging/swap-11k/run1
export CRFM_OUTPUT_DIR=$O
X=$CRFM_DATA_DIR/timetables/train-exports-2026-10-25
export CRFM_SCHEDULE=$X/trains-all.json
export CRFM_SCHEDULE_SUPPLEMENTS=$X/train-operating-days.json
# Router inputs (since O17, 2026-10-24): one full, deterministic corridor-router
# run; no splice. recipe.toml selects `[schedule] source = "export"` (paths
# relative to --files). ~25 s; byte-identical run to run and across --threads,
# apart from timings in summary.json. `[baseline] source = "frozen"` reads
# data/baseline/{national,cs} (national first); `--dump-config` prints the
# effective configuration.
R=$O/router
./target/release/corridor-router --data ../data --files $X --out $R \
    --station-fixes ../data/station_fixes.json --config router/recipe.toml
# recipe.toml sets the canonical pair geometry to `[canon] mode = "hybrid"`
# (production's path unless the pair's timetable favours another one; the
# rule and its margins are in pipeline/router/README.md, PR #23) and
# `[model] inner_reversal_penalty = 2.0` (PR #55).
# The 12306 pack (the committed pack until 2026-10-25): a copy of recipe.toml
# with `[schedule] source = "timetables"` (drop `export` / `supplements`),
# `--files ../staging/inputs/output` (the analyzer's deliverables, not
# committed; the copies in data/timetables differ slightly), and CRFM_SCHEDULE /
# CRFM_SCHEDULE_SUPPLEMENTS unset; its goldens are
# docs/history/goldens-12306fix.reference.json.
# pair_path_fixes.json goes FIRST (first record per pair wins): pairs whose
# station snapped to a homonym (禹州, 郏县; 恩平/江门–阳江, which the router
# leaves bridged). Regenerate with scripts/o9_fix_paths.py (header has the
# inputs). 聊城西–菏泽东 stays a chord (京港高速线 is unjoined at 菏泽东 in OSM;
# owner: no synthetic connector). The pre-O17 corridor-v3-o9/ splice
# (scripts/o9_splice_router.py, removed in PR #15; in git history) is retired.
export ATLAS_LEG_PATHS=$R/leg_paths.json
export ATLAS_PAIR_PATHS=$CRFM_DATA_DIR/pair_path_fixes.json,$R/pair_paths_canonical.json
ATLAS_OUT=$O/china-flow-atlas-data.json ./target/release/atlas
./target/release/atlaspack --in $O/china-flow-atlas-data.json --out-dir $O
./target/release/starters --pack $O                 # the starter files (PACK_FORMAT.md)
AUDIT_PACK_DIR=$O ./target/release/audit          # full audit + pack gates + goldens
# audit reads <name>.json.br when present, else <name>.json, so this audits the
# committed pack too (what the CI `pack-audit` job does):
#   AUDIT_PACK_DIR=../web/public/assets ./target/release/audit --pack-only --goldens goldens.json
# --pack-only cannot gate dropped_chains / flow_lost: they need the OSM extract
# (a dropped chain never reaches the pack), so only the full run enforces them.
./target/release/secdiff --old ../staging/swap-11k/run2/china-flow-atlas-data.json \
    --new $O/china-flow-atlas-data.json --edges   # must report 0 changed edges
./target/release/secdiff --old ... --new ... --classes   # per-edge class columns (8 classes)
# router, atlas and atlaspack are deterministic: identical inputs give a
# byte-identical pack (O17, O18), so `cmp` the .br files against web/public/assets.
```
The `--old` baseline is the build behind the committed pack (its `.br` files
are byte-identical to `web/public/assets`). Always set `CRFM_OUTPUT_DIR` /
`ATLAS_OUT` / `--out-dir` so a build never overwrites `output/` or
`web/public/assets`.

**Train export (the committed pack since 2026-10-25).** The owner's merged
export (`trains-all.json`, 11,589 trains, window 2026-10-23 → 2026-11-06)
feeds the same recipe through a second schedule source. The 12306
deliverables are still the code default (`Config::default()`, CRFM_SCHEDULE
unset), and a timetables build is unchanged byte for byte.
- **Router:** `[schedule] source = "export"` in the `--config` file, with
  `export = "trains-all.json"` and
  `supplements = ["train-operating-days.json"]`, relative to `--files` (the
  export's directory). `recipe.toml` selects it (the 12306 recipe: above).
- **Atlas / audit:** `CRFM_SCHEDULE=<dir>/trains-all.json` and
  `CRFM_SCHEDULE_SUPPLEMENTS=<dir>/train-operating-days.json` (relative to
  the working directory). The export's own stop lists become the
  schedules, so `data/raw/stops*.jsonl` is not read. GTFS stop points
  (`data/gtfs-2026-10-21/stops.txt`, under `CRFM_DATA_DIR`) and
  `osm_stations.json` still place the stations.
- **One loader:** both sides load the schedule with the `crfm-schedule`
  crate (`pipeline/schedule`: `TrainExport` in `export.rs`, the 12306
  `TimetableJson` in `timetable.rs`, chosen by `Spec` in `select.rs`), so
  the rules below exist once.
- **Schedule check:** the router writes the fingerprint of the schedule it
  loaded into its `summary.json`: `schedule_trains` and `schedule_sha256`
  (SHA-256 of the normalised trains, names keyed and times in minutes, in
  load order; not the file hash in `shared.build.schedule_sha256`). Atlas
  and audit compute the same over their own load and fail when the
  `summary.json` next to `ATLAS_LEG_PATHS` disagrees. A `summary.json`
  without the fields (a router run from before the check, such as
  `staging/closeups/router`) only warns; `ATLAS_SCHEDULE_CHECK=strict`
  fails then too (the `e2e_mini` test sets it).
- **Rules:**
  - A stop list whose names are all empty is a placeholder. In this export,
    the 4,303 `discovered` / `phase2-discovery` trains carry only
    placeholders. They are filled by `train_no` from the supplement
    (`train-operating-days.json`), which holds those trains' czxx stop lists
    with the same stop count.
  - A train is kept when it has a stop list and runs on at least one date
    of its `run_dates`. This is the window's union, with each `train_no`
    counted once: 11,540 trains. Left out: 33 with no stop list and 16
    with stops but no run date.
- **Calendar in the pack:** only when `CRFM_SCHEDULE` is set. Shared then
  gains `calendar` (the window's dates), and every `train_table` row gains
  `days` (one '0'/'1' per date), `pattern` and `suspended: true` (listed
  suspended). `shared.build` gains `schedule_sha256`.
- **Train identity:** train_table rows are keyed by train (an index into the
  timetable), not by `(code, class)`. The export has 79 codes shared by two
  or more `train_no`s, which are date variants of one service.
- **Goldens:** `pipeline/goldens.json` is the export pack's baseline since
  the swap (regenerated with `audit --update-goldens` from the shipped
  build). The 12306 pack's baseline is kept as a reference in
  `docs/history/goldens-12306fix.reference.json` (not gated in CI).

**Pack format `fmt: 6`** (`pack::DATA_FMT` in `pipeline/pack/src/pack.rs`; every one of shared / out-map / in-map /
out-tables / in-tables carries `fmt: 6`; the client refuses anything else.
Documented in the `atlaspack.rs` header; 5 = 4 plus renumbered sections, delta
map flows and per-train paths, O15 + O6; 6 = 5 plus station throats in the
paths, O1). The *decoded* per-row meaning is fmt 4's plus the throats:
- **Section ids** are renumbered "long paths first", per direction
  (`sections` for outbound, `in_sections` for inbound, independently).
- **Map flows** (`flows`, `in_flows`) are sorted by section id; column 0 is
  the delta to the previous row's section id, the other columns are unchanged.
- **Per-train paths:** tables carry `paths[t]` (the longest row of train `t`,
  raw signed ids). Out rows are suffixes `paths[t][dep_off[i]..]`, in rows are
  prefixes `paths[t][..arr_len[i]]`; out-tables also carry `stop_pos[t]` and
  both carry `chords` (`[[t, legs]]`) in full-path coordinates, from which the
  per-row `dep_chord_legs` / `dep_stop_pos` / `arr_chord_legs` below are
  rebuilt exactly. `atlaspack` hard-asserts every row is such a slice.
- `atlas-v2-{out,in}.json` are no longer written.
- **Station throats (O1, fmt 6):** `throats` in the lengths file (in shared before 2026-12-15) is a list of
  polylines (geometry only). `near_station` keeps the track within 1.3 km of
  every stop out of the flow sections; each maximal run of those edges inside
  one leg is a throat (deduped globally, simplified like the sections). Path
  entry `n + j` (`~(n + j)` when reversed), with `n` = that direction's
  section count, is throat `j`. Throats are never flows: no map flow rows, no
  `sec_cnt`, no flow counting. Removing them from a path gives the fmt 5 path
  exactly (the one-off fmt 5 to fmt 6 check proved it on a whole pack; archived in `docs/history/fmt6-migration/`).

Decoded per-row fields (what `web/src/lib/decode.ts` `expandOutColumns` / `expandInColumns`
rebuild, and what `audit` expands to):
- `dep_secs` / `arr_secs` are in **travel order**; an entry `~s` (= `-(s+1)`)
  means section `s` is travelled against its stored point order. A train
  that runs back over track it already used repeats those sections; only
  back-to-back duplicates collapse (of the same signed section, also across
  throats in between). A leg that runs back over only part of a section the
  row also runs whole (a reversal at a station, a turn-back onto a branch)
  draws that stretch as a piece (an entry `>= n`, interned like a throat)
  instead of the whole section again, so the path stays continuous; the
  row's set of flow sections is unchanged. Flow counting still dedupes per
  train. Entries `>= n` are throats and such pieces (above).
- Sections are chains of edges with equal per-city counts. At a junction
  (3+ edges) a chain also needs both edges to carry the same trains, so two
  branches that only happen to carry equal counts are separate sections
  (`chains.rs`). Chains are also cut where a row's walk leaves or joins
  equal-count track mid-way (it stops, turns back, or turns off while the
  track goes on: a reversal at a station or a junction), so rows run whole
  sections (`legwalk.rs` `chain_cuts`).
- Positions (`dep_chord_legs`, `arr_chord_legs`, `dep_stop_pos`, and
  `dep_off` / `arr_len`) index the whole path, throats included; `sec_cnt`
  counts flow sections only.
- `sec_cnt`: outbound = prefix count (origin → stop); inbound = trailing
  count (boarding stop → arrival).
- `dep_chord_legs` / `arr_chord_legs`: `[stop, s0, s1]` per leg with no
  track geometry. `stop` is the schedule index of the departing stop;
  `[s0, s1)` is the half-open range of path positions the leg produced.
  The track either side of the gap is at positions `s0-1` and `s1`.
- `dep_stop_pos`: per dep row, one entry per stop after boarding (station
  level; city calls keep only the first station of each city): the number
  of `dep_secs` entries before that stop. The stop sits at the start of the
  departing leg's first entry, i.e. its throat at the station, so dwells sit
  at the station (not 1.3 km down the line). The terminus is at the path end.
  The stops are `schedules[t][len - stops ..]`, which give stations and
  times; the client builds its dwells from these (O14).
- `atlas-v2-schedules.json` is generated from `data/raw/stops*.jsonl`,
  indexed by train `t`, with rows `[stIdx, arrMins, depMins, dayOff, legKm, legKmh]`
  (`legKmh`: the arriving leg's timetable average speed, 0 when unknown or over
  400 km/h; `atlas/schedules.rs` `leg_kmh`)
  and station names normalized.

**Provenance (`shared.build`).** `atlas` records, and `atlaspack` copies into
`atlas-v2-shared.json`, `build = { pipeline_tree, osm_sha256, leg_paths_sha256,
pair_paths_sha256, overrides_sha256 }` (plus `dirty: true`, only when
`pipeline/` has uncommitted changes); `audit` prints it. `pipeline_tree` is the
tree hash of `pipeline/` at HEAD (`CRFM_PIPELINE_TREE` overrides it), so it
changes only when pipeline code does: a docs-only commit leaves every pack
byte unchanged and the rebuild still `cmp`s against `web/public/assets`.
The hashes are SHA-256 of the input files as read (`pair_paths_sha256`: the
`ATLAS_PAIR_PATHS` files concatenated in priority order); `null` when an input
is absent. The client ignores it. Two clean rebuilds give a byte-identical
`shared`. To
compare two packs use `secdiff --packs <old_dir> <new_dir>`, which ignores
`build`: it takes two directories of `.json.br` (or `.json`) pack files and
prints a Markdown summary (per-file sizes and whether the content changed, the
provenance fields that differ, shared-geometry counts, per-direction flow-row
changes matched by section polyline since ids are renumbered per pack, with the
largest changes, changed per-train paths and schedules). The CI `pack-diff` job
runs it on PRs that change `web/public/assets/atlas-v2-*.json.br` and posts the
result as a PR comment (updated in place; skipped when the pack is unchanged).

**Crate layout.** The pack build is three crates over the two leaves
(`crfm-core`: polyline codec, coordinate types; `crfm-schedule`: the schedule
loaders). No cycles: `core` and `schedule` depend on nothing in the
workspace, `pack` only on `core`, `cn` on `pack` (the ferry is a
`facts::Crossing`) and `schedule`, and `analyze` on all of them; only
`analyze` uses `cn`.

| Crate | Holds | Bins |
|---|---|---|
| `pipeline/pack` (`crfm-pack`) | The pack format: `pack` (`DATA_FMT`, the readers, flow-row and table expansion), `timetable` and `tables` (the wire files `crfm-timetable-1` and `crfm-tables-2`), `flows` (the compact flow maps), `geomcodec` (the compact track geometry), `provenance` (hash, pipeline tree, `shared.about`), `facts` (the client-matching geometry facts), `packdiff` (secdiff's engine), `starter` (the per-city starter files and their check). No country data, nothing from the atlas build. | `secdiff`, `geompack` |
| `pipeline/cn` (`crfm-cn`) | China: the city gazetteer and its corrections (`gazetteer`), English names (`station_en`), train-class letters (`classes`), the Qiongzhou Strait ferry (`ferry`), featured origins, the starter cities (`STARTER_CITIES`), the timetable source and the dated input file names (`files`). | none |
| `pipeline/analyze` (`analyze-rs`) | The atlas build and the audit, and the `Country` seam (`country.rs`) through which both reach the country's data. | `atlas`, `atlaspack`, `starters`, `audit` |

`atlaspack` stays in `analyze`: it fills the pack from the v1 atlas with the
country's classes, ferry and timetable source and with `entries` (the motion
model the audit recomputes), so in `pack` it would pull the country and the
build into the format crate. `secdiff` only reads packs and atlases, so it is
`pack`'s bin.

**The country seam.** `analyze::country::Country` is a trait of exactly what
the build, the packer and the audit ask of a country: `city_of`,
`city_point_override`, `station_en`, `class_idx`, `class_buckets`,
`featured_origins`, `ferry`, `timetable_source`, `stations_file` and
`osm_extract`. `China` implements it by forwarding to `crfm-cn`, and
`analyze/src/country.rs` is the only file that names `crfm_cn`. Each `main`
picks the country (`&China`) and passes it down: `inputs::load(country)`
keeps it in `Inputs::country` for the atlas stages and the full audit, the
`Interner` keeps it for station names and class buckets, and the pack-only
audit checks and `entries::from_pack` take it as an argument. A second
country adds its own data crate and one `impl Country`.

**`analyze` layout.** `atlas` (builder), `atlaspack` (packer) and
`audit` share the library in `pipeline/analyze/src/`: `inputs` (env-driven
recipe paths, loaded once), `legs` (pair paths, router leg paths, overrides,
leg resolution, `dijkstra_chain`), `osm` (node coordinates, way classes),
`timetable`, `geo`, `polyline`, `names`, `model`, `chains`, `country`.
`audit` shares only parsing and helpers with the build (plus `chains`, as
before); it still
recounts independently, in its own copy of the per-edge / per-city train
counting: dropped chains and flow lost, the per-chain dedup recount, the
junction-flag check and the variant-leg tally, and, on the pack, its own
fmt-6 decode with the path / stop / chord / schedule invariants and the
goldens gate. None of that reads the build's final aggregation. The atlas
stages live in `atlas/` and the audit's checks in `audit/` (one module per
kind of check, listed in `audit/mod.rs`); `bin/atlas.rs` and `bin/audit.rs`
only wire them.

**Verify against the goldens (§7) before trusting any rebuild.** The country outline comes from the
`outline` crate (`pipeline/outline`) → `china-outline.json`. (The old `flowmap` / `flowstations`
binaries no longer exist in this repo.)
Run it from the repo root as `pipeline/target/release/outline [<pbf> [<out.json>]]` (defaults:
`data/osm/china-latest.osm.pbf` and `$CRFM_OUTPUT_DIR/china-outline.json`, i.e. `output/`). It is
deterministic: the same extract gives the same bytes, because ways are chained in way-id order,
never in hash order (before 2026-12-13 the ring start points, and so the simplified point counts,
varied run to run). The workspace lints `clippy::iter_over_hash_type` in every crate to keep it that way.


## 4. The corridor-routing fix (leg overrides)

**Status: applied.** The live pack is built with `data/leg_overrides.json`
(§3 step 5). The 2026-10-22 decision not to apply it (recorded in
`docs/history/older-analyzer.md`) was reversed once the geometry gaps it names were filled (O5/O9, PR #7).

**Problem.** Nonstop legs were drawn on unconstrained shortest-path
geometry; on parallel corridors that misroutes trains (Chengdu–Chongqing
nonstops drawn via Suining (northern geometry 302.0 km) when every true
nonstop runs the Chengyu HSR via Neijiang North, 323.4 km). Ground truth
(`research/report.md`; live 12306, 2026-10-23): **all nonstop
Chengdu–Chongqing trains use Chengyu; northern services are D-only to
Chongqing North and always stop ≥ once** (fastest 1 h 53 with stops vs
1 h 02 nonstop).

**The rule.** `legclass` (retired 2026-12-14) classified each nonstop leg
from its own evidence (minutes, class, terminal) against the corridors that
real stopping services demonstrate, and wrote the first
`data/leg_overrides.json` (365 legs; the rule, the staged results and the
2026-10-22 decision: [`docs/history/older-analyzer.md`](history/older-analyzer.md)).
The file is now curated data with no generator: a record is added or changed
by hand, with its evidence in `docs/MANUAL_OVERRIDES.md`, as a data change.
Overrides are (pair + via-chain) keys; if any sub-pair fails to resolve, the
leg falls back to base geometry (atlas `legs.rs`), so an override can never
make a leg worse than shipped.

**Open: G3355** （成都东→重庆西 109 min). Classifier: south loop (fits
the segment-floor sum; fits neither Chengyu's ~86 floor nor the north
~137). Counter: no demonstrated south-loop through service beats 2 h 07;
the audit + small map kept it on Chengyu. Decide with fresh evidence
(a live stop-list pull) before any swap.

## 5. Open work

- Pipeline backlog: O2 (triage the continuity gaps over 6 km), O3 (chord legs
  at a path end), O7 (inbound loop trains with non-monotone `sec_cnt`) and
  O19 (the 0.1–1 km joins at stops), in `docs/history/optimization-progress.md`.
- Moving the remaining data facts out of the client (pack manifest, ferry
  flag, class table, section lengths, boarding days): `docs/THIN_CLIENT.md`
  §4, tasks T1–T4.
- Done since the first version of this list: the inbound leg-resolution
  defect (O5, PR #7), the performance pass (the deck.gl renderer,
  `docs/history/DECKGL_MIGRATION.md`) and per-train operating days (the
  train export's calendar, §3 step 5).

## 6. Reference numbers

Renumbering is endemic: 31.1% of trunk services
carry >1 public code (parity flips at reversals; count physical services
by internal train_no, never by public code). Stopping patterns are
mostly unique (89.3% unique intermediate patterns in multi-train OD
groups, 梯次停站）. Trains 5611/5612 （内江↔江津， last pair on the old
Chengyu line) are in NO dataset: sold only at station windows / on
board, never on 12306 (`research/notes/train-5611-5612.md`).
Documented quirk: 392/214,167 inbound call rows are loop trains whose
source-relative arrival differs from the arrivals row; both true in
their own frame; the join is deliberately unchanged.

## 7. Goldens: verify every rebuild against these

**Since 2026-10-24 the machine-checked baseline is `pipeline/goldens.json`.**
`audit` fails on any `exact` counter that changes or `max` counter that rises.
Rebase deliberately with `audit --update-goldens`. Dropped chains / flow lost
are enforced only in the full audit, not `--pack-only`. Current key values
(the 11k train-export pack, since 2026-10-25; the 12306 pack's are in
`docs/history/goldens-12306fix.reference.json`):
- 102 origins (incl. 香港); 11,248 national trains over 9,105 sections
  (in_sections 9,054); Chengdu outbound 801 trains / widest 176 / 801
  fully tracked; Chengdu inbound 784 / widest 148
- chord-leg rows 46 (`max`; unmatched Laos / 阿瓦提 stations and new chord legs)
- 76 trains with non-monotone `sec_cnt` (gated as the `max` counter
  `nonmonotone_sec_cnt_trains`)
- rows with a >35 km jump: 0 inside or outside chord legs (old client
  chainer: 5,804); 0 over 20 km since PR #55
- continuity gaps (joins outside chord legs, throats included since O1):
  44 in (3, 6] km and 0 over 6 km, 85,765 over 0.1 km (gated as
  `continuity_gaps_gt100m`). Most of the rest are 0.1–1 km hops at a stop
  where the arriving and departing legs' geometry end on different station
  nodes.
- station-level stops (O14): 267,428 `dep_stop_pos` entries; 14,570 dep
  rows have stations without a city call of their own
- known gaps: inbound-only legs stay unresolved; flows still trim 1.3 km
  around stations (paths bridge them with throats, O1; see
  `docs/history/optimization-progress.md`)

## 8. Data sources

Track geometry: OpenStreetMap contributors (ODbL), via Geofabrik. Timetables:
point-in-time 12306 snapshots and the 2026-10-25 train export (`README.md`).
Distances are computed from OSM geometry: engineering estimates, not official
China Railway kilometrage.

## Timetable input format

The committed pack is built from a merged train export (`data/timetables/train-exports-2026-10-25/trains-all.json(.br)`, 11,589 trains with an operating calendar, window 23 Oct – 6 Nov 2026; the recipe is in [`docs/PIPELINE.md`](docs/PIPELINE.md), "Train export"). The pipeline's original and still-supported input is the 12306 snapshot format below: timetable snapshots stored as JSON Lines (`.jsonl`) under `data/raw/` (e.g. `data/raw/trains.jsonl` and `data/raw/stops.jsonl` for national trunk services, and `data/raw/stops_cs.jsonl` for intercity C/S services). `data/raw/` is not tracked in git (the train export is, under `data/timetables/`).

### 1. Discovered Trains (`data/raw/trains.jsonl`)

Each line is a JSON object with train identity and schedule bounds:

```json
{"train_no":"26000K773102","code":"K7731","start":"GHP","end":"QTP","start_time":"00:22","arrive_time":"02:05","duration":"01:43"}
```

| Field | Type | Description |
|---|---|---|
| `code` | string (required) | Train service code (e.g. `G1`, `D312`, `C2001`, `S4791`, `K7731`). The initial character indicates class (`G, D, C, S, Z, T, K`, or numeric for conventional `普`). |
| `train_no` | string (optional) | Internal railway service identifier. |
| `start` | string (optional) | Origin station telecode. |
| `end` | string (optional) | Terminus station telecode. |
| `start_time` | string (optional) | Origin departure time string (`HH:MM`). |
| `arrive_time` | string (optional) | Terminus arrival time string (`HH:MM`). |
| `duration` | string (optional) | Total journey duration string (`HH:MM`). |

### 2. Stop Sequences & Schedules (`data/raw/stops.jsonl`)

Each line is a JSON object containing the complete calling sequence for a train service:

```json
{
  "train_no": "26000K773102",
  "code": "K7731",
  "start": "GHP",
  "end": "QTP",
  "date_used": "2026-10-21",
  "stops": [
    {
      "station_name": "冠县",
      "station_no": "01",
      "arrive_time": "----",
      "start_time": "16:39",
      "stopover_time": "----"
    },
    {
      "station_name": "广平",
      "station_no": "02",
      "arrive_time": "17:21",
      "start_time": "17:23",
      "stopover_time": "2分钟"
    },
    {
      "station_name": "秦皇岛",
      "station_no": "14",
      "arrive_time": "06:33",
      "start_time": "06:33",
      "stopover_time": "----"
    }
  ]
}
```

| Field | Type | Description |
|---|---|---|
| `code` | string (required) | Display train service code matching `trains.jsonl`. |
| `train_no` | string (required) | Internal railway service identifier. |
| `date_used` | string (optional) | Date of timetable validity (`YYYY-MM-DD`). |
| `stops` | array of objects (required) | Ordered sequence of stations called at from origin to terminus. |

#### Stop Object Schema (`stops[i]`):

| Field | Type | Description |
|---|---|---|
| `station_name` | string (required) | Calling station name in Simplified Chinese (e.g. `北京南`, `上海虹桥`). Whitespace is normalized during matching. |
| `station_no` | string (required) | 2-digit 1-indexed sequential stop counter (`"01"`, `"02"`, ...). |
| `arrive_time` | string (required) | Scheduled arrival time in `"HH:MM"` (or `"----"` for the originating station). |
| `start_time` | string (required) | Scheduled departure time in `"HH:MM"` (or `"----"` for the terminating station). |
| `stopover_time` | string (optional) | Dwell duration string (e.g. `"2分钟"` or `"----"`). |

