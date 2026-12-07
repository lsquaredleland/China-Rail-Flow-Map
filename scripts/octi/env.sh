# Sourced by the octi scripts. SRC = this directory (committed code); W = work dir
# (git-ignored: LOOM build, inputs, octi outputs); S = the decoded shared pack.
SRC=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(cd "$SRC/../.." && pwd)
# default work dir: output/octi of the main checkout (shared by its worktrees)
MAIN=$(cd "$(git -C "$SRC" rev-parse --path-format=absolute --git-common-dir)/.." && pwd)
export OCTI_WORK=${OCTI_WORK:-$MAIN/output/octi}
W=$OCTI_WORK; S=$W/shared.json
mkdir -p "$W/out" "$W/tiles"
# Decoded copies of the checkout's packs. Each follows its pack: rewritten (with a new
# mtime) only when the pack changed, so caches derived from them (the tile partition)
# can compare against them. NT = the national trains (convert2 --join-paths).
NT=$W/national-trains.json
for pair in "$S:atlas-v2-shared" "$NT:atlas-v2-national-trains"; do
  f=${pair%%:*}
  brotli -dc "$ROOT/web/public/assets/${pair#*:}.json.br" > "$f.$$"
  if cmp -s "$f.$$" "$f"; then rm "$f.$$"; else mv "$f.$$" "$f"; fi
done
[ -f "$W/detmalloc.dylib" ] || clang -O2 -dynamiclib -o "$W/detmalloc.dylib" "$SRC/detmalloc/detmalloc.c"
