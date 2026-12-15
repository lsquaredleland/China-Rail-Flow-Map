# Station matching in the router (proposal, 2026-12-13)

Status: **approved in part** (2026-12-13: commit the baseline and the timetable export; see DECISIONS). **PRs 1, 2 and 7 done** (2026-12-14, byte-identical router outputs and pack; the older analyzer is retired, `docs/history/older-analyzer.md`). PRs 3 to 5 are byte-identical; 6 and 8 still need the owner. The first step toward retiring the older
analyzer pipeline and toward a second country. Owner decisions are marked.

## Why

The live pack build (`scripts/rebuild_pack.sh`: router, atlas, atlaspack, audit)
still reads files only the older analyzer pipeline produced (where they were
before PRs 1 and 2, and where they are now):

| Artifact | Written by | Read by | In git before PR 1 / now |
|---|---|---|---|
| `data/osm_stations.json` (16,113 names) | nothing in the tree (a pre-port snapshot) | router `china.rs`, atlas `inputs.rs` | yes / yes |
| `data/station_resolution.json` (30 names) | `analyze-rs` per-train picks | router | yes / yes |
| `data/derived/cs_out/station_resolution.json` (11 names) | `analyze-rs --out-dir cs_out` | router | **no** / yes: `data/station_resolution_cs.json` |
| `gtfs-2026-10-21/stops.txt` (1,955 stops) | `osm_export` | atlas station points | **no** (staging) / yes: `data/gtfs-2026-10-21/stops.txt` |
| `derived/pair_distances.json`, `pair_paths.json` (+ `cs_out`) | `analyze-rs --route`, `chainfill`, `paths` | router baseline | **no** / yes: `data/baseline/{national,cs}/*.json.br` |
| `data/leg_overrides.json` | `legclass` | atlas | yes / yes |

Two problems followed (both fixed by PRs 1 and 2). A fresh clone could not
rebuild the pack, because three inputs were untracked; and `china.rs` skipped a
missing station-resolution file silently, so station points changed without an
error. Freezing today's files is not enough
on its own either: the first new 12306 station would have no point.

## Design

**Layered stations in the router**, highest precedence first:

1. `data/station_fixes.json` (curated overrides)
2. frozen chosen clusters (`station_resolution*.json`)
3. frozen gazetteer (`osm_stations.json`)
4. derived from the OSM stream: names absent from 1 to 3 only, off by default
5. coordinates from the schedule source (GTFS stops)

The router streams `railway=station|halt` nodes and ways with their name tags,
ports the analyzer's name variants (as config), 3 km clusters (already
`stations::cluster`) and per-train choice for multi-cluster names. It writes a
`stations.json` that atlas reads instead of `osm_stations.json` and GTFS stops,
so atlas holds no matching logic. A `stationdiff` tool lists every station whose
point would move, by distance and legs per day.

With layers 1 to 3 frozen and layer 4 restricted to unknown names, the outputs
stay byte-identical. A full re-derivation would move some stations; measure it
with `stationdiff` and `secdiff` before adopting any of it.

**Baseline:** freeze it (option a): the four baseline files slimmed and
brotli-compressed under `data/baseline/` with a provenance note, about 4.3 MB
once in git. Add `[baseline] source = "frozen" | "none"`. About 85,000 of
98,000 legs are keyed to the baseline today, so dropping it (option b) is a
large map change: measure it (router run with `source = "none"`, `secdiff`
against the committed pack) and treat it as calibration for a second country,
not a China change.

## PR sequence

| # | PR | Proof | Merge |
|---|---|---|---|
| 1 | **done** (2026-12-14): commit the untracked station inputs (`station_resolution_cs.json`, the GTFS stop points); a missing station file fails the router | router outputs, pack-cmp | byte-identical |
| 2 | **done** (2026-12-14): frozen baseline in `data/baseline/`, loader, provenance, `[baseline] source = "frozen" \| "none"` (owner approved 2026-12-13); with it the timetable export (`data/timetables/`) and the inputs manifest (`data/INPUTS.sha256`) | router outputs, pack-cmp, fresh clone | byte-identical |
| 3 | router writes `stations.json`; atlas reads it | pack-cmp, e2e_mini | byte-identical |
| 4 | `StationSource` layers and `[stations]` config (`[baseline]` landed with PR 2) | router outputs, `--dump-config`, pack-cmp | byte-identical |
| 5 | OSM station stream, matcher, `derive` layer (off), `stationdiff` | router outputs, fixture tests | byte-identical |
| 6 | turn on `derive = "unknown"` (4 unknown names today) | secdiff, audit | **owner: data change** |
| 7 | **done** (2026-12-14, owner approved; ahead of PR 3, since the frozen station files need no generator): delete `analyze-rs` main, `chainfill`, `paths`, `legclass`, `osm_export`, `analyze/src/graph.rs` (about 4,740 lines; net about -4,200) | `just check`, pack-cmp | byte-identical, after 1 to 3 |
| 8 | measure dropping the baseline; post, do not merge | secdiff report | **owner decision** |

Since PR 7, `leg_overrides.json` is curated data (no generator), as are the
baseline, the station resolution files and the GTFS stop points.
`pair_path_fixes.json` keeps its generator (`scripts/o9_fix_paths.py`), which
reads the router's outputs, not the analyzer's.

## Second country

Inside PRs 3 to 5: the station layers including coordinates, optional station
records on `crfm_schedule::Schedule`, `[baseline] source = "none"`. Later: a
GTFS `ScheduleSource`, the class table as config, a per-country equivalent of
`crfm-cn` (`pipeline/cn`: gazetteer, English names, ferry, featured origins)
with one `impl Country` in `analyze/src/country.rs`, its own goldens, and the
client's China settings as config. Still China-shaped outside the seam: the
equirectangular distance (`geo::equirect_km_china`), the 8 class columns of
the flow rows, the Chengdu goldens and the v1 `about` text.
