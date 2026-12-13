#!/bin/bash
# best_of_seeds.sh <name> <input.json> [octi flags...]   -> $W/out/<name>.json (+ .seeds.txt)
# Runs octi SEEDS times (env.sh) with detmalloc seeds 1..SEEDS, SEED_JOBS at a time, each
# reproducible, and keeps the best run (pick_seed.py: octi's score plus a charge for winding
# edges). Fails when every seed failed. Prints "<name> best seed <k>".
set -euo pipefail
. "$(dirname "$0")/env.sh"
name=$1; in=$2; shift 2
# a failed seed is not fatal here (run.sh logs it); pick_seed.py fails when all of them did
seq 1 "$SEEDS" | xargs -P "$SEED_JOBS" -I{} env OCTI_DET=1 DETMALLOC_SEED={} \
  "$SRC/run.sh" "${name}_s{}" "$RUN_TIMEOUT_S" "$in" --write-stats "$@" > /dev/null || true
python3 -I "$SRC/pick_seed.py" "$W/out/$name" "$SEEDS"
