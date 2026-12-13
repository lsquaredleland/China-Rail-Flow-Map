//! End-to-end run of the real pipeline binaries on the synthetic fixture
//! `pipeline/fixtures/mini` (its README describes the network and the
//! timetable). The chain is the recipe's (`scripts/rebuild_pack.sh`):
//! corridor-router -> atlas -> atlaspack -> audit (the full audit, with the
//! fixture's own goldens, since the fixture has the OSM extract).
//!
//! What it asserts:
//! - (a) every step exits 0;
//! - (b) determinism: the chain runs twice, the router once with
//!   `--threads 1` and once with `--threads 4`, and every output file is
//!   byte-identical between the two runs;
//! - (c) golden hashes: the SHA-256 of every output file equals
//!   `pipeline/fixtures/mini/expected.sha256`, so any change to what the
//!   pipeline writes for the fixture shows up in the diff;
//! - (d) the owner rules on the output: double track is one corridor, and a
//!   train counts once per section even when it covers the track twice;
//! - (e) the router, atlas and audit load the same schedule: atlas and audit
//!   run with `ATLAS_SCHEDULE_CHECK=strict` and fail unless the router's
//!   `summary.json` carries the same `schedule_sha256` and train count.
//!
//! To accept an intended output change, regenerate the hashes and the
//! fixture's audit goldens, then review the diff:
//!
//! ```sh
//! cd pipeline && UPDATE_MINI_GOLDENS=1 cargo test -p analyze-rs --test e2e_mini
//! ```
//!
//! `summary.json` (router timings) is the one output left out of (b) and
//! (c); (e) reads it. The corridor-router binary belongs to another crate, so Cargo does
//! not build it for this test; the test builds it with the same cargo,
//! profile and target directory first.

use analyze_rs::provenance::sha256_hex;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

const UPDATE_ENV: &str = "UPDATE_MINI_GOLDENS";

fn fixture() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/mini")
}

/// Run a command; panic with its output unless it exits 0 (assertion a).
fn run(name: &str, cmd: &mut Command, log: &Path) {
    let out = cmd
        .output()
        .unwrap_or_else(|e| panic!("{name}: spawn: {e}"));
    let mut text = out.stdout.clone();
    text.extend_from_slice(&out.stderr);
    fs::write(log, &text).unwrap();
    assert!(
        out.status.success(),
        "{name} failed ({}):\n{}",
        out.status,
        String::from_utf8_lossy(&text)
    );
}

/// Build corridor-router next to this crate's binaries and return its path.
fn router_bin() -> PathBuf {
    let atlas = PathBuf::from(env!("CARGO_BIN_EXE_atlas"));
    let profile_dir = atlas.parent().unwrap();
    let target_dir = profile_dir.parent().unwrap();
    let mut cmd = Command::new(env!("CARGO"));
    cmd.current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join(".."))
        .args(["build", "--locked", "-q", "-p", "corridor-router"])
        .args(["--bin", "corridor-router", "--target-dir"])
        .arg(target_dir);
    if profile_dir.file_name().is_some_and(|n| n == "release") {
        cmd.arg("--release");
    }
    let status = cmd.status().expect("spawn cargo");
    assert!(status.success(), "cargo build corridor-router failed");
    let bin = profile_dir.join(format!("corridor-router{}", std::env::consts::EXE_SUFFIX));
    assert!(bin.exists(), "{} missing after the build", bin.display());
    bin
}

