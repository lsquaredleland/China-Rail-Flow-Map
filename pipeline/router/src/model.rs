//! Run-time model, calibration and per-train corridor inference.
//!
//! A candidate path's predicted run time for a class is the sum over its
//! edges of length / min(edge limit, class cap, braking curve), where the
//! braking curve v = sqrt(2 a d) caps speed by the distance d to the
//! nearer end (the train starts and stops there), plus a small fixed
//! overhead. Real timetables carry recovery margin, so the scheduled /
//! predicted ratio is learned per class from legs whose corridor is not
//! in doubt (all candidates predict within a few percent of each other).
//! A leg's evidence for candidate k is the log density of
//! x = ln(scheduled / predicted_k) under that learned distribution, with
//! a hard floor for trains faster than the class has ever been observed
//! to run against the model. Per train, candidates of consecutive legs
//! are linked by a reversal penalty (a train cannot turn back through a
//! station with a short dwell) and forward-backward gives each leg's
//! posterior over its candidates.
use crate::graph::{bearing, hav, Graph, LatLon, F_FERRY, F_HSR};

pub use crate::classes::{class_group, class_index, class_metric, CLASS_NAMES, NCLASS, NGROUP};
use crate::classes::{CAP, CONVENTIONAL};
use crate::config::ModelConfig;

/// Speed (km/h) reachable `d_km` from a standstill at rate `accel` m/s^2.
fn brake_curve_kmh(d_km: f64, accel: f64) -> f64 {
    3.6 * (2.0 * accel * d_km * 1000.0).sqrt()
}
const DENSITY_FLOOR: f64 = 1e-4;
const KDE_BW: f64 = 0.04;
const GRID_LO: f64 = -0.8;
const GRID_HI: f64 = 2.0;
const GRID_STEP: f64 = 0.005;

/// Demonstrated-corridor log-prior for one leg: `compat[k]` stopping
/// services of the leg's routing group between the same two stations
/// fit candidate k (all their intermediate stops lie on it) out of `n`
/// such services. Laplace-smoothed rate, weighted by `mc.service_prior`.
pub fn service_logprior(compat: &[u32], n: u32, mc: &ModelConfig) -> Vec<f64> {
    let w = mc.service_prior;
    compat
        .iter()
        .map(|&k| w * ((f64::from(k) + 1.0) / (f64::from(n) + 2.0)).ln())
        .collect()
}

/// Extra minutes a train of class `c` loses by stopping once at an
/// intermediate station (braking + re-accelerating from a typical
/// cruising speed), plus the fixed overhead. Used to turn a stopping
/// A->B->C run into an equivalent nonstop A->C time.
pub fn stop_loss_min(c: usize, mc: &ModelConfig) -> f64 {
    let v = CAP[c].min(300.0) / 3.6;
    v / mc.accel / 60.0 + mc.overhead
}

/// A candidate corridor for one unordered station pair, stored in
/// key.0 -> key.1 direction.
#[derive(Clone)]
pub struct Cand {
    pub nodes: Vec<u32>,
    pub km: f64,
    /// Straight-line km of unmapped gaps inside the path (bridged).
    pub gap_km: f64,
    /// Indices into `nodes` where a gap jump starts (node i -> i+1).
    pub gaps_at: Vec<usize>,
    pub hsr_km: f64,
    /// Predicted pure running minutes per class (no overhead).
    pub run_min: [f64; NCLASS],
    pub source: String,
    /// Same corridor as the production geometry for this pair.
    pub is_base: bool,
    /// Initial / final bearings (degrees) over the first / last ~1.5 km.
    pub head_start: f64,
    pub head_end: f64,
    /// Line names by km, longest first (top 3).
    pub lines: Vec<(String, f64)>,
    /// Turn-backs inside the path (see `inner_reversals`).
    pub reversals: u32,
}

