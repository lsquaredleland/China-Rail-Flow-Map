# One entry point for the common commands (https://just.systems). `just` lists them.
# `just check` is exactly what CI's fast jobs run: run it before every push.

set shell := ["bash", "-euo", "pipefail", "-c"]

# List the recipes.
default:
    @just --list

# Everything CI checks quickly: docs (em dashes), scripts (ruff, shellcheck), pipeline (fmt, clippy, tests), web (types, lint, build, tests).
check: check-docs check-scripts check-pipeline check-web

# Docs and comments: no em dashes (AGENTS.md).
check-docs:
    python3 -I scripts/check_em_dashes.py

# Scripts: ruff (ruff.toml), shellcheck, and every Python script compiles.
check-scripts:
    ruff check scripts
    git ls-files 'scripts/*.sh' 'scripts/**/*.sh' | xargs shellcheck -S warning
    git ls-files 'scripts/*.py' 'scripts/**/*.py' | xargs -n1 python3 -I -m py_compile

# Rust: format check, clippy with warnings as errors, unit tests.
check-pipeline:
    cd pipeline && cargo fmt --all -- --check
    cd pipeline && cargo clippy --locked --workspace --all-targets -- -D warnings
    cd pipeline && cargo test --locked --workspace

# Needs cargo-deny (`cargo install cargo-deny@0.22.3 --locked`); the weekly audit adds advisories.
# Pipeline dependency policy (pipeline/deny.toml): bans, licences, sources, as on PRs.
deny:
    cd pipeline && cargo deny --locked check bans licenses sources

# Web: typecheck, lint, production build (with its budget checks), bun tests.
check-web:
    cd web && bun install --frozen-lockfile
    cd web && bun run fmt:check
    cd web && bun run typecheck
    cd web && bun run lint
    cd web && bun run knip
    cd web && bun run build
    # a minute a test, not bun's 5 s: slow CI runners took 18 s over one that unpacks the whole pack
    cd web && bun run test

# Format in place: Rust (rustfmt) and web (oxfmt, .oxfmtrc.json).
fmt:
    cd pipeline && cargo fmt --all
    cd web && bun run fmt

# Build web/dist.
build:
    cd web && bun run build

# Serve web/dist with the production headers on http://localhost:8766 (port overridable).
serve port="8766": build
    cd web && node tools/serve.mjs --dir dist --port {{port}}

# Boot web/dist in headless Chrome (the CI web-smoke job).
smoke: build
    cd web && node tools/smoke.mjs

# Screenshot scenarios into web/shots-out (env SHOTS_THEME, SHOTS_QUERY; see tools/shots/shots.mjs).
shots *args: build
    cd web && node tools/shots/shots.mjs dist shots-out {{args}}

# Pixel-compare two screenshot folders.
shots-cmp a b *args:
    cd web && node tools/shots/cmp.mjs {{a}} {{b}} {{args}}

# Rebuild the pack into <out> (router, atlas, atlaspack) from the committed inputs plus data/INPUTS.sha256, and audit it (docs/PIPELINE.md step 5).
pack-rebuild out:
    scripts/rebuild_pack.sh {{out}} --audit

# Rewrite the starter files (a city's opening map, drawn before the full data) from the committed
# pack, for the cities in crfm_cn::STARTER_CITIES (docs/PACK_FORMAT.md "Starter files").
starters:
    cd pipeline && cargo run --locked --release -q -p analyze-rs --bin starters -- --pack ../web/public/assets

# Byte-compare the committed pack with a rebuilt one (prints "PASS: pack identical").
pack-cmp out:
    node scripts/cmp_pack.mjs web/public/assets {{out}}

# Audit the committed pack against pipeline/goldens.json (the CI pack-audit job).
pack-audit:
    cd pipeline && AUDIT_PACK_DIR=../web/public/assets cargo run --locked --release -p analyze-rs --bin audit -- --pack-only --goldens goldens.json

# Rebuild the octi schematic asset (macOS, about 6 minutes; docs/OCTI.md).
octi:
    scripts/octi/build.sh

# Rebuild the self-hosted web fonts (subset woff2 + web/src/styles/fonts.css) from the pinned
# upstream fonts, the pack and the UI source. Rerun after the pack or UI copy gains characters.
fonts:
    uv run -q --with fonttools==4.60.2 --with brotli==1.1.0 python3 -I scripts/fonts/build_fonts.py
