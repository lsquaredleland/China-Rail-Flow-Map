//! Choosing a run's schedule source: the one registry of source names.
//!
//! The router reads a [`Spec`] from its recipe file (`[schedule]`); atlas
//! and audit build one from `CRFM_SCHEDULE` / `CRFM_SCHEDULE_SUPPLEMENTS`.
//! Both then call [`Spec::open`], so a new source is added here once.

use crate::{Error, ScheduleSource, TimetableJson, TrainExport, DELIVERABLES};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// The schedule sources, by the name a recipe gives them.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SourceKind {
    /// The 12306 timetable deliverables ([`DELIVERABLES`]) in the files dir.
    #[default]
    Timetables,
    /// One train export with an operating calendar ([`TrainExport`]).
    Export,
}

/// Which source a run reads, and its files.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Spec {
    /// "timetables" | "export".                             [timetables]
    pub source: SourceKind,
    /// Export: the train file, relative to the files dir.
    pub export: PathBuf,
    /// Export: stop-list supplements for its placeholder stop lists,
    /// relative to the files dir, first match wins.         [none]
    pub supplements: Vec<PathBuf>,
}

impl Spec {
    /// The source, with relative paths resolved against `files`.
    pub fn open(&self, files: &Path) -> Result<Box<dyn ScheduleSource>, Error> {
        Ok(match self.source {
            SourceKind::Timetables => Box::new(TimetableJson {
                paths: DELIVERABLES.iter().map(|f| files.join(f)).collect(),
            }),
            SourceKind::Export => {
                if self.export.as_os_str().is_empty() {
                    return Err(Error("schedule source \"export\" needs `export`".into()));
                }
                Box::new(TrainExport {
                    path: files.join(&self.export),
                    supplements: self.supplements.iter().map(|p| files.join(p)).collect(),
                })
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn export_needs_a_file() {
        let s = Spec {
            source: SourceKind::Export,
            ..Spec::default()
        };
        assert!(s.open(Path::new(".")).is_err());
        assert!(Spec::default().open(Path::new(".")).is_ok());
    }
}
