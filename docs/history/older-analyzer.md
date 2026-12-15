# The older analyzer pipeline (retired 2026-12-14)

**Status:** history. The code was deleted in `docs/STATION_MATCHING.md` PR 7
(owner approved). Its outputs are frozen, committed inputs of the live pack
build; nothing regenerates them. Decision: `docs/DECISIONS.md`, 2026-12-14.

## What it was

Before the corridor router (`pipeline/router`, live since 2026-10-22), one
crate did everything: `analyze-rs` (`pipeline/analyze/src/main.rs`) resolved
12306 station names to OSM station clusters, routed every station pair over
its own rail graph (`pipeline/analyze/src/graph.rs`) and wrote the timetable
deliverables; `chainfill` re-routed pairs via intermediate stops; `paths`
wrote the OSM node path of every pair; `osm_export` wrote a PTv2 service
layer and a GTFS feed; and `legclass` classified nonstop legs on parallel
corridors into `data/leg_overrides.json`. About 4,740 lines in all. The code is
in git history, for example `git show 0302d74:pipeline/analyze/src/main.rs`.

The commands below are kept as a record. They no longer run.

## What it left behind (frozen inputs)

| Output | Was written by | Now | Read by |
|---|---|---|---|
| `data/station_resolution.json`, `data/station_resolution_cs.json` (station cluster picks, national and intercity runs) | `analyze-rs` | committed, frozen | router `load_stations` |
| `data/osm_stations.json` (the station gazetteer) | a pre-port snapshot | committed, frozen | router, atlas |
| `data/baseline/{national,cs}/pair_{distances,paths}.json.br` (the router baseline) | `analyze-rs --route`, `chainfill`, `paths` | committed, frozen (`data/baseline/PROVENANCE.md`) | router `load_baseline` |
| `data/gtfs-2026-10-21/stops.txt` (1,955 GTFS stop points) | `osm_export` | committed, frozen | atlas station points |
| `data/leg_overrides.json` | `legclass`, plus hand-adjudicated records (`docs/MANUAL_OVERRIDES.md`) | curated data, no generator | atlas |
| `data/unmatched_stations.json` | `analyze-rs` | deleted (an empty list nothing read) | nothing |

(`data/pair_path_fixes.json` is not among them: `scripts/o9_fix_paths.py`
writes it from the router's outputs and a hand-curated pair list, and still
runs.)

A change to any of them is a hand edit of curated data, made and reviewed as
a data change (staged rebuild, `secdiff`, owner approval). Replacing them is
the station-matching plan (`docs/STATION_MATCHING.md`).

## The steps as they were (from `docs/PIPELINE.md` section 3)

### Step 3: resolve, route, fill (the core deliverable)
```bash
cd pipeline/analyze && cargo build --release
./target/release/analyze-rs                    # timetables deliverable + audits
./target/release/analyze-rs --route            # → data/derived/pair_distances.json
./target/release/chainfill                     # via_chain post-pass
./target/release/analyze-rs --fill-track       # route_km_track into deliverable
# Intercity variant (produces china-rail-intercity-2026-10-28.json):
./target/release/analyze-rs --stops-in ../../data/raw/stops_cs.jsonl \
    --date 2026-10-28 --out-dir ../../data/derived/cs_out
```
Graph facts baked into the code: `railway=ferry` ways are graph edges
(Hainan crossing 徐闻↔海口 40.5 km, 海口↔湛江西 156.9 km, leg status
`"ferry"`); components stitch at ≤250 m closest-node gaps (11,939
connectors, 1,901 → 397 components); station resolution is snap-aware
(1,000 km-equiv penalty for non-snapping candidates). Trunk pair census
after this step: 11,497 pairs: ok 9,845 · via_chain 565 · bridged 944 ·
ferry 4 · flagged 139 · unroutable 0 · snap_fail 0.

