//! Property tests for the router's great-circle distance.

use corridor_router::graph::hav;
use crfm_core::geo::LatLon;
use proptest::prelude::*;

fn pt() -> impl Strategy<Value = LatLon> {
    (-90.0f64..90.0, -180.0f64..180.0).prop_map(|(lat, lon)| LatLon([lat, lon]))
}

proptest! {
    #[test]
    fn hav_is_a_distance(a in pt(), b in pt()) {
        let d = hav(a, b);
        prop_assert!(d >= 0.0, "negative {d}");
        prop_assert_eq!(d, hav(b, a));
        prop_assert_eq!(hav(a, a), 0.0);
    }
}
