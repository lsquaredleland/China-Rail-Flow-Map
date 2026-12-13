# Decisions

One line per decision that shapes the code, newest first, with the reason and where the detail lives. Add a row before or with the code that depends on it. Superseded decisions stay, marked as such. Older records use ids that code comments cite (C19, D3, ...); those live in [`history/DECKGL_MIGRATION.md`](history/DECKGL_MIGRATION.md) and are not renumbered.

| Date | Decision | Why | Detail |
|---|---|---|---|
| 2026-12-13 | Modernise the repo in four waves of small PRs (foundation, static checks, web structure, pipeline structure) without changing pack bytes or paper pixels. | Make the repo readable, modular and safe to change, for people and agents. | [`AGENTS.md`](../AGENTS.md) (the rules and gates it installs) |
| 2026-12-12 | The terminal skin lives on `terminal.lsquared.cc`: one build, the hostname picks the default skin. | One codebase and one data pack for every UI; a one-level subdomain keeps Cloudflare's free certificate and cache. | [`HOSTING.md`](HOSTING.md) |
| 2026-12-12 | Skins are presentation only; `web/src/lib/skin` is the one place skins differ; a page load is resolved in one function. | Different looks over one data model without forking code or data. | [`SKINS.md`](SKINS.md) |
| 2026-12-12 | The octi schematic is built offline from committed inputs (pinned LOOM, committed partition, detmalloc) and shipped as a geometry twin of the pack; CI fails when it is stale. | Reproducible layouts; a stale schematic must not draw wrong lines. | [`OCTI.md`](OCTI.md) |
| 2026-12-06 | No metro or tram on the map: the router drops urban transit ways by name and network, never by operator. | Only mainline rail belongs on the map; operator tags would drop real railways (XRL, intercity lines). | [`pipeline/router/README.md`](../pipeline/router/README.md) |
| 2026-11-22 | The octilinear schematic ships (stitched from tiles), reversing the 2026-11-18 "not yet" verdict. | The stitched layout keeps train lines continuous. | [`history/octi-exploration.md`](history/octi-exploration.md) |
| 2026-10-29 | The frozen steps 3-4 outputs keep feeding the live pack; re-deriving them on the router's graph is a separate data change. | Re-deriving reroutes pairs and changes flows. | [`PIPELINE.md`](PIPELINE.md) step 4 |
| 2026-10-27 | The site moves to `minard.lsquared.cc`: Cloudflare proxy and cache in front of Vercel; nothing at Cloudflare may rewrite the HTML. | Keep traffic spikes inside the Vercel free bandwidth; the CSP pins inline scripts by hash. | [`HOSTING.md`](HOSTING.md) |
| 2026-10-27 | The client loads the per-origin tables as safetensors columns. | Mobile tabs crashed on heap; a standard container for contributors. | [`PACK_FORMAT.md`](PACK_FORMAT.md) |
| 2026-10-25 | The client is dumb: facts are computed in the pipeline, the browser only looks up, sums and interpolates on user state. Data size is not a constraint. | One source of truth for the rail rules. | [`THIN_CLIENT.md`](THIN_CLIENT.md) |
| 2026-10-25 | deck.gl (WebGL2) replaces the Canvas renderer. | Performance at national scale. | [`history/DECKGL_MIGRATION.md`](history/DECKGL_MIGRATION.md) |
| 2026-10-24 | A train counts once per section (distinct trains per edge), even if its path covers that track twice. | A consistent static metric over matching the animation. | [`PIPELINE.md`](PIPELINE.md) |
| 2026-10-24 | The router stays extensible and modular (schedule source, station matching, OSM graph, decision model behind seams). | New schedule data is coming, and other OSM networks may follow. | [`pipeline/router/README.md`](../pipeline/router/README.md) |
| 2026-10-24 | Copy, colour and small UI tweaks go straight to `main`; pipeline, data and logic changes go through PRs. | Fast for trivial changes, gated for risky ones. | [`AGENTS.md`](../AGENTS.md) |
| 2026-10-22 | Double track is one corridor: corridors are judged geometrically (about 150 m), not by shared edges. | OSM maps double track as two ways; edge identity split flows into thin parallel lines. | [`corridor-v3-report.md`](corridor-v3-report.md) |
| 2026-10-22 | No bulk queries to 12306; single-train spot checks only with the owner's approval. | Respect the source; the stored data is enough. | [`AGENTS.md`](../AGENTS.md) |