impl Cand {
    /// Measure a node path on the graph. Consecutive nodes that are not
    /// adjacent are a gap jump (bridged geometry).
    pub fn measure(g: &Graph, nodes: Vec<u32>, source: &str, mc: &ModelConfig) -> Cand {
        let accel = mc.accel;
        // pass 1: per-step length, edge (None = gap jump)
        let steps: Vec<(f64, Option<&crate::graph::Edge>)> = nodes
            .windows(2)
            .map(|w| match g.edge(w[0], w[1]) {
                Some(e) => (f64::from(e.km), Some(e)),
                None => (
                    hav(
                        LatLon(g.coords[w[0] as usize]),
                        LatLon(g.coords[w[1] as usize]),
                    ),
                    None,
                ),
            })
            .collect();
        let km: f64 = steps.iter().map(|s| s.0).sum();
        let mut gap_km = 0.0;
        let mut gaps_at = Vec::new();
        let mut hsr_km = 0.0;
        let mut run = [0.0f64; NCLASS];
        let mut ferry = false;
        let mut by_line: std::collections::HashMap<u32, f64> = Default::default();
        let mut cum = 0.0;
        for (i, &(d, e)) in steps.iter().enumerate() {
            let mid = cum + d / 2.0;
            cum += d;
            let vb = brake_curve_kmh(mid.min(km - mid).max(0.0), accel).max(20.0);
            let vmax = match e {
                Some(e) => {
                    if e.flags & F_HSR != 0 && e.vmax >= 250 {
                        hsr_km += d;
                    }
                    if e.flags & F_FERRY != 0 {
                        ferry = true;
                    }
                    *by_line.entry(e.line).or_default() += d;
                    f64::from(e.vmax)
                }
                None => {
                    gap_km += d;
                    gaps_at.push(i);
                    mc.gap_kmh
                }
            };
            for (c, r) in run.iter_mut().enumerate() {
                *r += d / vmax.min(CAP[c]).min(vb) * 60.0;
            }
        }
        if ferry {
            for r in &mut run {
                *r += mc.ferry_handling_min;
            }
        }
        let mut lines: Vec<(u32, String, f64)> = by_line
            .into_iter()
            .filter(|(l, _)| *l != crate::graph::NO_LINE)
            .map(|(l, d)| (l, g.lines[l as usize].clone(), d))
            .collect();
        lines.sort_by(|a, b| b.2.total_cmp(&a.2).then(a.0.cmp(&b.0)));
        let mut lines: Vec<(String, f64)> = lines.into_iter().map(|(_, n, d)| (n, d)).collect();
        lines.truncate(3);
        let (head_start, head_end) = end_bearings(g, &nodes);
        let pts: Vec<[f64; 2]> = nodes.iter().map(|&i| g.coords[i as usize]).collect();
        let reversals =
            inner_reversals(&nodes, &pts, &g.at_station, &gaps_at, mc.inner_reversal_km);
        Cand {
            nodes,
            km,
            gap_km,
            gaps_at,
            hsr_km,
            run_min: run,
            source: source.to_string(),
            is_base: false,
            head_start,
            head_end,
            lines,
            reversals,
        }
    }

    /// Predicted scheduled-free minutes for class `c`, or None when the
    /// class cannot use this corridor.
    pub fn predict(&self, c: usize, mc: &ModelConfig) -> Option<f64> {
        if CONVENTIONAL[c] && self.hsr_km > mc.conv_hsr_km {
            return None;
        }
        Some(self.run_min[c] + mc.overhead)
    }
}

/// Turn-backs inside a path (`pts`, [lat, lon]; `nodes` its node ids): runs
/// of nodes where the heading from the point `win_km` back along the path
/// to the node and the heading from the node to the point `win_km` ahead
/// differ by more than 150 degrees. A route turns back once; a spike from
/// joining overlapping pieces (out and back, often over the other track)
/// turns back twice in quick succession, so two turn-backs less than
/// 4 `win_km` apart along the path cancel, as does one that runs back over
/// nodes it came in on, or one at a station (`at_station` by node; a train
/// may reverse there). Nodes closer than `win_km` to either end, and
/// windows that cross a gap jump (`gaps_at`, step i = node i -> i + 1), are
/// not tested.
pub fn inner_reversals(
    nodes: &[u32],
    pts: &[[f64; 2]],
    at_station: &[bool],
    gaps_at: &[usize],
    win_km: f64,
) -> u32 {
    let n = pts.len();
    if n < 3 || win_km <= 0.0 {
        return 0;
    }
    let mut cum = vec![0.0f64; n];
    for i in 1..n {
        cum[i] = cum[i - 1] + hav(LatLon(pts[i - 1]), LatLon(pts[i]));
    }
    // gaps before step i, so a window a..b crosses one iff the counts differ
    let mut gaps_before = vec![0usize; n];
    for i in 1..n {
        gaps_before[i] = gaps_before[i - 1] + usize::from(gaps_at.contains(&(i - 1)));
    }
    // path km of each turn-back (its first node)
    let mut turns: Vec<f64> = Vec::new();
    let (mut back, mut ahead, mut inside) = (0usize, 0usize, false);
    for i in 1..n - 1 {
        while back + 1 < i && cum[i] - cum[back + 1] >= win_km {
            back += 1;
        }
        ahead = ahead.max(i);
        while ahead < n - 1 && cum[ahead] - cum[i] < win_km {
            ahead += 1;
        }
        let turn = cum[i] - cum[back] >= win_km
            && cum[ahead] - cum[i] >= win_km
            && gaps_before[back] == gaps_before[ahead]
            && {
                let d = (bearing(LatLon(pts[back]), LatLon(pts[i]))
                    - bearing(LatLon(pts[i]), LatLon(pts[ahead])))
                .rem_euclid(360.0);
                d.min(360.0 - d) > 150.0
            };
        if turn
            && !inside
            && !at_station.get(nodes[i] as usize).copied().unwrap_or(false)
            && !nodes[i + 1..=ahead]
                .iter()
                .any(|v| nodes[back..i].contains(v))
        {
            turns.push(cum[i]);
        }
        inside = turn;
    }
    let mut count = 0u32;
    let mut k = 0;
    while k < turns.len() {
        if k + 1 < turns.len() && turns[k + 1] - turns[k] < 4.0 * win_km {
            k += 2;
        } else {
            count += 1;
            k += 1;
        }
    }
    count
}

