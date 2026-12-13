//! The atlas file's serialized shape: `AtlasOut` and the rows it holds
//! (sections, chords, origins with their dep / arr rows, national trains,
//! schedules). The stages fill these; `bin/atlas.rs` writes `AtlasOut` as JSON.

use crate::flows;
use crate::model::*;

/// One schedule row: [station idx, arrive mins, depart mins (-1 = none),
/// day offset of the call from the train's origin day, leg km from the
/// previous stop (-1 = unknown)].
/// (station idx, arr mins, dep mins, day offset, leg km, leg km/h): the leg
/// is the one arriving at this stop; km/h is its timetable average (0 when
/// unknown).
pub type ScheduleRow = (i64, i64, i64, i64, f64, i64);

fn is_zero(v: &u8) -> bool {
    *v == 0
}

#[derive(serde::Serialize)]
pub struct AtlasSection {
    pub a: i64,
    pub b: i64,
    pub g: String,
    #[serde(skip_serializing_if = "is_zero")]
    pub h: u8,
    /// The OSM line names the section runs on: indices into `lines`, by
    /// share of the section's named length, largest first.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub l: Vec<u32>,
    /// Signed speed limit (OSM `maxspeed`, km/h) over most of the section's
    /// tagged length; 0 (omitted) when under half its length is tagged.
    #[serde(skip_serializing_if = "is_zero_u16")]
    pub v: u16,
}
pub fn is_zero_u16(v: &u16) -> bool {
    *v == 0
}

#[derive(serde::Serialize)]
pub struct AtlasChord {
    pub a: i64,
    pub b: i64,
    pub n: u64,
    pub g: String,
}

/// One call row in an origin's calls list: (dep row idx, arr, dep, day off, terminates, sec_cnt).
pub type CallList = Vec<(usize, String, String, i64, u8, usize)>;
/// One call row in a destination's inbound calls list:
/// (arr row idx, board time, arrival time, day off, started-here, board station idx, sec_cnt).
pub type InCallList = Vec<(usize, String, String, i64, u8, i64, usize)>;

#[derive(serde::Serialize)]
pub struct AtlasDep {
    pub t: usize,
    pub fs: i64,
    pub dep: String,
    pub ts: i64,
    pub tc: i64,
    pub arr: String,
    pub dur: i64,
    pub stops: u64,
    pub set: u8,
    pub km: i64,
}

#[derive(serde::Serialize)]
pub struct AtlasArr {
    pub t: usize,
    pub fs: i64,
    pub fc: i64,
    pub dep: String,
    pub ts: i64,
    pub arr: String,
    pub dur: i64,
    pub stops: u64,
    pub set: u8,
    pub km: i64,
}
#[derive(serde::Serialize)]
pub struct AtlasOrigin {
    pub zh: String,
    pub en: String,
    pub pt: [f64; 2],
    pub outbound: u64,
    pub fully_tracked: u64,
    pub dests: Vec<[i64; 8]>,
    pub calls: Vec<CallList>,
    pub flows: Vec<Vec<usize>>,
    pub chords: Vec<AtlasChord>,
    pub deps: Vec<AtlasDep>,
    pub dep_secs: Vec<Vec<i64>>,
    /// Per dep: [stop, s0, s1] for each leg without usable geometry
    /// (unresolved, or a gap > CHORD_GAP_KM): the leg departs the train's
    /// stop index `stop`; its entries (sections and throats) are
    /// dep_secs[s0..s1].
    pub dep_chord_legs: Vec<Vec<[usize; 3]>>,
    /// Per dep: path position of every stop after boarding (station level).
    pub dep_stop_pos: Vec<Vec<usize>>,
    pub inbound: u64,
    pub srcs: Vec<[i64; 8]>,
    pub in_calls: Vec<InCallList>,
    pub in_flows: Vec<Vec<usize>>,
    pub arrs: Vec<AtlasArr>,
    pub arr_secs: Vec<Vec<i64>>,
    /// Per arr: as dep_chord_legs, positions into arr_secs.
    pub arr_chord_legs: Vec<Vec<[usize; 3]>>,
}
#[derive(serde::Serialize)]
pub struct AtlasOut {
    pub about: String,
    /// Provenance (code revision, input hashes); atlaspack copies it to `shared.build`.
    pub build: serde_json::Value,
    pub origins: Vec<AtlasOrigin>,
    pub sections: Vec<AtlasSection>,
    pub in_sections: Vec<AtlasSection>,
    /// OSM line names `[name, name:en]` ("" when OSM has no English name)
    /// that `sections` / `in_sections` `l` index, in order of first use.
    pub lines: Vec<[String; 2]>,
    /// O1 station-throat pieces (polylines): path entries `base + j` (base =
    /// sections.len() in dep_secs, in_sections.len() in arr_secs).
    pub throats: Vec<String>,
    pub city_table: Vec<AtlasCity>,
    pub station_table: Vec<AtlasStation>,
    pub train_table: Vec<AtlasTrainRef>,
    pub network: Vec<String>,
    pub stats: std::collections::BTreeMap<String, i64>,
    /// Indexed by train_table index t: the train's full stop list.
    pub schedules: Vec<Vec<ScheduleRow>>,
    /// P3.1 national per-section table over `sections` (this file's
    /// numbering; atlaspack renumbers it with the sections). Last, so the
    /// fields before it serialize exactly as before it existed.
    pub national: flows::National,
    /// P2.2 national trains (A): every national train's whole run, after
    /// `national` for the same reason.
    pub national_trains: NationalTrains,
    /// Per-train national facts for filtering (section numbering as `national`).
    pub national_index: flows::NationalIndex,
    /// Train-export builds only: the export's dates, which each train_table
    /// row's `days` indexes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub calendar: Option<Vec<String>>,
}

/// Every national train's whole path (see atlaspack's header for the
/// packed form), indexed by train_table t like `schedules`; a train outside
/// the national set has an empty path.
#[derive(serde::Serialize, Default)]
pub struct NationalTrains {
    /// Whole path per train, out-tables encoding over `sections` (this
    /// file's numbering), then `throats`, then `extra`.
    pub paths: Vec<Vec<i64>>,
    /// Per train: entries before each stop after its first.
    pub stop_pos: Vec<Vec<usize>>,
    /// `[t, legs]` for trains with chord legs (`[stop, s0, s1]`).
    pub chords: Vec<(usize, Vec<[usize; 3]>)>,
    /// Geometry-only pieces the shared throats lack: path entries
    /// `sections.len() + throats.len() + j` (polylines like `throats`).
    pub extra: Vec<String>,
    /// `(path id, section)` for the geometry-only entries that lie on a flow
    /// section a head covers only part of (a train counts on that section).
    pub on_sec: Vec<(usize, usize)>,
}
