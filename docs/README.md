# Docs

Start with [`../AGENTS.md`](../AGENTS.md) (how to work here) and [`DECISIONS.md`](DECISIONS.md) (why things are the way they are).

## Reference (current; keep in step with the code)

| Doc | What it covers |
|---|---|
| [`PIPELINE.md`](PIPELINE.md) | Reproducing the data pack end to end: OSM extraction, corridor routing, atlas, atlaspack, the audit. |
| [`PACK_FORMAT.md`](PACK_FORMAT.md) | The timetable and tables files the client loads (layouts and how to decode them), the shared tables and the geometry facts the client reads (track lengths, ferry, row distances). |
| [`HOSTING.md`](HOSTING.md) | DNS, Cloudflare and Vercel for both hosts; checks and undo steps. |
| [`SKINS.md`](SKINS.md) | Skins (paper, terminal): rules, URL parameters, CSS loading. |
| [`OCTI.md`](OCTI.md) | The octilinear schematic and its offline build. |
| [`MANUAL_OVERRIDES.md`](MANUAL_OVERRIDES.md) | The hand-curated leg overrides the live pack is built with. |
| [`DECISIONS.md`](DECISIONS.md) | The decisions log. |

## Plans and reports (dated; read the status line first)

| Doc | What it covers |
|---|---|
| [`THIN_CLIENT.md`](THIN_CLIENT.md) | The pipeline / client split and what remains to move into the pipeline. |
| [`STATION_MATCHING.md`](STATION_MATCHING.md) | Proposal: the router owns station matching, the baseline frozen; the PR sequence to retire the older analyzer pipeline. |
| [`features.md`](features.md) | The feature backlog of October 2026. |
| [`corridor-v3-report.md`](corridor-v3-report.md) | The corridor-v3 router evaluation (shipped 2026-10-23). |
| [`research/`](research/) | Routing evidence behind the corridor router. |
| [`perf/`](perf/) | Renderer performance measurements. |

## History (finished work; frozen, not kept in step with the code)

[`history/`](history/): the deck.gl migration and its decision ids (C19, D3, ...), the pre-main audit, earlier reviews, the optimisation plan, the octi exploration, the retired older analyzer pipeline (`older-analyzer.md`), and how the site got faster to load, with what could still be done ([`packing-evolution.md`](history/packing-evolution.md)).