fn end_bearings(g: &Graph, nodes: &[u32]) -> (f64, f64) {
    let pt = |i: usize| g.coords[nodes[i] as usize];
    let n = nodes.len();
    if n < 2 {
        return (0.0, 0.0);
    }
    let mut i = 1;
    while i < n - 1 && hav(LatLon(pt(0)), LatLon(pt(i))) < 1.5 {
        i += 1;
    }
    let mut j = n - 2;
    while j > 0 && hav(LatLon(pt(j)), LatLon(pt(n - 1))) < 1.5 {
        j -= 1;
    }
    (
        bearing(LatLon(pt(0)), LatLon(pt(i))),
        bearing(LatLon(pt(j)), LatLon(pt(n - 1))),
    )
}

/// Geometric footprint of a path: points every ~0.3 km plus a grid of
/// all its nodes. OSM maps double track as two parallel ways, so "same
/// corridor" must be judged by proximity, not by shared edges.
pub struct Shape {
    samples: Vec<[f64; 2]>,
    grid: std::collections::HashMap<(i32, i32), Vec<[f64; 2]>>,
}

const SHAPE_STEP_KM: f64 = 0.3;
const SHAPE_NEAR_KM: f64 = 0.15;
const SHAPE_CELL: f64 = 400.0; // 1/400 degree, ~0.28 km

impl Shape {
    #[expect(
        clippy::cast_possible_truncation,
        reason = "quantises degrees to shape grid cells; coordinates are small"
    )]
    pub fn of(g: &Graph, k: &Cand) -> Shape {
        let mut samples = Vec::new();
        let mut grid: std::collections::HashMap<(i32, i32), Vec<[f64; 2]>> = Default::default();
        let mut since = f64::INFINITY;
        let mut prev: Option<[f64; 2]> = None;
        for &n in &k.nodes {
            let p = g.coords[n as usize];
            if let Some(q) = prev {
                since += hav(LatLon(q), LatLon(p));
            }
            if since >= SHAPE_STEP_KM {
                samples.push(p);
                since = 0.0;
            }
            grid.entry(((p[0] * SHAPE_CELL) as i32, (p[1] * SHAPE_CELL) as i32))
                .or_default()
                .push(p);
            prev = Some(p);
        }
        Shape { samples, grid }
    }

    /// Whether any node of this path lies within `km` of `p`.
    #[expect(
        clippy::cast_possible_truncation,
        reason = "quantises degrees and a small radius to shape grid cells"
    )]
    pub fn near(&self, p: [f64; 2], km: f64) -> bool {
        let r = (km * SHAPE_CELL / 111.0).ceil() as i32 + 1;
        let (cx, cy) = ((p[0] * SHAPE_CELL) as i32, (p[1] * SHAPE_CELL) as i32);
        (-r..=r).any(|dx| {
            (-r..=r).any(|dy| {
                self.grid
                    .get(&(cx + dx, cy + dy))
                    .is_some_and(|v| v.iter().any(|q| hav(LatLon(p), LatLon(*q)) <= km))
            })
        })
    }

    pub fn samples(&self) -> &[[f64; 2]] {
        &self.samples
    }

    /// Share of this path lying within 150 m of `other` (0..=1).
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_precision_loss,
        reason = "quantises degrees to shape grid cells; sample counts are small"
    )]
    pub fn covered_by(&self, other: &Shape) -> f64 {
        if self.samples.is_empty() {
            return 0.0;
        }
        let near = self
            .samples
            .iter()
            .filter(|p| {
                let (cx, cy) = ((p[0] * SHAPE_CELL) as i32, (p[1] * SHAPE_CELL) as i32);
                (-1..=1).any(|dx| {
                    (-1..=1).any(|dy| {
                        other.grid.get(&(cx + dx, cy + dy)).is_some_and(|v| {
                            v.iter()
                                .any(|q| hav(LatLon(**p), LatLon(*q)) <= SHAPE_NEAR_KM)
                        })
                    })
                })
            })
            .count();
        near as f64 / self.samples.len() as f64
    }
}

