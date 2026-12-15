//! The Guangdong-Hainan train ferry across the Qiongzhou Strait: which
//! polylines are the ferry corridor and which of their steps is the water
//! leg. Moved from the client's `web/src/lib/ferry.ts` with the same
//! comparisons, so the shipped flags select exactly the same polylines.

use crfm_pack::facts::Crossing;

/// The Qiongzhou Strait. A polyline is the ferry when its bounding box
/// spans the strait (lat0 < 20.15, lat1 > 20.2, lon0 > 110.0, lon1 < 110.3);
/// a step between two of its points is the water leg when it crosses from
/// below lat 20.1 to above lat 20.18 (either way) with both ends inside
/// lon 109.9..110.4.
pub const QIONGZHOU: Crossing = Crossing {
    span_lat: (20.15, 20.2),
    span_lon: (110.0, 110.3),
    water_lat: (20.1, 20.18),
    water_lon: (109.9, 110.4),
};
