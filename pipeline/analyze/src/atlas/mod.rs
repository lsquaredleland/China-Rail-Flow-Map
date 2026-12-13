//! The atlas build's shared front end: the read-only context, the selected
//! origin cities, their principal points and the corridor graph legs resolve
//! over. `atlas` (the builder) and `audit` (the full-run checks) both start
//! from these, so the audit recounts the same trains over the same corridor
//! graph; what the audit re-derives on its own is listed in its module doc.

pub mod assemble;
pub mod closeup;
pub mod corridor;
pub mod ctx;
pub mod interner;
pub mod national;
pub mod output;
pub mod schedules;
pub mod sections;
pub mod walks;
pub mod works;
