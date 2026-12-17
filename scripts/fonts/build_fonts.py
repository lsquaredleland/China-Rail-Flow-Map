"""Build the self-hosted web fonts: subset woff2 files holding only the
characters the site can show, plus the @font-face stylesheet that names them.

    just fonts

Inputs: the pinned upstream fonts (SOURCES, fetched into output/fonts and
checked by SHA-256), the data pack (web/public/assets/*.json.br) and the UI
source (web/src, web/index.template.html). Outputs (generated, never edit by
hand): web/public/fonts/<name>.<hash8>.woff2, the licence files beside them,
and web/src/styles/fonts.css.

Characters: every character in the pack's JSON and the UI source (string
escapes included), plus Basic Latin, Latin-1 and General Punctuation so
numbers, dates and the English copy never miss. A character outside the
subset falls through the font stack to the system's own face, as before.

The CJK face is split in four by unicode-range: "core" (the UI and the
per-origin map files, what the first map draws), "stations" (the names of the
origin cities' own stations), "tables" (every other place the departures and
arrivals tables list) and "rest" (every other station name). The browser
fetches a file only when the page shows one of its characters, so an opening
screen never pays for "rest".

Weights: Inter is variable (wght 400..800, opsz fixed at its default), one
file for every weight the CSS asks for. Noto Sans SC is variable over
400..700, the span of the weights the Google Fonts link asked for (400,
500, 700). Google served those three as separate files and the browser
drew 600 and 800 with the nearest one; now 600 is a true 600 and 800
clamps to 700.
"""

from __future__ import annotations

import hashlib
import json
import re
import sys
import urllib.request
from pathlib import Path

import brotli
from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

ROOT = Path(__file__).resolve().parents[2]
WEB = ROOT / "web"
CACHE = ROOT / "output" / "fonts"
OUT = WEB / "public" / "fonts"
CSS = WEB / "src" / "styles" / "fonts.css"

GF = "https://raw.githubusercontent.com/google/fonts/99c71a05dd6b9e1224bd42d3ecef52ad91f72f65/ofl"
# name -> url, at one google/fonts commit; all SIL OFL 1.1. Each file's
# SHA-256 is pinned in sources.sha256.
SOURCES = {
    "inter": f"{GF}/inter/Inter%5Bopsz,wght%5D.ttf",
    "inter-ofl": f"{GF}/inter/OFL.txt",
    "noto": f"{GF}/notosanssc/NotoSansSC%5Bwght%5D.ttf",
    "noto-ofl": f"{GF}/notosanssc/OFL.txt",
    "stm": f"{GF}/sharetechmono/ShareTechMono-Regular.ttf",
    "stm-ofl": f"{GF}/sharetechmono/OFL.txt",
}
# The woff2 files this script writes (any older hash of them is removed first;
# other files in web/public/fonts are left alone).
OWN_WOFF2 = ("inter-var.*.woff2", "noto-sc-*.*.woff2", "share-tech-mono.*.woff2")
PINS = Path(__file__).with_name("sources.sha256")

# Files whose characters the first screen can draw (the per-origin maps carry
# the origin names; the shared file every station's).
CORE_PACK = ("atlas-v2-out-map.json.br", "atlas-v2-in-map.json.br")
BASE_RANGES = [(0x20, 0x7E), (0xA0, 0xFF), (0x2000, 0x206F)]


def is_cjk(cp: int) -> bool:
    return 0x2E80 <= cp <= 0x9FFF or 0xF900 <= cp <= 0xFAFF or 0xFF00 <= cp <= 0xFFEF or 0x20000 <= cp <= 0x3FFFF


def fetch(name: str) -> Path:
    url = SOURCES[name]
    pins = dict(line.split()[::-1] for line in PINS.read_text().splitlines() if line.strip())
    path = CACHE / (name + Path(url).suffix)
    if not path.exists():
        CACHE.mkdir(parents=True, exist_ok=True)
        with urllib.request.urlopen(url) as r:
            path.write_bytes(r.read())
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    if name not in pins:
        sys.exit(f"unpinned source {name}: sha256 {digest}; pin it in {PINS} after checking the file")
    if pins[name] != digest:
        sys.exit(f"{path}: sha256 {digest}, pinned {pins[name]} ({PINS})")
    return path


ESC = re.compile(r"\\u\{([0-9a-fA-F]+)\}|\\u([0-9a-fA-F]{4})")


def chars_of(text: str) -> set[int]:
    cps = {ord(c) for c in text}
    for m in ESC.finditer(text):
        cps.add(int(m.group(1) or m.group(2), 16))
    return cps


def gather() -> tuple[set[int], set[int]]:
    """(core, all): code points the first screen and the whole site can show."""
    ui: set[int] = set()
    for p in sorted((WEB / "src").rglob("*")):
        if p.suffix in (".ts", ".tsx", ".css") and p != CSS:
            ui |= chars_of(p.read_text("utf8"))
    ui |= chars_of((WEB / "index.template.html").read_text("utf8"))
    core, rest = set(ui), set()
    for p in sorted((WEB / "public" / "assets").glob("*.json.br")):
        cps = chars_of(brotli.decompress(p.read_bytes()).decode("utf8"))
        (core if p.name in CORE_PACK else rest).update(cps)
    for lo, hi in BASE_RANGES:
        core |= set(range(lo, hi + 1))
    every = {c for c in core | rest if c >= 0x20}
    return {c for c in core if c >= 0x20}, every


