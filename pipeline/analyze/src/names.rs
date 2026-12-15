//! Station-name text helpers (language-neutral).

/// The station-name key (whitespace removed): the schedule crate's
/// `normalize_name`, the one the router and the schedule loaders use.
pub use crfm_schedule::normalize_name as clean;
