# Pack format: the per-train tables files and the geometry facts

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
| `ferry` | shared | `{sections, in_sections, network}`, each `[[index, k...]]` | The polylines of each list that are the Qiongzhou Strait ferry corridor, ascending; step `k` (point `k - 1` to point `k`) is the water leg. A corridor polyline without a water step has no `k`. `in_sections` indexes the in-map file's `in_sections`. |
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

Phase 1 (`web/src/data.ts`) loads shared, out-map and the outline. The two
largest fields of shared that first paint never reads live elsewhere:

| Field | File | Loaded |
|---|---|---|
| `sec_cum`, `thr_cum` | `atlas-v2-lengths.json` (`{fmt, sec_cum, thr_cum}`) | phase 2, in parallel with the out tables (which wait for it); also with the national trains. Only the 24h timeline, the animation and the isolated train read them, and all of those need the out tables or the national trains first. |
| `in_sections` | `atlas-v2-in-map.json` (top level, next to `origins`) | with in-map: phase 1 when the persisted direction is inbound, else on the first flip. Only the inbound view (its flows, tooltips, arrival rows) reads them, and it also needs in-map. |

Sizes (brotli, the 2026-12-15 pack): shared 1,409,464 -> 627,562 bytes, so
phase 1 (shared + out-map + outline) 2,004,163 -> 1,222,261 bytes, still over
M16's 1.1 MB (`docs/THIN_CLIENT.md`). The lengths file is 759,121 bytes. In-map
grows 565,757 -> 812,066: 8,605 of the 9,054 inbound sections repeat an
outbound polyline, so next to `sections` they cost only about 28 KB, but
alone they compress to about 246 KB. Moving them saves first paint 28 KB and
costs the inbound view about 218 KB; storing a repeated polyline as its
section index would recover that.

The values are byte-identical to what shared held (same section order, same
numbers). `ferry.in_sections` stays in shared (a few rows). Guards: shared
must not carry any of the three fields (`requireShared` refuses a shared
file from before the split), in-map must carry `in_sections`, the lengths
file needs both lists with one entry per section and throat
(`requireLengths`, `requireLengthsFit`). The audit checks the same
(`check_split`).

**No `fmt` bump.** A bump would mark every file (both safetensors headers,
the national files, the octi asset) as changed while only three files'
content moves, and `secdiff --packs` skips its structural comparison across
a format change, so the PR could not show that no flow, path or schedule
moved. The guards already refuse a mismatch on both sides at load: an older
client's `requireShared` fails on the missing `sec_cum` / `in_sections`, and
this client's refuses a shared file that still carries them, before the map
draws. `DATA_FMT` stays 6.

## Changing the layout

1. Change `encode_tables` / `decode_tables` in `columns.rs` and the reader in
   `decode.ts`; bump `FORMAT` in both.
2. Update this page.
3. Rebuild the pack (`docs/PIPELINE.md`); `atlaspack` refuses to write a file
   that does not decode back to its JSON, and `audit` re-checks the committed
   files in CI.
