# crfm-cn

China's country data: everything specific to China's rail network and 12306
timetables. Plain constants and functions; the pipeline reaches them only
through `analyze`'s `Country` trait (`analyze/src/country.rs`, the one file
that names this crate). A second country adds a crate like this one and one
`impl Country`.

| Module | Holds |
|---|---|
| `gazetteer` | Station to city: the core city list, aliases, adjudicated corrections, city point overrides |
| `station_en` | English station names (`data/station_en.json` plus composition from the city names) |
| `classes` | The train-class letters and their bucket order (G D C S Z T K, else plain) |
| `ferry` | The Qiongzhou Strait train ferry, as a `crfm_pack::facts::Crossing` |
| `files` | The dated input file names (GTFS stop points, the OSM extract) |
| `lib.rs` | Featured origins (Lhasa, Hong Kong) and the timetable source named in `shared.about` |
