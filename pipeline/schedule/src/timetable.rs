//! The 12306 timetable deliverables: `{"trains": [{train_no, code, class,
//! stops: [{name, arrive, depart}]}]}`, times "HH:MM" or "----". Every
//! train in each file, the files in order.

use crate::{Error, ListedTrain, Schedule, ScheduleSource};
use serde::Deserialize;
use std::fs;
use std::path::{Path, PathBuf};

/// The deliverables' file names, in train-table order: the national set,
/// then the intercity set.
pub const DELIVERABLES: [&str; 2] = [
    "china-rail-timetables-2026-10-21.json",
    "china-rail-intercity-2026-10-28.json",
];

/// The timetable deliverables, read in order.
pub struct TimetableJson {
    pub paths: Vec<PathBuf>,
}

#[derive(Deserialize)]
struct Deliverable {
    trains: Vec<ListedTrain>,
}

/// Every train of one deliverable.
pub fn read_deliverable(p: &Path) -> Result<Vec<ListedTrain>, Error> {
    let txt = fs::read_to_string(p).map_err(|e| Error(format!("read {}: {e}", p.display())))?;
    let d: Deliverable =
        serde_json::from_str(&txt).map_err(|e| Error(format!("parse {}: {e}", p.display())))?;
    Ok(d.trains)
}

impl ScheduleSource for TimetableJson {
    fn load(&self) -> Result<Schedule, Error> {
        let mut trains = Vec::new();
        let mut per_file = Vec::new();
        for p in &self.paths {
            let t = read_deliverable(p)?;
            per_file.push(t.len());
            trains.extend(t);
        }
        let note = format!(
            "schedule timetables: {} trains from {} files",
            trains.len(),
            per_file.len()
        );
        Ok(Schedule {
            trains,
            per_file,
            calendars: None,
            note,
        })
    }
}
