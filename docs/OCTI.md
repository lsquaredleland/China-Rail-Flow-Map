# Octilinear schematic (octi)

The schematic view draws the whole network as a metro-style diagram: every track at
0°, 45° or 90°. The layout is computed offline by LOOM's `octi`
([ad-freiburg/loom](https://github.com/ad-freiburg/loom), Brosi & Bast, EuroVis 2020)
and shipped as one extra asset, `web/public/assets/atlas-v2-octi.json.br`. The asset is a
**geometry twin** of the shared pack, so flows, the 24h train animation, city boxes, the
city panel and the departures all work on it unchanged.

- In the app: `?geom=octi`, or **Map options → Track → Schematic** (shown on the terminal
  skin, `?skin=terminal`). Switching reloads the page, because the geometry is swapped
  before decoding.
- Licence: LOOM is GPL-3.0. It is run as an external offline tool and is never linked
  into or committed to this repo; only its output (layout data) is kept.

![stitched from 8 tiles](octi/stitched.png)

![app: national trains on the schematic](octi/app-national-trains.png)

How the pipeline came to be (the first "not viable" verdict, the single national run, the
options that were tried, the regional layouts): [history/octi-exploration.md](history/octi-exploration.md).

## Rebuild

macOS only: `detmalloc` interposes the allocator with `DYLD_INSERT_LIBRARIES`.

```sh
brew install cmake glpk boost     # once
scripts/octi/build_loom.sh        # once: LOOM at the pinned commit (env.sh: LOOM_REV), builds octi
scripts/octi/build.sh             # ~6 min, ~0.7 GB: writes web/public/assets/atlas-v2-octi.json.br
```

`build.sh` is the one entry point. It decodes the checkout's packs into the work dir, then:

1. **partition**: checks the committed partition `scripts/octi/partition.json` against the pack;
2. **tiles**: per tile `convert.py`, then `best_of_seeds.sh` (octi with 4 seeds, `pick_seed.py`
   keeps the best), then `map_sections.py`;
3. **stitch**: `stitch.py`;
4. **export**: `export_layout.py` writes `atlas-v2-octi.json`;
5. **brotli**: into `web/public/assets`;
6. **survey**: `survey.py`, its totals are printed;
7. **checks**: `quality.py` (detours) and `validate_lines.py` (mapping against octi's own lines).

The work directory is `output/octi` of the main checkout (git-ignored, shared by worktrees;
`OCTI_WORK` overrides). Its file names are fixed: `tiles/<tile>.json` and `.side.json`,
`out/tile_<tile>_s<seed>.json`, `out/tile_<tile>.json` / `.map.json` / `.stats.json` /
`.seeds.txt`, `out/stitched.json` / `.map.json`, `atlas-v2-octi.json`, `survey.json`.

**Rebuild the asset whenever the shared pack changes.** The client refuses a layout whose
`build` stamp or counts differ from the shared pack (`requireOcti`) and shows the load error.
CI checks it too: `web/tests/geom.test.ts` compares the asset's `octi.shared_sha256` (of
`atlas-v2-shared.json`, which stays in `web/public/assets` for this and the tools although the
client loads the compact `atlas-v2-shared.safetensors`, `docs/PACK_FORMAT.md`) and
`octi.national_trains_sha256` with the committed packs and its `origin_pt` with the out-map
origins, and fails with "rebuild with scripts/octi/build.sh".

**Determinism.** Two runs give byte-identical tile graphs, mappings and asset with the same
octi binary, the same macOS (allocator, libc++) and the same arguments. octi's own output
files differ only in their timing statistics. A different OS version or compiler may give
a different, equally valid layout.

**The partition** is regenerated only on purpose, because new cut lines move every tile's
layout. `partition.py --keep scripts/octi/partition.json <shared.json> scripts/octi/partition.json`
keeps the cut lines and lets only the outer box follow the pack; it falls back to a fresh
split when a kept tile would hold more than 10% over 1,500 sections.
`partition.py --fresh <shared.json> <out.json>` picks new cut lines. When the pack changes so
that the committed partition no longer fits, the build stops at step 1 and says so.

### Files

| file | role |
|---|---|
| `build.sh` | the entry point (above) |
| `env.sh` | paths and build parameters: `LOOM_REV`, `SEEDS`, `SEED_JOBS`, `RUN_TIMEOUT_S`, `STUB_KM`; `GRID_M` is read from `octi_geom.py` |
| `build_loom.sh` | fetches and builds LOOM in the work dir |
| `partition.py`, `partition.json` | the tile partition and its check |
| `convert.py` | one tile of the pack as a LOOM input graph, plus the side file for mapping back |
| `run.sh`, `best_of_seeds.sh`, `pick_seed.py` | one octi run; a tile's seeded runs; picking the best |
| `detmalloc/detmalloc.c` | the deterministic allocator (rebuilt when newer than its dylib) |
| `map_sections.py` | octi's output back to pack section ids, per tile |
| `stitch.py` | the tiles in one frame, with connectors |
| `export_layout.py` | the layout rules and the client asset |
| `octi_geom.py` | shared code: codec, projections, distances, octilinear routing, reality checks, skeleton |
| `survey.py`, `quality.py`, `validate_lines.py` | checks |
| `diag/render_map.py`, `diag/render_zoom.py` | SVG diagnostics, not part of the build |

### Decisions

- **LOOM is an external offline tool.** It is GPL-3.0. It is fetched and built into the
  git-ignored work dir, run offline, and never linked into or committed to this repo; only
  its output (layout data) is kept. (Plan decision, 2026-11-17; confirmed with the
  2026-11-18 spike.)
- **Stitched tiles, not one national run** (owner, 2026-11-22, after the stitched demo; this
  reversed the 2026-11-18 "not viable" verdict). 8 tiles at `-g 21660`, train-path joins.
- **A geometry twin, not a new data path.** The asset has the shared pack's ids and counts;
  the client only swaps arrays (dumb client). Since 2026-12 it also carries the coastline
  on the schematic's plane and the origins' schematic points, so the client does no
  projection of its own.
- **Kept cut lines** (2026-12-06): after a pack change the partition keeps its cut lines,
  because fresh ones moved every tile and brought back a false crossing. The partition is
  committed so the build is reproducible from the repo.
- **Double track drawn as one line** is intended: one corridor, one line.
- **Not done**: a regional close-up swap (the owner wanted it in the style of the research
  viewer; to be asked about after review).

## How it works

1. **Partition** (`partition.py`, committed as `partition.json`). Eight disjoint rectangular
   tiles of about 1,500 sections each. Cut lines are picked to cross as few sections as
   possible (98 of 9,106 when they were picked).
2. **Convert** (`convert.py --partition --tile --tags --loops-as-node --split-parallel 2`).
   The pack's sections become a LOOM input graph per tile. Sections that cross a tile edge
   are cut there. Parallel tracks crossing together share one `cut` node of degree 1, so
   octi never contracts it. Degree-2 chains are pre-contracted exactly as octi would, and
   each chain gets its own line tag `#c<k>`. octi unions line sets on every merge, so the
   tags survive into the output. `--join-paths` (national trains) merges the closest end
   pair of sections that trains run between (throats only between, real gap ≤ 5 km) into one
   node, so octi itself draws the two sides of a station or junction as one point.
3. **Layout** (`best_of_seeds.sh`, `run.sh`, `pick_seed.py`). `octi -g 21660` (`GRID_M`, grid
   cell 21.66 km in web-mercator metres), four runs with different `DETMALLOC_SEED`s, keeping
   the lowest octi score; a winding edge (drawn > 150 km and > 3× its straight line) costs as much as a
   topology violation. octi has no seed of its own: its output depends on heap addresses
   (`std::set<Node*>` ordering). `detmalloc/detmalloc.c` (loaded with
   `DYLD_INSERT_LIBRARIES`) is a fixed-address allocator that makes runs reproducible; the
   seed varies the address order to give distinct, reproducible layouts.
4. **Map back** (`map_sections.py`). For every pack section: the list of
   `(octi edge, f0, f1, dir)` pieces it lies on, in section order, or the node it collapsed
   into. Where octi dropped tags on a parallel merge (about 1% of km), the section is
   recovered by shortest path between its anchored ends. `validate_lines.py` checks the
   result independently against octi's own line propagation.
5. **Stitch** (`stitch.py`). All tiles go into one web-mercator frame; octi keeps
   coordinates roughly geographic. Each cut is closed with a two-leg octilinear connector.
   Where both stubs are 60 km or shorter (`STUB_KM`; 78 of 88 cuts), stub + connector + stub become a
   single octilinear edge, and the pieces are remapped onto it. `quality.py` reports
   detours.
6. **Export** (`export_layout.py`, one function per stage; the geometry, the octilinear
   routing and the skeleton are in `octi_geom.py`, which `survey.py` shares). octi's drawing
   is the starting layout. Four general
   rules then compare it with the real track and redraw what disagrees. There are no
   per-place cases; every rule works on the same skeleton: *nodes* (points where sections
   end), *bundles* (sections between the same two nodes whose real tracks share a corridor,
   drawn as one line) and *runs* (chains of bundles through stations, from junction to
   junction or free end).
   1. **Stations.** Section ends that real track joins inside a station are one point:
      ends at the same real point, ends a train path goes between with only throats in
      between, ends linked by throats (through the station's own points), and dangling ends
      at one station (union-find; real gap ≤ 12 km, the longest throat; a group stays under
      12 km wide and never loops a section over 5 km).
   2. **Junctions.** The schematic should be a smooth deformation of the real map. Junction
      positions minimise the difference between each run's drawn and real end-to-end
      offset, weighted by 1 / run length (short runs firm, long runs loose), plus a term
      that holds each junction to octi's point. This puts a branch back where it really
      leaves its line and unfolds a ring that octi drew flat (Hainan). Each junction then
      takes the nearest free point of a lattice of a quarter grid cell (5.4 km), so routes
      coincide, touch or cross cleanly.
   3. **Free ends.** A dead-end branch hangs on one junction, so its free end takes the real
      offset from that junction; branches of branches follow from the trunk outwards
      (octi gives every station a grid cell, which stretched branches). A move that would
      add a wrong meeting is not made.
   4. **Runs.** Every run is drawn as the simplest octilinear route between its two nodes
      that stays within half a grid cell (10.8 km) of its real shape, crosses only what
      it really crosses, and keeps to its real side of every line that really runs
      alongside. Candidates, simplest first: one to three legs, routes along the real
      shape (Douglas-Peucker at 1, 1/2, 1/4 and 1/8 cell, vertices on the lattice, joined
      by ≤ 2 legs), and octi's own route. The real shape is the real track shifted by the
      offsets of the run's two end nodes, blended along the track. The choice is
      lexicographic: never a route more than 3 cells off the real shape when a nearer one
      exists; then the fewest false crossings; then the fewest points on the wrong side
      of (or on top of) a neighbouring line; then the fewest overlaps outside a shared
      corridor (real tracks within ~5 km); then the simplest route that fits, else the
      nearest. So the tolerance is tight where there is room and loosens only where a
      closer route would meet a neighbour wrongly. A run whose best route still has a
      fault also tries the real shape one lattice step to either side. Runs are routed
      against each other's routes in up to four sweeps. Stations along a run are spaced by
      real distance.

      "Side" is sampled from the real track (`octi_geom.side_samples`): every ~5 km along each
      section, for each other track 5 to 33 km away and within 30° of parallel, which side
      it is on. Two lines in one valley are therefore drawn side by side in the real
      order, they swap sides where they really cross, and a line that leaves a corridor
      for a while and rejoins it (Tongwei) is drawn as that excursion on its real side.
      Tracks closer than 5 km are one corridor and may share one drawn line.

   So a line that really runs straight is drawn straight, lines leave a hub on the side
   they really leave it, two lines in one valley are drawn side by side, and any piece
   whose shape disagrees with reality is redrawn from the real track. Then it writes the
   client asset:

| field | content |
|---|---|
| `sections[s]`, `in_sections[s]` | encoded polyline (precision 1e4, lat/lon order, like `g`), same ids as the pack |
| `network` | the drawn section polylines (backdrop only) |
| `throats[t]`, `extra[t]` | station throats of the lengths pack and of the national trains' `extra` (≤ 2 octilinear legs between the images of their ends) |
| `sec_cum[s]`, `thr_cum[t]`, `extra_cum[e]` | cumulative km at each schematic point of each section, throat and extra piece (as the decoded lengths file's `sec_cum`, but full-precision km, [`PACK_FORMAT.md`](PACK_FORMAT.md)): the animation's distance space on the schematic, measured on the encoded points as the client decodes them |
| `station_pt[i]`, `city_pt[i]` | schematic points (`null` keeps the pack point) |
| `origin_pt[i]` | one point per out-map origin, same order: the point of the first city with the origin's `zh` (an origin without one would keep its own point) |
| `outline` | `{rings, lines}`: `china-outline.json` on the plane, encoded like it (1e4, lat/lon order) |
| `octi` | provenance: `loom_rev`, `grid_m`, `seeds`, `stub_km`, `partition_sha256` (the file), `shared_sha256` and `national_trains_sha256` (the decompressed packs) |
| `fmt`, `build`, `n_*` | checked against the shared pack on load |
| `plane` | `lon-mercdeg`: every point is (lon, web-mercator y in degrees) |

octi is octilinear in web mercator, while the client draws lon/lat on an equirectangular
plane. Writing y as mercator degrees keeps the 45° legs exact on screen (100% of legs over 5 km).
The coastline ships in the asset on the same plane (`outline`), so the client draws it as
it is; rounding to 1e4 moves its points by at most 5.6 m. Points that are not on the mapping, such as throat ends, the 109
stations that are not skeleton nodes, and the 449 in-sections that differ from their section, go
through one transform: the nearest section within 0.05°, by fraction along that section's
schematic polyline, else the offset of the nearest mapped vertex. Each city sits on one of its
stations: the one at the city's own point (its main station), else the most central one.
Origins (out-map) take their city's point (`origin_pt`); the client assigns them by index.
The schematic has no ferry polylines (no drawn polyline spans the strait), so the client's
octi adapter swaps in empty `ferry` facts with the geometry.

## Numbers

The shipped asset: the 2026-12-06 build for the no-metro pack, reproduced byte for byte by
`build.sh` on 2026-12-12. Stitched from 8 tiles, `-g 21660`, best of 4 seeds, with
train-path joins. `build.sh` prints the stitch, export, survey and check numbers.

| | |
|---|---|
| sections on an octi line, count / km | 60.4% / 94.6% |
| collapsed to a node (short throat pieces), count / km | 39.6% / 5.4% |
| lost | 7 sections, 0 km (degenerate) |
| stations placed as octi nodes | 2,564 of 2,697; the rest by transform |
| detoured sections (schematic > 3 × geographic + 200 km) | **0** |
| schematic / geographic km | 1.15 |
| topology violations | 32 (sum of tiles) |
| neighbouring sections that do not meet | 0 |
| runs: 1–3 legs / along the real shape (60 of them one step aside) / octi's route / a point (ends under ~3 km apart) | 956 / 331 / 39 / 27 of 1,353 |
| junctions moved by rule 2, median / 90% / max | 11 / 24 / 65 km |
| survey: false crossings / breaks / displaced / reversed / squashed | 0 / 9 / 0 / 0 / 2 |
| survey: false overlaps, pairs / km | 39 / 310 |
| survey: wrong side of a line alongside, pairs / share of samples | 6 / 1.0% |
| survey: fidelity, mean / 90% distance from the real track after the local shift | 7.8 / 14.2 km |
| runtime | ~6 min, 0.7 GB |

"Collapsed" sections are a few hundred metres long (station throats, junction stubs);
trains cross them instantly. Double track drawn as one line is intended: one corridor, one line.

## Survey

`scripts/octi/survey.py shared.json national-trains.json atlas-v2-octi.json out.json` checks
every section against its real track and clusters the findings by area, weighted by
traffic. Run it after any layout change. It shares its geometry and its reality checks
with the export (`scripts/octi/octi_geom.py`), so the router and the survey measure the same
things:

- **crossing**: section pairs that cross in the schematic but not in reality;
- **overlap**: pairs drawn on top of each other for 3 km or more whose real tracks do not
  share a corridor;
- **side**: pairs that really run alongside each other but are drawn on the wrong side of
  each other for half of the stretch or more (plus the share of all side samples that are
  wrong, or drawn on one line);
- **flipped**, **stretched**, **squashed**, **displaced**: a section pointing the wrong
  way, drawn far too long or short, or far from where its neighbours moved;
- **break**: consecutive sections of a train route drawn apart;
- **fidelity** (one number for the map): the distance between the drawn and the real
  track once the local area shift is removed, per point at the same fraction of the
  section (mean, 90%) and per section as the Hausdorff distance, weighted by length.

## Known limits

- 88 tile seams. Connectors have a median of 17.6 km and a maximum of 73 km; 17 cross
  another edge. They are mostly invisible at the national view; not every seam has been
  inspected up close.
- 32 topology violations remain inside tiles, visible as occasional zigzags or a line
  passing a node it does not serve.
- 9 consecutive-section pairs on train paths are still further apart than in reality
  (joins refused because they would squash a real section into a point or make a group
  wider than 12 km).
- 39 false overlaps remain (310 km in all; many are a single lattice step, 5 km, where two
  lines leave a hub in the same octant) and 6 pairs on the wrong side.
- Two lines in one corridor are either one drawn line (real tracks within ~5 km) or two
  lines at least one lattice step apart; there is no thinner parallel offset.
- A feature smaller than the lattice (5.4 km) is a point: 27 runs (stubs whose ends are
  under ~3 km apart and four loops of 10 to 15 km at one station complex). Two sections of
  25 and 35 km that octi itself collapsed into a node stay collapsed.
- Junctions of one station complex are drawn at least one lattice step apart, so hubs are
  a little larger than in reality and lines can jog by one step next to them.
- The eastern network is dense at national zoom (fine grid).
- On the schematic the scale bar is only indicative (the plane is mercator-stretched and
  the layout is not to scale). The Hainan ferry is drawn as ordinary track, because its
  water-leg rule is geographic.
- The regional close-up layouts are not in the app ([history](history/octi-exploration.md#regional-layouts)).

The continuity pass (train-path joins and rule 1) closed broken lines and hooks such as this one:

| Before the continuity fix (broken line, hooks) | After |
|---|---|
| ![before](octi/ganshui-before.png) | ![after](octi/ganshui-after.png) |

Other screenshots: [app-origin.png](octi/app-origin.png) (the app in origin view on the schematic),
[stitched-zoom.png](octi/stitched-zoom.png) (tile seams up close: tile edges dashed, connectors red; `diag/render_zoom.py`),
[single-run.png](octi/single-run.png) (the single national run, see the history).
