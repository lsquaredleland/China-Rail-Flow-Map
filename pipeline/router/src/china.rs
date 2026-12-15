//! The China datasets: the one place that knows today's file names and
//! formats. Implements the station matching inputs (osm_stations.json,
//! station_resolution.json, station_resolution_cs.json, --station-fixes),
//! the analyzer's baseline format (pair_distances.json, pair_paths.json;
//! where it is read from is `[baseline]` in the config) and the default
//! directory / OSM extract layout. Every file may be stored as `<name>.br`
//! (`crfm_schedule::read_text`); a missing one is an error.
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

use crate::baseline::{BasePaths, Baseline, PairRec};
use crate::config::{BaselineConfig, BaselineSource};
use crate::stations::{cluster, normalize_name as clean, Stations};

fn read_json(p: &Path) -> Value {
    let txt = crfm_schedule::read_text(p).unwrap_or_else(|e| panic!("{e}"));
    serde_json::from_str(&txt).unwrap_or_else(|e| panic!("parse {}: {e}", p.display()))
}

// ---- layout ----

/// `--data`, else $CRFM_DATA_DIR, else ./data, else ../data.
pub fn data_dir(arg: Option<String>) -> PathBuf {
    arg.map_or_else(
        || {
            if let Ok(d) = std::env::var("CRFM_DATA_DIR") {
                PathBuf::from(d)
            } else if PathBuf::from("data").exists() {
                PathBuf::from("data")
            } else {
                PathBuf::from("../data")
            }
        },
        PathBuf::from,
    )
}

/// `--files`, else $CRFM_OUTPUT_DIR, else ./output, else ../output.
pub fn files_dir(arg: Option<String>) -> PathBuf {
    arg.map_or_else(
        || {
            if let Ok(d) = std::env::var("CRFM_OUTPUT_DIR") {
                PathBuf::from(d)
            } else if PathBuf::from("output").exists() {
                PathBuf::from("output")
            } else {
                PathBuf::from("../output")
            }
        },
        PathBuf::from,
    )
}

/// `--osm`, else <data>/osm/china-rail.osm, else <project>/china-rail.osm.
pub fn osm_path(arg: Option<String>, data: &Path, project: &Path) -> PathBuf {
    arg.map_or_else(
        || {
            if data.join("osm/china-rail.osm").exists() {
                data.join("osm/china-rail.osm")
            } else {
                project.join("china-rail.osm")
            }
        },
        PathBuf::from,
    )
}

// ---- production baseline ----

/// The baseline `cfg` names: none, or pair_distances + pair_paths of each
/// frozen part (for China: the national and the C/S analyzer runs, in
/// `data/baseline/`; its PROVENANCE.md says how they were made).
pub fn load_baseline(data: &Path, cfg: &BaselineConfig) -> Baseline {
    match cfg.source {
        BaselineSource::None => Baseline::default(),
        BaselineSource::Frozen => {
            assert!(
                !cfg.parts.is_empty(),
                "[baseline] source = \"frozen\" needs `parts`"
            );
            let dir = data.join(&cfg.dir);
            let files = |name: &str| -> Vec<PathBuf> {
                cfg.parts.iter().map(|p| dir.join(p).join(name)).collect()
            };
            Baseline {
                pairs: load_pairs(&files("pair_distances.json")),
                paths: load_base_paths(&files("pair_paths.json")),
            }
        }
    }
}

/// Unordered name pair -> production records.
pub fn load_pairs(paths: &[impl AsRef<Path>]) -> HashMap<(String, String), Vec<PairRec>> {
    let mut out: HashMap<(String, String), Vec<PairRec>> = HashMap::new();
    for p in paths {
        let v = read_json(p.as_ref());
        for r in v["pairs"].as_array().unwrap() {
            let (a, b) = (
                clean(r["from"].as_str().unwrap()),
                clean(r["to"].as_str().unwrap()),
            );
            let key = if a < b { (a, b) } else { (b, a) };
            out.entry(key).or_default().push(PairRec {
                chord: r["chord_km"].as_f64().unwrap_or(0.0),
                track: r["track_km"].as_f64(),
                status: r["status"].as_str().unwrap_or("").to_string(),
                gap: r["gap_km"].as_f64(),
            });
        }
    }
    out
}

/// Production geometry; the first record per pair wins.
pub fn load_base_paths(paths: &[impl AsRef<Path>]) -> BasePaths {
    let mut out: BasePaths = HashMap::new();
    for p in paths {
        let v = read_json(p.as_ref());
        for r in v["pairs"].as_array().unwrap() {
            let (a, b) = (
                clean(r["from"].as_str().unwrap()),
                clean(r["to"].as_str().unwrap()),
            );
            let mut segs: Vec<Vec<u64>> = r["segments"]
                .as_array()
                .map(|ss| {
                    ss.iter()
                        .map(|s| {
                            s.as_array()
                                .unwrap()
                                .iter()
                                .filter_map(serde_json::Value::as_u64)
                                .collect()
                        })
                        .collect()
                })
                .unwrap_or_default();
            let key = if a < b {
                (a, b)
            } else {
                segs.reverse();
                for s in &mut segs {
                    s.reverse();
                }
                (b, a)
            };
            let status = r["status"].as_str().unwrap_or("").to_string();
            out.entry(key).or_insert((status, segs));
        }
    }
    out
}

// ---- station matching ----

/// Station points: osm_stations.json clustered at 3 km, overridden by
/// the analyzer's chosen clusters in each station_resolution.json, then
/// by `fixes` (same format), which therefore wins for the names it lists.
/// Every file must exist: a missing one would move station points silently.
pub fn load_stations(data: &Path, fixes: Option<PathBuf>) -> Stations {
    let mut resolutions = vec![
        data.join("station_resolution.json"),
        data.join("station_resolution_cs.json"),
    ];
    resolutions.extend(fixes);
    load_station_points(
        &data.join("osm_stations.json"),
        &resolutions
            .iter()
            .map(std::path::PathBuf::as_path)
            .collect::<Vec<_>>(),
    )
}

/// Station clustering radius for osm_stations.json (km).
const STATION_CLUSTER_KM: f64 = 3.0;

pub fn load_station_points(stations: &Path, resolutions: &[&Path]) -> Stations {
    let pt = |v: &Value| -> Option<[f64; 2]> {
        let a = v.as_array()?;
        Some([a[0].as_f64()?, a[1].as_f64()?])
    };
    let mut out = Stations::new();
    for (name, v) in read_json(stations).as_object().unwrap() {
        let pts: Vec<[f64; 2]> = v.as_array().into_iter().flatten().filter_map(pt).collect();
        if !pts.is_empty() {
            out.insert(clean(name), cluster(&pts, STATION_CLUSTER_KM));
        }
    }
    for r in resolutions {
        let v = read_json(r);
        for (name, rec) in v.as_object().unwrap() {
            let pts: Vec<[f64; 2]> = rec["clusters_chosen"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|c| pt(&c["point"]))
                .collect();
            if !pts.is_empty() {
                out.insert(clean(name), pts);
            }
        }
    }
    out
}
