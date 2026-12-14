//! China-specific train-class letters (G D C S Z T K, else plain).

/// The class buckets in index order: the flow rows' class columns, `ci`,
/// and the client's class buttons all use this order (shared
/// `class_buckets`). Any other letter falls in the last bucket.
pub const CLASS_BUCKETS: [&str; 8] = ["G", "D", "C", "S", "Z", "T", "K", "plain"];

pub fn class_idx(c: &str) -> usize {
    match c {
        "G" => 0,
        "D" => 1,
        "C" => 2,
        "S" => 3,
        "Z" => 4,
        "T" => 5,
        "K" => 6,
        _ => 7,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn buckets_are_in_class_idx_order() {
        for (i, b) in CLASS_BUCKETS.iter().enumerate() {
            assert_eq!(class_idx(b), i, "{b}");
        }
        assert_eq!(class_idx("Y"), 7);
    }
}
