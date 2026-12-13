//! A train export with an operating calendar.
//!
//! The file is the deliverable shape (`{"trains": [{train_no, code,
//! class, stops: [{name, arrive, depart}]}]}`, times "HH:MM" or "----")
//! plus optional per-train `run_dates`, `pattern` and `listed_suspended`,
//! and an optional top-level `window.dates`.
//!
//! The rules, in order:
//! - **Placeholder stop lists.** A stop list whose names are all empty is
//!   a placeholder: the export knows the stop count but not the stops.
//!   It is replaced by the first supplement file that lists the same
//!   `train_no` with a stop list of the same length whose names are all
//!   given. Supplements have the same shape; only `train_no` and `stops`
//!   are read from them.
//! - **The window's union.** A train is included when it has a stop list
//!   (after the supplements) and, if the file gives `run_dates`, runs on
//!   at least one of them. Every included train counts once, whichever
//!   dates it runs on.
//! - **Order.** File order (outputs follow it).

use crate::{Calendar, Calendars, Error, ListedStop, ListedTrain, Schedule, ScheduleSource};
use serde::Deserialize;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

/// A train export plus its stop-list supplements.
pub struct TrainExport {
    pub path: PathBuf,
    pub supplements: Vec<PathBuf>,
}

/// What the rules did to the file, for the run log.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct ExportCounts {
    pub listed: usize,
    pub included: usize,
    /// Placeholder stop lists filled from a supplement.
    pub supplemented: usize,
    /// Left out: no stop list (none, empty, or an unfilled placeholder).
    pub no_stops: usize,
    /// Left out: has stops but no run date.
    pub not_running: usize,
}

#[derive(Deserialize)]
struct RawFile {
    #[serde(default)]
    window: Option<RawWindow>,
    trains: Vec<RawTrain>,
}

#[derive(Deserialize)]
struct RawWindow {
    #[serde(default)]
    dates: Vec<String>,
}

#[derive(Deserialize)]
struct RawTrain {
    #[serde(default)]
    train_no: String,
    #[serde(default)]
    code: String,
    #[serde(default)]
    class: String,
    #[serde(default)]
    stops: Option<Vec<ListedStop>>,
    #[serde(default)]
    run_dates: Option<Vec<String>>,
    #[serde(default)]
    pattern: Option<String>,
    #[serde(default)]
    listed_suspended: bool,
}

fn read(p: &Path) -> Result<RawFile, Error> {
    let txt = fs::read_to_string(p).map_err(|e| Error(format!("read {}: {e}", p.display())))?;
    serde_json::from_str(&txt).map_err(|e| Error(format!("parse {}: {e}", p.display())))
}

fn is_placeholder(stops: &[ListedStop]) -> bool {
    !stops.is_empty() && stops.iter().all(|s| s.name.trim().is_empty())
}

fn is_complete(stops: &[ListedStop]) -> bool {
    !stops.is_empty() && stops.iter().all(|s| !s.name.trim().is_empty())
}

impl TrainExport {
    /// The schedule and what the rules did.
    pub fn load_counted(&self) -> Result<(Schedule, ExportCounts), Error> {
        let file = read(&self.path)?;
        let mut sups: Vec<HashMap<String, Vec<ListedStop>>> = Vec::new();
        for p in &self.supplements {
            sups.push(
                read(p)?
                    .trains
                    .into_iter()
                    .filter_map(|t| Some((t.train_no, t.stops?)))
                    .collect(),
            );
        }
        let window = file.window.map(|w| w.dates).unwrap_or_default();
        let mut n = ExportCounts {
            listed: file.trains.len(),
            ..Default::default()
        };
        let (mut trains, mut per_train) = (Vec::new(), Vec::new());
        for t in file.trains {
            let mut stops = t.stops.unwrap_or_default();
            if is_placeholder(&stops) {
                let fill = sups.iter().find_map(|m| {
                    m.get(&t.train_no)
                        .filter(|s| s.len() == stops.len() && is_complete(s))
                });
                match fill {
                    Some(s) => {
                        stops = s.clone();
                        n.supplemented += 1;
                    }
                    None => stops.clear(),
                }
            }
            if !is_complete(&stops) {
                n.no_stops += 1;
                continue;
            }
            if t.run_dates.as_ref().is_some_and(Vec::is_empty) {
                n.not_running += 1;
                continue;
            }
            n.included += 1;
            let days = match &t.run_dates {
                Some(d) => window
                    .iter()
                    .map(|w| if d.contains(w) { '1' } else { '0' })
                    .collect(),
                None => String::new(),
            };
            per_train.push(Calendar {
                days,
                pattern: t.pattern,
                listed_suspended: t.listed_suspended,
            });
            trains.push(ListedTrain {
                train_no: t.train_no,
                code: t.code,
                train_class: t.class,
                stops,
            });
        }
        let note = format!(
            "schedule export {}: listed {}, kept {}, filled from a supplement {}, no stops {}, no run date {}",
            self.path.display(),
            n.listed,
            n.included,
            n.supplemented,
            n.no_stops,
            n.not_running
        );
        let schedule = Schedule {
            per_file: vec![trains.len()],
            trains,
            calendars: Some(Calendars { per_train, window }),
            note,
        };
        Ok((schedule, n))
    }
}

