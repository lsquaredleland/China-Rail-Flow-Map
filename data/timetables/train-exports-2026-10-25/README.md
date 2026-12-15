# Train export of 2026-10-25

The timetable the committed pack is built from: the owner's merged export of
China Railway 12306 data, delivered 2026-10-25 (committed 2026-12-14 by the
owner's decision, docs/DECISIONS.md 2026-12-13, although the repo is public).
Each file is the delivered JSON, unchanged, compressed with `brotli -q 11
-w 24`. The loaders (`crfm_schedule::read_text`) read `<name>.br` when the
plain file is absent, so recipes keep naming the `.json` files; to inspect
one, `brotli -d -k <file>.br`.

| File | What | sha256 of the plain JSON |
|---|---|---|
| `trains-all.json` | all 11,589 trains: train_no, code, class, stops, run_dates, pattern, listed_suspended, source; window Fri 2026-10-23 to Fri 2026-11-06 (15 dates) | `401988c8f8289c6b20f2369336d6099c7ef2d659bc79566e0274a5136bcd3daa` |
| `train-operating-days.json` | the operating-calendar dataset (run masks, per-date status, patterns); its stop lists fill the export's placeholders | `59059f4d661c341b68e6d0c02ac020bfffccdf1aef5ac7fe79fd2efcc64a36d0` |
| `china-rail-timetables-2026-10-21.json` | the trunk snapshot of Wed 2026-10-21 (5,043 trains) | `703fef8fb3e9d3fbf61b7c950c68d70f43f0e61942e775191b6641103a44fb36` |
| `china-rail-intercity-2026-10-28.json` | the intercity snapshot of Wed 2026-10-28 (2,210 trains) | `f340584c6bcb3c5225d6ef71c4155e14049c1ea0f46fc0df64a2ea291d7b42ed` |

The recipe reads the first two (`[schedule] source = "export"` in
`pipeline/router/recipe.toml`; `CRFM_SCHEDULE` / `CRFM_SCHEDULE_SUPPLEMENTS`
for atlas and audit). The two snapshots are in the `timetables` source's
format (docs/PIPELINE.md, step 5), but they are the copies delivered with the
export: the 12306-era pack was built from the analyzer's own files of the same
names (`staging/inputs/output`, not committed), which differ from these in a
few bytes, so a timetables build from these is not checked against it.

Per `trains-all.json` `source`: `snapshot-oct21` (5,043) and `snapshot-oct28`
(2,210), the snapshots; `discovered` (876), seen in earlier harvests but not
stop-listed then; `phase2-discovery` (3,460), found by a later crawl. 33
trains have no stop list (29 return an empty timetable on every date they
run, 4 never ran in the window). Formation (car count) is not in the export.

Do not refresh or extend it by querying 12306 in bulk (AGENTS.md).
