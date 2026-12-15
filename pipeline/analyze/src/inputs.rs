//! The recipe's input files, resolved from the environment and loaded once.
//! `atlas` (builder) and `audit` (recount) read exactly the same inputs; only
//! the parsing lives here, none of the aggregation.
//!
//! Environment: `CRFM_DATA_DIR`, `CRFM_OUTPUT_DIR`, `CRFM_OSM_PATH`,
//! `ATLAS_OVERRIDES`, `ATLAS_PAIR_PATHS`, `ATLAS_LEG_PATHS` (the last one is
//! read by `legs::load_leg_paths`), and the timetable source:
//! `CRFM_SCHEDULE` (a train export) with `CRFM_SCHEDULE_SUPPLEMENTS`; unset,
//! the 12306 deliverables in `CRFM_OUTPUT_DIR`. Either way the schedule is
//! loaded by the `crfm-schedule` crate, the router's loader.
//!
//! The schedule check: the router writes the fingerprint of the schedule it
//! loaded (`schedule_trains`, `schedule_sha256`) into the `summary.json`
//! next to its `leg_paths.json`. `load` compares that with its own load and
//! fails when they differ, since the leg paths would then belong to other
//! trains. A `summary.json` without the fields (written before the check
//! existed) or no `summary.json` only warns, unless
//! `ATLAS_SCHEDULE_CHECK=strict` (the e2e fixture test), which fails then
//! too.

use crate::country::Country;
use crate::geo::median;
use crate::legs::*;
use crate::names::clean;
use crate::osm;
use crate::timetable::Train;
use anyhow::{bail, Context};
use crfm_schedule::{Calendar, Fingerprint, SourceKind, Spec};
use serde_json::Value;
use std::collections::HashMap;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};

/// Where the recipe's directories are.
pub struct Paths {
    pub data_dir: PathBuf,
    pub files: PathBuf,
    pub overrides_path: PathBuf,
}

impl Paths {
    pub fn from_env() -> Paths {
        let data_dir = if let Ok(d) = env::var("CRFM_DATA_DIR") {
            PathBuf::from(d)
        } else if PathBuf::from("data").exists() {
            PathBuf::from("data")
        } else {
            PathBuf::from("../data")
        };
        let files = if let Ok(d) = env::var("CRFM_OUTPUT_DIR") {
            PathBuf::from(d)
        } else if PathBuf::from("output").exists() {
            PathBuf::from("output")
        } else {
            PathBuf::from("../output")
        };
        let overrides_path = env::var("ATLAS_OVERRIDES")
            .map_or_else(|_| data_dir.join("leg_overrides.json"), PathBuf::from);
        Paths {
            data_dir,
            files,
            overrides_path,
        }
    }
}

/// Station coordinates: GTFS first, else the nearest real OSM candidate to
/// the median of the name's candidates.
pub struct StationPoints {
    gtfs: HashMap<String, [f64; 2]>,
    osm: HashMap<String, Vec<[f64; 2]>>,
}

impl StationPoints {
    /// `[lat, lon]` of the name's real OSM candidate nearest `near` (`[lat, lon]`):
    /// picks between homonyms once the station's city is known.
    pub fn point_near(&self, name: &str, near: [f64; 2]) -> Option<[f64; 2]> {
        let d2 = |c: &[f64; 2]| (c[0] - near[0]).powi(2) + (c[1] - near[1]).powi(2);
        self.osm
            .get(name)?
            .iter()
            .min_by(|x, y| d2(x).total_cmp(&d2(y)))
            .copied()
    }

    /// `[lat, lon]` of a station name, if known.
    pub fn point(&self, name: &str) -> Option<[f64; 2]> {
        if let Some(p) = self.gtfs.get(name) {
            return Some(*p);
        }
        let cands = self.osm.get(name)?;
        let lats: Vec<f64> = cands.iter().map(|c| c[0]).collect();
        let lons: Vec<f64> = cands.iter().map(|c| c[1]).collect();
        let m = [median(&lats), median(&lons)];
        // nearest REAL candidate to the median point: independent lat/lon
        // medians invent phantom points for homonym stations (e.g. 迎宾路).
        cands
            .iter()
            .min_by(|x, y| {
                let dx = (x[0] - m[0]).powi(2) + (x[1] - m[1]).powi(2);
                let dy = (y[0] - m[0]).powi(2) + (y[1] - m[1]).powi(2);
                dx.total_cmp(&dy)
            })
            .copied()
    }
}

