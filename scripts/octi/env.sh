# shellcheck shell=bash
# shellcheck disable=SC2034  # the variables are read by the scripts that source this file
# Sourced by the octi scripts: paths and build parameters, no side effects beyond mkdir.
# SRC = this directory (committed code); W = work dir (git-ignored: LOOM build, decoded packs,
# octi outputs); S / NT / LENGTHS = the decoded shared pack / national trains / lengths (see decode_packs).
SRC=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(cd "$SRC/../.." && pwd)
# default work dir: output/octi of the main checkout (shared by its worktrees)
MAIN=$(cd "$(git -C "$SRC" rev-parse --path-format=absolute --git-common-dir)/.." && pwd)
export OCTI_WORK=${OCTI_WORK:-$MAIN/output/octi}
W=$OCTI_WORK
mkdir -p "$W/out" "$W/tiles"

# --- build parameters (the asset records them in its `octi` provenance)
LOOM_REV=1e4757838104d1e4d22186c9b77d5fc4b98681a0   # LOOM commit (2026-07-24)
SEEDS=4             # octi runs per tile, detmalloc seeds 1..SEEDS; the best is kept (pick_seed.py)
SEED_JOBS=2         # of those, run this many at a time
RUN_TIMEOUT_S=1500  # one octi run is killed after this
STUB_KM=60          # stitch.py: stub + connector + stub become one edge when both stubs are this short
PART=$SRC/partition.json   # the committed tile partition (partition.py)
# octi's grid cell in web-mercator metres: one value, octi_geom.GRID_M
GRID_M=$(python3 -I -c "import sys; sys.path.insert(0, sys.argv[1]); from octi_geom import GRID_M; print(GRID_M)" "$SRC")

S=$W/shared.json; NT=$W/national-trains.json; OUTMAP=$W/out-map.json; LENGTHS=$W/lengths.json
OUTLINE=$W/china-outline.json
OCTI=${OCTI:-$W/build/octi}
DETMALLOC=$W/detmalloc.dylib

# Decode the checkout's packs into the work dir (called once per build by build.sh).
decode_packs() {
  local pair f
  for pair in "$S:atlas-v2-shared" "$NT:atlas-v2-national-trains" "$OUTMAP:atlas-v2-out-map" "$LENGTHS:atlas-v2-lengths" \
    "$OUTLINE:china-outline"; do
    f=${pair%%:*}
    brotli -dc "$ROOT/web/public/assets/${pair#*:}.json.br" > "$f"
  done
}

# The deterministic allocator octi runs under (run.sh), rebuilt when its source is newer.
build_detmalloc() {
  if [ ! -f "$DETMALLOC" ] || [ "$SRC/detmalloc/detmalloc.c" -nt "$DETMALLOC" ]; then
    clang -O2 -dynamiclib -o "$DETMALLOC" "$SRC/detmalloc/detmalloc.c"
  fi
}
