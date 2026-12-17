# TODO

The current backlog. Finished work moves to `docs/history/`; decisions go to
`docs/DECISIONS.md`.

## Repo modernisation (owner-approved 2026-12-13)

Four waves of small PRs, each proved by `just check` and, where relevant, the pack
byte compare (`just pack-cmp`) or the screenshot gate. None may change pack bytes or
how the paper look renders.

1. **Foundation:** AGENTS.md, justfile, docs index and decisions log (#173);
   toolchain pins (#174); CI hardening (#175); stale docs and hygiene; an em-dash
   sweep with a CI check.
2. **Static checks:** web lint over tests and tools, warnings fail, a formatter,
   stricter tsconfig, typed tests, type-aware lint, unused-export check; Rust
   workspace lints, `cargo deny`, one `DATA_FMT`; ruff and shellcheck for
   `scripts/`.
3. **Web structure:** named pack columns, structural guards at the pack boundary,
   one generic loader instead of seven, filter state as one reducer, a slimmer
   `App`, origin layers and pick ids as modules, a skin manifest, the four largest
   components split.
4. **Pipeline structure:** a synthetic mini fixture with an end-to-end determinism
   test in CI, the code shared by `atlas` and `audit` extracted, `atlas.rs` split
   into modules, `clap` and `anyhow`, one schedule crate, the router config passed
   explicitly, typed coordinates, then the crate split.

## Next: the router owns station matching (after wave 4)

The older analyzer pipeline (`analyze-rs` main, `chainfill`, `paths`,
`legclass`, `osm_export` and its separate rail graph, about 4,740 lines) is
retired (2026-12-14, PR 7); its outputs are frozen inputs
(`docs/history/older-analyzer.md`). Next: the router matches stations itself,
the step toward a second country. Design and PR sequence:
[`docs/STATION_MATCHING.md`](docs/STATION_MATCHING.md).

- Today the router still reads two analyzer outputs: the baseline geometry
  (`pair_paths.json`, `pair_distances.json`) and the station points
  (`osm_stations.json`, `station_resolution.json`). Freezing them would break on
  the first new 12306 station, so the matching has to move, not freeze.
- The router resolves station names (or GTFS stop coordinates) to OSM station
  nodes itself, with `data/station_fixes.json` as the curated overrides.
- The baseline becomes optional: frozen for China, or dropped, with the re-routed
  corridors shown section by section (`secdiff`) and approved as a data change.
- Done: the analyzer-only code is gone (PR 7).
- A second country then needs: an OSM extract (`filter` is generic), a GTFS
  `ScheduleSource` (one module in `pipeline/schedule`), per-country train
  classes and special cases (a crate like `pipeline/cn` plus one
  `impl Country` in `analyze/src/country.rs`), its own goldens, and the
  client's China settings (class list, names, outline, start view) as config.

## Performance

- **First paint: done.** Current numbers and remaining ideas: `docs/history/packing-evolution.md`. The earlier steps: 1.96 MB to 1.17 MB (#226); the size check (#227) then held it at 1,140 KB (750 now, 175 with a starter). Was: **1.96 MB brotli against M16's 1.1 MB**
  (`docs/THIN_CLIENT.md`). Shared 1,376 KB + out-map 549 KB + outline 32 KB. It
  was 1.23 MB before #212, whose full-precision track lengths (`sec_cum`,
  `thr_cum`) added about 730 KB. Fix: move the lengths into a file loaded with
  the timeline (only the animation reads them), then add a first-paint size
  check next to the JS build budget.
- The `docs/THIN_CLIENT.md` plan: T1 manifest and pack id; the rest of T2
  (romanised names, `pStart`, `boardAbs`, `firstVisit`) and T3; T4 the binary
  columnar pack (JS heap estimated 25 to 30 MB of typed arrays against about
  175 MB of JSON objects); T6b per-origin files or range requests.
- Budgets to hold: M15 JS heap after both directions at most 60 MB (owner
  question 9: confirm on a real phone), M16 first paint at most 750 KB (175 with a starter), map
  code at most 190 KB (161 KB now).
- Done (2026-12-16, owner decision): web fonts are self-hosted subsets (`just fonts`,
  `scripts/fonts/build_fonts.py`). Font bytes about 652 KB to 327 KB (77 KB before the map,
  was about 365 KB); Slow 4G, CPU 4x, cold, 5-run medians: first paint 3,448 to 2,020 ms,
  live map 11,245 to 9,629 ms, before the map 1,874 to 1,587 KB, total 5,232 to 4,907 KB.
- **CI stall on SwiftShader:** selecting a destination issues about 5 synchronous deck
  redraws within 40 ms; on CI's software GPU each frame costs seconds and the label
  canvas blocks on GPU backpressure, so the cards-layout check is slow and flaky.
  Collapse the redraws per user action into one per frame (`scheduleDraw` exists).
- Checks: skip the atlas stage when its inputs are unchanged (cache its output
  keyed by inputs and binary).

## Needs an owner decision

- Branch protection on `main` (required checks, squash only).
- Em dashes inside on-screen text.
- Whether to stop committing `atlas-v2-*-tables.json.br` (used by tests and tools
  only; about 4 MB per pack rebuild in git history).

## Follow-ups

- **Make `outline` deterministic.** Three runs on the same PBF gave 391 / 390 /
  388 rings (HashMap order when chaining ways into rings,
  `pipeline/outline/src/main.rs`). Sort before chaining.
- **`build_loom.sh` on this machine:** `output/octi/build` links to an old
  `output/octi-spike` build whose CMake cache points at a different source tree.
