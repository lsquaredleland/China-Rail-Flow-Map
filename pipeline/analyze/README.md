# analyze-rs

The data-pack crate: timetable plus routed track geometry in, the atlas and
the v2 pack the web app fetches out. The recipe, inputs and gates are in
`docs/PIPELINE.md`; this file is only a map of the code.

## Library (`src/lib.rs`)

`lib.rs` has the module map in its header. In short: `timetable`
(schedule sources), `legs` / `chains` / `trainpath` (geometry per leg and per
train), `flows` / `entries` (the counting rules and national entry minutes),
`provenance` (the build block from this run's inputs), `model` (row types),
`country` (the `Country` seam; `China` forwards to `crfm-cn`). The pack
format is the `crfm-pack` crate (`pipeline/pack`), China's data the
`crfm-cn` crate (`pipeline/cn`).

## Binaries (`src/bin/`)

| Bin | Does |
|---|---|
| `atlas` | Sections, flows and per-train tables from the routed legs (v1 combined JSON) |
| `atlaspack` | Packs v1 into the v2 files in `web/public/assets` (`.json` / `.json.br`) |
| `starters` | The per-city starter files (`atlas-v2-starter-<city>.safetensors.br`, in the compact shared and flow-map formats) from the pack's shared and out-map files alone; `just starters` |
| `audit` | The gate: dropped chains 0, flow lost 0; `--pack-only` checks a committed pack (CI) |

Run from `pipeline/`: `cargo run --release -p analyze-rs --bin <name>`.
`secdiff` is `crfm-pack`'s bin (`pipeline/pack`).

The older analyzer (`analyze-rs` main, `chainfill`, `paths`, `legclass`,
`osm_export` and their own rail graph) is retired; what it did and which of
its outputs are now frozen inputs: `docs/history/older-analyzer.md`.
