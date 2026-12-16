//! The starter files (docs/PACK_FORMAT.md "Starter files"): one per city in
//! `Country::starter_cities`, none for any other city, each byte-equal to what the `starters` program derives from this pack's
//! shared and out-map files, and each, on its own terms, the matching part of the
//! full pack (`crfm_pack::starter::check`). A starter left behind by a pack
//! change fails here. A listed city that is not an origin of this pack (the
//! synthetic e2e fixture has no 广州) expects no file: it is reported, and a
//! file left for it fails as unlisted.

use serde_json::Value;
use std::path::Path;

use super::json::pass_fail;
use crate::country::Country;
use crfm_pack::starter;

pub fn check_starters(dir: &Path, shared: &Value, out_map: &Value, country: &dyn Country) -> bool {
    let mut bad: Vec<String> = Vec::new();
    let mut expected = Vec::new();
    for zh in country.starter_cities() {
        if starter::origin_index(out_map, zh).is_err() {
            println!("AUDIT starter {zh}: not an origin of this pack, no starter expected");
            continue;
        }
        let want = match starter::build(shared, out_map, zh) {
            Ok(s) => s,
            Err(e) => {
                bad.push(format!("{zh}: {e}"));
                continue;
            }
        };
        let name = format!(
            "{}.br",
            starter::file_name(want["starter"]["en"].as_str().unwrap_or_default())
        );
        expected.push(name.clone());
        let got = std::fs::read(dir.join(&name))
            .map_err(|e| e.to_string())
            .and_then(|b| starter::unbrotli(&b));
        match got {
            Err(e) => bad.push(format!("{name}: {e}")),
            Ok(bytes) => {
                match starter::encode(&want) {
                    Ok(b) if b == bytes => {}
                    Ok(_) => bad.push(format!("{name}: stale (rerun `just starters`)")),
                    Err(e) => bad.push(format!("{name}: {e}")),
                }
                if let Err(e) =
                    starter::decode(&bytes).and_then(|s| starter::check(&s, shared, out_map))
                {
                    bad.push(format!("{name}: {e}"));
                }
            }
        }
    }
    if let Ok(rd) = std::fs::read_dir(dir) {
        let mut extra: Vec<String> = rd
            .filter_map(|e| e.ok().map(|e| e.file_name().to_string_lossy().into_owned()))
            .filter(|n| starter::is_starter_file(n) && !expected.contains(n))
            .collect();
        extra.sort();
        bad.extend(
            extra
                .into_iter()
                .map(|n| format!("{n}: not in the starter list")),
        );
    }
    println!(
        "AUDIT starter files ({} cities): {} {bad:?}",
        country.starter_cities().len(),
        pass_fail(bad.is_empty())
    );
    bad.is_empty()
}
