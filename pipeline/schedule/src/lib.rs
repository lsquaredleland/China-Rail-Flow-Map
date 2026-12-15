//! The schedule seam shared by `corridor-router` and `analyze` (atlas,
//! audit): which trains run, their stops and their times.
//!
//! A [`ScheduleSource`] reads some timetable dataset into a [`Schedule`]:
//! trains as listed ([`ListedTrain`], names and clock strings as the file
//! gives them), in a stable order, plus per-train calendars when the source
//! has them. [`normalise`] turns listed trains into the format-free
//! [`Train`] (names keyed by [`normalize_name`], times in minutes) that the
//! router routes on and that [`fingerprint`] hashes, so the router and atlas
//! can prove they read the same trains in the same order.
//!
//! Modules:
//! - `clock`: clock strings, travel time and dwell over either stop shape;
//! - `timetable`: the 12306 timetable deliverables ([`TimetableJson`]);
//! - `export`: a train export with an operating calendar ([`TrainExport`]);
//! - `select`: [`Spec`], the one place a run's source is chosen by name;
//! - `input`: reading an input file stored plain or as `<name>.br`.
//!
//! A new source is a module with a `ScheduleSource` impl and one
//! [`SourceKind`] variant (`select.rs`); nothing else changes.

mod clock;
mod export;
mod input;
mod select;
mod timetable;

pub use clock::{dwell, parse_hhmm, travel_time, StopTimes};
pub use export::{ExportCounts, TrainExport};
pub use input::{read_bytes, read_text, stored_path};
pub use select::{SourceKind, Spec};
pub use timetable::{read_deliverable, TimetableJson, DELIVERABLES};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fmt;

/// One call of a train, as the source lists it: "HH:MM" clock strings,
/// "----" or empty when not given.
#[derive(Clone, Debug, Deserialize)]
pub struct ListedStop {
    pub name: String,
    pub arrive: String,
    pub depart: String,
}

/// One train, as the source lists it.
#[derive(Clone, Debug, Deserialize)]
pub struct ListedTrain {
    /// Operator's internal id (may be empty).
    #[serde(default)]
    pub train_no: String,
    /// Display code (e.g. "G1").
    pub code: String,
    /// Service class string ("G", "D", "K", ...).
    #[serde(rename = "class")]
    pub train_class: String,
    pub stops: Vec<ListedStop>,
}

/// One call of a train, normalised.
#[derive(Clone, Debug, Serialize)]
pub struct Stop {
    /// Station name through [`normalize_name`].
    pub name: String,
    /// Minutes after midnight, local clock (`None` = not given, e.g. an
    /// origin's arrival); may wrap past midnight between stops.
    pub arrive: Option<i64>,
    pub depart: Option<i64>,
}

/// One train, normalised: what the router routes on and what
/// [`fingerprint`] hashes.
#[derive(Clone, Debug, Serialize)]
pub struct Train {
    pub train_no: String,
    pub code: String,
    pub train_class: String,
    pub stops: Vec<Stop>,
}

/// One train's operating calendar.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Calendar {
    /// One char per window date: '1' runs, '0' does not. Empty when the
    /// source gives no run dates for the train.
    pub days: String,
    pub pattern: Option<String>,
    pub listed_suspended: bool,
}

/// Per-train calendars (parallel to [`Schedule::trains`]) and the dates
/// they index.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Calendars {
    pub per_train: Vec<Calendar>,
    pub window: Vec<String>,
}

/// What a source loaded.
#[derive(Clone, Debug)]
pub struct Schedule {
    /// Every train, in a stable order (outputs follow it).
    pub trains: Vec<ListedTrain>,
    /// Trains per input file, in order; sums to `trains.len()`.
    pub per_file: Vec<usize>,
    /// Calendars, when the source has them.
    pub calendars: Option<Calendars>,
    /// One line for the run log: what was read and what the rules did.
    pub note: String,
}

/// A timetable dataset.
pub trait ScheduleSource {
    fn load(&self) -> Result<Schedule, Error>;
}

/// Why a schedule could not be loaded.
#[derive(Debug)]
pub struct Error(pub String);

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Error {}

/// The station-name key every source and station table uses: whitespace
/// removed.
pub fn normalize_name(s: &str) -> String {
    s.chars().filter(|c| !c.is_whitespace()).collect()
}

/// Listed trains -> normalised trains, same order.
pub fn normalise(listed: &[ListedTrain]) -> Vec<Train> {
    listed
        .iter()
        .map(|t| Train {
            train_no: t.train_no.clone(),
            code: t.code.clone(),
            train_class: t.train_class.clone(),
            stops: t
                .stops
                .iter()
                .map(|s| Stop {
                    name: normalize_name(&s.name),
                    arrive: parse_hhmm(&s.arrive),
                    depart: parse_hhmm(&s.depart),
                })
                .collect(),
        })
        .collect()
}

/// The identity of a loaded schedule: the train count and the lower-case
/// hex SHA-256 of the normalised trains as compact JSON (fields in
/// declaration order). Calendars are not part of it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Fingerprint {
    pub trains: usize,
    pub sha256: String,
}

pub fn fingerprint(trains: &[Train]) -> Fingerprint {
    let json = serde_json::to_vec(trains).expect("trains serialise");
    let d = Sha256::digest(&json);
    Fingerprint {
        trains: trains.len(),
        sha256: d.iter().map(|b| format!("{b:02x}")).collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn listed(name: &str) -> ListedTrain {
        ListedTrain {
            train_no: "1".into(),
            code: "G1".into(),
            train_class: "G".into(),
            stops: vec![ListedStop {
                name: name.into(),
                arrive: "----".into(),
                depart: "08:05".into(),
            }],
        }
    }

    #[test]
    fn normalise_keys_names_and_parses_times() {
        let t = &normalise(&[listed(" A 站 ")])[0];
        assert_eq!(t.stops[0].name, "A站");
        assert_eq!(t.stops[0].arrive, None);
        assert_eq!(t.stops[0].depart, Some(485));
    }

    #[test]
    fn fingerprint_sees_order_and_content_but_not_whitespace() {
        let a = fingerprint(&normalise(&[listed("A"), listed("B")]));
        assert_eq!(a.trains, 2);
        assert_eq!(a.sha256.len(), 64);
        assert_eq!(a, fingerprint(&normalise(&[listed("A "), listed(" B")])));
        assert_ne!(a, fingerprint(&normalise(&[listed("B"), listed("A")])));
    }
}
