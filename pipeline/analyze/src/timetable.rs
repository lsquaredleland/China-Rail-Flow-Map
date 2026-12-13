//! The timetable shape the analyzer reads (trains as listed: names and
//! "HH:MM" clock strings as the source gives them) and its clock
//! arithmetic, from the `crfm-schedule` crate under the analyzer's names.

pub use crfm_schedule::{
    parse_hhmm as mins, travel_time, ListedStop as Stop, ListedTrain as Train,
};
