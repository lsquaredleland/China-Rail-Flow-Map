//! The atlas audit: checks a built pack and recounts the atlas's flows.
//! Thin wiring: the checks live in `analyze_rs::audit` (see its module doc).
//!
//! - With `AUDIT_PACK_DIR`, the pack pass checks the packed v2 files and
//!   collects the goldens counters; `--pack-only` gates them and stops there.
//! - The full run reloads the recipe's inputs, recounts the outbound
//!   sections and adds `dropped_chains` / `flow_lost` to the counters.
//!
//! `--goldens <path>` (default `./goldens.json`) names the goldens file and
//! `--update-goldens` rebases it. Exit code 1 when a hard check or the
//! goldens gate fails.

use std::collections::BTreeMap;
use std::env;
use std::path::{Path, PathBuf};

use analyze_rs::atlas::corridor::{Corridor, LegCaches};
use analyze_rs::atlas::ctx::{select_cities, Ctx};
use analyze_rs::audit::chain_checks::*;
use analyze_rs::audit::goldens::gate_goldens;
use analyze_rs::audit::outbound::outbound_works;
use analyze_rs::audit::pack_pass::audit_pack;
use analyze_rs::audit::recount::{global_atomic_sections, Model};
use analyze_rs::country::China;
use analyze_rs::inputs;
use anyhow::ensure;
use clap::Parser;

/// Check a built pack against the goldens and recount the atlas's flows.
///
/// Set AUDIT_PACK_DIR to the pack directory to run the pack pass. The
/// recipe's inputs come from the environment (CRFM_DATA_DIR,
/// CRFM_OUTPUT_DIR, CRFM_OSM_PATH, ATLAS_*; docs/PIPELINE.md). Exits 1
/// when a hard check or the goldens gate fails.
#[derive(Parser)]
#[command(name = "audit")]
struct Args {
    /// With AUDIT_PACK_DIR: gate the pack counters only and stop (skips
    /// the full recount, so it needs no recipe inputs).
    #[arg(long)]
    pack_only: bool,
    /// The goldens file.
    #[arg(long, value_name = "PATH", default_value = "goldens.json")]
    goldens: PathBuf,
    /// Rewrite the goldens file with the current counters instead of gating.
    #[arg(long)]
    update_goldens: bool,
}

#[expect(
    clippy::cast_possible_wrap,
    reason = "counters reported to the goldens as i64 are far below 2^63"
)]
fn main() -> anyhow::Result<()> {
    let args = Args::parse();
    let mut pack: Option<(bool, BTreeMap<String, i64>)> = None;
    if let Ok(dir) = env::var("AUDIT_PACK_DIR") {
        ensure!(
            Path::new(&dir).is_dir(),
            "AUDIT_PACK_DIR={dir}: no such directory"
        );
        let r = audit_pack(Path::new(&dir), &China);
        if args.pack_only {
            let ok = r.0 & gate_goldens(&args.goldens, &r.1, args.update_goldens, true);
            std::process::exit(if ok { 0 } else { 1 });
        }
        pack = Some(r);
    }
    let inp = inputs::load(&China)?;
    let cx = Ctx::new(&inp);
    let selected = select_cities(&cx, false);
    let corr = Corridor::build(&cx);
    let mut lc = LegCaches::default();
    let out = outbound_works(&cx, &selected, &corr, &mut lc);
    let sec = global_atomic_sections(&cx, &out, &lc);
    let m = Model {
        cx: &cx,
        out,
        sec,
        lc,
    };

    let (dropped_chains, dropped_flow) = audit_dropped_chains(&m);
    let recounts = city_recounts(&m, &edge_to_chain(&m));
    audit_dedup_recount(&m, &recounts);
    audit_worst_chain(&m, &recounts);
    audit_junction_balance(&m, &recounts);

    if let Some((ok, mut counters)) = pack {
        counters.insert("dropped_chains".into(), dropped_chains as i64);
        counters.insert("flow_lost".into(), dropped_flow as i64);
        let ok = ok & gate_goldens(&args.goldens, &counters, args.update_goldens, false);
        std::process::exit(if ok { 0 } else { 1 });
    }
    Ok(())
}
