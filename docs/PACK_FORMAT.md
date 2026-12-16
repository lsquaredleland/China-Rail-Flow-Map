# Pack format: the per-train tables files, the flow maps and the geometry facts

**Status:** current. Layout `crfm-tables-1` on pack `fmt` 6; the client has loaded the tables from these files since PR #140.

`atlas-v2-out-tables.safetensors` and `atlas-v2-in-tables.safetensors` are what
the client loads for the departures / arrivals tables and the train animation.
They hold exactly the content of `atlas-v2-out-tables.json` /
`atlas-v2-in-tables.json` (`atlaspack` and `audit` both assert this), stored as
integer columns so the browser can use them without parsing or building
objects.

- Writer: `pipeline/pack/src/columns.rs` (`encode_tables`; `decode_tables`
  rebuilds the JSON).
- Reader: `web/src/lib/decode.ts` (`readSafetensors`, `expandOutColumns`,
  `expandInColumns`).
- What the values *mean* (signed section ids, throats, chord legs, stop
  positions): the header comment of `pipeline/analyze/src/bin/atlaspack.rs`.
  This page covers how they are stored.

## Container

A standard [safetensors](https://huggingface.co/docs/safetensors) file:

```
u64 little-endian N | N bytes of JSON header | tensors, back to back
```

The header maps each tensor name to `{dtype, shape, data_offsets: [begin, end]}`
(byte offsets counted from the end of the header), plus `__metadata__`:

```json
{"__metadata__": {"format": "crfm-tables-1", "pack": "out-tables", "fmt": "6", "doc": "docs/PACK_FORMAT.md"},
 "path_off": {"dtype": "U32", "shape": [11249], "data_offsets": [0, 44996]},
 "paths":    {"dtype": "I16", "shape": [854298], "data_offsets": [..., ...]},
 ...}
```

- `format` names this column layout; readers refuse any other value. Bump it
  when you add, remove or reinterpret a tensor. `fmt` is the pack format
  (`DATA_FMT`, the same as every JSON file).
- `dtype` is `I16`, `I32` or `U32`, little-endian. Value tensors use the
  narrowest of I16 / I32 that holds every value, so the type can change
  between packs; readers must go by `dtype`. Offset tensors are always U32.
- `shape` is `[n]`, or `[rows, width]` for a table of fixed-width rows
  (flattened row by row).
- Alignment: the header is padded with spaces to a multiple of 8, and all
  4-byte tensors come before the 2-byte ones, so every tensor starts at a
  multiple of its element size. The client relies on this to take typed
  views (`new Int16Array(buffer, offset, length)`) without copying.

Any safetensors reader opens the files. In Python, `safetensors.numpy.load_file`
(after `brotli -d`) returns one numpy array per tensor. `cargo test -p crfm-pack columns`
checks the committed files with the reference `safetensors` crate.

## Offsets: how lists are stored

Every list of lists is stored like Arrow's `List` type (also called CSR): one
flat `values` tensor plus an `off` tensor with one entry more than there are
lists. List `i` is `values[off[i] .. off[i+1]]`. For a `[rows, width]` tensor,
the offsets count rows, not values.

## Tensors

`<rows>` / `<mark>` / `<lists>` are `deps` / `dep_off` / `calls` in the out
file, and `arrs` / `arr_len` / `in_calls` in the in file.

| Tensor | Shape | Meaning |
|---|---|---|
| `path_off`, `paths` | `[T+1]`, `[P]` | `paths[t]`, train `t`'s full path (signed section / throat ids), as offsets + values. `T` = `train_table` length; empty for trains with no row. |
| `stop_off`, `stop_pos` | `[T+1]`, `[S]` | Out file only: `stop_pos[t]`, the path position of each stop. |
| `chord_train` | `[C]` | The trains that have chord legs (legs without track geometry). |
| `chord_off`, `chord_legs` | `[C+1]`, `[L, 3]` | Their legs, `[stop, s0, s1]` in full-path positions; train `chord_train[i]` owns rows `chord_off[i] .. chord_off[i+1]`. |
| `row_off` | `[O+1]` | Origin `o`'s rows are `row_off[o] .. row_off[o+1]`. `O` = 102 origins. |
| `<rows>` | `[R, 9]` | One dep / arr row per row index, the same 9 fields as the JSON (`RawDep` / `RawArr` in `web/src/types.ts`; column names in `web/src/lib/pack/columns.ts`). |
| `<mark>` | `[R]` | Per row: `dep_off` (out, where the row's path starts inside its train's path) or `arr_len` (in, how long its prefix is). |
| `list_off` | `[O+1]` | Origin `o`'s call lists are `list_off[o] .. list_off[o+1]`, one per destination (out) / source (in) city. |
| `call_off`, `<lists>` | `[K+1]`, `[Q, 6 or 7]` | The call rows of each list, the same fields as the JSON (`RawCall` / `RawInCall`). |

## Worked example: rebuilding one departure row

For origin `o` and its `i`-th departure, in the out file:

```
r      = row_off[o] + i                      // global row index
row    = deps[r*9 .. r*9+9]                  // [train, from, dep, to, toCity, arr, dur, stops, km]
t      = row[0]
off    = dep_off[r]
path   = paths[path_off[t] + off .. path_off[t+1]]       // = JSON dep_secs[i]
sp     = stop_pos[stop_off[t] .. stop_off[t+1]]
stops  = sp[len(sp) - row[7] ..] each minus off           // = JSON dep_stop_pos[i]
legs   = chord legs of t with s0 >= off, positions minus off   // = JSON dep_chord_legs[i]
```

The in file is the same with `arrs`, and `path = paths[path_off[t] .. path_off[t] + arr_len[r]]`
(a prefix); its chord legs are those with `s1 <= arr_len[r]`, unshifted.
`expandOutColumns` / `expandInColumns` do exactly this, per origin, the first
time an origin's fields are read.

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
| `sec_cum` | lengths | `[n_sec][points]` f64 | Per section, the cumulative track km at each of its points (the first 0). The animation's distance space; a section's length is its last value. |
| `thr_cum` | lengths | `[n_thr][points]` f64 | The same per throat. |
| `extra_cum` | national trains | `[n_extra][points]` f64 | The same per extra piece. |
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

The octi schematic asset ships its own `sec_cum` / `thr_cum` / `extra_cum`
measured the same way on its schematic points (`docs/OCTI.md`); the client's
octi adapter swaps them in as each file arrives (the lengths file, the
national trains), with empty `ferry` facts.

**No `fmt` bump.** Every field is new and optional to older readers (no
existing field changes meaning, no id or row moves), and a client that needs
them checks for them at load, so a stale pack fails loudly instead of
drawing wrong. `DATA_FMT` stays 6.

## First-paint split (2026-12-15)

Phase 1 (`web/src/data.ts`) loads shared, out-map and the outline. What only
the animation reads lives in its own file:

| Field | File | Loaded |
|---|---|---|
| `throats`, `sec_cum`, `thr_cum` | `atlas-v2-lengths.json` (`{fmt, throats, sec_cum, thr_cum}`) | phase 2, in parallel with the out tables (which wait for it); also with the national trains. Only the 24h timeline, the animation and the isolated train read them, and all of those need the out tables or the national trains first. Until it merges, the atlas has no throats and no lengths (`applyLengths`). |

The values are byte-identical to what shared held. Guards: shared must not
carry any of the three fields (`requireShared` refuses a shared file from
before the split); the lengths file needs all three, one `thr_cum` per throat
(`requireLengths`) and one `sec_cum` per section (`requireLengthsFit`). The
audit checks the same (`check_split`). The octi asset's throats and lengths
swap in when the lengths file arrives (`applyOctiLengths`).

Sizes (brotli, the 2026-12-15 pack): shared 1,409,464 -> 571,315 bytes, so
phase 1 (shared + out-map + outline) 2,004,163 -> 1,166,014 bytes. The
lengths file is 845,519 bytes.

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

## Compact geometry (`crfm-geom-1`, 2026-12-16)

The client loads the shared file as `atlas-v2-shared.safetensors`: the same
content as `atlas-v2-shared.json`, with the polylines of `sections`,
`in_sections` and `network` stored as three range-coded streams instead of
polyline strings. Every point is exact (the pack's 1e4 integers). The JSON
file stays in `web/public/assets` for the tests, the tools and the octi
asset's sha pin, but is not deployed (`TOOLS_ONLY` in `web/bundle.mjs`).

- Writer and reference decoder: `pipeline/pack/src/geomcodec.rs`
  (`encode_shared`, `decode_shared`; `encode` / `decode` work on any subset
  of lines). `atlaspack` writes the file and refuses one that does not decode
  back to the JSON text; `audit` checks the committed file the same way;
  `geompack <pack_dir> --out-dir <dir>` writes it from a pack's JSON alone
  (the encoding is a pure function of it).
- Reader: `web/src/lib/pack/geomCodec.ts` (`decodeSharedFile`), called by
  `fetchShared` in `web/src/data.ts`; it rebuilds the JSON the loader got
  before (the `g` strings and `network` included), so nothing after the fetch
  changed. `web/tests/geomCodec.test.ts` compares every point with the JSON.

Sizes (brotli, the 2026-12-16 pack): the shared file 571,315 to 416,002
bytes; sections 224 to 167 KB, network 195 to 107 KB, in_sections 28 to
17 KB, the rest of the JSON 125 KB. Decode: about 0.1 s on a desktop, in
three tasks (one per stream).

### Container

safetensors (as the tables files): a `u64` header length, the JSON header,
the tensors. `__metadata__` is `{"format": "crfm-geom-1", "pack": "shared",
"fmt": "6", "doc": ...}`; readers refuse another `format`. Four `U8` tensors:

| Tensor | Content |
|---|---|
| `json` | The shared JSON (UTF-8) without the geometry strings: every `sections[i]` and `in_sections[i]` object lacks `g`, and `network` holds the number of network lines. To rebuild the JSON file, put `g` back as each object's first key and the network strings in place of the count. |
| `sec` | The sections' polylines, in order. |
| `in` | The inbound sections' polylines. Decoded after `sec`, on the same line state. |
| `net` | The network's polylines. |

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
| File | `atlas-v2-starter-<city>.json.br`, `<city>` = the origin's `en` in lower case, other characters as `-` (`atlas-v2-starter-guangzhou.json.br`) |
| Cities | `crfm_cn::STARTER_CITIES` (`pipeline/cn/src/lib.rs`), reached through `Country::starter_cities`: the one list |
| Writer | `pipeline/pack/src/starter.rs` (`build`, `encode`), run by the `starters` program (`just starters`, and `scripts/rebuild_pack.sh` after `atlaspack`) |
| Reader | `web/src/data.ts` `fetchStarter` (guard `requireStarter`); which visit uses which: `web/src/starter.ts` |
| Check | `audit` (pack pass, so CI `pack-audit`): each listed city's file equals what `starters` derives from the pack, passes `starter::check`, and no unlisted starter file exists. `web/tests/starter.test.ts`: each file draws what the full files draw for its city |

```text
{"fmt": 6,
 "starter": {"origin": 0, "zh": "广州", "en": "Guangzhou"},
 "shared":  <atlas-v2-shared.json with the rows it does not need as placeholders>,
 "out_map": <atlas-v2-out-map.json, other origins without their map lists>}
```

- **Same ids.** Every table keeps the full file's length and order, so an
  origin, city, station, section, train or line index means the same in both
  and the UI's state (selected city, pinned destination, hover) survives the
  swap. The client runs the full files' guards (`requireShared`,
  `requireOutMap`), `prepAtlas` and `buildOrigin` on it unchanged.
- **Kept rows**, for origin `o`: the sections of `o`'s flow rows, the `lines`
  they name and their ferry rows; the cities of `o`, its `dests` and
  `crow_km`; the stations its chords join and the close-up stations of those
  cities; the whole backdrop `network` (drawn on the opening map, and it sets
  the fitted extent). `in_sections` and `train_table` keep no row. Every other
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

Sizes (brotli, the 2026-12-16 pack), 广州: 353,017 bytes with the network,
158,200 without it (decided by measurement: `docs/DECISIONS.md`). A visit on
a starter city downloads 广州's map data twice (the starter, then the full
files), so its total grows by the starter's size.

**Adding a city.** Add its origin name to `STARTER_CITIES` in
`pipeline/cn/src/lib.rs`, run `just starters`, and commit the new
`web/public/assets/atlas-v2-starter-<city>.json.br`. The build finds the file
and bakes it into the bundle and the page's pre-paint preload, so `?city=` for
that city starts from it; no client change. Removing a city: drop it from the
list and rerun `just starters` (it deletes the file). The audit fails on a
missing, stale or unlisted file.

## Changing the layout

1. Change `encode_tables` / `decode_tables` in `columns.rs` and the reader in
   `decode.ts` (for the flow maps: `flows.rs` and `lib/pack/flows.ts`; for the
   shared file: `geomcodec.rs` and `geomCodec.ts`); bump `FORMAT` in both.
2. Update this page.
3. Rebuild the pack (`docs/PIPELINE.md`); `atlaspack` refuses to write a file
   that does not decode back to its JSON, and `audit` re-checks the committed
   files in CI.
