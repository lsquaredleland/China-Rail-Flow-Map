"""The tile partition of the pack for stitched octi layouts.

usage: python3 -I partition.py --check shared.json partition.json
       python3 -I partition.py --keep prev.json shared.json out.json [--max N]
       python3 -I partition.py --fresh shared.json out.json [--max N]

The build reads the committed partition (scripts/octi/partition.json) and only checks it
(--check: every section's midpoint in exactly one tile, no tile more than KEEP_SLACK over
MAX_SECTIONS). Regenerate it only on purpose, since new cut lines move every tile's layout:
  --keep   reuse prev.json's cut lines (only the outer box follows the pack), so a small pack
           change leaves the other tiles' octi inputs, and so their layouts, as they were.
           Falls back to a fresh split when a kept tile would overflow.
  --fresh  disjoint rectangular tiling: recursive split of the longer side; the cut line is
           chosen among the QUANTILE_LO..QUANTILE_HI percent quantiles of section midpoints
           to cross as few sections as possible, with a mild preference for the middle.
"""
import argparse, json, math, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))   # -I leaves the script's directory out
from octi_geom import dec

MAX_SECTIONS = 1500    # sections per tile (by midpoint)
KEEP_SLACK = 1.1       # a kept (or checked) tile may hold this much over MAX_SECTIONS
PAD_DEG = 0.5          # the outer box: the network's bounding box plus this margin
QUANTILE_LO, QUANTILE_HI = 30, 70   # cut lines are tried at these percent quantiles of midpoints
MIDDLE_WEIGHT = 0.5    # score per percent away from the median, added to the sections crossed


class Pack:
    """The sections' bounding boxes and midpoints, and the outer box"""
    def __init__(self, path):
        d = json.load(open(path))
        secs = [dec(s['g']) for s in d['sections']]
        self.n = len(secs)
        self.box0 = [min(p[0] for q in secs for p in q) - PAD_DEG, min(p[1] for q in secs for p in q) - PAD_DEG,
                     max(p[0] for q in secs for p in q) + PAD_DEG, max(p[1] for q in secs for p in q) + PAD_DEG]
        self.info = [(min(p[0] for p in q), min(p[1] for p in q), max(p[0] for p in q), max(p[1] for p in q),
                      q[len(q) // 2]) for q in secs]

    def inside(self, i, b):
        m = self.info[i][4]; return b[0] <= m[0] < b[2] and b[1] <= m[1] < b[3]


def split(pk, N, b, ids, name):
    if len(ids) <= N: return [(name, b, len(ids))]
    info = pk.info
    w = (b[2] - b[0]) * math.cos(math.radians((b[1] + b[3]) / 2)); h = b[3] - b[1]
    ax = 0 if w >= h else 1
    ms = sorted(info[i][4][ax] for i in ids)
    best = None
    for qi in range(QUANTILE_LO, QUANTILE_HI + 1):
        c = round(ms[int(len(ms) * qi / 100)], 2)
        cross = sum(1 for i in ids if info[i][ax] < c < info[i][ax + 2])
        score = cross + abs(qi - 50) * MIDDLE_WEIGHT
        if best is None or score < best[0]: best = (score, c, cross)
    _, c, cross = best
    b1 = list(b); b2 = list(b); b1[ax + 2] = c; b2[ax] = c
    i1 = [i for i in ids if info[i][4][ax] < c]; i2 = [i for i in ids if info[i][4][ax] >= c]
    print(name, 'split', 'lon' if ax == 0 else 'lat', c, 'crossing', cross, len(i1), len(i2), file=sys.stderr)
    return split(pk, N, b1, i1, name + 'a') + split(pk, N, b2, i2, name + 'b')


def kept(pk, N, prev):
    """prev's tiles with this pack's outer box and section counts, or None if one overflows"""
    old = json.load(open(prev)); ob = [min(t['bbox'][0] for t in old), min(t['bbox'][1] for t in old),
                                       max(t['bbox'][2] for t in old), max(t['bbox'][3] for t in old)]
    tiles = []
    for t in old:
        b = [pk.box0[j] if t['bbox'][j] == ob[j] else t['bbox'][j] for j in range(4)]
        tiles.append((t['name'], b, sum(1 for i in range(pk.n) if pk.inside(i, b))))
    if sum(n for *_, n in tiles) != pk.n or max(n for *_, n in tiles) > N * KEEP_SLACK: return None
    print('kept the cut lines of', prev, file=sys.stderr)
    return tiles


def check(pk, N, path):
    """errors of the partition at path against the pack ([] when it fits)"""
    tiles = json.load(open(path)); err = []
    for i in range(pk.n):
        k = sum(1 for t in tiles if pk.inside(i, t['bbox']))
        if k != 1: err.append('section %d: midpoint in %d tiles' % (i, k))
    for t in tiles:
        n = sum(1 for i in range(pk.n) if pk.inside(i, t['bbox']))
        if n > N * KEEP_SLACK: err.append('tile %s: %d sections' % (t['name'], n))
    return err


def main(argv):
    ap = argparse.ArgumentParser(description='the tile partition for stitched octi layouts')
    mode = ap.add_mutually_exclusive_group(required=True)
    mode.add_argument('--check', action='store_true', help='check the partition (second path) against the pack')
    mode.add_argument('--keep', metavar='PREV', help='reuse the cut lines of PREV')
    mode.add_argument('--fresh', action='store_true', help='new cut lines')
    ap.add_argument('pack'); ap.add_argument('partition')
    ap.add_argument('--max', type=int, default=MAX_SECTIONS, help='sections per tile')
    a = ap.parse_args(argv)
    pk = Pack(a.pack)
    if a.check:
        err = check(pk, a.max, a.partition)
        for e in err[:20]: print(e, file=sys.stderr)
        if err:
            print('%s does not fit the pack (%d problems); regenerate it on purpose: partition.py --keep %s %s %s'
                  % (a.partition, len(err), a.partition, a.pack, a.partition), file=sys.stderr)
            return 1
        print('partition ok:', a.partition, file=sys.stderr)
        return 0
    tiles = (a.keep and kept(pk, a.max, a.keep)) or split(pk, a.max, pk.box0, list(range(pk.n)), 't')
    json.dump([{'name': n, 'bbox': b, 'sections_by_mid': k} for n, b, k in tiles], open(a.partition, 'w'), indent=1)
    for t in tiles: print(t, file=sys.stderr)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
