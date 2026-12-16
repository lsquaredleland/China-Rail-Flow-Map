//! Geometry facts the client reads instead of deriving (docs/THIN_CLIENT.md
//! T2): cumulative track lengths along each polyline and the ferry crossing.
//!
//! Both are computed on the polylines exactly as the client decodes them:
//! 1e4 polyline integers divided by 1e4 in f64, bounding boxes from those f64
//! values, and then points and boxes stored as f32 (`decodeSet` puts them in
//! a `Float32Array`), so every comparison and every length here starts from
//! the client's own numbers.
//!
//! Lengths use the client's `haversineKm` formula in the same operation order,
//! with the `libm` crate's `sin` / `cos` / `asin` / `sqrt` (musl, fdlibm
//! lineage) so the bits are the same on every platform. Browsers' own `Math`
//! functions already differ by one ulp between engines (V8 against
//! JavaScriptCore) on about 1.5 % of the values; the shipped values sit within
//! that spread (docs/DECISIONS.md, 2026-12-13).

use crfm_core::polyline::decode_poly4;

/// A water crossing on the map: the bounding box a polyline must span to be
/// the crossing's corridor, and the latitude band and longitude window a step
/// must cross to be the water leg. Strict comparisons, in f64, on the f32
/// values the client holds. The place itself is country data
/// (`crfm_cn::ferry`).
#[derive(Debug, Clone, Copy)]
pub struct Crossing {
    /// A corridor's box starts below `.0` and ends above `.1`.
    pub span_lat: (f64, f64),
    /// A corridor's box lies inside (`.0`, `.1`).
    pub span_lon: (f64, f64),
    /// A water step goes from below `.0` to above `.1`, or back.
    pub water_lat: (f64, f64),
    /// Both ends of a water step lie inside (`.0`, `.1`).
    pub water_lon: (f64, f64),
}

/// The points of a 1e4 polyline as the client holds them: f64 `[lon, lat]`
/// rounded to f32.
#[expect(
    clippy::cast_possible_truncation,
    reason = "rounds to f32 on purpose: the client's Float32Array points"
)]
pub fn client_points(g: &str) -> Vec<[f64; 2]> {
    decode_poly4(g)
        .into_iter()
        .map(|p| [f64::from(p[0] as f32), f64::from(p[1] as f32)])
        .collect()
}

/// The client's bounding box of a polyline, `[lon0, lat0, lon1, lat1]`: the
/// min / max of the f64 decoded points, then stored as f32.
#[expect(
    clippy::cast_possible_truncation,
    reason = "rounds to f32 on purpose: the client's Float32Array bounds"
)]
fn client_bbox(g: &str) -> [f64; 4] {
    let (mut x0, mut y0, mut x1, mut y1) = (1e9_f64, 1e9_f64, -1e9_f64, -1e9_f64);
    for p in decode_poly4(g) {
        x0 = x0.min(p[0]);
        x1 = x1.max(p[0]);
        y0 = y0.min(p[1]);
        y1 = y1.max(p[1]);
    }
    [x0, y0, x1, y1].map(|v| f64::from(v as f32))
}

/// Great-circle distance in km between two `[lon, lat]` points: the client's
/// `haversineKm` (web/src/lib/geo.ts), same operations in the same order.
pub fn haversine_km(a: [f64; 2], b: [f64; 2]) -> f64 {
    use libm::{asin, cos, sin, sqrt};
    let rad = std::f64::consts::PI / 180.0;
    let d_lat = (b[1] - a[1]) * rad;
    let d_lon = (b[0] - a[0]) * rad;
    let s = sin(d_lat / 2.0) * sin(d_lat / 2.0)
        + cos(a[1] * rad) * cos(b[1] * rad) * sin(d_lon / 2.0) * sin(d_lon / 2.0);
    2.0 * 6371.0 * asin(sqrt(s).min(1.0))
}

/// Cumulative track km at each point of a 1e4 polyline (one value per point,
/// the first 0), summed step by step in point order. The client's animation
/// distance space (`getSecGeometry` before T2).
pub fn cum_km(g: &str) -> Vec<f64> {
    let pts = client_points(g);
    let mut cum = vec![0.0; pts.len()];
    let mut sum = 0.0;
    for k in 1..pts.len() {
        sum += haversine_km(pts[k - 1], pts[k]);
        cum[k] = sum;
    }
    cum
}

/// The lengths file's form of a cumulative km list (docs/PACK_FORMAT.md,
/// 2026-12-16): each cumulative value rounded to whole metres, then stored as
/// the step from the value before (the first 0). The client sums the steps
/// and divides by 1000. Rounding the cumulative values, never the steps,
/// keeps every decoded value within half a metre of its exact one however
/// long the polyline.
#[expect(
    clippy::cast_possible_truncation,
    reason = "metres along one polyline, far below 2^53; the rounding is the format"
)]
pub fn steps_m(cum_km: &[f64]) -> Vec<i64> {
    let mut prev = 0;
    cum_km
        .iter()
        .map(|&km| {
            let m = (km * 1000.0).round() as i64;
            let step = m - prev;
            prev = m;
            step
        })
        .collect()
}

