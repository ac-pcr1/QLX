//! Cue edits from the KGO 3D cue editor, from test/cuesave.test.js.
mod common;
use common::*;
use studio_lx::engine::Opts;
use serde_json::{json, Value};

fn station() -> Value {
    let p = format!("{}/../test/fixtures/layers-station.json", env!("CARGO_MANIFEST_DIR"));
    let mut c: Value = serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap();
    c["spaces"][0]["fixtureTypes"] = json!({"dim": {"footprint": 1, "params": [["intensity", 1]]}, "rgbi": {"footprint": 4, "params": [["Red", 1], ["Green", 2], ["Blue", 3], ["Intens", 4]]}, "rgb": {"footprint": 3, "params": [["Red", 1], ["Green", 2], ["Blue", 3]]}});
    c["spaces"][0]["fixtures"] = json!([[101, "dim", 1, 1], [102, "rgbi", 1, 20], [103, "rgb", 1, 40]]);
    c
}
fn pct(t: &T, c: usize) -> u8 { (t.ch(1, c) as f64 / 2.55).round() as u8 }
fn o() -> Opts { Opts::new("api") }

#[test]
fn channel_numbers_map_to_intensity_addresses_and_unknown_are_reported() {
    let mut t = T::with(station());
    let r = t.e.save_cue_looks("main", &json!([{"look": "q201-4_5", "label": "Q 201/4.5 Night", "levels": {"101": 45, "102": 80, "103": 60, "999": 50}}]), "KGO 3D", "").unwrap();
    assert_eq!(r["missing"], json!([999]));
    assert_eq!(r["noIntensity"], json!([]));
    assert_eq!(r["virtualIntensity"], json!([103]));
    assert!(r["message"].as_str().unwrap().contains("CH 999"));
    let def = serde_json::to_value(t.e.look_def("main", "q201-4_5").unwrap()).unwrap();
    assert_eq!(def["channels"], json!({"1/1": 45.0, "1/23": 80.0, "1/40": 60.0, "1/41": 60.0, "1/42": 60.0}));
}

#[test]
fn virtual_intensity_scales_the_cue_colour_and_intensity_fixtures_keep_theirs() {
    let mut t = T::with(station());
    t.e.save_cue_looks("main", &json!([{"look": "q1", "levels": {"102": 80, "103": 50}, "colors": {"102": {"red": 100, "green": 20, "blue": 0}, "103": {"red": 100, "green": 50, "blue": 0}}}]), "api", "").unwrap();
    let def = serde_json::to_value(t.e.look_def("main", "q1").unwrap()).unwrap();
    assert_eq!(def["channels"], json!({"1/23": 80.0, "1/20": 100.0, "1/21": 20.0, "1/22": 0.0, "1/40": 50.0, "1/41": 25.0, "1/42": 0.0}));
}

#[test]
fn saved_cue_fires_versions_and_deletes() {
    let mut t = T::with(station());
    t.e.save_cue_looks("main", &json!([{"look": "q1", "levels": {"101": 30}}]), "api", "").unwrap();
    t.e.fire("main", "q1", &o(), None).unwrap(); t.adv(5000.0);
    assert_eq!(pct(&t, 1), 30);
    let r2 = t.e.save_cue_looks("main", &json!([{"look": "q1", "levels": {"101": 70}}]), "api", "brighter").unwrap();
    assert_eq!(r2["saved"][0]["version"], json!(2));
    assert!(t.e.save_cue_looks("main", &json!([{"look": "q1", "delete": true}]), "api", "").is_err());
    t.e.fire("main", "night", &o(), None).unwrap(); t.adv(10.0);
    let r3 = t.e.save_cue_looks("main", &json!([{"look": "q1", "delete": true}]), "api", "").unwrap();
    assert_eq!(r3["deleted"], json!(["q1"]));
    assert!(t.e.save_cue_looks("main", &json!([]), "api", "").is_err());
}