/// Learned distribution of x = ln(scheduled / predicted) per class.
pub struct Calibration {
    /// Log density on the x grid, per class.
    logpdf: Vec<Vec<f64>>,
    /// Hard lower bound on x per class (faster than ever observed).
    pub x_min: [f64; NCLASS],
    pub n: [usize; NCLASS],
    pub median: [f64; NCLASS],
    pub q05: [f64; NCLASS],
    pub q95: [f64; NCLASS],
    /// Log density at the median, per class (anchor of the slow tail).
    med_logpdf: [f64; NCLASS],
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    reason = "the index is rounded from 0..=len-1 times q in 0..=1, so it is a valid index"
)]
fn quantile(sorted: &[f64], q: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let i = ((sorted.len() - 1) as f64 * q).round() as usize;
    sorted[i]
}

impl Calibration {
    /// Fit from (class, x) samples; classes with < `min_n` samples borrow
    /// the pooled distribution.
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_possible_wrap,
        clippy::cast_precision_loss,
        clippy::cast_sign_loss,
        reason = "grid indices are clamped to the grid and checked against its bounds; sample counts are far below 2^52"
    )]
    pub fn fit(samples: &[(usize, f64)], min_n: usize) -> Calibration {
        let mut per: Vec<Vec<f64>> = vec![Vec::new(); NCLASS];
        for &(c, x) in samples {
            per[c].push(x);
        }
        let mut pooled: Vec<f64> = samples.iter().map(|s| s.1).collect();
        pooled.sort_by(f64::total_cmp);
        let ngrid = ((GRID_HI - GRID_LO) / GRID_STEP) as usize + 1;
        let kde = |xs: &[f64]| -> Vec<f64> {
            // Gaussian KDE evaluated on the grid via binning (fast, exact
            // enough at this bandwidth / step ratio).
            let mut bins = vec![0.0f64; ngrid];
            for &x in xs {
                let i = ((x.clamp(GRID_LO, GRID_HI) - GRID_LO) / GRID_STEP).round() as usize;
                bins[i.min(ngrid - 1)] += 1.0;
            }
            let half = (4.0 * KDE_BW / GRID_STEP) as isize;
            let kern: Vec<f64> = (-half..=half)
                .map(|k| (-0.5 * (k as f64 * GRID_STEP / KDE_BW).powi(2)).exp())
                .collect();
            let norm = xs.len() as f64 * KDE_BW * (2.0 * std::f64::consts::PI).sqrt();
            (0..ngrid)
                .map(|i| {
                    let mut s = 0.0;
                    for (k, w) in kern.iter().enumerate() {
                        let j = i as isize + k as isize - half;
                        if j >= 0 && (j as usize) < ngrid {
                            s += w * bins[j as usize];
                        }
                    }
                    (s / norm).max(DENSITY_FLOOR).ln()
                })
                .collect()
        };
        let pooled_pdf = kde(&pooled);
        let mut cal = Calibration {
            logpdf: Vec::new(),
            x_min: [0.0; NCLASS],
            n: [0; NCLASS],
            median: [0.0; NCLASS],
            q05: [0.0; NCLASS],
            q95: [0.0; NCLASS],
            med_logpdf: [0.0; NCLASS],
        };
        for (c, xs) in per.iter_mut().enumerate() {
            xs.sort_by(f64::total_cmp);
            cal.n[c] = xs.len();
            let src: &[f64] = if xs.len() >= min_n { xs } else { &pooled };
            cal.logpdf.push(if xs.len() >= min_n {
                kde(xs)
            } else {
                pooled_pdf.clone()
            });
            cal.x_min[c] = quantile(src, 0.005) - 0.05;
            cal.median[c] = quantile(src, 0.5);
            cal.q05[c] = quantile(src, 0.05);
            cal.q95[c] = quantile(src, 0.95);
            cal.med_logpdf[c] = cal.grid_logpdf(c, cal.median[c]);
        }
        cal
    }

    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "the index is clamped to the grid"
    )]
    fn grid_logpdf(&self, c: usize, x: f64) -> f64 {
        let i = ((x.clamp(GRID_LO, GRID_HI) - GRID_LO) / GRID_STEP).round() as usize;
        self.logpdf[c][i.min(self.logpdf[c].len() - 1)]
    }

    /// Learned log density of x; on the slow side of the median it never
    /// falls faster than an exponential tail of scale `mc.tail_tau`
    /// (running slow is weak evidence, running fast is strong).
    pub fn loglik(&self, c: usize, x: f64, mc: &ModelConfig) -> f64 {
        if x < self.x_min[c] {
            return mc.infeasible_loglik;
        }
        let base = self.grid_logpdf(c, x);
        let tau = mc.tail_tau;
        if tau > 0.0 && x > self.median[c] {
            base.max(self.med_logpdf[c] - (x - self.median[c]) / tau)
        } else {
            base
        }
    }

    pub fn is_feasible(&self, c: usize, x: f64) -> bool {
        x >= self.x_min[c]
    }
}