/// The whole chain into `dir`, the router with `threads` threads.
fn chain(router: &Path, dir: &Path, threads: u32) {
    let fx = fixture();
    let (data, files) = (fx.join("data"), fx.join("output"));
    let (r, p) = (dir.join("router"), dir.join("pack"));
    fs::create_dir_all(&p).unwrap();
    // The build block must not depend on the checkout: a fixed tree, and no
    // git repository for the `dirty` probe.
    let env: Vec<(&str, PathBuf)> = vec![
        ("CRFM_DATA_DIR", data.clone()),
        ("CRFM_OUTPUT_DIR", files.clone()),
        ("CRFM_OSM_PATH", data.join("mini.osm")),
        ("ATLAS_OVERRIDES", data.join("leg_overrides.json")),
        ("CRFM_SCHEDULE", files.join("trains-all.json")),
        (
            "CRFM_SCHEDULE_SUPPLEMENTS",
            files.join("train-operating-days.json"),
        ),
        ("ATLAS_LEG_PATHS", r.join("leg_paths.json")),
        ("ATLAS_PAIR_PATHS", r.join("pair_paths_canonical.json")),
        ("ATLAS_OUT", p.join("china-flow-atlas-data.json")),
        ("CRFM_PIPELINE_TREE", PathBuf::from("mini-fixture")),
        // the router run is fresh, so its summary.json must carry the
        // schedule fingerprint and match atlas's and audit's own load
        ("ATLAS_SCHEDULE_CHECK", PathBuf::from("strict")),
        ("GIT_DIR", dir.join("no-git")),
    ];
    let cmd = |bin: &Path| {
        let mut c = Command::new(bin);
        c.current_dir(dir).envs(env.iter().map(|(k, v)| (*k, v)));
        c
    };
    run(
        "corridor-router",
        cmd(router)
            .arg("--data")
            .arg(&data)
            .arg("--files")
            .arg(&files)
            .arg("--osm")
            .arg(data.join("mini.osm"))
            .arg("--out")
            .arg(&r)
            .arg("--config")
            .arg(fx.join("../../router/recipe.toml"))
            .args(["--threads", &threads.to_string()]),
        &dir.join("router.log"),
    );
    run(
        "atlas",
        &mut cmd(Path::new(env!("CARGO_BIN_EXE_atlas"))),
        &dir.join("atlas.log"),
    );
    run(
        "atlaspack",
        cmd(Path::new(env!("CARGO_BIN_EXE_atlaspack")))
            .arg("--in")
            .arg(p.join("china-flow-atlas-data.json"))
            .arg("--out-dir")
            .arg(&p),
        &dir.join("pack.log"),
    );
    let mut audit = cmd(Path::new(env!("CARGO_BIN_EXE_audit")));
    audit
        .env("AUDIT_PACK_DIR", &p)
        .arg("--goldens")
        .arg(fx.join("goldens.json"));
    if std::env::var_os(UPDATE_ENV).is_some() {
        audit.arg("--update-goldens");
    }
    run("audit", &mut audit, &dir.join("audit.log"));
}

/// Relative path -> SHA-256 of every output file but `router/summary.json`.
fn hashes(dir: &Path) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    for sub in ["router", "pack"] {
        let mut names: Vec<_> = fs::read_dir(dir.join(sub))
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        for n in names {
            let rel = format!("{sub}/{n}");
            if rel != "router/summary.json" {
                out.insert(rel.clone(), sha256_hex(&fs::read(dir.join(&rel)).unwrap()));
            }
        }
    }
    out
}

fn read_json(p: &Path) -> Value {
    serde_json::from_str(&fs::read_to_string(p).unwrap()).unwrap()
}

/// Decode a v2 pack polyline (Google encoding at 1e4, atlaspack.rs) into
/// `[lat, lon]` points.
fn polyline(s: &str) -> Vec<[f64; 2]> {
    let (mut pts, mut acc, mut i) = (Vec::new(), [0i64; 2], 0usize);
    let b = s.as_bytes();
    while i < b.len() {
        for a in &mut acc {
            let (mut shift, mut v) = (0, 0i64);
            loop {
                let c = i64::from(b[i]) - 63;
                i += 1;
                v |= (c & 0x1f) << shift;
                shift += 5;
                if c < 0x20 {
                    break;
                }
            }
            *a += if v & 1 == 1 { !(v >> 1) } else { v >> 1 };
        }
        pts.push([acc[0] as f64 / 1e4, acc[1] as f64 / 1e4]);
    }
    pts
}

