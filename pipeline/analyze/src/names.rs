//! Station-name text helpers (language-neutral).

/// The station-name key (whitespace removed): the schedule crate's
/// `normalize_name`, the one the router and the schedule loaders use.
pub use crfm_schedule::normalize_name as clean;

pub fn nchars(s: &str) -> usize {
    s.chars().count()
}

pub fn drop_last(s: &str) -> String {
    let mut v: Vec<char> = s.chars().collect();
    v.pop();
    v.into_iter().collect()
}