/// Shape log-prior of each candidate, timetable-free: length prior per
/// ln(length / shortest) plus the inner-reversal penalty per turn-back.
pub fn shape_priors(cands: &[Cand], mc: &ModelConfig) -> Vec<f64> {
    let kmin = cands.iter().map(|k| k.km).fold(f64::INFINITY, f64::min);
    cands
        .iter()
        .map(|k| {
            -mc.length_prior * (k.km / kmin).ln()
                - mc.inner_reversal_penalty * f64::from(k.reversals)
        })
        .collect()
}

/// Emission log-score of each candidate for one leg (scheduled minutes
/// `m`, class `c`): learned run-time likelihood + shape prior.
pub fn emissions(
    cal: &Calibration,
    cands: &[Cand],
    c: usize,
    m: f64,
    mc: &ModelConfig,
) -> Vec<f64> {
    cands
        .iter()
        .zip(shape_priors(cands, mc))
        .map(|(k, prior)| match k.predict(c, mc) {
            Some(p) if p > 0.0 && m > 0.0 => cal.loglik(c, (m / p).ln(), mc) + prior,
            _ => mc.infeasible_loglik * 2.0,
        })
        .collect()
}

/// Heading of a candidate when traversed forward (true) or backward.
fn heading_in(k: &Cand, forward: bool) -> f64 {
    // arriving heading at the leg's destination end
    if forward {
        k.head_end
    } else {
        (k.head_start + 180.0).rem_euclid(360.0)
    }
}

fn heading_out(k: &Cand, forward: bool) -> f64 {
    if forward {
        k.head_start
    } else {
        (k.head_end + 180.0).rem_euclid(360.0)
    }
}

/// One leg of a train as seen by the inference: its candidates (by
/// reference), traversal direction, emissions, and the dwell at the
/// station where it ENDS.
pub struct LegObs<'a> {
    pub cands: &'a [Cand],
    pub forward: bool,
    pub emit: Vec<f64>,
    pub dwell_end: i64,
}

fn log_sum_exp(v: &[f64]) -> f64 {
    let m = v.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    if m == f64::NEG_INFINITY {
        return m;
    }
    m + v.iter().map(|x| (x - m).exp()).sum::<f64>().ln()
}

fn transition(a: &LegObs, ka: usize, b: &LegObs, kb: usize, mc: &ModelConfig) -> f64 {
    if a.dwell_end >= mc.reversal_dwell_min {
        return 0.0;
    }
    let hin = heading_in(&a.cands[ka], a.forward);
    let hout = heading_out(&b.cands[kb], b.forward);
    let diff = (hin - hout).rem_euclid(360.0);
    let diff = diff.min(360.0 - diff);
    if diff > 150.0 {
        -mc.reversal_penalty
    } else {
        0.0
    }
}

