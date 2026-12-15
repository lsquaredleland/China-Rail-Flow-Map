# crfm-pack

The v2 pack format, shared by the programs that write it (`atlaspack`), check
it (`audit`) and diff it (`secdiff`). It knows the pack's bytes and nothing
about how the atlas is built or which country it maps. The format itself is
documented in `docs/PACK_FORMAT.md`; the crate layout in `docs/PIPELINE.md`.

## Library (`src/lib.rs`)

| Module | Does |
|---|---|
| `pack` | `DATA_FMT`, reading pack files (`.json.br` or `.json`), flow-row and table expansion |
| `columns` | The per-train tables as safetensors integer columns (writer and reader) |
| `provenance` | The build block's hash and pipeline tree, and `shared.about` |
| `facts` | Geometry facts the client reads instead of deriving (track lengths, a water crossing's split), computed on the client's own decoded points |
| `packdiff` | The diff of two packs that `secdiff --packs` prints |

## Binaries (`src/bin/`)

| Bin | Does |
|---|---|
| `secdiff` | Section-level diff between two atlas builds (v1), or a Markdown summary of two v2 packs (`--packs`, the CI `pack-diff` comment) |

Run from `pipeline/`: `cargo run --release -p crfm-pack --bin secdiff`.
