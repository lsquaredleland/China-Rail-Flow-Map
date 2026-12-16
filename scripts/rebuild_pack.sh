#!/bin/bash
# Usage: scripts/rebuild_pack.sh <out_dir> [--audit | --audit-only]
# Rebuilds the live pack into <out_dir> with the shipped recipe (docs/PIPELINE.md
# step 5): corridor-router -> atlas -> atlaspack -> starters, then optionally the full audit
# with the goldens. --audit-only re-audits a pack already in <out_dir> (copy
# *.br there first; it reads the router outputs in <out_dir>/router, or R=<dir>).
# Inputs: the committed data/ (station tables, the frozen router baseline in
# data/baseline, the timetable export in data/timetables, stored as *.br) plus
# the inputs pinned in data/INPUTS.sha256 (the OSM extract), checked first.
# The router runs into <out_dir>/router; pass R=<dir> to reuse the outputs of
# an earlier corridor-router run instead. Compare the result with
# `node scripts/cmp_pack.mjs web/public/assets <out_dir>`.
set -euo pipefail
OUT=$(mkdir -p "$1" && cd "$1" && pwd)
MODE=${2:-}
ROOT=$(cd "$(dirname "$0")/.." && pwd)
# Every uncommitted input, pinned by sha256: stop before building on any mismatch.
while read -r sum path; do
  case "$sum" in '' | '#'*) continue ;; esac
  if [ ! -f "$ROOT/$path" ] || [ "$(shasum -a 256 "$ROOT/$path" | cut -d' ' -f1)" != "$sum" ]; then
    echo "missing or changed input: $path (data/INPUTS.sha256)" >&2
    exit 1
  fi
done < "$ROOT/data/INPUTS.sha256"
D=$ROOT/data
X=$D/timetables/train-exports-2026-10-25
export CRFM_DATA_DIR=$D
export CRFM_OUTPUT_DIR=$OUT
export CRFM_OSM_PATH=$D/osm/china-rail.osm
export ATLAS_OVERRIDES=$D/leg_overrides.json
# The loaders read <name>.br when only that is committed.
export CRFM_SCHEDULE=$X/trains-all.json
export CRFM_SCHEDULE_SUPPLEMENTS=$X/train-operating-days.json
cd "$ROOT/pipeline"
cargo build --locked --release -q
if [ "$MODE" != "--audit-only" ] && [ -z "${R:-}" ]; then
  R=$OUT/router
  target/release/corridor-router --data "$D" --files "$X" --osm "$CRFM_OSM_PATH" --out "$R" \
    --station-fixes "$D/station_fixes.json" --config router/recipe.toml > "$OUT/router.log" 2>&1
fi
R=${R:-$OUT/router}
export ATLAS_LEG_PATHS=$R/leg_paths.json
export ATLAS_PAIR_PATHS=$D/pair_path_fixes.json,$R/pair_paths_canonical.json
cd analyze
if [ "$MODE" != "--audit-only" ]; then
  ATLAS_OUT=$OUT/china-flow-atlas-data.json ../target/release/atlas > "$OUT/atlas.log" 2>&1
  ../target/release/atlaspack --in "$OUT/china-flow-atlas-data.json" --out-dir "$OUT" > "$OUT/pack.log" 2>&1
  # The starter files come from the pack files alone (docs/PACK_FORMAT.md "Starter files").
  ../target/release/starters --pack "$OUT" > "$OUT/starters.log" 2>&1
fi
if [ "$MODE" = "--audit" ] || [ "$MODE" = "--audit-only" ]; then
  if AUDIT_PACK_DIR=$OUT ../target/release/audit --goldens "$ROOT/pipeline/goldens.json" > "$OUT/audit.log" 2>&1; then
    echo "audit PASS"
  else
    echo "audit FAIL"; tail -20 "$OUT/audit.log"; exit 1
  fi
fi
echo "built $OUT"