/// Fixture layout (README): the double track 甲城-乙城 runs between the
/// switches 2 and 3 on two ways, the north track (high speed, nodes 10..=13)
/// and the south track (nodes 20..=23), 50 to 100 m apart. The branch to
/// 丁城 leaves the main line at junction node 5 and runs north.
const NORTH: [u64; 4] = [10, 11, 12, 13];
const SOUTH: [u64; 4] = [20, 21, 22, 23];

/// (d) The owner rules, checked on one run's outputs.
fn owner_rules(dir: &Path) {
    let fx = fixture();
    let trains = read_json(&fx.join("output/trains-all.json"));
    let sup = read_json(&fx.join("output/train-operating-days.json"));
    // Stop names per train code, placeholder lists filled from the supplement.
    let stops: BTreeMap<String, Vec<String>> = trains["trains"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| {
            let mut s = &t["stops"];
            if s[0]["name"] == "" {
                s = &sup["trains"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|x| x["train_no"] == t["train_no"])
                    .unwrap()["stops"];
            }
            let names = s
                .as_array()
                .unwrap()
                .iter()
                .map(|x| x["name"].as_str().unwrap().to_string())
                .collect();
            (t["code"].as_str().unwrap().to_string(), names)
        })
        .collect();
    let calling_at = |st: &str| stops.values().filter(|s| s.iter().any(|x| x == st)).count();

    // Double track, router side: every drawn path between the switches keeps
    // to one of the two parallel ways, the same one for every train.
    let r = dir.join("router");
    let mut segs: Vec<Value> = read_json(&r.join("leg_paths.json"))
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|l| l["segments"].as_array().unwrap().clone())
        .collect();
    segs.extend(
        read_json(&r.join("pair_paths_canonical.json"))["pairs"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|p| p["segments"].as_array().unwrap().clone()),
    );
    let used: HashSet<u64> = segs
        .iter()
        .flat_map(|s| s.as_array().unwrap().iter().map(|n| n.as_u64().unwrap()))
        .collect();
    let (on_n, on_s) = (
        NORTH.iter().any(|n| used.contains(n)),
        SOUTH.iter().any(|n| used.contains(n)),
    );
    assert!(
        on_n != on_s,
        "double track split: router paths use the north track {on_n}, the south track {on_s}"
    );

    // Pack side: classify each national section by its midpoint, and check
    // its distinct-train count against the timetable.
    let p = dir.join("pack");
    let shared = read_json(&p.join("atlas-v2-shared.json"));
    let national = read_json(&p.join("atlas-v2-national.json"));
    let total = national["total"].as_array().unwrap();
    let k_class = national["by_class"][6].as_array().unwrap();
    let sections = shared["sections"].as_array().unwrap();
    let (mut double, mut branch) = (Vec::new(), Vec::new());
    for (i, s) in sections.iter().enumerate() {
        let pts = polyline(s["g"].as_str().unwrap());
        let n = pts.len() as f64;
        let lat = pts.iter().map(|p| p[0]).sum::<f64>() / n;
        let lon = pts.iter().map(|p| p[1]).sum::<f64>() / n;
        if lat > 30.01 {
            branch.push(i);
        } else if lon < 110.3 {
            double.push(i);
            // all of the corridor's flow drawn on one line, not one per track
            assert!(
                pts.iter().all(|p| (p[0] - pts[0][0]).abs() < 1e-4),
                "section {i} wanders between the parallel tracks: {pts:?}"
            );
        }
    }
    assert!(!double.is_empty(), "no section on the double track");
    let ab = calling_at("甲城");
    for &i in &double {
        assert_eq!(
            total[i].as_u64().unwrap() as usize,
            ab,
            "double-track section {i} carries {} of the {ab} trains: flow split across the tracks",
            total[i]
        );
    }

    // Once per section: every train calling at 丁城 runs the branch; K3 and
    // K4 reverse there and cover it twice, but count once.
    assert!(!branch.is_empty(), "no section on the branch");
    let to_d = calling_at("丁城");
    let k_to_d = stops
        .iter()
        .filter(|(c, s)| c.starts_with('K') && s.iter().any(|x| x == "丁城"))
        .count();
    assert_eq!(k_to_d, 2, "fixture: K3 and K4 reverse at 丁城");
    for &i in &branch {
        assert_eq!(
            total[i].as_u64().unwrap() as usize,
            to_d,
            "branch section {i}: {} trains, {to_d} distinct",
            total[i]
        );
        assert_eq!(k_class[i].as_u64().unwrap() as usize, k_to_d);
    }
    // ... while K3's animated path really passes the branch twice.
    let k3 = shared["train_table"]
        .as_array()
        .unwrap()
        .iter()
        .position(|t| t["code"] == "K3")
        .unwrap();
    let nt = read_json(&p.join("atlas-v2-national-trains.json"));
    let passes = nt["paths"][k3]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x.as_i64().unwrap())
        .map(|x| if x < 0 { !x } else { x } as usize)
        .filter(|s| branch.contains(s))
        .count();
    assert_eq!(passes, 2, "K3 should pass the branch twice in its path");
}

