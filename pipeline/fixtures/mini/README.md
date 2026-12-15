# mini: a synthetic end-to-end fixture

A tiny, **made-up** rail network and timetable that the real pipeline binaries
run on in CI (`pipeline/analyze/tests/e2e_mini.rs`, part of `cargo test
--workspace`). It proves that corridor-router, atlas, atlaspack and audit run
end to end, that the result is deterministic, and that the owner rules hold.
Nothing here is real data: the stations, the track and every train were
invented. It was never derived from 12306 or from the train export.

## The network (`data/mini.osm`)

25 nodes and 7 `railway=rail` ways around 30 N, 110 E. Four stations, all
fictional: 甲城 (west), 乙城, 丙城 (east) and 丁城 (north, at the end of a
branch).

```
                                           丁城 7
                                           |  丁支线, 120 km/h (nodes 50..53)
           north 10..13                    |
甲城 1 - 2 ============ 3 - 乙城 4 ------- J 5 ------- 丙城 6
           south 20..23    (甲乙线)  乙丙线, 200 km/h (nodes 30..32, 40..42)
```

- **Double track** 甲城-乙城: between switch nodes 2 and 3 run two parallel
  ways, the north track (nodes 10..13, `highspeed=yes`, 250 km/h, bowed 50 to
  100 m north) and the south track (nodes 20..23, 160 km/h). The router's
  fastest G candidate takes the north track and the slower classes' candidate
  the south, so a split flow is possible; the rule says it must not happen.
- **Junction** at node 5: the branch to 丁城 leaves the main line there.
- Node ids are what `e2e_mini.rs` keys on (`NORTH`, `SOUTH`).

## Station data (`data/`)

The files the binaries read, in the layout of the real inputs:

| File | What |
|---|---|
| `data/osm_stations.json` | `[lat, lon]` of each station, at its track node |
| `data/city_en.json` | English names |
| `data/leg_overrides.json` | none (`[]`) |
| `data/station_resolution.json`, `data/station_resolution_cs.json` | none (`{}`); the router fails when either is missing |
| `data/baseline/{national,cs}/pair_{distances,paths}.json` | empty frozen baseline (the recipe's `[baseline]`): every pair is routed from scratch |
| `data/gtfs-2026-10-21/stops.txt` | header only, so atlas falls back to `osm_stations.json` |

## The timetable (`output/`)

`trains-all.json` is in the train-export shape the live pack uses
(`pipeline/schedule/src/export.rs`): 19 trains over a 7-day window, classes G,
D, C, K, Z and T. Some run on part of the window only. Two cases on purpose:

- **K3** (乙城 to 丁城 to 丙城) and **K4** (back) reverse at 丁城, so each
  covers the branch twice. They must count once on its sections.
- **C5** has a placeholder stop list (empty names), filled from the
  supplement `train-operating-days.json`.

The router runs with the shipped `pipeline/router/recipe.toml`, which reads
exactly these two file names.

## Golden files

- `expected.sha256`: SHA-256 of every output file (router outputs except
  `summary.json`, which holds timings, and the whole pack directory).
- `goldens.json`: the audit counters for the fixture, all exact; the test runs
  the full audit (not `--pack-only`) against it.

When a pipeline change is meant to change the fixture's outputs, regenerate
both and review the diff with the change:

```sh
cd pipeline && UPDATE_MINI_GOLDENS=1 cargo test -p analyze-rs --test e2e_mini
```

## How it was made

Written by hand with a throwaway script for the coordinates and the clock
times (not kept: the files are small enough to edit directly). Rules if you
edit it: keep it tiny, keep it synthetic, keep every input inside this
directory, then regenerate the golden files as above.
