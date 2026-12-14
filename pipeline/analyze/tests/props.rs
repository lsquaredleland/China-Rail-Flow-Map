//! Property tests for the analyze crate's public distance functions.

use analyze_rs::entries::haversine_km;
use analyze_rs::geo::{equirect_km_china, LonLat};
use proptest::prelude::*;

fn pt() -> impl Strategy<Value = LonLat> {
    (-180.0f64..180.0, -90.0f64..90.0).prop_map(|(lon, lat)| LonLat([lon, lat]))
}

proptest! {
    #[test]
    fn haversine_km_is_a_distance(a in pt(), b in pt()) {
        let d = haversine_km(a, b);
        prop_assert!(d >= 0.0, "negative {d}");
        prop_assert_eq!(d, haversine_km(b, a));
        prop_assert_eq!(haversine_km(a, a), 0.0);
    }

    #[test]
    fn equirect_km_china_is_a_distance(a in pt(), b in pt()) {
        let d = equirect_km_china(a, b);
        prop_assert!(d >= 0.0, "negative {d}");
        prop_assert_eq!(d, equirect_km_china(b, a));
        prop_assert_eq!(equirect_km_china(a, a), 0.0);
    }
}
