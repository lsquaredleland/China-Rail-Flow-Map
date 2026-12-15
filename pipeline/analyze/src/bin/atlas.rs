//! Builds the flow atlas (`china-flow-atlas-data.json`, or `ATLAS_OUT`) from
//! the recipe's inputs. Thin wiring: the stages live in `analyze_rs::atlas`
//! (see its module doc) and `main` runs them in order.

use std::fs;
use std::path::PathBuf;

use analyze_rs::atlas::assemble::*;
use analyze_rs::atlas::closeup::*;
use analyze_rs::atlas::corridor::{Corridor, LegCaches};
use analyze_rs::atlas::ctx::{principal_points, select_cities, Ctx};
use analyze_rs::atlas::interner::Interner;
use analyze_rs::atlas::national::*;
use analyze_rs::atlas::output::*;
use analyze_rs::atlas::schedules::*;
use analyze_rs::atlas::sections::*;
use analyze_rs::atlas::walks::*;
use analyze_rs::atlas::works::*;
use analyze_rs::country::China;
use analyze_rs::inputs;
use analyze_rs::osm;
use analyze_rs::provenance;
use anyhow::Context;
use clap::Parser;

/// Build the flow atlas (v1 JSON) from the recipe's inputs.
///
/// Configured by the environment only (docs/PIPELINE.md step 5):
/// CRFM_DATA_DIR, CRFM_OUTPUT_DIR, CRFM_OSM_PATH, CRFM_SCHEDULE,
/// CRFM_SCHEDULE_SUPPLEMENTS, ATLAS_OVERRIDES, ATLAS_LEG_PATHS,
/// ATLAS_PAIR_PATHS, ATLAS_SCHEDULE_CHECK, CRFM_PIPELINE_TREE.
#[derive(Parser)]
#[command(name = "atlas")]
struct Args {
    /// Where to write the atlas [default: <CRFM_OUTPUT_DIR>/china-flow-atlas-data.json].
    #[arg(long = "out", env = "ATLAS_OUT", value_name = "PATH")]
    out: Option<PathBuf>,
}

#[expect(
    clippy::cast_possible_wrap,
    clippy::cast_precision_loss,
    reason = "table sizes reported as i64 stats and a file size in MB; all far below 2^52"
)]
fn main() -> anyhow::Result<()> {
    let args = Args::parse();
    let inp = inputs::load(&China)?;
    let out_path = args
        .out
        .unwrap_or_else(|| inp.paths.files.join("china-flow-atlas-data.json"));
    let ways = osm::scan_ways(&inp.osm_data);
    let cx = Ctx::new(&inp);
    let selected = select_cities(&cx, true);
    let city_pt = principal_points(&cx);
    let corr = Corridor::build(&cx);
    let mut lc = LegCaches::default();
    let mut it = Interner::new(inp.country);
    let out = outbound_works(&cx, &selected, &city_pt, &corr, &mut lc);
    let in_works = inbound_works(&cx, &selected, &city_pt, &corr);
    let in_throat_stations = resolve_inbound_legs(&cx, &out, &in_works, &corr, &mut lc);
    let leg_walks = orient_legs(&cx, &out.works, &in_works, &lc);
    let station_grid = throat_grid(&cx, &out.throat_stations);
    let in_station_grid = throat_grid(&cx, &in_throat_stations);
    let station_pts_all = section_station_points(&cx);
    let m = Model {
        cx: &cx,
        ways,
        selected,
        city_pt,
        corr,
        lc,
        out,
        in_works,
        leg_walks,
        station_grid,
        in_station_grid,
        station_pts_all,
    };
    let (works, in_works) = (&m.out.works, &m.in_works);
    let os = sections(
        &m,
        &mut it,
        works.iter().map(|w| &w.train_leg_keys),
        works
            .iter()
            .flat_map(|w| &w.deps)
            .map(|d| (&d.leg_keys[..], &d.leg_fwd[..])),
        false,
    );
    let (nat_legs, mut national) = national_table(&m, &os);
    let is_ = sections(
        &m,
        &mut it,
        in_works.iter().map(|w| &w.train_leg_keys),
        in_works
            .iter()
            .flat_map(|w| &w.arrs)
            .map(|a| (&a.leg_keys[..], &a.leg_fwd[..])),
        true,
    );
    let asm = assemble_origins(&m, &os, &is_, &mut it);
    let (mut national_trains, extra_chains) =
        national_trains_phase(&m, &os, &nat_legs, &national, &asm, &it);
    let schedules = schedules_phase(&m, &mut it);
    let network = network_backdrop(&cx);
    let throat_geo = throat_geometry(&cx, &asm, &extra_chains, &mut national_trains, &os, &is_);
    let (about, calendar) = about_and_calendar(&cx);
    national_cities(&m, &asm, &mut national, &mut it);
    let national_index = national_index_phase(&m, &national, &it);
    station_places(&cx, &m.city_pt, &mut it);
    closeup_stations(&cx, &m.selected, &mut it);
    let mut stats: std::collections::BTreeMap<String, i64> = Default::default();
    stats.insert("origins".into(), asm.origins.len() as i64);
    stats.insert("sections".into(), os.sections.len() as i64);
    stats.insert("in_sections".into(), is_.sections.len() as i64);
    stats.insert("section_points".into(), os.total_sec_pts as i64);
    stats.insert("city_table".into(), it.city_table.len() as i64);
    stats.insert("station_table".into(), it.station_table.len() as i64);
    stats.insert("train_table".into(), it.train_table.len() as i64);
    stats.insert("network_polylines".into(), network.len() as i64);
    stats.insert("throats".into(), throat_geo.len() as i64);
    stats.insert("lines".into(), it.line_table.len() as i64);
    let out = AtlasOut {
        build: provenance::build_block(&inp),
        about,
        origins: asm.origins,
        sections: os.sections,
        in_sections: is_.sections,
        lines: it.line_table,
        throats: throat_geo,
        city_table: it.city_table,
        station_table: it.station_table,
        train_table: it.train_table,
        network,
        stats,
        schedules,
        national,
        national_trains,
        national_index,
        calendar,
    };

    let txt = serde_json::to_string(&out).context("serialising the atlas")?;
    fs::write(&out_path, &txt).with_context(|| format!("writing {}", out_path.display()))?;
    println!(
        "wrote {} ({:.2} MB)",
        out_path.display(),
        txt.len() as f64 / 1e6
    );
    Ok(())
}
