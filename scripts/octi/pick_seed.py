"""Pick the best of a tile's octi runs (one per detmalloc seed).

usage: python3 -I pick_seed.py <prefix> <K>
  reads  <prefix>_s1.json .. <prefix>_s<K>.json   (octi output with --write-stats)
  writes <prefix>.seeds.txt   one row per seed: score, topology violations, seed, winding edges
         <prefix>.json        a copy of the best run
  prints "<name> best seed <k>"; exits 1 when every seed failed.

Score: octi's total score, plus WINDING_COST per winding edge (drawn longer than WINDING_KM
and more than WINDING_RATIO x the straight line between its ends, i.e. an octi detour).
WINDING_COST equals octi's cost of one topology violation. A run that cannot be read
(timeout, crash) scores FAILED.
"""
import argparse, json, os, shutil, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))   # -I leaves the script's directory out
from octi_geom import gkm

WINDING_KM = 150        # a winding edge is drawn longer than this ...
WINDING_RATIO = 3       # ... and more than this x the straight line between its ends
WINDING_COST = 100000   # octi's score for one topology violation
FAILED = 1e18           # the score of a run that cannot be read


def score(path, seed):
    """(score, violations, seed, winding edges) of one run"""
    try:
        j = json.load(open(path)); d = j['properties']['statistics']['scores']; wind = 0
        for f in j['features']:
            c = f['geometry']['coordinates']
            if f['geometry']['type'] != 'LineString': continue
            L = sum(gkm(c[i], c[i + 1]) for i in range(len(c) - 1))
            if L > WINDING_KM and L > WINDING_RATIO * gkm(c[0], c[-1]): wind += 1
        return (d['total-score'] + WINDING_COST * wind, d['topo-violations'], seed, wind)
    except Exception:
        return (FAILED, -1, seed, -1)


def main(argv):
    ap = argparse.ArgumentParser(description='keep the best of a tile\'s seeded octi runs')
    ap.add_argument('prefix'); ap.add_argument('k', type=int)
    a = ap.parse_args(argv)
    rows = [score('%s_s%d.json' % (a.prefix, s), s) for s in range(1, a.k + 1)]
    lines = [' '.join(str(x) for x in r) for r in rows]
    with open(a.prefix + '.seeds.txt', 'w') as f: f.write(''.join(l + '\n' for l in lines))
    # lowest score; ties go to the row that sorts first as text (as `sort -g` did)
    best = min(zip(rows, lines), key=lambda rl: (rl[0][0], rl[1]))[0]
    name = os.path.basename(a.prefix)
    if best[0] >= FAILED:
        print('%s: every seed failed' % name, file=sys.stderr); return 1
    shutil.copyfile('%s_s%d.json' % (a.prefix, best[2]), a.prefix + '.json')
    print('%s best seed %d' % (name, best[2]))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
