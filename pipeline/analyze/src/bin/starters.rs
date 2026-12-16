//! starters: writes the starter files (docs/PACK_FORMAT.md "Starter files"),
//! one per city in the country's starter list (`Country::starter_cities`,
//! China: `crfm_cn::STARTER_CITIES`), derived from the pack's shared and
//! out-map files alone: no router, no OSM extract. Deterministic: the same
//! pack gives the same bytes. Writes `<name>.br` (what ships) into the output
//! dir and removes starter files of cities no longer listed.

use analyze_rs::country::{China, Country};
use anyhow::{anyhow, Context, Result};
use clap::Parser;
use crfm_pack::{pack, starter};
use std::path::PathBuf;

/// Write the starter files from a pack directory.
#[derive(Parser)]
#[command(name = "starters")]
struct Args {
    /// The pack directory to read (atlas-v2-shared.json and atlas-v2-out-map.json, `.br` or plain).
    #[arg(long, value_name = "DIR", default_value = "../web/public/assets")]
    pack: PathBuf,
    /// Where to write the starter files (default: the pack directory).
    #[arg(long, value_name = "DIR")]
    out: Option<PathBuf>,
}

fn main() -> Result<()> {
    let args = Args::parse();
    let out = args.out.unwrap_or_else(|| args.pack.clone());
    let shared = pack::read_json(&args.pack, "atlas-v2-shared.json");
    let out_map = pack::read_json(&args.pack, "atlas-v2-out-map.json");
    let mut written = Vec::new();
    for zh in China.starter_cities() {
        if starter::origin_index(&out_map, zh).is_err() {
            println!("{zh}: not an origin of this pack, no starter");
            continue;
        }
        let s = starter::build(&shared, &out_map, zh).map_err(|e| anyhow!("starter {zh}: {e}"))?;
        let en = s["starter"]["en"].as_str().unwrap_or_default();
        let name = format!("{}.br", starter::file_name(en));
        let raw = starter::encode(&s).map_err(|e| anyhow!("starter {zh}: {e}"))?;
        let br = starter::brotli(&raw);
        let path = out.join(&name);
        std::fs::write(&path, &br).with_context(|| format!("writing {}", path.display()))?;
        println!("{name}: {zh}, {} bytes, {} brotli", raw.len(), br.len());
        written.push(name);
    }
    for e in std::fs::read_dir(&out).with_context(|| format!("reading {}", out.display()))? {
        let name = e?.file_name().to_string_lossy().into_owned();
        if starter::is_starter_file(&name) && !written.contains(&name) {
            std::fs::remove_file(out.join(&name)).with_context(|| format!("removing {name}"))?;
            println!("removed {name} (not in the starter list)");
        }
    }
    Ok(())
}
