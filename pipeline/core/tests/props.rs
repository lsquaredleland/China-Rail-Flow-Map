//! Property tests for the shared helpers: the polyline codec and the
//! coordinate newtypes.

use crfm_core::geo::{LatLon, LonLat};
use crfm_core::polyline::{decode_ints, decode_latlon, decode_poly4, encode_ints, encode_lonlat};
use proptest::prelude::*;

fn config() -> ProptestConfig {
    ProptestConfig::with_cases(256)
}

proptest! {
    #![proptest_config(config())]

    #[test]
    fn ints_round_trip(pts in prop::collection::vec([-1_000_000_000i64..1_000_000_000, -1_000_000_000i64..1_000_000_000], 0..40)) {
        prop_assert_eq!(decode_ints(&encode_ints(&pts)), pts);
    }

    #[test]
    fn encoded_text_is_polyline_characters(pts in prop::collection::vec([-1_000_000_000i64..1_000_000_000, -1_000_000_000i64..1_000_000_000], 0..40)) {
        let s = encode_ints(&pts);
        // Every byte is in the printable range 63..=126 the format uses.
        prop_assert!(s.bytes().all(|b| (63..=126).contains(&b)));
    }

    #[test]
    fn lonlat_round_trips_within_one_step(
        pts in prop::collection::vec([-180.0f64..180.0, -90.0f64..90.0], 0..40),
        scale in prop::sample::select(vec![1e5, 1e4]),
    ) {
        let s = encode_lonlat(&pts, scale);
        prop_assert!(s.bytes().all(|b| (63..=126).contains(&b)));
        let half_step = 0.5 / scale + 1e-9;
        let back = decode_latlon(&s, scale);
        prop_assert_eq!(back.len(), pts.len());
        for (b, p) in back.iter().zip(&pts) {
            prop_assert!((b[0] - p[1]).abs() <= half_step, "lat {} vs {}", b[0], p[1]);
            prop_assert!((b[1] - p[0]).abs() <= half_step, "lon {} vs {}", b[1], p[0]);
        }
        // A second pass is exact: decoded points are already on the grid.
        let again: Vec<[f64; 2]> = back.iter().map(|b| [b[1], b[0]]).collect();
        prop_assert_eq!(encode_lonlat(&again, scale), s);
    }

    #[test]
    fn poly4_round_trips_within_one_step(pts in prop::collection::vec([-180.0f64..180.0, -90.0f64..90.0], 0..40)) {
        let s = encode_lonlat(&pts, 1e4);
        let back = decode_poly4(&s);
        prop_assert_eq!(back.len(), pts.len());
        for (b, p) in back.iter().zip(&pts) {
            prop_assert!((b[0] - p[0]).abs() <= 0.5e-4 + 1e-9);
            prop_assert!((b[1] - p[1]).abs() <= 0.5e-4 + 1e-9);
        }
    }

    #[test]
    fn swapping_twice_is_identity(a in -180.0f64..180.0, b in -180.0f64..180.0) {
        let ll = LatLon([a, b]);
        prop_assert_eq!(ll.to_lonlat().to_latlon(), ll);
        prop_assert_eq!(ll.to_lonlat(), LonLat([b, a]));
        let lo = LonLat([a, b]);
        prop_assert_eq!(lo.to_latlon().to_lonlat(), lo);
    }
}