### Step 4: pair paths, OSM service layer, GTFS
```bash
./target/release/paths        # → data/derived/pair_paths.json (53 MB)
./target/release/osm_export   # → output/china-rail-services-2026-10-21.osm
                              #   (gzip it → the 19 MB .osm.gz deliverable)
                              #   + output/gtfs-2026-10-21/ (zip → gtfs deliverable)
```
Service layer: 5,043 PTv2 `route=train` relations on real OSM ids
(58,406/59,074 legs with way members; bridged/unroutable legs carry an
honest `note`). GTFS: 5,043 trips, 64,117 stop_times, 1,955 stops,
single-day `calendar_dates`. Gotchas (self-closing `<node/>` coords;
station points from the streamed elements, not `osm_stations.json`;
strip 12306's space-typeset names) are handled in `osm_export.rs`.

As this read just before PR 7: **Steps 3–4 still feed the live pack**, through outputs now committed as
frozen inputs of the corridor router and of atlas (`docs/STATION_MATCHING.md`
PRs 1 and 2); `analyze-rs`, `chainfill`, `paths` and their rail graph
(`pipeline/analyze/src/graph.rs`, separate from the router's
`pipeline/router/src/graph.rs`) stay in the tree until PR 7:
- `data/baseline/{national,cs}/` hold the router's production baseline
  (`[baseline] source = "frozen"` in `recipe.toml`; `router/src/china.rs`
  `load_baseline`), slimmed from `data/derived/{,cs_out/}pair_distances.json`
  and `pair_paths.json`. Atlas reads these only when `ATLAS_PAIR_PATHS` is
  unset (`analyze/src/inputs.rs`), which the recipe never does.
- `data/station_resolution.json` and `data/station_resolution_cs.json` (the
  analyzer's cluster picks, from `derived/cs_out/station_resolution.json`) and
  `osm_stations.json` give the router its station points (`load_stations`;
  a missing file stops the router).
- `data/gtfs-2026-10-21/stops.txt` places atlas's stations.

Re-deriving these on the router's graph would route pairs differently and
change flows: that is a data change (staged rebuild, `secdiff`, owner
approval), not a cleanup. Decided 2026-10-29 (TODO item 8).

### Step 7: the corridor-routing fix (§4) as a STAGED rebuild
```bash
./target/release/legclass     # requires the GTFS stops from step 4;
#   → data/leg_overrides.json (365 overrides; identical copy included
#     in this package at data/leg_overrides.json) + legclass-report.json
ATLAS_OVERRIDES=../../data/leg_overrides.json ATLAS_OUT=<staging-dir>/atlas-fixed.json \
  ./target/release/atlas      # staged v1-format atlas
./target/release/audit        # gate on the staged build (same env vars)
#   then atlaspack against the staged file → the staged five-file pack
./target/release/secdiff      # flow-diff staged vs shipped: expect
                              # changes ONLY on overridden corridors
```

## The leg-override rule (from `docs/PIPELINE.md` section 4)

**The rule (`legclass.rs`).** Each nonstop leg is classified from its own
evidence: minutes, class, terminal. Candidate corridors per pair come
from real stopping services' stop chains + graph tilings, guarded
(monotone progress ≤3 km regression; overshoot ≤ dist+12 km; detour
≤1.45×+15 km). Chains within 4.5% form a family; a family's floor = sum
of per-segment fastest demonstrated direct-leg minutes (the segment's
theoretical best, the owner's framing). Flags: **F1** nonstop slower
than the fastest stopping service; **F4** drawn geometry matches no
corridor while a family fits; **F5** ≥25 min faster than the drawn
family's floor. Assignment needs floor error ≤ max(12 min, 12%), margin
≥8 min, implied speed ∈ [55, 320] km/h. Overrides are (pair + via-chain)
keys; if any sub-pair fails to resolve, the leg falls back to base
geometry, so an override can never make a leg worse than shipped.

**Staged results** (regenerate via §3 step 7): 1,564 pairs flagged;
4,538 flagged legs correctly untouched; **365 legs re-routed** (364 by
rule + G2450 hand-adjudicated, see `docs/MANUAL_OVERRIDES.md`).
Largest: 唐山→秦皇岛 28 G + 24 back (Tianjin–Qinhuangdao HSR, 37–42 min,
drawn on the conventional line, floor 103); 合肥↔芜湖 27; 西宁↔兰州 26.
Chengdu–Chongqing: D951/D2208/D5128 + five westbound north;
G2445/G2446/G2447/G2450 via Chongqing West; D846/D862 (+D848/D864 back)
south loop. Control run (empty overrides) is **flow-identical** to
shipped: zero changed atomic edges, all 100 origins, both directions.

**Decision of 2026-10-22 (since reversed): do not apply yet.** From the
before/after previews, v2 looked less viable: the
network data has real **geometry gaps**: pairs with no track geometry
at all, existing only as chords: （平昌→达州）, （南京→扬州）. Two
overrides could not take effect even staged (fallback, no regression):
**K531 成都西→达州** and **K284 南京→上海**. Filling those gaps is a
prerequisite for any future v2.
