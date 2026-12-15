//! Google polyline codec: the one copy for every pipeline crate.
//!
//! The wire format stores integer deltas, first coordinate then second, and
//! every encoder here writes latitude first. The integer pair is the core
//! (`encode_ints`, `decode_ints`); the float helpers scale and round around it.
//! Each distinct use keeps its own named function so its bytes never move:
//!
//! | Function | Input / output | Scale | Used by |
//! |---|---|---|---|
//! | `encode_ints` / `decode_ints` | `[lat, lon]` integer units | as given | atlaspack (1e5 to 1e4 requantisation, geometry check) |
//! | `polyline_encode` | `[lon, lat]` degrees, rounded | 1e5 | atlas v1 JSON (sections, network) |
//! | `encode_lonlat` | `[lon, lat]` degrees, rounded | any | outline (1e4) |
//! | `decode_poly4` | `[lon, lat]` degrees | 1e4 | v2 pack readers (audit, packdiff, entries) |
//! | `decode_latlon` | `[lat, lon]` degrees | any | secdiff (1e5 v1 JSON), the e2e fixture test (1e4) |

/// Encode integer pairs (first coordinate, then second) in their own units.
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "each value is a polyline character, 63..=126 by construction"
)]
pub fn encode_ints(pts: &[[i64; 2]]) -> String {
    let mut out = String::new();
    let mut last = [0i64; 2];
    for p in pts {
        for i in 0..2 {
            let mut v = p[i] - last[i];
            v = if v < 0 { !(v << 1) } else { v << 1 };
            while v >= 0x20 {
                out.push((((0x20 | (v & 0x1f)) + 63) as u8) as char);
                v >>= 5;
            }
            out.push(((v + 63) as u8) as char);
        }
        last = *p;
    }
    out
}

/// Decode into integer pairs (first coordinate, then second) in the
/// encoding's own units. A byte below 63 is not polyline text and panics.
pub fn decode_ints(s: &str) -> Vec<[i64; 2]> {
    let bytes = s.as_bytes();
    let mut pts = Vec::new();
    let mut acc = [0i64; 2];
    let mut i = 0usize;
    while i < bytes.len() {
        for a in &mut acc {
            let mut shift = 0u32;
            let mut v = 0i64;
            loop {
                let b = i64::from(bytes[i] - 63);
                i += 1;
                v |= (b & 0x1f) << shift;
                shift += 5;
                if b < 0x20 {
                    break;
                }
            }
            *a += if v & 1 != 0 { !(v >> 1) } else { v >> 1 };
        }
        pts.push(acc);
    }
    pts
}

/// Encode `[lon, lat]` degree points at `scale` (1e5 or 1e4), latitude
/// first, each coordinate rounded half away from zero.
#[expect(
    clippy::cast_possible_truncation,
    reason = "quantises degrees to the polyline's integer units (far below 2^63); the exact cast is the pack bytes"
)]
pub fn encode_lonlat(pts: &[[f64; 2]], scale: f64) -> String {
    let ints: Vec<[i64; 2]> = pts
        .iter()
        .map(|p| [(p[1] * scale).round() as i64, (p[0] * scale).round() as i64])
        .collect();
    encode_ints(&ints)
}

/// The v1 atlas encoding: `[lon, lat]` degree points at 1e5 precision.
pub fn polyline_encode(pts: &[[f64; 2]]) -> String {
    encode_lonlat(pts, 1e5)
}

/// Decode to `[lat, lon]` degrees at `scale` (1e5 for v1 JSON, 1e4 for v2 packs).
#[expect(
    clippy::cast_precision_loss,
    reason = "polyline integers are degrees times 1e5 at most, far below 2^52, so the conversion is exact"
)]
pub fn decode_latlon(s: &str, scale: f64) -> Vec<[f64; 2]> {
    decode_ints(s)
        .into_iter()
        .map(|[lat, lon]| [lat as f64 / scale, lon as f64 / scale])
        .collect()
}

/// Decode a v2-pack polyline (1e4 precision) into `[lon, lat]` degrees.
#[expect(
    clippy::cast_precision_loss,
    reason = "polyline integers are degrees times 1e4, far below 2^52, so the conversion is exact"
)]
pub fn decode_poly4(s: &str) -> Vec<[f64; 2]> {
    decode_ints(s)
        .into_iter()
        .map(|[lat, lon]| [lon as f64 / 1e4, lat as f64 / 1e4])
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn google_reference_vector() {
        // The example from Google's polyline documentation, [lon, lat] input.
        let pts = [[-120.2, 38.5], [-120.95, 40.7], [-126.453, 43.252]];
        let s = polyline_encode(&pts);
        assert_eq!(s, "_p~iF~ps|U_ulLnnqC_mqNvxq`@");
        assert_eq!(
            decode_ints(&s),
            vec![
                [3_850_000, -12_020_000],
                [4_070_000, -12_095_000],
                [4_325_200, -12_645_300]
            ]
        );
        assert_eq!(decode_latlon(&s, 1e5)[2], [43.252, -126.453]);
    }

    #[test]
    fn scales_round_trip() {
        let pts = [[116.3975, 39.9087], [121.4737, 31.2304]];
        let s = encode_lonlat(&pts, 1e4);
        assert_eq!(decode_poly4(&s), pts);
        assert_eq!(encode_ints(&decode_ints(&s)), s);
    }
}
