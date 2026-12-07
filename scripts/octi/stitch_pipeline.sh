#!/bin/bash
# stitch_pipeline.sh [grid_m=21660] [K=4] [stub_km=60] [tag=st3]
# The stitched national octi layout with a per-section mapping (see docs/OCTI.md):
#   partition.py (8 disjoint tiles of ~1500 sections)
#   -> per tile: convert2 --partition/--tile (sections cut at tile edges, shared 'cut' nodes)
#      --join-paths (section ends that national trains run between become one node)
#      + best of K detmalloc seeds + map_sections
#   -> stitch.py (one web-mercator frame, octilinear connectors, short stubs joined)
#   -> quality.py + validate_lines.py
set -e
. "$(dirname "$0")/env.sh"
g=${1:-21660}; K=${2:-4}; J=${3:-60}; tag=${4:-st3}
# the partition is redone whenever the shared pack is newer, keeping the previous cut lines
# (partition.py --keep) so a small pack change does not move every tile's layout
P=$W/tiles/part1500.json
if [ ! $P -nt $S ]; then
  [ -f $P ] && KEEP="--keep $P.prev" && cp $P $P.prev
  python3 -I $SRC/partition.py $S $P 1500 $KEEP
fi
$SRC/run_tiles.sh $W/tiles/part1500.json $g $K $tag
python3 -I $SRC/stitch.py $W/tiles/part1500.json $tag $S $W/out/stitch_${tag}_j$J $J
python3 -I $SRC/quality.py $W/out/stitch_${tag}_j$J.json $W/out/stitch_${tag}_j$J.map.json $W/tiles/t*.side.json
python3 -I $SRC/validate_lines.py $W/out/stitch_${tag}_j$J.json $W/out/stitch_${tag}_j$J.map.json $S
