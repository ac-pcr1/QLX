//! MANUAL and PARK (stack levels 5 and 6) and panic as the last word, from test/park.test.js.
mod common;
use common::*;
use studio_lx::engine::Opts;
use serde_json::{json, Value};

fn layers() -> Value {
    let p = format!("{}/../test/fixtures/layers-station.json", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap()
}
fn pct(t: &T, c: usize) -> u8 { (t.ch(1, c) as f64 / 2.55).round() as u8 }
fn o() -> Opts { Opts::new("api") }
fn set(t: &mut T, park: bool, ch: Option<Value>, rel: Option<Value>, clear: bool) -> Value {
    t.e.set_held_values(park, "main", ch.as_ref(), rel.as_ref(), clear, &o(), false).unwrap()
}

#[test]
fn park_wins_over_manual_and_the_look() {
    let mut t = T::with(layers());
    t.e.fire("main", "night", &o(), None).unwrap(); t.adv(10.0);
    set(&mut t, false, Some(json!("1/1@5")), None, false);
    let r = set(&mut t, true, Some(json!("1/1@100")), None, false); t.adv(10.0);
    assert_eq!(r["ok"], json!(true));
    assert_eq!(pct(&t, 1), 100);
    assert_eq!(pct(&t, 2), 60);
}

#[test]
fn park_survives_take_and_clear_manual_and_unpark_gives_it_back() {
    let mut t = T::with(layers());
    t.e.fire("main", "night", &o(), None).unwrap(); t.adv(10.0);
    set(&mut t, true, Some(json!("1/1@90")), None, false);
    t.e.fire("main", "am", &o(), None).unwrap(); t.adv(10.0);
    assert_eq!(pct(&t, 1), 90);
    set(&mut t, false, None, None, true); t.adv(10.0);
    assert_eq!(pct(&t, 1), 90);
    set(&mut t, true, None, Some(json!("1/1")), false); t.adv(10.0);
    assert_eq!(pct(&t, 1), 80);
}

#[test]
fn park_is_in_state_and_snapshot() {
    let mut t = T::with(layers());
    set(&mut t, true, Some(json!("1/3@50")), None, false);
    assert_eq!(t.e.state()["spaces"][0]["park"], json!({"1/3": 50}));
    let snap = t.e.export_state(false);
    let mut t2 = T::with(layers());
    t2.e.import_state(&snap, false);
    assert_eq!(t2.e.state()["spaces"][0]["park"], json!({"1/3": 50}));
}

#[test]
fn manual_and_park_are_locked_on_air() {
    let mut t = T::with(layers());
    t.e.set_on_air("main", true, &o()).unwrap();
    let r = set(&mut t, true, Some(json!("1/1@10")), None, false);
    assert_eq!(r["refused"], json!("on-air lockout"));
}

#[test]
fn panic_beats_a_parked_or_manual_zero_and_the_hold_beats_park() {
    let p = format!("{}/../stations/kgo/station.json", env!("CARGO_MANIFEST_DIR"));
    let mut t = T::with(serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap());
    let wl = |t: &T| [17usize, 33, 330].map(|c| t.ch(1, c));
    t.e.fire("main", "night", &o(), None).unwrap(); t.adv(20000.0);
    set(&mut t, true, Some(json!("1/17@60,1/33@60")), None, false); t.adv(10.0);
    assert_eq!(wl(&t)[..2], [0, 0], "held off: the hold sits above park");
    set(&mut t, true, Some(json!("1/17@0")), None, false);
    set(&mut t, false, Some(json!("1/33@0")), None, false);
    t.e.panic("main", &o()).unwrap(); t.adv(1000.0);
    assert_eq!(wl(&t), [255, 255, 255]);
}

#[test]
fn sub_fades_on_up_and_down_times_and_a_hand_move_is_instant() {
    let mut t = T::with(layers());
    let s = t.e.save_sub("main", &json!({"label": "Desk", "channels": "1/1@100"}), "api", false).unwrap();
    let id = s["id"].as_str().unwrap().to_string();
    let lvl = |t: &T| t.e.sub_state("main").as_array().unwrap().iter().find(|x| x["id"] == json!(id)).unwrap()["level"].as_f64().unwrap();
    t.e.set_sub_level("main", &id, &json!(70), Some(&json!("10/2")), "api").unwrap();
    t.adv(5000.0); assert_eq!(lvl(&t), 35.0);
    t.adv(5000.0); assert_eq!(lvl(&t), 70.0);
    assert_eq!(pct(&t, 1), 70);
    t.e.set_sub_level("main", &id, &json!(0), Some(&json!("10/2")), "api").unwrap();
    t.adv(1000.0); assert_eq!(lvl(&t), 35.0);
    t.e.set_sub_level("main", &id, &json!(50), None, "api").unwrap();
    assert_eq!(lvl(&t), 50.0);
}

#[test]
fn inhibitive_sub_scales_down_and_panic_still_wins() {
    let p = format!("{}/../stations/kgo/station.json", env!("CARGO_MANIFEST_DIR"));
    let mut t = T::with(serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap());
    t.e.fire("main", "night", &o(), None).unwrap(); t.adv(20000.0);
    let s = t.e.save_sub("main", &json!({"label": "All down", "channels": "1/17,1/33,1/330@100", "intensity": "inhibit"}), "api", false).unwrap();
    t.e.set_sub_level("main", s["id"].as_str().unwrap(), &json!(0), None, "api").unwrap();
    t.e.panic("main", &o()).unwrap(); t.adv(1000.0);
    assert_eq!([17usize, 33, 330].map(|c| t.ch(1, c)), [255, 255, 255]);
}

#[test]
fn look_timing_up_down_and_delay_per_address() {
    use studio_lx::config::Fade;
    assert_eq!(Fade::parse(Some(&json!("5/3 0/1")), 3.0), Fade { up: 5.0, down: 3.0, delay_up: 0.0, delay_down: 1.0 });
    assert_eq!(Fade::parse(Some(&json!({"up": 2})), 3.0), Fade::uniform(2.0));
    let mut t = T::with(layers());
    t.e.fire("main", "night", &o(), None).unwrap(); t.adv(10.0);
    t.e.fire("main", "atg", &o(), Some(0.0)).unwrap(); t.adv(10.0);
    let r = t.e.fire_fade("main", "night", &o(), Some(json!("4/2 0/1"))).unwrap();
    assert_eq!(r["fade"], json!({"up": 4, "down": 2, "delayUp": 0, "delayDown": 1}));
    t.adv(1000.0); assert_eq!(pct(&t, 5), 100, "down waits for its delay");
    t.adv(1000.0); assert_eq!(pct(&t, 5), 50);
    t.adv(1000.0); assert_eq!(pct(&t, 5), 0);
    assert_eq!(t.e.fire("main", "am", &o(), Some(2.0)).unwrap()["fade"], json!(2));
}

fn shaped(outputs: Value) -> T {
    let mut cfg = layers();
    cfg["spaces"][0]["outputs"] = outputs;
    T::with(cfg)
}

#[test]
fn output_shaping_curve_range_and_ramp() {
    use studio_lx::config::shape_curve;
    assert_eq!(shape_curve(Some(&json!("square")), 0.5), 0.25);
    assert_eq!(shape_curve(Some(&json!([[0, 0], [50, 20], [100, 100]])), 0.5), 0.2);
    let mut t = shaped(json!({"1/1": {"curve": "square"}, "1/2": {"min": 10, "max": 80}}));
    t.e.fire("main", "night", &o(), None).unwrap(); t.adv(10.0);
    assert_eq!(t.ch(1, 1), (0.36f64 * 255.0).round() as u8);
    assert_eq!(t.ch(1, 2), ((0.1 + 0.7 * 0.6) * 255.0f64).round() as u8);
    t.e.fire("main", "off", &o(), None).unwrap(); t.adv(10.0);
    assert_eq!(t.ch(1, 2), (0.1f64 * 255.0).round() as u8);
    let mut t = shaped(json!({"1/1": {"rampUp": 4}}));
    t.e.fire("main", "off", &o(), None).unwrap(); t.adv(10.0); t.e.outputs();
    t.e.fire("main", "am", &o(), Some(0.0)).unwrap(); t.adv(1000.0);
    assert_eq!(t.ch(1, 1), (0.25f64 * 255.0).round() as u8);
}

#[test]
fn source_names_the_top_layer_then_falls_back() {
    let mut t = T::with(layers());
    let src = |t: &T, a: &str| t.e.source_of("main", a).unwrap();
    t.e.fire("main", "night", &o(), None).unwrap(); t.adv(10.0);
    let r = src(&t, "1/1");
    assert_eq!((r["layer"].clone(), r["name"].clone(), r["value"].clone()), (json!("look"), json!("Night"), json!(60)));
    t.e.fire("main", "atg", &o(), None).unwrap(); t.adv(10.0);
    assert_eq!(src(&t, "1/5")["name"], json!("ATG"));
    assert_eq!(src(&t, "1/1")["name"], json!("Night"));
    let s = t.e.save_sub("main", &json!({"label": "Desk dim", "channels": "1/1@100", "intensity": "inhibit"}), "api", false).unwrap();
    let sid = s["id"].as_str().unwrap().to_string();
    t.e.set_sub_level("main", &sid, &json!(70), None, "api").unwrap(); t.adv(10.0);
    assert_eq!(src(&t, "1/1")["layer"], json!("sub"));
    assert_eq!(src(&t, "1/1")["under"]["name"], json!("Night"));
    set(&mut t, false, Some(json!("1/1@20")), None, false); t.adv(10.0);
    assert_eq!(src(&t, "1/1")["layer"], json!("manual"));
    set(&mut t, true, Some(json!("1/1@100")), None, false); t.adv(10.0);
    assert_eq!((src(&t, "1/1")["layer"].clone(), src(&t, "1/1")["value"].clone()), (json!("park"), json!(100)));
    set(&mut t, true, None, None, true); set(&mut t, false, None, None, true);
    t.e.set_sub_level("main", &sid, &json!(100), None, "api").unwrap(); t.adv(10.0);
    assert_eq!(src(&t, "1/1")["layer"], json!("look"));
    assert_eq!(src(&t, "1/12")["layer"], json!("none"));
}
