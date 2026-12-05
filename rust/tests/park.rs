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
