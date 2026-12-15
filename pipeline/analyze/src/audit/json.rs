//! Readers the pack checks share: JSON arrays and integers out of the pack
//! files, section and throat end points, and path entries oriented by their
//! sign. They check nothing themselves (a missing integer panics: the pack
//! is malformed, not a failed count).

use serde_json::Value;

use crate::country::Country;
use crate::polyline::decode_poly4;
use crfm_pack::pack;

/// `(first point, last point)` of a polyline.
pub type Ends = ([f64; 2], [f64; 2]);

pub fn arr(v: &Value) -> Vec<Value> {
    v.as_array().cloned().unwrap_or_default()
}

pub fn int(v: &Value) -> i64 {
    v.as_i64().unwrap()
}

pub fn ints_of(a: &[Value]) -> Vec<i64> {
    a.iter().map(|x| x.as_i64().unwrap()).collect()
}

pub fn ints(v: &Value) -> Vec<i64> {
    v.as_array()
        .map(|a| a.iter().map(|x| x.as_i64().unwrap()).collect())
        .unwrap_or_default()
}

pub fn int_rows(v: &Value) -> Vec<Vec<i64>> {
    v.as_array()
        .map(|a| a.iter().map(ints).collect())
        .unwrap_or_default()
}

/// Flow sections among a path's entries (throats, ids >= `n`, excluded).
pub fn flow_len(path: &[Value], n: usize) -> i64 {
    pack::flow_count(&ints_of(path), n) as i64
}

/// `"PASS"` or `"FAIL"`, as every check's verdict line prints it.
pub fn pass_fail(ok: bool) -> &'static str {
    if ok {
        "PASS"
    } else {
        "FAIL"
    }
}

/// Every origin's `zh` name, in origin order.
pub fn origin_names(out_map: &Value) -> Vec<String> {
    arr(&out_map["origins"])
        .iter()
        .map(|o| o["zh"].as_str().unwrap().to_string())
        .collect()
}

/// Every train's class bucket (`Country::class_idx`), by train id.
pub fn train_classes(shared: &Value, country: &dyn Country) -> Vec<usize> {
    shared["train_table"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| country.class_idx(t["class"].as_str().unwrap()))
        .collect()
}

/// The end points of each encoded polyline.
pub fn poly_ends<'a>(polys: impl IntoIterator<Item = &'a str>) -> Vec<Ends> {
    polys
        .into_iter()
        .map(|s| {
            let p = decode_poly4(s);
            (p[0], *p.last().unwrap())
        })
        .collect()
}

/// The end points of every section polyline (`g`) under `key`.
pub fn section_ends(shared: &Value, key: &str) -> Vec<Ends> {
    let secs = arr(&shared[key]);
    poly_ends(secs.iter().map(|s| s["g"].as_str().unwrap()))
}

/// The end points of every throat polyline.
pub fn throat_ends(shared: &Value) -> Vec<Ends> {
    let thr = arr(&shared["throats"]);
    poly_ends(thr.iter().map(|s| s.as_str().unwrap()))
}

/// `(entry point, exit point)` of signed path entry `v`, walked as the sign
/// says, over `ends` indexed by entry id.
pub fn oriented(ends: &[Ends], v: i64) -> Ends {
    let e = pack::Entry::decode(v);
    let (a, b) = ends[e.id];
    if e.rev {
        (b, a)
    } else {
        (a, b)
    }
}

/// Distinct trains per section, in total and per class bucket, over each
/// train's section ids (`per_train[t]`, any order, repeats allowed).
pub fn distinct_counts(
    per_train: impl IntoIterator<Item = Vec<usize>>,
    classes: &[usize],
    n: usize,
) -> (Vec<i64>, Vec<Vec<i64>>) {
    let mut cnt = vec![0i64; n];
    let mut cls_cnt = vec![vec![0i64; n]; 8];
    for (t, mut secs) in per_train.into_iter().enumerate() {
        secs.sort_unstable();
        secs.dedup();
        for s in secs {
            cnt[s] += 1;
            cls_cnt[classes[t]][s] += 1;
        }
    }
    (cnt, cls_cnt)
}