def table_chars() -> tuple[set[int], set[int]]:
    """(the origin cities' own station names, every name the departures and
    arrivals tables list): what the table under the map can show."""

    def pack(name: str) -> dict:
        return json.loads(brotli.decompress((WEB / "public" / "assets" / f"atlas-v2-{name}.json.br").read_bytes()))

    origins = {o["zh"] for o in pack("out-map")["origins"]}
    shared = pack("shared")
    stations, cities = shared["station_table"], shared["city_table"]
    own = {s["zh"] for s in stations if "city" in s and cities[s["city"]]["zh"] in origins}
    # Row layouts: web/src/lib/pack/columns.ts (DEP fromSta, toSta, toCity; ARR arrSta, fromSta, fromCity).
    rows = [(d[1], d[3], d[4]) for o in pack("out-tables")["origins"] for d in o["deps"]]
    rows += [(a[4], a[1], a[2]) for o in pack("in-tables")["origins"] for a in o["arrs"]]
    ends = {(far, city) for _, far, city in rows}
    # A few rows board at a station the pack gives no origin city (密云北).
    own |= {stations[here]["zh"] for here, _, _ in rows}
    if not own or not ends:
        sys.exit("the pack lists no origin stations or no table rows")
    listed = {n for st, city in ends for n in (stations[st]["zh"], cities[city]["zh"])}
    return {ord(c) for n in own for c in n}, {ord(c) for n in listed for c in n}


def subset_to(src: Path, axes: dict, cps: set[int], out_stem: str) -> tuple[str, int]:
    """Subsets `src` to `cps`, then pins or limits its axes (subset first: the
    instancer is far faster on a few glyphs)."""
    font = TTFont(src, recalcTimestamp=False)
    opts = subset.Options()
    opts.flavor = "woff2"
    opts.hinting = False
    # The default shaping features plus tabular figures (the CSS asks for
    # tnum), less the fraction ones nothing asks for; Inter's stylistic sets
    # and the rest are left out.
    opts.layout_features = [f for f in opts.layout_features if f not in ("frac", "numr", "dnom")] + ["tnum"]
    opts.name_IDs = ["*"]
    opts.notdef_outline = True
    sub = subset.Subsetter(opts)
    sub.populate(unicodes=sorted(cps))
    sub.subset(font)
    font = instancer.instantiateVariableFont(font, axes)
    tmp = OUT / (out_stem + ".tmp")
    font.flavor = "woff2"
    font.save(tmp)
    data = tmp.read_bytes()
    tmp.unlink()
    name = f"{out_stem}.{hashlib.sha256(data).hexdigest()[:8]}.woff2"
    (OUT / name).write_bytes(data)
    return name, len(data)


def urange(cps: set[int]) -> str:
    """CSS unicode-range for a set of code points, as runs."""
    s = sorted(cps)
    runs, i = [], 0
    while i < len(s):
        j = i
        while j + 1 < len(s) and s[j + 1] == s[j] + 1:
            j += 1
        runs.append(f"U+{s[i]:X}" if i == j else f"U+{s[i]:X}-{s[j]:X}")
        i = j + 1
    return ", ".join(runs)


def face(family: str, file: str, weight: str, cps: set[int] | None) -> str:
    rng = f"\n  unicode-range: {urange(cps)};" if cps is not None else ""
    return (
        f'@font-face {{\n  font-family: "{family}";\n  font-style: normal;\n  font-weight: {weight};\n'
        f'  font-display: swap;\n  src: url("fonts/{file}") format("woff2");{rng}\n}}\n'
    )


def main() -> None:
    core, every = gather()
    latin = {c for c in every if not is_cjk(c)}
    cjk_core = {c for c in core if is_cjk(c)}
    own, listed = table_chars()
    parts, left = [], {c for c in every if is_cjk(c)}
    for part, cps in (("core", cjk_core), ("stations", own), ("tables", listed), ("rest", left)):
        parts.append((part, left & cps))
        left = left - cps
    for pattern in OWN_WOFF2:
        for p in OUT.glob(pattern):
            p.unlink()

    report = {}
    inter_src = fetch("inter")
    inter_cps = latin & set(TTFont(inter_src).getBestCmap())
    f_inter, report["inter"] = subset_to(inter_src, {"opsz": None, "wght": (400, 800)}, inter_cps, "inter-var")

    noto_src = fetch("noto")
    noto_cmap = set(TTFont(noto_src).getBestCmap())
    files = {}
    for part, cps in parts:
        have = cps & noto_cmap
        files[part] = (subset_to(noto_src, {"wght": (400, 700)}, have, f"noto-sc-{part}")[0], have)
        report[f"noto-{part}"] = (OUT / files[part][0]).stat().st_size
        report[f"noto-{part}-chars"] = len(have)

    # Share Tech Mono: not subset (its Reserved Font Name 'Share' binds a
    # Modified Version), only re-encoded as woff2, which the OFL FAQ allows.
    stm = TTFont(fetch("stm"), recalcTimestamp=False)
    stm.flavor = "woff2"
    tmp = OUT / "stm.tmp"
    stm.save(tmp)
    data = tmp.read_bytes()
    tmp.unlink()
    f_stm = f"share-tech-mono.{hashlib.sha256(data).hexdigest()[:8]}.woff2"
    (OUT / f_stm).write_bytes(data)
    report["share-tech-mono"] = len(data)

    for name, lic in (("inter-ofl", "Inter-OFL.txt"), ("noto-ofl", "NotoSansSC-OFL.txt"), ("stm-ofl", "ShareTechMono-OFL.txt")):
        (OUT / lic).write_bytes(fetch(name).read_bytes())

    css = "/* Generated by scripts/fonts/build_fonts.py; do not edit (docs: web/public/fonts/README.md). */\n"
    css += face("Inter", f_inter, "400 800", inter_cps)
    for part, _ in parts:
        css += face("Noto Sans SC", files[part][0], "400 700", files[part][1])
    css += face("Share Tech Mono", f_stm, "400", None)
    CSS.write_text(css)
    print(json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
