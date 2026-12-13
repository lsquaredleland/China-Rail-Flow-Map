#!/bin/bash
# Fetch and build LOOM's octi (and topo/loom/transitmap) at the pinned commit (env.sh: LOOM_REV)
# into the work dir (env.sh: W, default output/octi of the main checkout, git-ignored).
# LOOM is GPL-3.0: it is run as an external offline tool and never linked into or
# committed to this repo. Its output (layout data) is what we keep.
# usage: scripts/octi/build_loom.sh        needs: brew install cmake glpk boost
set -euo pipefail
. "$(dirname "$0")/env.sh"
if [ ! -d "$W/src/.git" ]; then
  git clone -q https://github.com/ad-freiburg/loom.git "$W/src"
fi
git -C "$W/src" fetch -q origin
git -C "$W/src" checkout -q "$LOOM_REV"
git -C "$W/src" submodule update -q --init --recursive
mkdir -p "$W/build"
cmake -S "$W/src" -B "$W/build" -DCMAKE_POLICY_VERSION_MINIMUM=3.5 \
  -DCMAKE_BUILD_TYPE=Release -DCMAKE_PREFIX_PATH=/opt/homebrew >/dev/null
make -C "$W/build" -j"$(sysctl -n hw.ncpu 2>/dev/null || nproc)" octi topo loom transitmap
echo "built: $W/build/octi"
