//! Property tests for the schedule helpers: clock parsing, the station-name
//! key and the fingerprint.

use crfm_schedule::{fingerprint, normalise, normalize_name, parse_hhmm, ListedStop, ListedTrain};
use proptest::prelude::*;

fn listed_train() -> impl Strategy<Value = ListedTrain> {
    let stop = (".{0,8}", 0u32..24, 0u32..60).prop_map(|(name, h, m)| ListedStop {
        name,
        arrive: "----".into(),
        depart: format!("{h:02}:{m:02}"),
    });
    (
        "[0-9]{0,4}",
        "[A-Z][0-9]{1,4}",
        prop::collection::vec(stop, 0..6),
    )
        .prop_map(|(train_no, code, stops)| ListedTrain {
            train_no,
            code,
            train_class: "G".into(),
            stops,
        })
}

proptest! {
    #[test]
    fn hhmm_round_trips_to_minutes(h in 0i64..24, m in 0i64..60) {
        prop_assert_eq!(parse_hhmm(&format!("{h:02}:{m:02}")), Some(h * 60 + m));
        prop_assert_eq!(parse_hhmm(&format!(" {h:02}:{m:02} ")), Some(h * 60 + m));
    }

    #[test]
    fn normalize_name_is_idempotent(s in ".{0,24}") {
        let once = normalize_name(&s);
        prop_assert!(normalize_name(&once) == once);
        prop_assert!(!once.chars().any(char::is_whitespace));
    }

    #[test]
    fn fingerprint_is_stable_under_renormalisation(trains in prop::collection::vec(listed_train(), 0..5)) {
        let once = normalise(&trains);
        // Re-listing the normalised names (and the same clock strings) and
        // normalising again must not move the fingerprint.
        let relisted: Vec<ListedTrain> = trains
            .iter()
            .zip(&once)
            .map(|(t, n)| ListedTrain {
                stops: t
                    .stops
                    .iter()
                    .zip(&n.stops)
                    .map(|(s, ns)| ListedStop { name: ns.name.clone(), ..s.clone() })
                    .collect(),
                ..t.clone()
            })
            .collect();
        let twice = normalise(&relisted);
        prop_assert_eq!(fingerprint(&once), fingerprint(&twice));
        prop_assert_eq!(fingerprint(&once).trains, trains.len());
    }
}