fn parse_expected(text: &str) -> BTreeMap<String, String> {
    text.lines()
        .filter(|l| !l.trim().is_empty() && !l.starts_with('#'))
        .map(|l| {
            let (h, f) = l.split_once("  ").expect("`<sha256>  <file>` lines");
            (f.to_string(), h.to_string())
        })
        .collect()
}

#[test]
fn mini_fixture_end_to_end() {
    let router = router_bin();
    let base = std::env::temp_dir().join(format!("crfm-e2e-mini-{}", std::process::id()));
    let _ = fs::remove_dir_all(&base);
    let (one, four) = (base.join("threads1"), base.join("threads4"));
    chain(&router, &one, 1);
    chain(&router, &four, 4);

    // (b) determinism
    let (h1, h4) = (hashes(&one), hashes(&four));
    let names: BTreeSet<&String> = h1.keys().chain(h4.keys()).collect();
    let differ: Vec<&&String> = names
        .iter()
        .filter(|n| h1.get(**n) != h4.get(**n))
        .collect();
    assert!(
        differ.is_empty(),
        "not deterministic: {differ:?} differ between --threads 1 and 4 (runs kept in {})",
        base.display()
    );

    // (d) owner rules
    owner_rules(&one);

    // (c) golden hashes
    let expected_path = fixture().join("expected.sha256");
    let got: String = h1.iter().map(|(f, h)| format!("{h}  {f}\n")).collect();
    if std::env::var_os(UPDATE_ENV).is_some() {
        let head = "# SHA-256 of every e2e_mini output (pipeline/analyze/tests/e2e_mini.rs).\n\
                    # Regenerate: UPDATE_MINI_GOLDENS=1 cargo test -p analyze-rs --test e2e_mini\n";
        fs::write(&expected_path, format!("{head}{got}")).unwrap();
    }
    let want = parse_expected(&fs::read_to_string(&expected_path).unwrap());
    let changed: Vec<String> = names
        .iter()
        .filter(|n| want.get(**n) != h1.get(**n))
        .map(|n| format!("{n}: want {:?}, got {:?}", want.get(*n), h1.get(*n)))
        .collect();
    assert!(
        changed.is_empty(),
        "outputs differ from expected.sha256 (runs kept in {}):\n{}\n\
         If the change is intended: {UPDATE_ENV}=1 cargo test -p analyze-rs --test e2e_mini",
        base.display(),
        changed.join("\n")
    );
    fs::remove_dir_all(&base).unwrap();
}
