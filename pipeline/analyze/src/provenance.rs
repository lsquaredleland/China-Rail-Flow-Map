//! Build provenance, the part that reads the build's inputs: the `build`
//! block `atlas` writes (its shape and the hash rules: `crfm_pack::provenance`).
//! Everything else about provenance is re-exported from there.

use crate::inputs::{pair_path_files, Inputs};
use crate::legs::leg_paths_file;
pub use crfm_pack::provenance::*;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::PathBuf;

/// SHA-256 of the files' bytes concatenated in order; `None` if any is missing.
/// A file stored as `<name>.br` hashes as its plain bytes
/// (`crfm_schedule::read_bytes`), so the hash does not depend on how an
/// input is stored.
pub fn sha256_files(paths: &[PathBuf]) -> Option<String> {
    let mut h = Sha256::new();
    for p in paths {
        h.update(crfm_schedule::read_bytes(p).ok()?);
    }
    Some(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// The `build` block for the inputs this run read.
pub fn build_block(inp: &Inputs) -> Value {
    let leg = leg_paths_file(&inp.paths.data_dir);
    let pair = pair_path_files(&inp.paths.data_dir);
    let mut b = json!({
        "pipeline_tree": pipeline_tree(),
        "osm_sha256": sha256_hex(&inp.osm_data),
        "leg_paths_sha256": sha256_files(&[leg]),
        "pair_paths_sha256": sha256_files(&pair),
        "overrides_sha256": sha256_files(std::slice::from_ref(&inp.paths.overrides_path)),
    });
    let closeups = inp.paths.data_dir.join("closeup_stations.json");
    if closeups.exists() {
        b["closeups_sha256"] = json!(sha256_files(&[closeups]));
    }
    if let Ok(p) = std::env::var("CRFM_SCHEDULE") {
        let mut files = vec![PathBuf::from(p)];
        if let Ok(v) = std::env::var("CRFM_SCHEDULE_SUPPLEMENTS") {
            files.extend(v.split(',').map(PathBuf::from));
        }
        b["schedule_sha256"] = json!(sha256_files(&files));
    }
    if pipeline_dirty() {
        b["dirty"] = json!(true);
    }
    b
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_files_concatenates_in_order_and_needs_every_file() {
        let d = std::env::temp_dir().join(format!("prov-test-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let (a, b) = (d.join("a"), d.join("b"));
        std::fs::write(&a, "ab").unwrap();
        std::fs::write(&b, "c").unwrap();
        assert_eq!(
            sha256_files(&[a.clone(), b.clone()]),
            Some(sha256_hex(b"abc"))
        );
        assert_ne!(sha256_files(&[b, a.clone()]), Some(sha256_hex(b"abc")));
        assert_eq!(sha256_files(&[a, d.join("missing")]), None);
        std::fs::remove_dir_all(&d).ok();
    }
}
