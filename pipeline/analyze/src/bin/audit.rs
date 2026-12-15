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
use std::path::Path;

use analyze_rs::atlas::corridor::{Corridor, LegCaches};
use analyze_rs::atlas::ctx::{select_cities, Ctx};
use analyze_rs::audit::chain_checks::*;
use analyze_rs::audit::goldens::run_goldens_gate;
use analyze_rs::audit::outbound::outbound_works;
use analyze_rs::audit::pack_pass::audit_pack;
use analyze_rs::audit::recount::{global_atomic_sections, Model};
use analyze_rs::inputs;

fn main() {
    let mut pack: Option<(bool, BTreeMap<String, i64>)> = None;
    if let Ok(dir) = env::var("AUDIT_PACK_DIR") {
        let r = audit_pack(Path::new(&dir));
        if env::args().any(|a| a == "--pack-only") {
            let ok = r.0 & run_goldens_gate(&r.1, true);
            std::process::exit(if ok { 0 } else { 1 });
        }
        pack = Some(r);
    }
    let inp = inputs::load();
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
        let ok = ok & run_goldens_gate(&counters, false);
        std::process::exit(if ok { 0 } else { 1 });
    }
}
