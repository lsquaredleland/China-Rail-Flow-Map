# Pack format: the timetable and tables files, the flow maps, the national files and the geometry

**Status:** current. Layouts `crfm-timetable-1` and `crfm-tables-2` on pack
`fmt` 6 (2026-12-16); they replace `crfm-tables-1` (the client loaded the
tables as plain safetensors columns from PR #140 until then).

The client loads three files coded for the wire instead of their JSON twins:

| File | Layout | Holds exactly | Read against |
|---|---|---|---|
| `atlas-v2-timetable.bin` | `crfm-timetable-1` | `atlas-v2-schedules.json` | shared `train_table` |
| `atlas-v2-out-tables-2.safetensors` | `crfm-tables-2` | `atlas-v2-out-tables.json` | the timetable |
| `atlas-v2-in-tables-2.safetensors` | `crfm-tables-2` | `atlas-v2-in-tables.json` | the timetable |

Every value is kept: `atlaspack` refuses to write a file that does not decode
back to its JSON, and `audit` checks the committed files the same way. The
JSON files stay in `web/public/assets` for the tests and the tools and are
not deployed (`TOOLS_ONLY` in `web/bundle.mjs`). The client loads the
timetable first, then the tables, then the track lengths
(`docs/DECISIONS.md`, 2026-12-16).

- Writers and reference readers: `pipeline/pack/src/timetable.rs`,
  `pipeline/pack/src/tables.rs` (`encode_*` / `decode_*`; the readers
  return the JSON value).
- Client readers: `web/src/lib/pack/timetable.ts` (returns the schedules),
  `web/src/lib/pack/tables.ts` (returns the layout 1 columns below, which
  `expandOutColumns` / `expandInColumns` in `web/src/lib/decode.ts` read).
- What the values *mean* (signed section ids, throats, chord legs, stop
  positions): the header comment of `pipeline/analyze/src/bin/atlaspack.rs`.
  This page covers how they are stored.

## Timetable (`atlas-v2-timetable.bin`, `crfm-timetable-1`)

The JSON it holds is `{extra_stations: [], schedules}`: `schedules[t]`
(`t` = `train_table` index) lists train `t`'s stops, each
`[station, arr, dep, day, km, kmh]` (station index, arrival and departure
in minutes of the day, day offset, leg km as a decimal in tenths, leg km/h).
The writer refuses a timetable it cannot hold exactly: a non-empty
`extra_stations`, a train with no stops, a `dep` (any stop) or `arr` (any
stop but the first) outside `0..1440`, a km that is not a whole number of
tenths or is written as an integer.

### Bytes

```
"crfm-timetable-1"            16 ASCII bytes
varint T                      the number of trains; must equal train_table's length
15 times, in the stream order below:
  varint count                values in the stream
  varint length               bytes in the stream
  length bytes                the values, each a varint
```

A varint is unsigned LEB128 (7 bits per byte, low first, high bit = more),
at most 9 bytes and below 2^53. A signed value is stored zigzagged:
`zz(x) = 2x` for `x >= 0`, `-2x - 1` for `x < 0`. The file ends exactly
after the last stream, and every stream is read to its end.

| # | Stream | One value per | Stores (all zigzagged but `sta`) |
|---|---|---|---|
| 0-5 | `first_sta`, `first_arr`, `first_dep`, `first_day`, `first_km`, `first_kmh` | train | the first stop's six fields, km as km x 10 |
| 6 | `sta` | stop after the first, plus one per train | station + 1; 0 ends the train |
| 7 | `km` | leg whose station pair was seen | km x 10 minus the remembered km x 10 |
| 8 | `km_new` | other leg | km x 10 |
| 9 | `run` | leg this class ran before | run minus the remembered run of this pair and class |
| 10 | `run_pair` | leg another class ran before | run minus the remembered run of this pair |
| 11 | `run_speed` | other leg | run minus the speed guess |
| 12 | `dwell` | stop after the first | dwell minus the dwell guess |
| 13 | `day` | stop after the first | day minus the day guess |
| 14 | `kmh` | stop after the first | kmh minus the km/h guess |

### Decoding

Trains are coded in **code order**: by the letters of `train_table[t].code`
(the leading `A`-`Z`, compared as UTF-16 code units), then the 1 to 9 digit
number that follows, then `t`. A code that is not letters then 1 to 9
digits counts as all letters with number 0. Each train's class bucket is
`ci = train_table[t].ci` (0 to 255).

All arithmetic is on integers (in JavaScript, doubles holding integers below
2^53, where `Math.floor(a / b)` is exact). `rhu(n, d) = floor((2n + d) / 2d)`
for `d > 0`; `mod(x) = ((x % 1440) + 1440) % 1440`. The reader keeps, across
all trains in code order:

- `km[(a, b)]`: the km x 10 of the last leg from station `a` to `b`;
- `run[(a, b, ci)]`, `run[(a, b)]`: the run minutes of the last such leg by class `ci`, by any class;
- `dwell[(s, ci, last)]`, `dwell[(s, last)]`: the last dwell at station `s` by class `ci`, by any class, as the train's last stop or not.

For each train in code order:

1. Read the first stop: `[first_sta, first_arr, first_dep, first_day, first_km / 10, first_kmh]`.
2. Walk the legs: `a` = the previous station (the first stop's at the
   start). Read `sta`; 0 ends the train, else `b = sta - 1` (below the
   station count).
   - km: if `km[(a, b)]` or else `km[(b, a)]` is set, it plus `km`, else `km_new`. Set `km[(a, b)]`.
   - run: `run[(a, b, ci)] + run` if set, else `run[(a, b)] + run_pair` if
     set, else `rhu(km * 6, speed * 10) + run_speed`, with
     `speed = [188, 154, 110, 61, 103, 95, 82, 58][ci]` (100 for a `ci` past the list).
     Set both run memories.
3. Then, for each leg in order (now that the last stop is known; `p` = the previous stop's row, `last` = the train's last leg):
   - `dwell = dwell[(b, ci, last)]`, else `dwell[(b, last)]`, else 0 if `last` else 2; plus `dwell`. Set both memories.
   - `arr = mod(p.dep + run)`, `dep = mod(arr + dwell)`.
   - `day = p.day + (arr < p.dep) + (p.dep < p.arr) + day`.
   - `kmh = (run > 0 ? rhu(km * 6, run) : 0) + kmh`.
   - The row is `[b, arr, dep, day, km / 10, kmh]` (km / 10 is the
     correctly rounded double, the same as the JSON's decimal).

The guesses (memories, class speed, typical dwell) are only predictions: any
value decodes; good guesses only make the stored differences small. The
writer also writes the leg's km and run from these same rules, so a reader
that follows them gets every value back.

## Tables (`atlas-v2-*-tables-2.safetensors`, `crfm-tables-2`)

### Container

A standard [safetensors](https://huggingface.co/docs/safetensors) file:

```
u64 little-endian N | N bytes of JSON header | tensors, back to back
```

The header maps each tensor name to `{dtype, shape, data_offsets: [begin, end]}`
(byte offsets counted from the end of the header), plus `__metadata__`:
`{"format": "crfm-tables-2", "pack": "out-tables" | "in-tables", "fmt": "6", "doc": "docs/PACK_FORMAT.md"}`.
Readers refuse any other `format`; `fmt` is the pack format (`DATA_FMT`).
Each tensor's `dtype` is the narrowest of `U8`, `I8`, `U16`, `I16`, `U32`,
`I32` that holds its values (so it can change between packs; go by
`dtype`), little-endian. Shape is `[n]`, or `[n, 3]` for `chord_legs`. The
header is padded with spaces to a multiple of 8 and wider tensors come
first, so every tensor is aligned to its element size. Any safetensors
reader opens the file (`safetensors.numpy.load_file` after `brotli -d`);
`cargo test -p crfm-pack tables` checks ours with the reference crate.

Lists of lists are stored as lengths (`*_len`), not offsets: list `i` is
`values[off[i] .. off[i+1]]` with `off` the running sum of the lengths
starting at 0.

### Tensors

`<rows>` / `<lists>` are `deps` / `calls` in the out file, `arrs` /
`in_calls` in the in file. `O` = origins, `R` = rows, `K` = call lists,
`Q` = calls, `T` = trains (the timetable's length).

| Tensor | Length | Meaning |
|---|---|---|
| `row_len` | `O` | rows per origin |
| `list_len` | `O` | call lists per origin |
| `call_len` | `K` | calls per list |
| `deps.train`, `deps.toCity`, `deps.dur`, `deps.stops`, `deps.km` | `R` | out rows: fields 0, 4, 6, 7, 8 of `RawDep` |
| `arrs.train`, `arrs.fromCity`, `arrs.dur`, `arrs.stops`, `arrs.km` | `R` | in rows: fields 0, 2, 6, 7, 8 of `RawArr` |
| `calls.dep`, `calls.dayOff`, `calls.term`, `calls.secCnt` | `Q` | out calls: fields 0, 3, 4, 5 of `RawCall` |
| `calls.k` | `Q` | out calls: the call's stop, counted in stops after the row's boarding stop |
| `in_calls.arr`, `in_calls.dayOff`, `in_calls.started`, `in_calls.secCnt` | `Q` | in calls: fields 0, 3, 4, 6 of `RawInCall` |
| `in_calls.ka`, `in_calls.kb` | `Q` | in calls: the arrival stop, counted from the row's arrival stop (not 0 only for a train that reaches the city twice); the boarding stop, counted back from the arrival stop |
| `chord_train`, `chord_len`, `chord_legs` | `C`, `C`, `[L, 3]` | the JSON `chords`: train, number of legs, legs `[stop, s0, s1]` |
| `leg_ref` | one per leg | which of its station pair's stored legs the leg is (see "Route legs") |
| `leg_len`, `leg_secs` | `N`, sum | the stored legs, in the order first used |
| `leg_flip` | `ceil(N / 8)` | bit `i` (byte `i / 8`, most significant bit first): stored leg `i` is written reversed |
| `dep_off_row`, `dep_off_val` | `X`, `X` | out file only: the rows whose `dep_off` is not their boarding stop's position, and their `dep_off` |

### Rows and calls: timetable lookups

With `S = schedules[train]` (`n` stops, each `[station, arr, dep, ...]`):

- out row (`stops` = the row's stop count): boarding stop `kb = n - 1 - stops`;
  `fromSta = S[kb].station`, `depMin = S[kb].dep`, `toSta = S[n-1].station`, `arrMin = S[n-1].arr`.
- out call: stop `kb + calls.k` gives `arrMin = .arr`, `depMin = .dep`.
- in row: `fromSta = S[0].station`, `depMin = S[0].dep`, `arrSta = S[stops].station`, `arrMin = S[stops].arr`.
- in call: arrival stop `ka = stops + in_calls.ka`, boarding stop `kb = ka - in_calls.kb`;
  `boardMin = S[kb].dep`, `boardSta = S[kb].station`, `arrMin = S[ka].arr`.

A call's row is `calls.dep` / `in_calls.arr` within its origin's rows.

### Route legs: the paths, `stop_pos`, `dep_off` and `arr_len`

Each train's path is cut into legs at its stops:

- out: `k` = the largest `stops` of the train's rows (0 when it has none:
  its path is empty). Leg `i` (`0 <= i < k`) runs from stop `n - 1 - k + i`
  to stop `n - k + i`.
- in: one leg per row of the train, rows sorted by (`stops`, row index):
  each leg ends at its row's arrival stop `stops` and starts where the
  previous one ended (stop 0 for the first).

Legs are read train by train (`t = 0 .. T-1`), each train's in path order,
one `leg_ref` each. A leg from station `a` to station `b` belongs to the pair
`(min(a, b), max(a, b))`; each pair keeps a list of stored-leg numbers. If
`leg_ref` equals the list's length, the leg is the next stored leg not yet
used (stored legs are numbered in the order first used) and joins the list;
otherwise it is `list[leg_ref]`. A stored leg is written walking from the
lower station to the higher, or reversed if its `leg_flip` bit is set
(reversed = order reversed and every id `x` written as `!x = -x - 1`). The
leg's entries are the stored leg in canonical order when `a <= b`, else
reversed. The path is the train's legs back to back; every stored leg is
used, and every `leg_ref` read.

The rest are running sums of the leg lengths, per train:

- `paths[t]`: the legs joined (the JSON `paths`).
- out `stop_pos[t]`: the path position after each leg (`k` entries).
- out `dep_off` of a row with `stops`: 0 when `stops = k`, else
  `stop_pos[t][k - stops - 1]`; then `dep_off_row[i]` gets `dep_off_val[i]`
  (rows numbered across all origins).
- in `arr_len` of a row: the path position after its leg.

### What the client builds (layout 1 columns)

`decodeTables` returns the tables as integer columns (the layout the client
has read since PR #140, then a file of its own, `crfm-tables-1`), typed
arrays so a phone's heap holds no per-row objects:

| Column | Width | Meaning |
|---|---|---|
| `path_off`, `paths` | 1 | `paths[t] = paths[path_off[t] .. path_off[t+1]]` |
| `stop_off`, `stop_pos` | 1 | out only, the same per train |
| `chord_train`, `chord_off`, `chord_legs` | 1, 1, 3 | the chords |
| `row_off`, `<rows>`, `<mark>` | 1, 9, 1 | rows per origin (`RawDep` / `RawArr`), and `dep_off` / `arr_len` |
| `list_off`, `call_off`, `<lists>` | 1, 1, 6 or 7 | call lists per origin, calls per list (`RawCall` / `RawInCall`) |

`expandOutColumns` / `expandInColumns` turn an origin's slice into the per-row
`dep_secs` / `dep_chord_legs` / `dep_stop_pos` (out) and `arr_secs` /
`arr_chord_legs` (in) the first time that origin's fields are read: an out
row's path is `paths[t][dep_off ..]`, its stop positions the last `stops`
entries of `stop_pos[t]` minus `dep_off`, its chord legs those with
`s0 >= dep_off` (shifted); an in row's path is `paths[t][.. arr_len]` and its
chord legs those with `s1 <= arr_len`.

### Worked example: one departure row

Train `t` stops at stations 10, 11, 12, 13 (`n = 4`) and has rows with
`stops` 3 (one origin) and 2 (another), so `k = 3` and its legs run
10 -> 11, 11 -> 12, 12 -> 13. Say their stored legs give `[3]`, `[!4]` and
`[20053]`: `paths[t] = [3, !4, 20053]`, `stop_pos[t] = [1, 2, 3]`. The row with
`stops = 2` boards at stop `4 - 1 - 2 = 1` (station 11, its `dep` the row's
`depMin`), `dep_off = stop_pos[t][3 - 2 - 1] = 1`, so its path is `[!4, 20053]`
and its stop positions `[2 - 1, 3 - 1] = [1, 2]`. A later train running
11 -> 12 with the same track stores `leg_ref = 0` and nothing else; one
running 12 -> 11 over it reads the same stored leg reversed, `[4 ...]`
written as `!x` of each entry from the end.

`pipeline/pack/src/tables.rs` (`tests`) round-trips this train with a loop
(a train that calls at a station twice), a row-less train, chord legs and a
`dep_off` exception.

## Shared tables (`atlas-v2-shared.json`)

`atlas-v2-shared.json` holds tables referenced by the per-train tables and the client:
- `train_table`: array of train objects `{code, class, ci, ...}` indexed by train index `t`.
  - `ci`: bucket index into `FLOW_CLASSES` (0..=7: `G`, `D`, `C`, `S`, `Z`, `T`, `K`, else `plain` = 7), emitted by the pipeline so the client does not duplicate classification rules.
- `class_buckets`: the bucket names in index order (`["G", "D", "C", "S", "Z", "T", "K", "plain"]`,
  `cn::classes::CLASS_BUCKETS`): the order of `ci` and of the flow rows' class columns. The client
  refuses a pack whose order differs from its `FLOW_CLASSES` labels.

## Geometry facts (2026-12-13, T2)

Facts about the geometry that the client used to derive and now only reads
(`docs/THIN_CLIENT.md`). All are additive fields on `fmt` 6; a file without
them fails its load guard with "rebuild the data pack". Written by
`atlaspack` (`pipeline/pack/src/facts.rs`, the strait in `crfm_cn::ferry`).

| Field | File | Shape | Meaning |
|---|---|---|---|
| `sec_step_m` | lengths | `[n_sec][points]` integer metres | Per section, one step per point (the first 0): the running sum is the cumulative track length at that point, rounded to the metre. The client's running sum / 1000 is `sec_cum`, the cumulative km and the animation's distance space; a section's length is its last value. |
| `thr_step_m` | lengths | `[n_thr][points]` integer metres | The same per throat (`thr_cum`). |
| `extra_cum` | national trains | `[n_extra][points]` f64 | Per extra piece, the cumulative track km at each point (the first 0), full precision. The compact file the client loads holds it in whole metres ("National files"). |
| `ferry` | shared | `{sections, in_sections, network}`, each `[[index, k...]]` | The polylines of each list that are the Qiongzhou Strait ferry corridor, ascending; step `k` (point `k - 1` to point `k`) is the water leg. A corridor polyline without a water step has no `k`. |
| `crow_km` | out-map, per origin | `[[city, km]]` f64 km, ascending by city | For each city with a departure row whose `km` is not positive (unknown), the crow-flies km from the origin's `pt` to the city's `pt`: that row's distance for the distance filter and histogram. Usually empty. |
| `in_crow_km` | in-map, per origin | `[[city, km]]` | The same for source cities of arrival rows, measured from the city to the origin. |

Lengths are measured on the points exactly as the client decodes them (the
1e4 polyline integers divided by 1e4, rounded to f32 as in its
`Float32Array`) with the client's haversine (R = 6371 km) in the same
operation order, summed point by point. The pipeline uses the `libm` crate
so the values are the same on every platform; they agree with any browser's
own `Math` to within 1e-15 relative (engines already differ from each other
by one ulp, `docs/DECISIONS.md`). JSON numbers are the shortest round-trip
form, so the client reads back the exact f64. `web/tests/packFacts.test.ts`
compares every value with the client's former derivation over the whole pack.

**The lengths file is rounded to 1 m (2026-12-16, owner decision).** Each
cumulative value is rounded to whole metres first and then stored as the
difference from the value before (`facts::steps_m`); the steps are never
rounded themselves, so the error does not pile up along a polyline: every
decoded value is within 0.5 m of the exact one, and a value never falls
below the one before. The client sums the steps and divides by 1000
(`decodeLengths`), so the atlas holds the same `sec_cum` / `thr_cum` km
lists as before, rounded. `packFacts.test.ts` allows 0.5 m per value there
(and 1e-15 relative elsewhere); the audit recomputes every value from the
geometry (`check_lengths`: one step per point, the first 0, none negative,
within 0.5 m). The field names carry the unit, so an older client
(`sec_cum` expected) and an older file (`sec_cum` shipped) each fail the
other's guard with "rebuild the data pack". `extra_cum` and the octi
asset's lengths stay full-precision km: they ship in files that change for
other reasons, and the client reads them unchanged.

The octi schematic asset ships its own `sec_cum` / `thr_cum` / `extra_cum`
measured the same way on its schematic points, as full-precision km
(`docs/OCTI.md`); the client's octi adapter swaps them in as each file
arrives (the lengths file once decoded, the national trains), with empty
`ferry` facts.

**No `fmt` bump.** Every field is new and optional to older readers (no
existing field changes meaning, no id or row moves), and a client that needs
them checks for them at load, so a stale pack fails loudly instead of
drawing wrong. `DATA_FMT` stays 6.

## First-paint split (2026-12-15)

Phase 1 (`web/src/data.ts`) loads shared, out-map and the outline. What only
the animation reads lives in its own file:

| Field | File | Loaded |
|---|---|---|
| `throats`, `sec_cum`, `thr_cum` | `atlas-v2-lengths.json` (`{fmt, throats, sec_step_m, thr_step_m}` since 2026-12-16, see "Geometry facts") | phase 2, in parallel with the out tables (which wait for it); also with the national trains. Only the 24h timeline, the animation and the isolated train read them, and all of those need the out tables or the national trains first. Until it merges, the atlas has no throats and no lengths (`applyLengths`). |

The values were byte-identical to what shared held (until the 1 m rounding
of 2026-12-16). Guards: shared must not carry any of the three fields
(`requireShared` refuses a shared file from before the split); the lengths
file needs the throats and both step lists, one `thr_step_m` per throat
(`requireLengths`) and one `sec_step_m` per section (`requireLengthsFit`).
The audit checks the same (`check_split`). The octi asset's throats and lengths
swap in when the lengths file arrives (`applyOctiLengths`).

Sizes (brotli, the 2026-12-15 pack): shared 1,409,464 -> 571,315 bytes, so
phase 1 (shared + out-map + outline) 2,004,163 -> 1,166,014 bytes. The
lengths file is 845,519 bytes (263,139 since the 1 m rounding of 2026-12-16).

`in_sections` stays in shared. Moving it to in-map was tried (plan A) and
reverted: 8,605 of the 9,054 inbound sections repeat an outbound polyline,
so next to `sections` they cost about 28 KB of brotli, but alone in in-map
about 246 KB. The move saved first paint 28 KB and cost the inbound view
218 KB.

**No `fmt` bump.** A bump would mark every file (both safetensors headers,
the national files, the octi asset) as changed while only two files'
content moves, and `secdiff --packs` skips its structural comparison across
a format change, so the PR could not show that no flow, path or schedule
moved. The guards already refuse a mismatch on both sides at load: an older
client's `requireShared` fails on the missing `throats` / `sec_cum`, and this
client's refuses a shared file that still carries them, before the map
draws. `DATA_FMT` stays 6.

## Flow maps (2026-12-16)

`atlas-v2-out-map.bin` and `atlas-v2-in-map.bin` are what the client loads
for the map: exactly the content of `atlas-v2-out-map.json` /
`atlas-v2-in-map.json` (every city, every value, floats included), stored as
integer streams that brotli compresses about a third smaller. `atlaspack`
refuses to write a file that does not decode back to the JSON text byte for
byte, and `audit` checks the committed files the same way. The JSON files
stay in `web/public/assets` for the tests and the tools (secdiff, the audit)
and are not deployed (`TOOLS_ONLY` in `web/bundle.mjs`).

- Writer and reader: `pipeline/pack/src/flows.rs` (`encode_map`,
  `decode_map`, `FORMAT = "crfm-flows-1"`).
- Client reader: `web/src/lib/pack/flows.ts` (`decodeFlowMap`), called by
  `fetchOutMap` / `fetchInMap`. It returns what the JSON held, with the flow
  rows' section ids already absolute (what `decodeFlows` does to the JSON).

### Layout

```
"crfm-flows-1"   12 bytes, the format name
tag              varint: 0 out-map, 1 in-map
fmt              varint: DATA_FMT
n                varint: origins
len[22]          varint: the byte length of each stream
stream[22]       the streams, back to back
```

Every number is an unsigned LEB128 varint; a signed value is zigzag-coded
(`0, -1, 1, -2, ...` as `0, 1, 2, 3, ...`). Each stream holds one kind of
value for every origin, origin 0 first ("by column"), so similar values sit
together. The decoder walks the origins in order with one cursor per stream;
every stream must end exactly where its length says.

| Stream | Per | Value |
|---|---|---|
| `meta` | origin | Byte length, then a JSON object of the origin's other fields, in file order: out `zh, en, pt, outbound, inbound, fully_tracked, chords, crow_km`; in `in_crow_km`. The text is what the JSON file holds, so floats keep their exact shortest form. |
| `rows` | origin | Number of destination rows (`dests` / `srcs`). |
| `city` | row | `city`. |
| `trains` | row | The first row's `trains`, then the drop from the row before (rows are sorted by trains, most first). |
| `fast` | row | `trains - fast`. |
| `term` | row | `term`. |
| `rail` | row | 0 when `rail` is -1 (unknown), else 1 + zigzag(`rail - crow`). |
| `fastest` | row | zigzag(`fastest - p`), `p = trunc(km * (fast > 0 ? 25 : 80) / 100)` with `km = rail > 0 ? rail : crow`: a decoding prediction only; the value is stored exactly. |
| `median` | row | zigzag(`median - fastest`), only when `trains > 1` (with one train they are equal). |
| `crow` | row | `crow` km, stored. |
| `runs` | origin | Number of runs: maximal stretches of consecutive section ids with equal class counts. |
| `gap` | run | Sections skipped since the previous run (the first run counts from id 0). |
| `len` | run | Sections in the run, minus 1. |
| `mask` | run | Bit `c` set when class `c` differs from the previous run (all zero before the first). |
| `class0` .. `class7` | run | zigzag of the change in class `c`, for each bit set in `mask`. |

A flow row is `[id, trains, classes...]`: `trains` is the sum of the 8
class counts and is not stored, and the classes are written up to the last
non-zero one, as in the JSON. The encoder checks each assumption it codes
on and fails with the row it breaks: rows 8 wide and sorted by trains, `fast
<= trains`, `rail >= -1`, `median == fastest` for one train, flow sections
strictly ascending, `trains` equal to the sum of the classes, no trailing
zero class, at most 8 classes, section ids below 2^24, the origin keys
exactly the list above. The decoders refuse a run past 2^24 and a mask above 8 bits. A
pack that breaks one needs a new format name, not a silent loss.

### Sizes and the layout choice

Brotli (quality 11, window 22), the 2026-12-16 pack: out-map 562,242 ->
361,395 bytes (-35.7 %), in-map 565,757 -> 364,127 bytes (-35.6 %). Phase 1 (shared + out-map +
outline) 1,166,014 -> 965,167 bytes.

The streams are laid out by column for every origin. Writing 广州's streams
first behind a brotli flush (the "hybrid" layout) would let the client draw
it before the rest arrives, at about 0.6 KB more per file in the prototype
and a streaming decoder in the client. A separate starter file for the first city
is the planned way to draw early, so the simpler layout won.

Decode time, Chrome, 4x CPU throttle, median of 9 on a busy machine: out-map
60 ms (JSON.parse plus `decodeFlows`: 65 ms), in-map 46 ms (58 ms).

## Compact geometry (`crfm-geom-2` and `crfm-net-1`, 2026-12-17)

The client loads the shared file as `atlas-v2-shared.safetensors` and the
grey backdrop network as `atlas-v2-network.safetensors`: together the same
content as `atlas-v2-shared.json`, with the polylines of `sections`,
`in_sections` and `network` stored as three range-coded streams instead of
polyline strings. (Until 2026-12-17 the network was a third stream of the
shared file, layout `crfm-geom-1`; see "The network file" below.) Every
point is exact (the pack's 1e4 integers). The JSON file stays in
`web/public/assets` for the tests, the tools and the octi asset's sha pin, but is not deployed (`TOOLS_ONLY` in `web/bundle.mjs`).

- Writer and reference decoder: `pipeline/pack/src/geomcodec.rs`
  (`split_network`, `encode_shared`, `encode_network` and their inverses
  `decode_shared`, `join_network`; `encode` / `decode` work on any subset
  of lines). `atlaspack` writes the two files and refuses any that do not
  decode back to the JSON text; `audit` checks the committed files the same
  way; `geompack <pack_dir> --out-dir <dir>` writes them from a pack's JSON
  alone (the encoding is a pure function of it).
- Reader: `web/src/lib/pack/geomCodec.ts` (`decodeSharedFile`,
  `decodeNetworkFile`), called by `fetchShared` and `fetchNetwork` in
  `web/src/data.ts` (and by the starter reader). It rebuilds
  the JSON the loader got before, except that each section's `g` and each
  `network` line is handed over as its decoded points (an `Int32Array`
  `[lon0, lat0, lon1, ...]` of the 1e4 integers) instead of a polyline
  string: `decodeFlat` turns either into the same numbers, so the points are
  not written as strings and parsed again (2026-12-16; `toPolyline` gives the
  string back). `web/tests/geomCodec.test.ts` compares every point with the
  JSON, the whole file with the JSON text, and `prepAtlas`'s decoded sets
  with those of the JSON file.

Sizes (brotli): the JSON 571,315 bytes, the shared file 308,726 and the
network file 107,536; sections 224 to 167 KB, network 195 to 107 KB, in_sections 28 to
17 KB, the rest of the JSON 125 KB. Decode: about 0.1 s on a desktop for
the three streams together, each its own task.

### Container

safetensors (as the tables files): a `u64` header length, the JSON header,
the tensors. `__metadata__` is `{"format": "crfm-geom-2", "pack": "shared",
"fmt": "6", "doc": ...}`; readers refuse another `format`. Three `U8` tensors:

| Tensor | Content |
|---|---|
| `json` | The shared JSON (UTF-8) without the geometry strings: every `sections[i]` and `in_sections[i]` object lacks `g`, `network` holds the number of network lines, and a last key `network_extent` holds what they cover (`[lon0, lat0, lon1, lat1]`, 1e4 units; null without a point). To rebuild the JSON file, put `g` back as each object's first key and the network file's strings in place of the count, and drop `network_extent`. |
| `sec` | The sections' polylines, in order. |
| `in` | The inbound sections' polylines. Decoded after `sec`, on the same line state. |

### The network file

`atlas-v2-network.safetensors`, the same container with `"format":
"crfm-net-1", "pack": "network"` and two `U8` tensors:

| Tensor | Content |
|---|---|
| `json` | `{"fmt": 6, "ferry": [...]}`: the pack format and a copy of the shared file's `ferry.network` rows, so the file can be drawn on its own. |
| `net` | The network's polylines. |

The backdrop is a file of its own so that a starter file does not carry a
second copy of it and the map draws before it. The client asks for it right
behind the first map: after the starter and ahead of the full files, or,
without a starter, after the full files and ahead of the timetable. The map
draws without the grey lines until it lands. Behind a starter the full files
wait for it, 3 s at most: sharing the link with them, the lines came 1.2 s
later on slow 4G (6.1 s against 4.9 s) and the full files 0.7 s sooner. The
swap from the starter to the full atlas keeps it. `network_extent` is in
the shared file because the map's fitted extent counts the network: the
view does not move when the lines land. A failed fetch is not an error for
the visitor: it is logged, and behind a starter it is tried once more when
the full atlas is in.
The schematic brings its own network and does not fetch the file.

A polyline is a list of points `(x, y)` = (longitude, latitude) times 1e4,
the integers of the pack's polyline strings (whose wire order is latitude
first). Every coordinate is below 2^23 in magnitude; a decoder fails on any
other. All arithmetic is on integers below 2^53, so doubles decode exactly.

### Range decoder

Each stream is one binary range coder (LZMA's). Probabilities are 11-bit
(`p` in 1..2047, the chance of a 0 bit), all starting at 1024.

- Start: the first byte must be 0; `code` = bytes 1 to 4 (big-endian),
  `range` = 0xFFFFFFFF, position 5.
- Normalise: while `range` < 2^24: `range` <<= 8, `code` = (`code` << 8) |
  next byte (an error past the end).
- `bit(p)`: `bound` = (`range` >> 11) * `p`. If `code` < `bound`: `range` =
  `bound`, `p` += (2048 - `p`) >> 4, the bit is 0. Else `code` -= `bound`,
  `range` -= `bound`, `p` -= `p` >> 4, the bit is 1. Normalise.
- `raw(n)`: in chunks of `c` = min(n, 8) bits, high chunk first: `range` >>=
  `c`; `part` = `code` / `range` (integer; an error if it is 2^c or more);
  `code` -= `part` * `range`; `v` = (`v` << `c`) | `part`; normalise.
- End: the stream's last byte has been read, and no more.

### Integers

A model `Ints(nctx, nsign)` has `nctx` bit trees of 32 probabilities, one
mantissa table of 128 and `nsign` sign probabilities (at least one).

- `u(ctx)`: `m` = 1; five times `m` = 2`m` + `bit(tree[ctx * 32 + m])`; the
  length `b` = `m` - 32 (an error above 25). `b` = 0 gives 0. Else `a` = 1; if
  `b` >= 2, with `nb` = `b` - 1 and `na` = min(2, `nb`): `na` times `x` =
  `bit(man[b * 4 + mi])` (`mi` from 1, `mi` = 2`mi` + `x`), `a` = 2`a` + `x`;
  then if `nb` > `na`, `a` = (`a` << (`nb` - `na`)) | `raw(nb - na)`.
- `i(ctx, sctx)`: `a` = `u(ctx)`; if `a` != 0 and `bit(sign[sctx])` is 1, -`a`.

`C(v)` is min(bit length of |`v`|, 15); `S(v)` is 0, 1 or 2 for zero,
positive, negative.

### Steps

A step (dx, dy) after the previous step (pdx, pdy) of the same line or arc
((0, 0) before the first) uses two models, `A` = `Ints(256, 9)` and `B` =
`Ints(256, 27)`. The main axis is y when |pdy| > |pdx|, else x: (`pa`, `pb`)
is the previous step on (main, other).

```
a    = A.i(C(pa) * 16 + C(pb), S(pa) * 3 + S(pb))
pred = 0 if pa == 0, else round(a * pb / pa) clamped to [-2^24, 2^24]
b    = B.i(C(a) * 16 + C(pb), S(pb) * 9 + S(a) * 3 + S(pa)) + pred
```

`round` is JavaScript's `Math.round` (halves up): with `pa` > 0 (else negate
both), floor((2 * `a` * `pb` + `pa`) / (2 * `pa`)). The step is (`a`, `b`)
on (main, other).

### Nodes and references

The ends of lines (and of network arcs) are nodes, numbered in the order
they are first decoded. A reference to a node is coded from a point `f` (the
point decoded before it) with `R` = `Ints(4)` and `E` = `Ints(1)`:
`r` = `R.u(ctx)`; 0 is a new node (coded as a step or offset, then added);
1 is the node numbered `count - 1 - E.u(0)`; `r` >= 2 is entry `r - 2` of
the disk of `f`: the known nodes whose squared distance from `f` is at most
(4 * 2^s)^2, sorted by squared distance, then number. `s` is 9 for lines and
7 for the network; with cells of 2^s units (floor), the disk lies within 4
cells of `f`'s cell, so a decoder can search those 81 cells.

### Streams

**`sec`**: `n` = `u(0)` of a fresh `Ints(1)`, then `n` lines on the line
state: nodes (`s` = 9), `M` = `Ints(16)`, the reference models, `T` =
`Ints(2, 2)`, the step models, `last` = (0, 0), `pm` = 0. A line:

1. `m` = `M.u(C(pm))`; `pm` = `m`. `m` = 0 is an empty line.
2. First point: a reference (ctx 0, from `last`); a new node is `last` +
   (`T.i(0, 0)`, `T.i(1, 1)`).
3. `m` - 2 interior points, each the previous point plus a step.
4. If `m` > 1, the last point: a reference (ctx 1 when `m` = 2, else 2, from
   the point before it); a new node is that point plus one more step.
5. `last` = the last point.

**`in`**: `n` = `u(0)` of a fresh `Ints(1)`; a kind probability `K` and `D`
= `Ints(3, 3)`, `prev` = -1, `pd` = 0. Each inbound section: `bit(K)` = 1
is a new line on the line state as `sec` left it; 0 repeats a section:
`pd` = `D.i(S(pd), S(pd))`, `prev` += `pd`, the polyline is `sections[prev]`.

**`net`**: `H` = `Ints(2)`: the grid divisor `div` = `H.u(0)`, `n` =
`H.u(1)`. Its own state: nodes (`s` = 7), `K` = `Ints(1)`, 32 new-arc
probabilities `NF`, `CH` = `Ints(16)`, the reference models, `T` =
`Ints(2, 2)`, `MM` = `Ints(1)`, the step models, `last` = (0, 0), the arcs,
and per node its incident arcs as (arc, reversed, other end), in the order
they were added. A line is a walk over arcs:

1. `k` = `K.u(0)`; 0 is an empty line, else it has `k` - 1 arcs.
2. Start node: a reference (ctx 0, from `last`), or new as in `sec`.
3. Each arc, with `nc` = min(arcs at the current node, 15): `bit(NF[nc * 2 +
   (1 if not the line's first arc)])`. 1 is a new arc: `mi` = `MM.u(0)`
   interior points by steps from the current node, then the end node (a
   reference, ctx 1 when `mi` = 0 else 2, from the last point; a new node is
   one more step); record (arc, forward, end) at the start node, then (arc,
   reversed, start) at the end node. 0 is a known arc: entry `CH.u(nc)` of
   the current node's list. Either way the line continues with the arc's
   points (reversed when so recorded) after its first, and the walk moves to
   its other end.
4. `last` = the final node. Every coordinate is multiplied by `div`.

Encoder choices (another encoder must make the same ones to write the same
bytes, any choice decodes): a point equal to a known node is always coded
as a reference, by disk rank when in the disk, else by recency; an inbound
section equal to a section repeats the first such section; the network is
split into arcs at every line end and at every point with other than two
distinct neighbours over all lines, an arc known forwards or backwards is
always reused, and `div` is the greatest common divisor of all network
coordinates (10 today).

## Starter files (2026-12-16)

A starter is a small, self-contained file per configured city that holds only
what that city's opening outbound map draws, so the site draws it before the
full phase-1 files (shared + out-map) arrive. The client then builds the full
atlas from the full files and replaces the starter's atlas whole; nothing is
merged into a starter atlas (owner decision, `docs/DECISIONS.md` 2026-12-16).

| | |
|---|---|
| File | `atlas-v2-starter-<city>.safetensors.br`, `<city>` = the origin's `en` in lower case, other characters as `-` (`atlas-v2-starter-guangzhou.safetensors.br`) |
| Cities | `crfm_cn::STARTER_CITIES` (`pipeline/cn/src/lib.rs`), reached through `Country::starter_cities`: the one list |
| Writer | `pipeline/pack/src/starter.rs` (`build` the value, `encode` the file; `decode` reads it back), run by the `starters` program (`just starters`, and `scripts/rebuild_pack.sh` after `atlaspack`) |
| Reader | `web/src/data.ts` `fetchStarter` (`decodeStarterFile` in `web/src/lib/pack/starterFile.ts`, guard `requireStarter`); which visit uses which: `web/src/starter.ts` |
| Check | `encode` refuses a file that does not decode back to the value's JSON text. `audit` (pack pass, so CI `pack-audit`): each listed city's file is byte-equal to what `starters` derives from the pack, passes `starter::check`, and no unlisted starter file exists. `web/tests/starter.test.ts`: the browser decoder gives every value of the full files or the placeholder, and each file draws what the full files draw for its city |

The starter's content is this value:

```text
{"fmt": 6,
 "starter": {"origin": 0, "zh": "广州", "en": "Guangzhou"},
 "shared":  <atlas-v2-shared.json without the network's lines, the rows it does not need as placeholders>,
 "out_map": <atlas-v2-out-map.json, other origins without their map lists>}
```

### Container (`crfm-starter-1`, 2026-12-16)

The file stores that value in the pack's own compact formats; there is no
starter-specific codec. It is a safetensors file (the container of the
shared file, `geomcodec::write_container`) with:

| Part | Content |
|---|---|
| `__metadata__` | `{"format": "crfm-starter-1", "fmt": "6", "origin": "0", "zh": "广州", "en": "Guangzhou", "doc": ...}` (safetensors metadata values are strings). The build reads the header from here (`web/bundle.mjs`), without decoding the parts. |
| `shared` (`U8`) | The `shared` part as a shared file ("Compact geometry", `crfm-geom-2`): its polylines as range-coded streams, the rest as JSON. A placeholder section is an empty line. |
| `out_map` (`U8`) | The `out_map` part as an out-map flow file ("Flow maps", `crfm-flows-1`). An origin without its map lists codes as zero rows and zero runs. |

A reader decodes `shared` with the shared file's decoder and `out_map` with
the flow-map decoder (whose flow section ids come back absolute), then
checks the parts with `requireShared` and `requireOutMap` as for the full
files. The fmt of the metadata and of both parts must agree.

Placeholders stay stored: in this form they cost about 2.3 KB of the file
(sections, lines and stations as empty rows about 1.8 KB, the cities' empty
names 0.5 KB; a city placeholder's point has to stay), under 1%, so there is
no separate sparse form.

- **Same ids.** Every table keeps the full file's length and order, so an
  origin, city, station, section, train or line index means the same in both
  and the UI's state (selected city, pinned destination, hover) survives the
  swap. The client runs the full files' guards (`requireShared`,
  `requireOutMap`), `prepAtlas` and `buildOrigin` on it unchanged.
- **Kept rows**, for origin `o`: the sections of `o`'s flow rows, the `lines`
  they name and their ferry rows; the cities of `o`, its `dests` and
  `crow_km`; the stations its chords join and the close-up stations of those
  cities; the backdrop network's count, extent and ferry rows, not its lines
  ("The network file"). `in_sections` and `train_table` keep no row. Every other
  shared field (`fmt`, `build`, `calendar`, `about`, `class_buckets`)
  verbatim. In `out_map`, `o`'s entry verbatim; every other origin keeps its
  identity and counts with `dests`, `flows`, `chords`, `crow_km` empty.
- **Placeholders**: section `{"g":""}`, line `["",""]`, station
  `{"zh":"","en":""}`, train `{"code":"","class":"","ci":0}`, city
  `{"zh":"","en":"","pt":<its own point>}` (the fitted extent counts every
  city point). Nothing that reads a placeholder runs before the swap: the
  other origins, the inbound view, national mode, the tables and the
  animation wait for the full atlas.
- **Header figures** (trains in the pack, the origin's trains, cities and
  busiest flow) come out equal: `train_table` keeps its length, the origin's
  entry is verbatim.

Sizes (brotli), 广州: 124,132 bytes (765,685 decoded). By part, each
compressed on its own: the sections stream 79,240, the shared JSON without
geometry 35,143 (`city_table` 21.8 KB, `station_table` 5.0 KB, the sections'
other fields 5.1 KB, `lines` 3.6 KB), the out-map 10,699. Until 2026-12-17
the file also carried the backdrop network (107 KB more). A visit on a
starter city downloads 广州's map data twice (the starter, then the full
files), so its total grows by the starter's size.

**Adding a city.** Add its origin name to `STARTER_CITIES` in
`pipeline/cn/src/lib.rs`, run `just starters`, and commit the new
`web/public/assets/atlas-v2-starter-<city>.safetensors.br`. The build finds the file
and bakes it into the bundle and the page's pre-paint preload, so `?city=` for
that city starts from it; no client change. Removing a city: drop it from the
list and rerun `just starters` (it deletes the file). The audit fails on a
missing, stale or unlisted file.

## National files (2026-12-16)

`atlas-v2-national-index.bin`, `atlas-v2-national-entries.bin` and
`atlas-v2-national-trains.bin` are what the client loads in national mode:
exactly the content of their JSON twins, every value exact, with one
approved exception: the trains file's `extra_cum` is rounded to whole
metres (each cumulative value rounded, never the steps: `facts::steps_m`,
the form of the lengths file). `atlaspack` refuses a file that does not decode back to its
JSON (`extra_cum` rounded), `audit` checks the committed files the same way
(`check_national_compact`), and the JSON files stay in `web/public/assets`
for the tests and tools (the audit, the octi sha pin) but are not deployed
(`TOOLS_ONLY` in `web/bundle.mjs`). `atlas-v2-national.json` (33,708 bytes)
is unchanged.

- Writer and reference reader: `pipeline/pack/src/national.rs`
  (`encode_index` / `decode_index`, `encode_entries` / `decode_entries`,
  `encode_trains` / `decode_trains`), the stream container
  `pipeline/pack/src/varint.rs` (shared with the flow maps and the
  timetable), the route legs `pipeline/pack/src/legs.rs` (shared with the
  tables).
- Client readers: `web/src/lib/pack/national.ts` (`decodeNationalIndex`,
  `decodeNationalEntries`, `decodeNationalTrains`), the one varint stream
  reader `varint.ts` (the timetable's too) and the one route-leg reader
  `legs.ts` (the tables' too); wired in `web/src/atlasLoader.ts`.

### Container

The varint stream container of the flow maps: the format name, a fixed
header of varints, one varint byte length per stream, then the streams
(unsigned LEB128; signed values zigzag-coded). Every reader bounds each
count by the bytes left in its stream, refuses a reference or id out of
range, stream lengths that do not cover the file, and bytes left over.

### What each file refers to

All three refer to the timetable (`atlas-v2-timetable.bin`, the content of
`atlas-v2-schedules.json`: `schedules[t]` = the stops of `train_table` row
`t`, `[station, arr, dep, ...]`), which national mode loads anyway (the
national table is timed by it). Station
pairs, stop indices and minutes are read from it, so they are not stored.

| File | Also needs | Header |
|---|---|---|
| `crfm-ntrains-1` | the timetable | `fmt, n_sec, n_thr` |
| `crfm-nindex-1` | the timetable, the shared `station_table` (`city`) | `fmt, n_sec, n_train` |
| `crfm-nentries-1` | the timetable, the decoded index, the shared `train_table` (`ci`) | `fmt, n_sec, trains, ticks_per_min` |

### Route legs (trains and index)

A national train's path is cut at its stops: leg `i` runs from stop `i` to
stop `i + 1` (`stop_pos` has one entry per stop after the first), between
the two stations the timetable names. A train is "walked" (flag 1) when it
has a path; it then has one leg per stop after the first.

- **Trains.** Each leg is stored once per pair of stations
  (`legs::LegDict`): a leg walked from station `a` to `b` is kept in the
  `a <= b` direction (walked the other way: order reversed, each id
  `!id`). A leg's reference is its index among its pair's legs; the pair's
  next index means a new leg, read next from `leg_len` / `leg_id` / `flip`
  (the orientation the writer stored it in, `legs::choose_flips`). The path
  is the legs joined; `stop_pos` is the running sum of their lengths.
- **Index.** Per leg, the sections the leg counts on (flow section ids, and
  the section of each `on_sec` piece), each once, in the order the train
  first reaches them; stored once per directed station pair, referenced the
  same way. A train's `secs` are its legs' lists joined, each section once
  (first-reach order; the JSON sorts them and delta-codes them).

### Streams

Trains (`crfm-ntrains-1`):

| Stream | Per | Value |
|---|---|---|
| `meta` | file | JSON text `{chords, extra, on_sec}`, as the JSON file holds them |
| `walk` | train | 1 when the train has a path, else 0 |
| `ref` | leg | Reference among the station pair's legs |
| `leg_len`, `flip` | new leg | Its length; 1 when stored reversed |
| `leg_id` | new leg entry | zigzag of the signed id as stored |
| `cum_len` | extra piece | Number of points |
| `cum_step` | extra point | zigzag of the step in whole metres from the point before (the first from 0) |

Index (`crfm-nindex-1`):

| Stream | Per | Value |
|---|---|---|
| `hour`, `dist_km`, `dist_mi`, `dur` | train | zigzag of the bin (-1 = unknown) |
| `walk`, `ref` | train, leg | As in the trains file |
| `leg_len` | new list | Its length |
| `leg_sec` | new list entry | zigzag of the section id minus the entry before (the first from 0) |
| `ev_count` | train, dep then arr | Number of events read from timetable stops |
| `ev_gap` | event | Stop index minus the previous event's stop index plus one (the first from 0): stops ascending |
| `ex_count` | train, dep then arr | Number of events stored as they are |
| `ex_city`, `ex_min` | stored event | City id, minute of day |

An event read from stop `k` is the city of `station_table[schedules[t][k][0]]`
and the minute of day of the stop's departure (`dep`) or arrival (`arr`),
`mod 1440`. An event is stored as it is when no stop gives both (a station
without a `city`, a minute that is not the stop's own: 573 of 170,657
events). The reader sorts a train's events by city: `dep` / `arr` ascending,
`dep_min` / `arr_min` at the same places.

Entries (`crfm-nentries-1`): per train with sections, in the index's
first-reach order, the tick at which the train first reaches each section:

| Stream | Per | Value |
|---|---|---|
| `first` | train | zigzag of its first tick minus the first stop's departure (minute of day times `ticks_per_min`, 0 without one), wrapped into half a day either way |
| `step` | further section | zigzag of the tick minus the previous tick, wrapped the same way |

Ticks are taken `mod 1440 * ticks_per_min`. The reader places each tick in
`by_class[ci[t]][s]` and sorts each list (a counting sort over the day's
ticks, so every list fills in order); the client keeps them as one offset
and one `Uint16Array` per class (`NationalEntries`).

### Decoded forms in the client

The decoders return typed arrays where the data is large: the trains' paths
and stop positions as views into one `Int32Array` / `Uint32Array`; the
index's sections, cities and minutes as offset + value arrays
(`NationalIndex`); the entries as per-class offset + tick arrays
(`NationalEntries`). `nationalIndexFromPack` / `nationalEntriesFromPack`
build the same from the JSON for the tests and tools.

### Sizes

Brotli (quality 11, window 22), the 2026-12-16 pack:

| File | JSON | Compact | Largest streams |
|---|---|---|---|
| national-index | 525,436 | 125,231 | `leg_sec` 68.8 KB, `ev_gap` 15.2 KB, `ev_count` 10.1 KB, bins 21.9 KB |
| national-entries | 941,281 | 364,241 | `step` 358.4 KB, `first` 5.3 KB |
| national-trains | 363,904 | 108,604 | `leg_id` 81.4 KB, `meta` 10.4 KB, `leg_len` 5.7 KB, `cum_step` 5.4 KB |
| all three | 1,830,621 | 598,076 | |

Every value was compared with the JSON in Rust (`atlaspack`, `audit`), V8
(node) and JavaScriptCore (bun, `web/tests/nationalCompact.test.ts`): no
difference, the same digest in both engines.

Decode, Chrome at 4x CPU throttle, median of 9 (one task each): index 75 ms,
entries 67 ms, trains 44 ms, against 25, 15 and 24 ms for `JSON.parse` of the
JSON files. Heap in national mode with the animation open
(`web/tools/perf/memory.mjs`, settled): JS 93.0 to 75.4 MB, JS plus array
buffers 144.1 to 134.6 MB; peak JS plus array buffers 231.7 to 195.6 MB.

**Loading order.** All three files wait for the timetable, which national
mode loaded anyway; the entries also wait for the index. A visit that opens
in national mode holds the out tables (and the lengths that follow them)
until the national index has landed or failed, or national mode is left,
also when the full files failed behind a starter and Retry built them
(`releaseOutTables` in `web/src/atlasLoader.ts`): they are not needed for
the national map or its filters, and the bytes are the same.

**Not done, and why.** `atlas-v2-national.json` (33,708 bytes, the map's
first national file) as streams: about 15 KB less (its `total` and the
cities' `dep` / `arr` are sums of `by_class`), not worth a fourth format.
The national trains' paths as references into the out tables (90 % of each
path is its out-tables path): about 47 KB less than the legs (the heads
alone measured 62 KB), but a visit
with the inbound direction persisted, or one that holds the tables back,
would have to download the out tables (1.6 MB) first. Prediction with a range coder and heavy general
compressors were rejected earlier (decode time).

## Changing the layout

1. Change the writer and reader in `pipeline/pack/src/` (`timetable.rs`,
   `tables.rs`, `flows.rs` for the flow maps, `geomcodec.rs` for the shared
   file, `national.rs` for the national files, `starter.rs` for the starter container), and the client's in `web/src/lib/pack/`; bump the format
   name (`FORMAT`) in both, and the file name if the old file stays
   served anywhere. A starter follows the shared file and flow-map
   formats: rerun `just starters` after changing either.
2. Update this page.
3. Rebuild the pack (`docs/PIPELINE.md`); `atlaspack` refuses to write a
   file that does not decode back to its JSON, and `audit` re-checks the
   committed files in CI. `web/tests/wireFiles.test.ts` checks every value
   on JavaScriptCore (bun).
