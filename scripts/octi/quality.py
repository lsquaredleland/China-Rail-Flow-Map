"""Layout quality numbers of a stitched octi graph: total schematic km, longest edges, and
per-section detours (schematic km of a section's mapped pieces vs its geographic km).

usage: python3 -I quality.py graph.json mapping.json side.json [more side files...]
"""
import argparse, json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))   # -I leaves the script's directory out
from octi_geom import kmlen

DETOUR_RATIO, DETOUR_KM = 3, 200   # a detour: drawn > DETOUR_RATIO x geographic + DETOUR_KM
LONG_EDGE_KM = 500                 # edges longer than this are counted


def main(argv):
    ap = argparse.ArgumentParser(description='detours and edge lengths of a stitched octi graph')
    ap.add_argument('graph'); ap.add_argument('mapping'); ap.add_argument('side', nargs='+')
    a = ap.parse_args(argv)
    g = json.load(open(a.graph))['features']; mp = json.load(open(a.mapping))
    km = {}
    for p in a.side: km.update(json.load(open(p))['km'])
    E = [kmlen(g[fi]['geometry']['coordinates']) for fi, _ in mp['edges']]
    tot = sum(kmlen(f['geometry']['coordinates']) for f in g if f['geometry']['type'] == 'LineString')
    det = []; schem = 0; geo = 0
    for si, r in mp['sections'].items():
        if r['st'] != 'mapped': continue
        s = sum(E[k] * abs(b - a_) for k, a_, b, _ in r['p']); gk = km.get(si, 0)
        schem += s; geo += gk
        if s > DETOUR_RATIO * gk + DETOUR_KM: det.append((round(s), round(gk), si))
    det.sort(reverse=True)
    print(json.dumps({'total_km': round(tot), 'edges_over_500km': sum(1 for x in E if x > LONG_EDGE_KM), 'longest_edges_km': [round(x) for x in sorted(E)[-3:]],
                      'mapped_schematic_over_geo': round(schem / geo, 2), 'detoured_sections': len(det),
                      'detoured_extra_km': sum(s - DETOUR_RATIO * gk for s, gk, _ in det), 'worst_detours': det[:3]}))


if __name__ == '__main__':
    main(sys.argv[1:])
