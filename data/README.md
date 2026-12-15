# data/

Everything the pack build reads, apart from the OSM extract, is committed here.
`scripts/rebuild_pack.sh` checks `INPUTS.sha256` first and builds only from these
files plus the pinned extract, so a fresh clone rebuilds the committed pack
byte for byte (`docs/PIPELINE.md`, `docs/DECISIONS.md` 2026-12-13).

Files are one of three kinds:

- **Curated**: edited by hand, the source of truth. Change them in a PR and rebuild.
- **Frozen**: generated once by a tool that no longer exists (the older analyzer,
  retired in #221, `docs/history/older-analyzer.md`). Treat as curated data with
  provenance; never regenerate by hand.
- **Generated**: written by a script still in the repo. Change the script and rerun
  it; never edit the output by hand.

## Pinned, not committed

| File | What | Read by |
|---|---|---|
| `INPUTS.sha256` | sha256 of every input the rebuild needs that is not committed: today only `osm/china-rail.osm` (536 MB, from the Geofabrik extract of 2026-10-22) | `scripts/rebuild_pack.sh` |
| `osm/` (ignored) | the OSM extract and the rail-only file `pipeline/filter` cuts from it | router, atlas, outline |

## Schedule

| File | Kind | What | Read by |
|---|---|---|---|
| `timetables/train-exports-2026-10-25/*.json.br` | Frozen | The 12306 timetable export the live pack is built from (brotli; `README.md` there has the origin and plain-file hashes) | router (`--files`), atlas (`crfm-schedule`) |

## Stations

| File | Kind | What | Read by |
|---|---|---|---|
| `osm_stations.json` | Frozen | Station name to OSM candidate points (16,113 names) | router `china.rs`, atlas `inputs.rs` |
| `station_resolution.json`, `station_resolution_cs.json` | Frozen | The older analyzer's per-name cluster picks for ambiguous names (national, intercity) | router |
| `station_fixes.json` | Curated | Station point overrides, applied last | router `--station-fixes` |
| `gtfs-2026-10-21/stops.txt` | Frozen | Station points atlas places stations at (1,955 stops) | atlas (`crfm-cn` files) |
| `stations.json` | Frozen | 12306 station table with telecodes | atlas, `scripts/build_station_en.py` |
| `station_en.json` | Generated | English station names | `crfm-cn` (`include_str!`); written by `scripts/build_station_en.py` |
| `city_en.json` | Curated | English city names | atlas `inputs.rs` |
| `closeup_stations.json` | Curated | Which stations get close-up geometry | atlas `closeup.rs` |

`docs/STATION_MATCHING.md` plans the router owning station matching, with these
frozen files as layers under it.

## Routing

| File | Kind | What | Read by |
|---|---|---|---|
| `baseline/{national,cs}/pair_{distances,paths}.json.br` | Frozen | The router baseline: the older analyzer's routed geometry per station pair, which the router keeps unless evidence clearly beats it (`PROVENANCE.md` there) | router (`[baseline] source = "frozen"`) |
| `leg_overrides.json` | Frozen | Hand-checked leg classifications from the retired `legclass` (`docs/MANUAL_OVERRIDES.md`) | atlas |
| `pair_path_fixes.json` | Generated | Path fixes for mis-snapped pairs (e.g. Yuzhou) | atlas (`ATLAS_PAIR_PATHS`); written by `scripts/o9_fix_paths.py` from router outputs |

## Nothing reads these

Kept until the owner decides to delete or archive them (`TODO.md`):
`bad_stations.json`, `china.poly`, `pairs_c.json`, `probes.txt`,
`station_candidates.tsv`, `want_names.txt`. They are leftovers of the older
analyzer's investigations; no code, script or test references them.
