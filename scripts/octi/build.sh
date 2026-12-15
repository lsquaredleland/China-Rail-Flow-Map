#!/bin/bash
# build.sh: rebuild the octi schematic asset web/public/assets/atlas-v2-octi.json.br from the
# checkout's packs (docs/OCTI.md). macOS only (detmalloc). About 7 minutes, 0.7 GB.
# Needs LOOM's octi in the work dir first: scripts/octi/build_loom.sh
#   1 partition  check the committed tile partition (partition.json) against the pack
#   2 tiles      per tile: convert.py -> best_of_seeds.sh (octi, SEEDS seeds) -> map_sections.py
#   3 stitch     stitch.py: one frame, octilinear connectors, short stubs joined
#   4 export     export_layout.py: the layout rules, the client asset
#   5 brotli     into web/public/assets
#   6 survey     survey.py: the layout against the real network (numbers printed)
#   7 checks     quality.py (detours), validate_lines.py (mapping vs octi's own lines)
# Outputs in the work dir have fixed names: tiles/<tile>.json|.side.json,
# out/tile_<tile>[_s<seed>].json|.map.json|.stats.json|.seeds.txt, out/stitched.json|.map.json,
# atlas-v2-octi.json, survey.json.
set -euo pipefail
. "$(dirname "$0")/env.sh"
[ -x "$OCTI" ] || { echo "no octi binary at $OCTI: run scripts/octi/build_loom.sh" >&2; exit 1; }
if [ -d "$W/src/.git" ] && [ "$(git -C "$W/src" rev-parse HEAD)" != "$LOOM_REV" ]; then
  echo "LOOM in $W/src is not at $LOOM_REV: run scripts/octi/build_loom.sh" >&2; exit 1
fi
decode_packs
build_detmalloc
py() { python3 -I "$SRC/$1" "${@:2}"; }

echo "== 1 partition"
py partition.py --check "$S" "$PART"
TILES=$(python3 -I -c "import json, sys; print(' '.join(t['name'] for t in json.load(open(sys.argv[1]))))" "$PART")

echo "== 2 tiles (grid $GRID_M m, best of $SEEDS seeds)"
SIDES=()
for t in $TILES; do
  py convert.py "$S" "$W/tiles/$t.json" "$W/tiles/$t.side.json" --partition "$PART" --tile "$t" \
    --tags --loops-as-node --split-parallel 2 --join-paths "$NT"
  "$SRC/best_of_seeds.sh" "tile_$t" "$W/tiles/$t.json" -g "$GRID_M"
  py map_sections.py "$W/out/tile_$t.json" "$W/tiles/$t.side.json" "$S" "$W/out/tile_$t.map.json" --quiet \
    > "$W/out/tile_$t.stats.json"
  SIDES+=("$W/tiles/$t.side.json")
done

echo "== 3 stitch"
py stitch.py --partition "$PART" --tiles "$W/tiles" --layouts "$W/out/tile" --stub-km "$STUB_KM" \
  --out "$W/out/stitched"

echo "== 4 export"
py export_layout.py "$S" "$NT" "$W/out/stitched.json" "$W/out/stitched.map.json" "$W/atlas-v2-octi.json" "${SIDES[@]}" \
  --out-map "$OUTMAP" --lengths "$LENGTHS" --outline "$OUTLINE" --partition "$PART" \
  --loom-rev "$LOOM_REV" --seeds "$SEEDS" --stub-km "$STUB_KM"

echo "== 5 brotli"
brotli -f -q 11 -o "$ROOT/web/public/assets/atlas-v2-octi.json.br" "$W/atlas-v2-octi.json"

echo "== 6 survey"
py survey.py "$S" "$NT" "$W/atlas-v2-octi.json" "$W/survey.json" --top 0

echo "== 7 checks"
py quality.py "$W/out/stitched.json" "$W/out/stitched.map.json" "${SIDES[@]}"
py validate_lines.py "$W/out/stitched.json" "$W/out/stitched.map.json" "$S"
echo "wrote web/public/assets/atlas-v2-octi.json.br"
