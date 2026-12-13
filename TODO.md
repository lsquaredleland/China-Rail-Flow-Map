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

## Needs an owner decision

- Branch protection on `main` (required checks, squash only).
- `scripts/rebuild_pack.sh` reading the committed `data/` instead of the
  untracked `staging/inputs/data` copy.
- `data/README.md`, and deleting or archiving the six data files nothing reads
  (`bad_stations.json`, `china.poly`, `pairs_c.json`, `probes.txt`,
  `station_candidates.tsv`, `want_names.txt`).
- Moving the remaining client-side facts into the pipeline (`docs/THIN_CLIENT.md`):
  a ferry flag per section, section lengths, km always present. A pack swap.
- Em dashes inside on-screen text.
- Whether to stop committing `atlas-v2-*-tables.json.br` (used by tests and tools
  only; about 4 MB per pack rebuild in git history).

## Follow-ups

- **Make `outline` deterministic.** Three runs on the same PBF gave 391 / 390 /
  388 rings (HashMap order when chaining ways into rings,
  `pipeline/outline/src/main.rs`). Sort before chaining.
- **`build_loom.sh` on this machine:** `output/octi/build` links to an old
  `output/octi-spike` build whose CMake cache points at a different source tree.
