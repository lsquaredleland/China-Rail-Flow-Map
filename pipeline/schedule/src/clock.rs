//! Clock arithmetic: "HH:MM" strings, travel time and dwell, over either
//! stop shape (listed clock strings or normalised minutes).

use crate::{ListedStop, Stop};

/// Minutes after midnight of an "HH:MM" clock string; None for "----",
/// empty or malformed values.
pub fn parse_hhmm(s: &str) -> Option<i64> {
    let t = s.trim();
    if t == "----" || t.is_empty() {
        return None;
    }
    let mut it = t.split(':');
    let h: i64 = it.next()?.parse().ok()?;
    let m: i64 = it.next()?.parse().ok()?;
    Some(h * 60 + m)
}

/// A stop's arrival and departure in minutes after midnight.
pub trait StopTimes {
    fn arrive_min(&self) -> Option<i64>;
    fn depart_min(&self) -> Option<i64>;
}

impl StopTimes for Stop {
    fn arrive_min(&self) -> Option<i64> {
        self.arrive
    }
    fn depart_min(&self) -> Option<i64> {
        self.depart
    }
}

impl StopTimes for ListedStop {
    fn arrive_min(&self) -> Option<i64> {
        parse_hhmm(&self.arrive)
    }
    fn depart_min(&self) -> Option<i64> {
        parse_hhmm(&self.depart)
    }
}

/// Travel minutes from departing stop `from` to arriving at stop `to`,
/// advancing the clock by whole days whenever a stop time wraps past
/// midnight.
pub fn travel_time<S: StopTimes>(stops: &[S], from: usize, to: usize) -> Option<i64> {
    let start = stops[from].depart_min()?;
    let mut clock = start;
    let mut prev = start;
    for (j, s) in stops.iter().enumerate().take(to + 1).skip(from + 1) {
        let Some(arr) = s.arrive_min() else {
            continue;
        };
        let mut abs = clock - prev + arr;
        while abs < clock {
            abs += 1440;
        }
        clock = abs;
        prev = arr;
        if j == to {
            return Some(clock - start);
        }
        if let Some(dep) = s.depart_min() {
            let mut d = clock - prev + dep;
            while d < clock {
                d += 1440;
            }
            clock = d;
            prev = dep;
        }
    }
    None
}

/// Dwell minutes at stop `i` (0 when either time is missing).
pub fn dwell<S: StopTimes>(stops: &[S], i: usize) -> i64 {
    match (stops[i].arrive_min(), stops[i].depart_min()) {
        (Some(a), Some(d)) => (d - a).rem_euclid(1440),
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn st(name: &str, arrive: &str, depart: &str) -> ListedStop {
        ListedStop {
            name: name.into(),
            arrive: arrive.into(),
            depart: depart.into(),
        }
    }

    #[test]
    fn travel_time_wraps_midnight_on_both_stop_shapes() {
        let s = vec![
            st("a", "----", "23:30"),
            st("b", "00:40", "00:45"),
            st("c", "02:00", "02:00"),
        ];
        let n: Vec<Stop> = s
            .iter()
            .map(|x| Stop {
                name: x.name.clone(),
                arrive: x.arrive_min(),
                depart: x.depart_min(),
            })
            .collect();
        for (from, to, want) in [(0, 1, 70), (0, 2, 150), (1, 2, 75)] {
            assert_eq!(travel_time(&s, from, to), Some(want));
            assert_eq!(travel_time(&n, from, to), Some(want));
        }
        assert_eq!(dwell(&s, 1), 5);
        assert_eq!(dwell(&n, 1), 5);
    }

    #[test]
    fn clock_strings_parse() {
        assert_eq!(parse_hhmm("07:05"), Some(425));
        assert_eq!(parse_hhmm(" 23:59 "), Some(1439));
        assert_eq!(parse_hhmm("----"), None);
        assert_eq!(parse_hhmm(""), None);
        assert_eq!(parse_hhmm("x"), None);
    }
}