/// Forward-backward over a chain of consecutive legs; returns each leg's
/// posterior probability per candidate.
pub fn posteriors(chain: &[LegObs], mc: &ModelConfig) -> Vec<Vec<f64>> {
    let n = chain.len();
    if n == 0 {
        return Vec::new();
    }
    let mut fwd: Vec<Vec<f64>> = Vec::with_capacity(n);
    fwd.push(chain[0].emit.clone());
    for i in 1..n {
        let row: Vec<f64> = (0..chain[i].emit.len())
            .map(|kb| {
                let terms: Vec<f64> = (0..chain[i - 1].emit.len())
                    .map(|ka| fwd[i - 1][ka] + transition(&chain[i - 1], ka, &chain[i], kb, mc))
                    .collect();
                log_sum_exp(&terms) + chain[i].emit[kb]
            })
            .collect();
        fwd.push(row);
    }
    let mut bwd: Vec<Vec<f64>> = vec![Vec::new(); n];
    bwd[n - 1] = vec![0.0; chain[n - 1].emit.len()];
    for i in (0..n - 1).rev() {
        bwd[i] = (0..chain[i].emit.len())
            .map(|ka| {
                let terms: Vec<f64> = (0..chain[i + 1].emit.len())
                    .map(|kb| {
                        transition(&chain[i], ka, &chain[i + 1], kb, mc)
                            + chain[i + 1].emit[kb]
                            + bwd[i + 1][kb]
                    })
                    .collect();
                log_sum_exp(&terms)
            })
            .collect();
    }
    (0..n)
        .map(|i| {
            let joint: Vec<f64> = fwd[i].iter().zip(&bwd[i]).map(|(f, b)| f + b).collect();
            let z = log_sum_exp(&joint);
            joint.iter().map(|j| (j - z).exp()).collect()
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cand(km: f64, run: f64, hs: f64, he: f64) -> Cand {
        Cand {
            nodes: Vec::new(),
            km,
            gap_km: 0.0,
            gaps_at: Vec::new(),
            hsr_km: 0.0,
            run_min: [run; NCLASS],
            source: String::new(),
            is_base: false,
            head_start: hs,
            head_end: he,
            lines: Vec::new(),
            reversals: 0,
        }
    }

    #[test]
    #[expect(clippy::cast_possible_truncation, reason = "a tiny test node count")]
    fn inner_reversals_count_turn_backs_not_curves_or_spikes() {
        // 0.001 deg lat ~ 0.111 km; north 1.1 km on one track, then back
        // south 1.1 km on the parallel one (other nodes)
        let north: Vec<[f64; 2]> = (0..=10).map(|i| [f64::from(i) * 0.001, 100.0]).collect();
        let south: Vec<[f64; 2]> = (0..10)
            .rev()
            .map(|i| [f64::from(i) * 0.001, 100.0001])
            .collect();
        let ids = |n: usize| (0..n as u32).collect::<Vec<u32>>();
        let mut back: Vec<[f64; 2]> = north.clone();
        back.extend(south.iter().copied());
        assert_eq!(inner_reversals(&ids(back.len()), &back, &[], &[], 0.5), 1);
        // the same over its own nodes: a spike, not a route
        let mut retrace: Vec<u32> = ids(11);
        retrace.extend((0..10).rev());
        assert_eq!(inner_reversals(&retrace, &back, &[], &[], 0.5), 0);
        // at a station: a train may reverse there
        let st: Vec<bool> = (0..back.len()).map(|i| (4..=16).contains(&i)).collect();
        assert_eq!(inner_reversals(&ids(back.len()), &back, &st, &[], 0.5), 0);
        // the turn sits in a window that crosses a gap jump: not tested
        assert_eq!(inner_reversals(&ids(back.len()), &back, &[], &[10], 0.5), 0);
        // out and back and on again (two quick turn-backs) cancel
        let mut spike = back.clone();
        spike.extend((1..=10).map(|i| [f64::from(i) * 0.001, 100.0002]));
        assert_eq!(inner_reversals(&ids(spike.len()), &spike, &[], &[], 0.5), 0);
        // a right-angle bend is not a turn-back
        let mut bend = north;
        bend.extend((1..=10).map(|i| [0.01, 100.0 + f64::from(i) * 0.001]));
        assert_eq!(inner_reversals(&ids(bend.len()), &bend, &[], &[], 0.5), 0);
        // a turn-back closer than the window to an end is not tested
        assert_eq!(inner_reversals(&ids(back.len()), &back, &[], &[], 2.0), 0);
    }

    #[test]
    fn posteriors_normalise_and_follow_evidence() {
        let c1 = vec![cand(100.0, 60.0, 90.0, 90.0), cand(110.0, 80.0, 90.0, 90.0)];
        let c2 = vec![cand(50.0, 30.0, 90.0, 90.0)];
        let chain = vec![
            LegObs {
                cands: &c1,
                forward: true,
                emit: vec![-1.0, -5.0],
                dwell_end: 2,
            },
            LegObs {
                cands: &c2,
                forward: true,
                emit: vec![-1.0],
                dwell_end: 0,
            },
        ];
        let p = posteriors(&chain, &ModelConfig::default());
        assert!((p[0].iter().sum::<f64>() - 1.0).abs() < 1e-9);
        assert!(p[0][0] > 0.95);
        assert!((p[1][0] - 1.0).abs() < 1e-9);
    }

    #[test]
    fn reversal_is_penalised_on_short_dwell() {
        // leg 1 arrives heading east; leg 2 option 0 leaves west (reversal)
        let c1 = vec![cand(10.0, 10.0, 90.0, 90.0)];
        let c2 = vec![cand(10.0, 10.0, 270.0, 270.0), cand(10.0, 10.0, 90.0, 90.0)];
        let mk = |dwell| {
            vec![
                LegObs {
                    cands: &c1,
                    forward: true,
                    emit: vec![0.0],
                    dwell_end: dwell,
                },
                LegObs {
                    cands: &c2,
                    forward: true,
                    emit: vec![0.0, 0.0],
                    dwell_end: 0,
                },
            ]
        };
        let short = posteriors(&mk(2), &ModelConfig::default());
        assert!(short[1][1] > 0.95);
        let long = posteriors(&mk(10), &ModelConfig::default());
        assert!((long[1][0] - 0.5).abs() < 1e-9);
    }

    #[test]
    fn conventional_barred_from_hsr() {
        let mut k = cand(300.0, 80.0, 0.0, 0.0);
        k.hsr_km = 250.0;
        let mc = ModelConfig::default();
        assert!(k.predict(class_index("G"), &mc).is_some());
        assert!(k.predict(class_index("Z"), &mc).is_none());
    }

    #[test]
    fn two_model_configs_in_one_process() {
        // no global config: each call sees only the config it is given
        let base = ModelConfig::default();
        let other = ModelConfig {
            overhead: base.overhead + 5.0,
            conv_hsr_km: 300.0,
            inner_reversal_penalty: 3.0,
            reversal_dwell_min: 0,
            ..ModelConfig::default()
        };
        let mut k = cand(300.0, 80.0, 0.0, 0.0);
        k.hsr_km = 250.0;
        let g = class_index("G");
        let z = class_index("Z");
        assert_eq!(k.predict(g, &base), Some(80.0 + base.overhead));
        assert_eq!(k.predict(g, &other), Some(85.0 + base.overhead));
        assert!(k.predict(z, &base).is_none());
        assert!(k.predict(z, &other).is_some());
        // the inner-reversal penalty enters the shape prior per turn-back
        k.reversals = 2;
        let flat = cand(300.0, 80.0, 0.0, 0.0);
        let cs = [flat, k];
        assert_eq!(
            shape_priors(&cs, &base)[1],
            -base.inner_reversal_penalty * 2.0
        );
        assert_eq!(shape_priors(&cs, &other)[1], -6.0);
        // a reversal on a 2-minute dwell: penalised under one config, not
        // under one that treats every dwell as long enough to turn
        let c1 = vec![cand(10.0, 10.0, 90.0, 90.0)];
        let c2 = vec![cand(10.0, 10.0, 270.0, 270.0), cand(10.0, 10.0, 90.0, 90.0)];
        let chain = [
            LegObs {
                cands: &c1,
                forward: true,
                emit: vec![0.0],
                dwell_end: 2,
            },
            LegObs {
                cands: &c2,
                forward: true,
                emit: vec![0.0, 0.0],
                dwell_end: 0,
            },
        ];
        assert!(posteriors(&chain, &base)[1][1] > 0.95);
        assert!((posteriors(&chain, &other)[1][0] - 0.5).abs() < 1e-9);
    }
}
