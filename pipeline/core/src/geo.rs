//! Typed coordinates: a `[f64; 2]` in degrees, labelled with its order.
//!
//! The pipeline stores points as bare `[f64; 2]`, some `[lat, lon]` (the
//! router's graph, station points) and some `[lon, lat]` (the atlas, the
//! packs, GeoJSON order). Each distance function takes the newtype for the
//! order its formula reads, so passing the other order is a type error.
//! Wrapping is free: the newtypes only label the array, and no formula
//! changes because of them.

/// A point as `[lat, lon]` degrees.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LatLon(pub [f64; 2]);

/// A point as `[lon, lat]` degrees.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LonLat(pub [f64; 2]);

impl LatLon {
    /// The same point in `[lon, lat]` order.
    pub fn to_lonlat(self) -> LonLat {
        LonLat([self.0[1], self.0[0]])
    }
}

impl LonLat {
    /// The same point in `[lat, lon]` order.
    pub fn to_latlon(self) -> LatLon {
        LatLon([self.0[1], self.0[0]])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn swaps_are_inverse() {
        let p = LatLon([30.5, 114.3]);
        assert_eq!(p.to_lonlat(), LonLat([114.3, 30.5]));
        assert_eq!(p.to_lonlat().to_latlon(), p);
    }
}
