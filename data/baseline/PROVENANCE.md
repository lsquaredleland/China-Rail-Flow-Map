# Frozen router baseline

The production geometry `corridor-router` improves on (`[baseline] source =
"frozen"` in `pipeline/router/recipe.toml`; `pipeline/router/src/baseline.rs`).
Frozen on 2026-12-14 (docs/DECISIONS.md, 2026-12-13; docs/STATION_MATCHING.md
PR 2). Curated data from now on: no code in the tree regenerates it exactly,
and it is never edited by hand.

| Part | Files | Pairs (distances / paths) |
|---|---|---|
| `national/` | `pair_distances.json.br`, `pair_paths.json.br` | 11,497 / 11,474 |
| `cs/` | `pair_distances.json.br`, `pair_paths.json.br` | 2,479 / 2,445 |

The router reads `national` before `cs` (the recipe's `parts`): every
distance record is kept, and for paths the first record of a pair wins.

## What was done to the originals

Each file is the analyzer output below with only the fields the router reads
kept, records in their original order, written as compact JSON
(`{"pairs": [...]}`) and compressed with `brotli -q 11 -w 24` (brotli 1.2.1).
Values are unchanged (checked record by record on export); no pair was
dropped, since `Graph::mark_prod` uses every segment.

- `pair_distances.json`: `from`, `to`, `chord_km`, `track_km`, `status`,
  `gap_km`. Dropped: `ratio`, `flags`, `classes`, `uses`, `fastest_leg_min`,
  `chain_min`, `chain_train`, `chain_via`, `prev_status`, the top-level `about`.
- `pair_paths.json`: `from`, `to`, `status`, `segments`. Dropped: `track_km`,
  `gap_km`, `chain_via`, the top-level `about` and `generated_from`.

| File | Original (`data/derived/`) sha256 | Slimmed plain JSON sha256 |
|---|---|---|
| `national/pair_distances` | `2c9b0df557b5c80bf44dd54f39ab8d86be61f68fa6118633715bd7491a951fbf` (`pair_distances.json`, 3,412,864 B) | `d4538c387c8a3d6cb9dcc6c45cc5cc25ba37ab56a35ef7be947755e126f796c9` |
| `national/pair_paths` | `728326a2957cf12acf072ebcb27a14d0e63e0adcbad5f8414ab59964ca92274a` (`pair_paths.json`, 54,714,426 B) | `69f7bd63266c697d6a90e4ea9437405f3ba68c51857adc0eaba9d18c532622ab` |
| `cs/pair_distances` | `38217de75ce4afa114725984e195b309fec4bf03eb84608e39c3a903e90c8d02` (`cs_out/pair_distances.json`, 728,242 B) | `300082530e142d913dd436e1a0f296e3e96129e9c766032b108541e558947db3` |
| `cs/pair_paths` | `a2c53a6f852e1a11a6009534fd4c6f8167755daa996c5ad2b016353d483d8ab1` (`cs_out/pair_paths.json`, 6,964,647 B) | `33161aeec62ae3d752dd855f7ca9f9f1fd8d48e5da45f8eac25597749e92867f` |

## How the originals were made (2026-10-22, docs/PIPELINE.md §3 steps 3 and 4)

- **OSM:** `data/osm/china-rail.osm`, sha256
  `7c3b18609128c4aaa5b72004a6b273a72ded2d62bec53ccf7af2a51bb3316cb7`
  (pinned in `data/INPUTS.sha256`).
- **Timetables:** the 12306 snapshots in `data/raw/` (not in git): national
  trunk `stops.jsonl` of Wed 2026-10-21 (`national`), intercity
  `stops_cs.jsonl` of Wed 2026-10-28 (`cs`).
- **The analyzer:** `analyze-rs` (`pipeline/analyze/src/main.rs`) resolved the
  stations and routed every consecutive stop pair (`--route`: A* over its own
  rail graph, `pipeline/analyze/src/graph.rs`); `chainfill` added the
  `via_chain` distances; `paths` reconstructed the geometry. The intercity
  part is the same chain run with `--stops-in data/raw/stops_cs.jsonl --date
  2026-10-28 --out-dir data/derived/cs_out`.
- **`generated_from`** (in both `pair_paths.json`): "pair_distances.json +
  china-rail.osm graph (A* / Dijkstra frontier reconstruction)".
- **`about`** (`pair_distances.json`, abridged): track-accurate distances for
  every unique consecutive stop pair of the 2026-10-21 harvest; statuses `ok`,
  `ferry`, `bridged` (gap up to 10 km, `gap_km`), `flagged`, `unroutable` /
  `snap_fail`, `via_chain` (summed over the fastest stopping service's
  sub-pairs; `prev_status` kept the earlier status).
- **`about`** (`pair_paths.json`): segments are OSM node-id sequences along
  `railway=rail` ways in travel direction; bridged pairs have two segments
  with unmapped track between them; flagged / unroutable / snap_fail pairs
  have no segments.
