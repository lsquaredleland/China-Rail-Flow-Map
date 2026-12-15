// probe, a forensic check: does the source PBF contain railway=rail ways
// in a bbox, and did those way ids survive into china-rail.osm?
// Usage: probe <lat_min> <lon_min> <lat_max> <lon_max>
use anyhow::Context;
use clap::Parser;
use osmpbf::{Element, ElementReader};
use std::collections::{HashMap, HashSet};

/// Do the source PBF's railway=rail ways in a bounding box survive into the
/// extract? Reads data/osm/china-latest.osm.pbf and data/osm/china-rail.osm
/// (relative to the working directory).
#[derive(Parser)]
#[command(name = "probe", allow_negative_numbers = true)]
struct Args {
    /// Southern edge (degrees latitude).
    lat_min: f64,
    /// Western edge (degrees longitude).
    lon_min: f64,
    /// Northern edge (degrees latitude).
    lat_max: f64,
    /// Eastern edge (degrees longitude).
    lon_max: f64,
}

fn main() -> anyhow::Result<()> {
    let a = Args::parse();
    let (la0, lo0, la1, lo1) = (a.lat_min, a.lon_min, a.lat_max, a.lon_max);
    let input = "data/osm/china-latest.osm.pbf";
    let reading = || format!("reading {input}");
    // pass 1: node ids inside the bbox
    let mut inside: HashSet<i64> = HashSet::new();
    let reader = ElementReader::from_path(input).with_context(reading)?;
    reader.for_each(|el| {
        let (id, lat, lon) = match el {
            Element::Node(n) => (n.id(), n.lat(), n.lon()),
            Element::DenseNode(n) => (n.id(), n.lat(), n.lon()),
            _ => return,
        };
        if lat >= la0 && lat <= la1 && lon >= lo0 && lon <= lo1 {
            inside.insert(id);
        }
    })?;
    println!("nodes in bbox: {}", inside.len());
    // pass 2: rail ways touching those nodes
    let mut ways: Vec<(i64, usize, String)> = Vec::new();
    let reader = ElementReader::from_path(input).with_context(reading)?;
    reader.for_each(|el| {
        if let Element::Way(w) = el {
            let mut is_rail = false;
            let mut name = String::new();
            for (k, v) in w.tags() {
                if k == "railway" && v == "rail" {
                    is_rail = true;
                }
                if k == "name" {
                    name = v.to_string();
                }
            }
            if is_rail {
                let hits = w.refs().filter(|r| inside.contains(r)).count();
                if hits >= 2 {
                    ways.push((w.id(), hits, name));
                }
            }
        }
    })?;
    println!("rail ways in PBF touching bbox (>=2 nodes): {}", ways.len());
    // which of those way ids are present in the extract XML?
    let extract = "data/osm/china-rail.osm";
    let xml = std::fs::read_to_string(extract).with_context(|| format!("reading {extract}"))?;
    let mut idset: HashSet<i64> = HashSet::new();
    for (id, _, _) in &ways {
        idset.insert(*id);
    }
    let mut present: HashMap<i64, bool> = HashMap::new();
    for line in xml.lines() {
        let t = line.trim_start();
        if let Some(rest) = t.strip_prefix("<way id=\"") {
            if let Some(end) = rest.find('"') {
                if let Ok(id) = rest[..end].parse::<i64>() {
                    if idset.contains(&id) {
                        present.insert(id, true);
                    }
                }
            }
        }
    }
    let mut missing = 0;
    for (id, hits, name) in &ways {
        let p = present.contains_key(id);
        if !p {
            missing += 1;
        }
        println!("way {id} ({hits} bbox nodes) name={name:?} in_extract={p}");
    }
    println!("PBF rail ways missing from extract: {missing}");
    Ok(())
}