/// Everything both binaries read before they start counting.
pub struct Inputs {
    /// The country whose data the run reads (`crate::country`).
    pub country: &'static dyn Country,
    pub paths: Paths,
    pub override_map: OverrideMap,
    pub trains: Vec<Train>,
    /// Number of trains from the first timetable file (all of them for an
    /// export).
    pub d1_len: usize,
    /// `CRFM_SCHEDULE` only: per-train calendars (parallel to `trains`) and
    /// the export's date window. Its stop lists are also the schedules.
    pub calendar: Option<(Vec<Calendar>, Vec<String>)>,
    pub city_en: HashMap<String, String>,
    pub stations: StationPoints,
    pub path_map: PathMap,
    /// The raw OSM extract (kept for the way-class pass).
    pub osm_data: Vec<u8>,
    /// `[lon, lat]` of every node the routed geometry touches.
    pub coords: HashMap<i64, [f64; 2]>,
}

impl Inputs {
    /// English name of a city (falls back to the Chinese name).
    pub fn en(&self, c: &str) -> String {
        self.city_en
            .get(c)
            .cloned()
            .unwrap_or_else(|| c.to_string())
    }
}

/// Pair-path files in priority order (first record per pair wins):
/// `ATLAS_PAIR_PATHS` (comma-separated) or the canonical corridor-v3 file
/// plus the base pair geometry.
pub fn pair_path_files(data_dir: &std::path::Path) -> Vec<PathBuf> {
    match env::var("ATLAS_PAIR_PATHS") {
        Ok(v) => v.split(',').map(PathBuf::from).collect(),
        Err(_) => {
            let canon = data_dir.join("derived/corridor-v3/pair_paths_canonical.json");
            let mut list = Vec::new();
            if canon.exists() {
                list.push(canon);
            }
            list.push(data_dir.join("derived/pair_paths.json"));
            list.push(data_dir.join("derived/cs_out/pair_paths.json"));
            list
        }
    }
}

/// What the router's `summary.json` says about the schedule against this
/// run's `own` fingerprint: `Ok(None)` when they agree, `Ok(Some(warning))`
/// when the summary is missing or predates the fields (`Err` instead when
/// `strict`), `Err` when they differ.
pub fn schedule_check(
    summary: Option<&Value>,
    own: &Fingerprint,
    strict: bool,
) -> Result<Option<String>, String> {
    let theirs = summary.and_then(|s| {
        Some((
            s.get("schedule_trains")?.as_u64()?,
            s.get("schedule_sha256")?.as_str()?,
        ))
    });
    match theirs {
        Some((n, sha)) if n == own.trains as u64 && sha == own.sha256 => Ok(None),
        Some((n, sha)) => Err(format!(
            "the router loaded {n} trains (schedule_sha256 {sha}), this run loaded {} \
             (schedule_sha256 {}): its leg paths belong to another schedule. Re-run the \
             router on this schedule, or point ATLAS_LEG_PATHS at the run made from it",
            own.trains, own.sha256
        )),
        None => {
            let why = if summary.is_some() {
                "has no schedule_sha256 (written before the schedule check)"
            } else {
                "is missing"
            };
            if strict {
                Err(format!(
                    "the router's summary.json {why} (ATLAS_SCHEDULE_CHECK=strict)"
                ))
            } else {
                Ok(Some(format!(
                    "the router's summary.json {why}; cannot check that it loaded the same \
                     {} trains",
                    own.trains
                )))
            }
        }
    }
}

/// The schedule check (module header) against the router run that wrote
/// `leg_paths`; nothing to check when there is no leg-paths file.
fn check_router_schedule(trains: &[Train], leg_paths: &Path) -> anyhow::Result<()> {
    if !leg_paths.exists() {
        return Ok(());
    }
    let path = leg_paths.with_file_name("summary.json");
    let summary: Option<Value> = fs::read_to_string(&path)
        .ok()
        .map(|t| serde_json::from_str(&t).with_context(|| format!("parsing {}", path.display())))
        .transpose()?;
    let own = crfm_schedule::fingerprint(&crfm_schedule::normalise(trains));
    let strict = env::var("ATLAS_SCHEDULE_CHECK").is_ok_and(|v| v == "strict");
    match schedule_check(summary.as_ref(), &own, strict) {
        Ok(None) => println!(
            "schedule check: {} trains, schedule_sha256 {}, as the router ({})",
            own.trains,
            own.sha256,
            path.display()
        ),
        Ok(Some(w)) => println!("WARNING schedule check: {w} ({})", path.display()),
        Err(e) => bail!("schedule check failed: {e} ({})", path.display()),
    }
    Ok(())
}

/// Read and parse a JSON input, naming the file on failure.
fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> anyhow::Result<T> {
    let txt = fs::read_to_string(path).with_context(|| format!("reading {}", path.display()))?;
    serde_json::from_str(&txt).with_context(|| format!("parsing {}", path.display()))
}