impl Crossing {
    /// True when a polyline's box spans the crossing.
    fn spans(&self, bb: [f64; 4]) -> bool {
        bb[1] < self.span_lat.0
            && bb[3] > self.span_lat.1
            && bb[0] > self.span_lon.0
            && bb[2] < self.span_lon.1
    }

    /// True when the step `p -> q` is the open-water crossing.
    fn is_water(&self, p: [f64; 2], q: [f64; 2]) -> bool {
        let (lo, hi) = self.water_lat;
        let inside = |x: f64| x > self.water_lon.0 && x < self.water_lon.1;
        ((p[1] < lo && q[1] > hi) || (p[1] > hi && q[1] < lo)) && inside(p[0]) && inside(q[0])
    }

    /// The corridor polylines among `polys` with their water steps:
    /// `[index, k...]` per corridor polyline, in index order, where step `k`
    /// runs from point `k - 1` to point `k`. A corridor polyline without a
    /// water step is listed with no `k`.
    pub fn split(&self, polys: &[&str]) -> Vec<Vec<usize>> {
        let mut out = Vec::new();
        for (i, g) in polys.iter().enumerate() {
            if !self.spans(client_bbox(g)) {
                continue;
            }
            let pts = client_points(g);
            let mut row = vec![i];
            row.extend((1..pts.len()).filter(|&k| self.is_water(pts[k - 1], pts[k])));
            out.push(row);
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crfm_core::polyline::polyline_encode;

    /// The Qiongzhou Strait's values (`crfm_cn::ferry::QIONGZHOU`), kept here
    /// so the format crate tests the split without the country crate.
    const QIONGZHOU: Crossing = Crossing {
        span_lat: (20.15, 20.2),
        span_lon: (110.0, 110.3),
        water_lat: (20.1, 20.18),
        water_lon: (109.9, 110.4),
    };

    /// A 1e4 polyline: the 1e5 encoder on points already on the 1e4 grid,
    /// scaled down by 10 (the encoder rounds to 1e5).
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_precision_loss,
        reason = "quantises degrees to 1e4 units and back; values are far below 2^52; the exact casts are the pack bytes"
    )]
    fn enc4(pts: &[[f64; 2]]) -> String {
        let q: Vec<[i64; 2]> = pts
            .iter()
            .map(|p| [(p[0] * 1e4).round() as i64, (p[1] * 1e4).round() as i64])
            .collect();
        let pts5: Vec<[f64; 2]> = q
            .iter()
            .map(|p| [p[0] as f64 / 1e5, p[1] as f64 / 1e5])
            .collect();
        polyline_encode(&pts5)
    }

    #[test]
    fn cum_km_is_one_value_per_point_starting_at_zero() {
        let g = enc4(&[[110.0, 20.0], [110.0, 21.0], [111.0, 21.0]]);
        let c = cum_km(&g);
        assert_eq!(c.len(), 3);
        assert_eq!(c[0], 0.0);
        // one degree of latitude on a 6371 km sphere
        assert!((c[1] - 111.194_926_644_558_74).abs() < 1e-9, "{}", c[1]);
        assert!(c[2] > c[1]);
        assert_eq!(cum_km(&enc4(&[[110.0, 20.0]])), vec![0.0]);
    }

    #[test]
    fn steps_round_the_cumulative_values_not_the_steps() {
        // Three steps of 0.4 m: rounding each step would give 0 m everywhere.
        let cum = [0.0, 0.0004, 0.0008, 0.0012, 2.5];
        assert_eq!(steps_m(&cum), vec![0, 0, 1, 0, 2499]);
        assert_eq!(steps_m(&[0.0]), vec![0]);
    }

    #[test]
    fn points_are_rounded_to_f32_like_the_client() {
        let p = client_points(&enc4(&[[110.1234, 20.5678]]))[0];
        assert_eq!(p, [f64::from(110.1234_f32), f64::from(20.5678_f32)]);
    }

    #[test]
    fn the_strait_split_finds_the_water_step_only_on_a_spanning_polyline() {
        // Haikou side to the Zhanjiang side across the strait, then inland
        let ferry = enc4(&[
            [110.15, 20.0],
            [110.16, 20.05],
            [110.17, 20.25],
            [110.2, 20.3],
        ]);
        // the same shape shifted east: its box leaves the corridor
        let east = enc4(&[[110.25, 20.0], [110.3, 20.05], [110.35, 20.25]]);
        // spans the strait but never steps across it in one go
        let slow = enc4(&[
            [110.15, 20.0],
            [110.15, 20.12],
            [110.15, 20.16],
            [110.15, 20.3],
        ]);
        let split = QIONGZHOU.split(&[&east, &ferry, &slow]);
        assert_eq!(split, vec![vec![1, 2], vec![2]]);
    }
}
