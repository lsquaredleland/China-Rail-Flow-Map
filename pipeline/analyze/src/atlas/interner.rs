//! The interning tables (cities, stations, trains, OSM lines) that turn names
//! into the table indices the atlas rows carry. Stages intern as they go, so
//! the order of first use fixes every index; `bin/atlas.rs` writes the tables.

use std::collections::HashMap;

use crate::country::Country;
use crate::inputs;
use crate::model::*;

/// Interning tables (filled during assembly).
pub struct Interner {
    /// Names a station in English and buckets a train's class.
    pub country: &'static dyn Country,
    pub city_table: Vec<AtlasCity>,
    pub city_idx: HashMap<String, i64>,
    pub station_table: Vec<AtlasStation>,
    pub station_idx: HashMap<String, i64>,
    pub train_table: Vec<AtlasTrainRef>,
    /// train_table t -> index into `trains` (train_ti[t]), and back
    pub train_ti: Vec<usize>,
    pub train_idx: HashMap<usize, usize>,
    pub line_table: Vec<[String; 2]>,
    /// OSM line index (`WayClasses::lines`) -> line_table index
    pub line_idx: HashMap<u32, u32>,
}

impl Interner {
    pub fn new(country: &'static dyn Country) -> Interner {
        Interner {
            country,
            city_table: Vec::new(),
            city_idx: HashMap::new(),
            station_table: Vec::new(),
            station_idx: HashMap::new(),
            train_table: Vec::new(),
            train_ti: Vec::new(),
            train_idx: HashMap::new(),
            line_table: Vec::new(),
            line_idx: HashMap::new(),
        }
    }

    #[expect(
        clippy::cast_possible_truncation,
        reason = "table indices written to the pack; the line table is far below 2^32 entries"
    )]
    pub fn line(&mut self, li: u32, lines: &[(String, String)]) -> u32 {
        if let Some(&i) = self.line_idx.get(&li) {
            return i;
        }
        let i = self.line_table.len() as u32;
        let (zh, en) = &lines[li as usize];
        self.line_table.push([zh.clone(), en.clone()]);
        self.line_idx.insert(li, i);
        i
    }
    #[expect(
        clippy::cast_possible_wrap,
        reason = "table indices written to the pack; the city table is far below 2^63 entries"
    )]
    pub fn city(
        &mut self,
        zh: &str,
        city_en: &HashMap<String, String>,
        city_pt: &HashMap<String, [f64; 2]>,
    ) -> i64 {
        if let Some(i) = self.city_idx.get(zh) {
            return *i;
        }
        let pt = city_pt.get(zh).map_or_else(
            || panic!("city {zh} has no point: add it to CITY_POINTS in cn/gazetteer.rs"),
            |p| [p[1], p[0]],
        );
        let i = self.city_table.len() as i64;
        self.city_table.push(AtlasCity {
            zh: zh.to_string(),
            en: city_en.get(zh).cloned().unwrap_or_else(|| zh.to_string()),
            pt,
        });
        self.city_idx.insert(zh.to_string(), i);
        i
    }

    #[expect(
        clippy::cast_possible_wrap,
        reason = "table indices written to the pack; the station table is far below 2^63 entries"
    )]
    pub fn station(&mut self, zh: &str, city_en: &HashMap<String, String>) -> i64 {
        if let Some(i) = self.station_idx.get(zh) {
            return *i;
        }
        let i = self.station_table.len() as i64;
        self.station_table.push(AtlasStation {
            zh: zh.to_string(),
            en: self.country.station_en(zh, city_en),
            pt: None,
            city: None,
            closeup: None,
        });
        self.station_idx.insert(zh.to_string(), i);
        i
    }

    /// The train_table row of train `ti` (an index into `inp.trains`): one row
    /// per train, so two trains sharing a code stay apart.
    pub fn train(&mut self, inp: &inputs::Inputs, ti: usize) -> usize {
        if let Some(i) = self.train_idx.get(&ti) {
            return *i;
        }
        let i = self.train_table.len();
        let t = &inp.trains[ti];
        let cal = inp.calendar.as_ref().map(|(c, _)| &c[ti]);
        self.train_table.push(AtlasTrainRef {
            code: t.code.clone(),
            class: t.train_class.clone(),
            ci: self.country.class_idx(&t.train_class),
            days: cal.map(|c| c.days.clone()),
            pattern: cal.and_then(|c| c.pattern.clone()),
            suspended: cal.and_then(|c| c.listed_suspended.then_some(true)),
        });
        self.train_ti.push(ti);
        self.train_idx.insert(ti, i);
        i
    }
}