/// Load the recipe inputs (prints the same progress lines the binaries
/// always printed). Fails, naming the file, on a missing or unparsable input.
pub fn load(country: &'static dyn Country) -> anyhow::Result<Inputs> {
    let paths = Paths::from_env();
    let mut override_map = load_overrides(&paths.overrides_path);
    load_leg_paths(&mut override_map, &paths.data_dir)?;
    let override_map = override_map;

    // ---- schedule: the router's loader, chosen the router's way ----
    let spec = match env::var("CRFM_SCHEDULE") {
        // relative to the working directory, as always
        Ok(p) => Spec {
            source: SourceKind::Export,
            export: std::path::absolute(&p).with_context(|| format!("CRFM_SCHEDULE={p}"))?,
            supplements: match env::var("CRFM_SCHEDULE_SUPPLEMENTS") {
                Ok(v) => v
                    .split(',')
                    .map(|s| {
                        std::path::absolute(s)
                            .with_context(|| format!("CRFM_SCHEDULE_SUPPLEMENTS={v}"))
                    })
                    .collect::<anyhow::Result<_>>()?,
                Err(_) => Vec::new(),
            },
        },
        Err(_) => Spec::default(),
    };
    let schedule = spec
        .open(&paths.files)
        .and_then(|src| src.load())
        .map_err(|e| anyhow::anyhow!("loading the schedule: {e}"))?;
    println!("{}", schedule.note);
    let (trains, d1_len) = (schedule.trains, schedule.per_file[0]);
    let calendar = schedule.calendars.map(|c| (c.per_train, c.window));
    check_router_schedule(&trains, &leg_paths_file(&paths.data_dir))?;
    println!("trains: {}", trains.len());

    let city_en: HashMap<String, String> = read_json(&paths.data_dir.join("city_en.json"))?;
    let osm_stations: HashMap<String, Vec<[f64; 2]>> =
        read_json(&paths.data_dir.join("osm_stations.json"))?;
    let mut gtfs: HashMap<String, [f64; 2]> = HashMap::new();
    let gtfs_path = paths.data_dir.join(country.stations_file());
    for line in fs::read_to_string(&gtfs_path)
        .with_context(|| format!("reading {}", gtfs_path.display()))?
        .lines()
        .skip(1)
    {
        let f: Vec<&str> = line.split(',').collect();
        if f.len() >= 4 {
            if let (Ok(lat), Ok(lon)) = (f[2].parse::<f64>(), f[3].parse::<f64>()) {
                gtfs.insert(clean(f[1]), [lat, lon]);
            }
        }
    }

    // ---- pair paths ----
    let mut path_map: PathMap = HashMap::new();
    for pth in pair_path_files(&paths.data_dir) {
        let pp: PPFile = read_json(&pth)?;
        for p in pp.pairs {
            let (a, b) = (clean(&p.from), clean(&p.to));
            let key = if a < b { (a, b) } else { (b, a) };
            path_map
                .entry(key)
                .or_insert((p.status.clone(), p.segments.clone()));
        }
    }
    println!("pair path entries: {}", path_map.len());

    // ---- needed node coords from the OSM extract ----
    let needed = osm::needed_nodes(&path_map, LEG_PATHS.get());
    println!("needed nodes: {}", needed.len());
    let osm_path = env::var("CRFM_OSM_PATH").map_or_else(
        |_| paths.data_dir.join(country.osm_extract()),
        PathBuf::from,
    );
    let osm_data =
        fs::read(&osm_path).with_context(|| format!("reading {}", osm_path.display()))?;
    println!("osm bytes: {}", osm_data.len());
    let coords = osm::node_coords(&osm_data, &needed);
    println!("coords resolved: {}", coords.len());

    Ok(Inputs {
        country,
        paths,
        override_map,
        trains,
        d1_len,
        calendar,
        city_en,
        stations: StationPoints {
            gtfs,
            osm: osm_stations,
        },
        path_map,
        osm_data,
        coords,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn schedule_check_fails_on_a_mismatch_and_warns_on_an_old_summary() {
        let own = Fingerprint {
            trains: 2,
            sha256: "ab".into(),
        };
        let same = json!({"schedule_trains": 2, "schedule_sha256": "ab"});
        assert_eq!(schedule_check(Some(&same), &own, true), Ok(None));
        let other = json!({"schedule_trains": 2, "schedule_sha256": "cd"});
        assert!(schedule_check(Some(&other), &own, false).is_err());
        let old = json!({"decisions": {}});
        assert!(matches!(
            schedule_check(Some(&old), &own, false),
            Ok(Some(_))
        ));
        assert!(matches!(schedule_check(None, &own, false), Ok(Some(_))));
        assert!(schedule_check(Some(&old), &own, true).is_err());
        assert!(schedule_check(None, &own, true).is_err());
    }
}
