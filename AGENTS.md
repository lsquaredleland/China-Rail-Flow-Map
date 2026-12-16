# Working in this repo

For people and coding agents alike. `CLAUDE.md` points here. What the project is: [`README.md`](README.md). Every doc: [`docs/README.md`](docs/README.md). Why things are the way they are: [`docs/DECISIONS.md`](docs/DECISIONS.md).

## Map

| Path | What |
|---|---|
| `web/` | The site: React + deck.gl, bundled by `web/bundle.mjs` (esbuild), tested with `bun test`. |
| `web/public/assets/` | The committed data pack (`atlas-v2-*.br`). **Generated**: never edit by hand. |
| `pipeline/` | Rust workspace that builds the pack: `core` (shared helpers: polyline codec, coordinate types), `router` (OSM corridor routing), `schedule` (the schedule loaders the router and analyze share), `pack` (the pack format: readers, the timetable and tables wire files, provenance, geometry facts, the pack diff, the compact flow map, geometry and national codecs, the starter files; bins `secdiff`, `geompack`), `cn` (China's country data: gazetteer, English names, train classes, ferry, the starter cities), `analyze` (atlas, atlaspack, starters, audit, and the `Country` seam they reach `cn` through; the older analyzer is retired, [`docs/history/older-analyzer.md`](docs/history/older-analyzer.md)), `filter`, `outline`. |
| `scripts/` | `rebuild_pack.sh` (rebuild and audit the pack), `cmp_pack.mjs` (byte compare), `octi/` (offline schematic build). |
| `data/` | Committed inputs: gazetteers, station coordinates, overrides (curated; the older analyzer's outputs are frozen, nothing regenerates them), the frozen router baseline (`baseline/`), the timetable export (`timetables/`, as `.br`); `INPUTS.sha256` pins the OSM extract, the one input not in git. |
| `docs/` | Reference docs, decisions, history. |

## Commands

`just` lists them all ([justfile](justfile)). The ones you need most:

| Command | Does |
|---|---|
| `just check` | Everything CI's fast jobs run (no em dashes; scripts lint; Rust fmt, clippy, tests; web format, typecheck, lint, dead code, build, tests). **Run it before every push.** |
| `just serve` | Build and serve the site on http://localhost:8766 with the production headers. |
| `just starters` | Rewrite the starter files (a city's opening map, drawn before the full data) from the committed pack; run after a pack change or a change to `STARTER_CITIES` ([`docs/PACK_FORMAT.md`](docs/PACK_FORMAT.md) "Starter files"). |
| `just pack-rebuild <dir>` then `just pack-cmp <dir>` | Rebuild the pack (router included) from the committed inputs plus the OSM extract, and prove it byte-identical to the committed one. |
| `just shots` / `just shots-cmp a b` | Screenshot scenarios and pixel-compare them (the visual gate). |

## How changes land

| Change | How |
|---|---|
| Copy, colour or other small UI tweaks | Straight to `main` after `just check`. |
| Pipeline, data, the pack, or multi-file logic | A pull request; merge when CI is green. |
| Anything that changes the pack bytes | A PR with the rebuilt pack, an audit pass and, if counts move, a goldens rebase explained in the PR. |
| Anything that changes how the original (paper) look renders | A PR with before/after screenshots. |

Commit subjects read `<area>: <what changed>` (areas: web, pipeline, router, analyze, octi, scripts, docs, ci, data). Squash-merge PRs.

## Rules

Each rule has a reason; the decision behind it is in [`docs/DECISIONS.md`](docs/DECISIONS.md).

- **The client is dumb.** Facts about the data (routing, counting, geometry, joins, classification) are computed in the pipeline and shipped in the pack; the browser only looks up, sums and interpolates on user state. One source of truth for the rail rules.
- **Never hand-edit generated files** (`web/public/assets/*`, `web/dist`, test snapshots, the octi asset). Change the code or config and regenerate; a hand edit is lost on the next build and hides the bug.
- **Rebuild into a staging folder**, never straight into `web/public/assets`; copy in only after the audit passes and `cmp_pack` shows what changed.
- **Double track is one corridor.** Judge corridors geometrically; never split one line's flow across its parallel tracks.
- **A train counts once per section**, even when its path covers that track twice.
- **Never bulk-query 12306.** Spot-check a single train only with the owner's approval; work from stored data otherwise.
- **Skins are presentation only.** `web/src/lib/skin` is the one place skins differ; no skin id is tested anywhere else ([`docs/SKINS.md`](docs/SKINS.md)).
- **Keep the router modular.** New schedule sources and other OSM networks are planned: add seams (traits, config), not China-specific constants.
- **Record decisions in the repo** ([`docs/DECISIONS.md`](docs/DECISIONS.md)) before or with the code that depends on them. If code and docs disagree, change the code to match the docs, or flag it.
- **No em dashes** in docs, comments or copy: use a comma, colon, full stop or brackets.
- **Small, checkable steps.** Prove each step (tests, byte compare, screenshots) before scaling up.
- **Hosting:** nothing at Cloudflare may rewrite the HTML (CSP hashes), and never poll `*.vercel.app` in a loop ([`docs/HOSTING.md`](docs/HOSTING.md)).

## Gates

| Gate | Proves | Where |
|---|---|---|
| `just check` | Formatting, lints, types, unit tests, the build budget | CI `web` and `pipeline` jobs |
| `just deny` | Pipeline dependency policy: bans (incl. path-only deps), licences, sources (`pipeline/deny.toml`); advisories run weekly | CI `cargo-deny` |
| `e2e_mini` (in `cargo test`) | The router, atlas, atlaspack and audit run on a synthetic fixture, deterministically, with pinned output hashes and the two owner rules ([`pipeline/fixtures/mini`](pipeline/fixtures/mini/README.md)) | CI `pipeline` |
| `just pack-audit` | The committed pack passes the goldens (`pipeline/goldens.json`) | CI `pack-audit` |
| `secdiff` | What a pack change does, section by section | CI `pack-diff`, posted on the PR |
| `just pack-cmp` | A rebuilt pack is byte-identical | local (needs the OSM extract, `data/INPUTS.sha256`) |
| `just shots` + `just shots-cmp` | Pixel-identical rendering | local (macOS GPU) |
| `web/tests/geom.test.ts` | The octi asset matches the committed pack | CI `web` |