impl ScheduleSource for TrainExport {
    fn load(&self) -> Result<Schedule, Error> {
        Ok(self.load_counted()?.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(dir: &Path, name: &str, body: &str) -> PathBuf {
        let p = dir.join(name);
        fs::write(&p, body).unwrap();
        p
    }

    #[test]
    fn placeholders_fill_from_supplements_and_the_window_union_is_kept() {
        let dir = std::env::temp_dir().join(format!("crfm-schedule-export-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let blank = r#"{"name": "", "arrive": "", "depart": ""}"#;
        let main = write(
            &dir,
            "all.json",
            &format!(
                r#"{{"window": {{"dates": ["d1", "d2", "d3"]}}, "trains": [
                {{"train_no": "1", "code": "G1", "class": "G", "run_dates": ["d1", "d3"],
                  "pattern": "irregular",
                  "stops": [{{"name": "A", "arrive": "----", "depart": "08:00"}},
                            {{"name": "B ", "arrive": "09:00", "depart": "09:00"}}]}},
                {{"train_no": "2", "code": "G2", "class": "G", "run_dates": ["d2"],
                  "listed_suspended": true, "stops": [{blank}, {blank}]}},
                {{"train_no": "3", "code": "G3", "class": "G", "run_dates": ["d1"],
                  "stops": [{blank}, {blank}]}},
                {{"train_no": "4", "code": "G4", "class": "G", "run_dates": [],
                  "stops": [{{"name": "A", "arrive": "----", "depart": "08:00"}},
                            {{"name": "B", "arrive": "09:00", "depart": "09:00"}}]}},
                {{"train_no": "5", "code": "G5", "class": "G", "stops": null}}
            ]}}"#
            ),
        );
        let sup = write(
            &dir,
            "sup.json",
            r#"{"trains": [
                {"train_no": "1", "stops": []},
                {"train_no": "2", "stops": [{"name": "B", "arrive": "----", "depart": "23:50"},
                                            {"name": "C", "arrive": "00:20", "depart": "00:20"}]},
                {"train_no": "3", "stops": [{"name": "B", "arrive": "----", "depart": "10:00"}]}
            ]}"#,
        );
        let src = TrainExport {
            path: main,
            supplements: vec![sup],
        };
        let (s, n) = src.load_counted().unwrap();
        assert!(TrainExport {
            path: dir.join("missing.json"),
            supplements: vec![],
        }
        .load()
        .is_err());
        fs::remove_dir_all(&dir).unwrap();
        assert_eq!(
            n,
            ExportCounts {
                listed: 5,
                included: 2,
                supplemented: 1,
                no_stops: 2,
                not_running: 1,
            }
        );
        let codes: Vec<&str> = s.trains.iter().map(|t| t.code.as_str()).collect();
        assert_eq!(codes, ["G1", "G2"]);
        assert_eq!(s.per_file, [2]);
        // listed form keeps the file's text; normalising keys and parses it
        assert_eq!(s.trains[0].stops[1].name, "B ");
        let t = crate::normalise(&s.trains);
        assert_eq!(t[0].stops[1].name, "B");
        assert_eq!(t[1].stops[0].depart, Some(23 * 60 + 50));
        assert_eq!(t[1].stops[1].arrive, Some(20));
        assert_eq!(
            s.calendars,
            Some(Calendars {
                per_train: vec![
                    Calendar {
                        days: "101".into(),
                        pattern: Some("irregular".into()),
                        listed_suspended: false
                    },
                    Calendar {
                        days: "010".into(),
                        pattern: None,
                        listed_suspended: true
                    },
                ],
                window: vec!["d1".into(), "d2".into(), "d3".into()],
            })
        );
    }
}
