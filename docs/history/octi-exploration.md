# Octi schematic: exploration history

How the shipped octi pipeline (`docs/OCTI.md`) came to be. Nothing here is needed to
rebuild the asset; it records what was tried and why it was dropped. The research work dir
was `output/octi-spike/` (local, git-ignored); the plan notes lived in
`.omc/plans/skins-speed-angular.md` (also git-ignored). The decisions from both are copied
into `docs/OCTI.md`.

## Spike verdict (2026-11-18): not viable

The first spike ran LOOM's `octi` directly on the pack's section graph, as a possible source
for the angular-geometry skin. The verdict was "not viable":

- GPL-3.0.
- Builds with `brew install cmake glpk` plus `-DCMAKE_POLICY_VERSION_MINIMUM=3.5`.
- Speed: a region (719 sections) took 11 s; eastern China (5,751 sections) 4 to 10 min and
  up to 9.8 GB; the national network (9,028 sections) timed out at 20 min.
- It appeared to drop about 54% of sections (short ones and parallel duplicates).
- Ids are not preserved; a one-line-per-section workaround mapped the survivors back.
- Not deterministic: about 75% of vertex positions matched between runs, and the topology
  differed structurally.

The angular skin went ahead with per-section simplify and snap instead.

The "54%" was later explained: it counted edges, and was octi merging degree-2 chains and
parallel tracks before drawing. With the chain tags (`convert.py --tags`) all of it is mapped
back; the sections that remain "collapsed" are a few hundred metres long. The determinism
problem was solved by `detmalloc` (octi's output depends on heap addresses).

## Reversal (2026-11-22)

The owner reversed the verdict after seeing a stitched demo: 8 tiles at `-g 21660`, train-path
joins and a continuity pass, shipped to preview as `atlas-v2-octi.json.br` (PR #163). The
regional close-up swap was not done; the owner wanted it in the style of the research viewer,
to be asked about after review.

## Single national run vs stitched tiles

Before tiling, one octi run over the whole network at a coarser grid was the candidate.

| Single national run (detours) | Stitched from 8 tiles (shipped) |
|---|---|
| ![single run](../octi/single-run.png) | ![stitched](../octi/stitched.png) |

| | single national run (`-g 43320`, best of 6) | stitched (Nov 2026 build) |
|---|---|---|
| sections on an octi line, count / km | 72.1% / 94.4% | 60.3% / 94.6% |
| collapsed to a node, count / km | 27.8% / 5.6% | 39.6% / 5.4% |
| lost | 12 sections, 0 km (degenerate) | 7 sections, 0 km |
| stations placed by octi | 2,672 of 2,694 | 2,565 as octi nodes |
| detoured sections (schematic > 3 x geographic + 200 km) | 22 (+8,545 km) | 0 |
| schematic / geographic km | 1.42 | 1.14 |
| topology violations | 190 | 32 (sum of tiles) |
| runtime | 27 min (6 seeds, 2 parallel) | ~7 min, 0.7 GB |

What the layout rules (export_layout.py) fix, measured on the Nov 2026 build: octi's own
stitched drawing had 601 train-path breaks; survey false crossings / breaks / displaced /
reversed / squashed 36 / 80 / 8 / 2 / 2; false overlaps 233 pairs, 4,854 km; wrong side 76
pairs, 7.9% of samples; fidelity 19.3 / 37.6 km (mean / 90%). After the rules: 9 breaks,
0 / 9 / 0 / 0 / 2, 39 pairs and 324 km, 6 pairs and 1.0%, 7.9 / 14.4 km.

`--geo-pen` and `--obstacles` were tried on the single national run. Neither removed the
detours, and `--geo-pen` needed 10 GB. Tiling is what makes the finer grid affordable; the
finer grid is what removes the detours.

## Fresh cut lines vs kept cut lines (2026-12-06)

After the metro removal (one section fewer) a fresh partition shifted the cut lines by up to
0.08 degrees and brought back a false crossing at 邢台 (Xingtai). Keeping the previous cut
lines (`partition.py --keep`) reproduced the previous survey. That is why the partition is now
committed (`scripts/octi/partition.json`) and regenerated only on purpose.

## Regional layouts

Separate octi layouts of Beijing-Tianjin-Hebei, the Yangtze delta and the Pearl River delta are
cleaner at close zoom. The research viewer swapped them in above about 3x zoom; they are
independent layouts, so a swap redraws rather than refines. They are not in the app.
