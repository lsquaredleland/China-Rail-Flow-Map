//! Route legs: a train's path cut at its stops into legs, each leg stored
//! once per pair of stations (the timetable names the two stations), so a
//! later train running the same leg stores only which of the pair's legs it
//! is. Used by the compact national trains (`crate::national`); the per-train
//! tables' layout shares the scheme.
//!
//! A leg walked from station `a` to `b` is keyed by the ordered pair
//! (`pair`): walked with `a <= b` it is stored as walked, else reversed
//! (`reversed`: order reversed, each signed id flipped to `!id`), so both
//! directions share one entry. The writer picks the orientation each new
//! leg is stored in (`choose_flips`); the reader reads the bits.

use std::collections::HashMap;

/// A leg walked the other way: reversed, each id flipped (`!id`).
pub fn reversed(g: &[i64]) -> Vec<i64> {
    g.iter().rev().map(|&x| !x).collect()
}

/// The pair key of a leg from station `a` to station `b`, and whether the
/// leg is stored the way it is walked (`a <= b`) or reversed.
pub const fn pair(a: i64, b: i64) -> ((i64, i64), bool) {
    if a <= b {
        ((a, b), true)
    } else {
        ((b, a), false)
    }
}

/// How well `r` is covered by long matches in `stored` (an estimate of
/// what brotli makes of it): the entries in runs of 4 or more that match
/// one of the last 32 places its first 3 entries occur, minus 3 per run.
fn cover(r: &[i64], stored: &[i64], grams: &HashMap<[i64; 3], Vec<usize>>) -> i64 {
    let (mut i, mut covered, mut runs) = (0usize, 0i64, 0i64);
    while i < r.len() {
        let mut best = 0;
        if i + 3 <= r.len() {
            if let Some(at) = grams.get(&[r[i], r[i + 1], r[i + 2]]) {
                for &s in &at[at.len().saturating_sub(32)..] {
                    let mut l = 0;
                    while i + l < r.len() && s + l < stored.len() && stored[s + l] == r[i + l] {
                        l += 1;
                    }
                    best = best.max(l);
                }
            }
        }
        if best >= 4 {
            covered += i64::try_from(best).unwrap_or(i64::MAX);
            runs += 1;
            i += best;
        } else {
            i += 1;
        }
    }
    covered - 3 * runs
}

/// The order each new leg is stored in: as is, or reversed when that
/// repeats more of what is already stored (ties: reversed when most of its
/// ids are reversed). Only the writer decides; the reader reads the bits.
/// Returns the legs as stored, back to back, and one flip bit per leg.
pub fn choose_flips(legs: &[Vec<i64>]) -> (Vec<i64>, Vec<bool>) {
    let mut stored = Vec::new();
    let mut grams: HashMap<[i64; 3], Vec<usize>> = HashMap::new();
    let mut flips = Vec::with_capacity(legs.len());
    for g in legs {
        let rg = reversed(g);
        let (a, b) = (cover(g, &stored, &grams), cover(&rg, &stored, &grams));
        let flip = if a == b {
            g.iter().filter(|&&x| x < 0).count() * 2 > g.len()
        } else {
            b > a
        };
        let start = stored.len();
        stored.extend(if flip { &rg } else { g });
        for p in start..(stored.len().saturating_sub(2)) {
            grams
                .entry([stored[p], stored[p + 1], stored[p + 2]])
                .or_default()
                .push(p);
        }
        flips.push(flip);
    }
    (stored, flips)
}

/// The legs of a set of trains, keyed by station pair: the writer adds each
/// walked leg and gets its reference; the reader looks the reference up.
/// A reference is the leg's index among its pair's legs, in the order they
/// were first stored; the pair's next index means "a new leg, stored next".
#[derive(Default)]
pub struct LegDict {
    by_pair: HashMap<(i64, i64), Vec<usize>>,
    /// Each leg as stored for its pair (the `a <= b` direction).
    pub legs: Vec<Vec<i64>>,
}

impl LegDict {
    /// The writer: the reference of `walked` from station `a` to `b`, adding
    /// it when its pair has no such leg yet (then the reference is the pair's
    /// leg count before the add, and the leg is `legs.last()`).
    pub fn add(&mut self, a: i64, b: i64, walked: &[i64]) -> usize {
        let (key, fw) = pair(a, b);
        let canon = if fw {
            walked.to_vec()
        } else {
            reversed(walked)
        };
        let list = self.by_pair.entry(key).or_default();
        if let Some(i) = list.iter().position(|&l| self.legs[l] == canon) {
            return i;
        }
        list.push(self.legs.len());
        self.legs.push(canon);
        list.len() - 1
    }

    /// The reader: the leg with reference `r` from station `a` to `b`, as
    /// walked. A new leg (`r` = the pair's leg count) takes `next(len)`, the
    /// next stored leg; `None` when `r` is past that or `next` has none.
    pub fn get(
        &mut self,
        a: i64,
        b: i64,
        r: usize,
        next: impl FnOnce() -> Option<Vec<i64>>,
    ) -> Option<Vec<i64>> {
        let (key, fw) = pair(a, b);
        let list = self.by_pair.entry(key).or_default();
        let leg = if r == list.len() {
            let g = next()?;
            list.push(self.legs.len());
            self.legs.push(g);
            self.legs.len() - 1
        } else {
            *list.get(r)?
        };
        let g = &self.legs[leg];
        Some(if fw { g.clone() } else { reversed(g) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legs_share_both_directions() {
        let mut d = LegDict::default();
        assert_eq!(d.add(5, 2, &[1, -3]), 0);
        assert_eq!(d.legs[0], [2, -2]);
        assert_eq!(d.add(2, 5, &[2, -2]), 0);
        assert_eq!(d.add(2, 5, &[9]), 1);
        let mut r = LegDict::default();
        let mut stored = vec![vec![9], vec![2, -2]].into_iter();
        assert_eq!(r.get(5, 2, 0, || stored.next_back()).unwrap(), [1, -3]);
        assert_eq!(r.get(2, 5, 0, || None).unwrap(), [2, -2]);
        assert_eq!(r.get(2, 5, 1, || stored.next()).unwrap(), [9]);
        assert!(r.get(2, 5, 3, || None).is_none());
        assert!(r.get(1, 1, 0, || None).is_none());
    }

    #[test]
    fn flips_store_each_leg_once() {
        let legs = vec![vec![1, 2, 3, 4, 5], vec![!5, !4, !3, !2, !1]];
        let (stored, flips) = choose_flips(&legs);
        assert_eq!(flips, [false, true]);
        assert_eq!(stored, [1, 2, 3, 4, 5, 1, 2, 3, 4, 5]);
    }
}
