//! Parity tests against Node `test/look-engine.test.js` (core slice).

use std::cell::Cell;
use std::rc::Rc;
use std::sync::Arc;
use std::sync::Mutex;

use serde_json::json;

use super::engine::LookEngine;
use super::output::all_frames;
use super::params::lerp_param;
use super::profile::{bicolour_split, kelvin_rgb, norm_mode, render_fixture, Bicolour, RenderValues};
use super::show::{load_show, load_show_file};

fn sample_path() -> std::path::PathBuf {
    let mut p = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    p.push("../examples/sample-show.qlx.json");
    p
}

fn load_sample() -> super::show::Show {
    let loaded = load_show_file(sample_path()).expect("read sample show");
    assert!(
        loaded.errors.is_empty(),
        "sample show errors: {:?}",
        loaded.errors
    );
    loaded.show
}

struct Clock {
    t: Arc<Mutex<f64>>,
}

impl Clock {
    fn new() -> Self {
        Self {
            t: Arc::new(Mutex::new(1_000_000.0)),
        }
    }
    fn at(&self, ms: f64) {
        *self.t.lock().unwrap() = 1_000_000.0 + ms;
    }
    fn engine(&self, show: super::show::Show) -> LookEngine {
        let t = Arc::clone(&self.t);
        LookEngine::with_now(show, Box::new(move || *t.lock().unwrap()))
    }
}

fn dmx(e: &LookEngine, space: &str, u: u16) -> Vec<u8> {
    let frames = all_frames(&e.show, &e.resolved(None));
    frames[space][&u].clone()
}

#[test]
fn profile_bits_ranges_invert_fixed() {
    let raw = json!({
        "footprint": 5,
        "slots": [
            { "param": "intensity", "ch": 1, "bits": 16 },
            { "param": "cct", "ch": 3, "min": 2700, "max": 6500 },
            { "param": "zoom", "ch": 4, "invert": true },
            { "param": "fan", "ch": 5, "fixed": 17 }
        ]
    });
    let (mode, errs) = norm_mode(&raw, "mode");
    assert!(errs.is_empty(), "{errs:?}");
    let mode = mode.unwrap();
    let mut d = vec![0u8; 512];
    let mut v = RenderValues::default();
    v.values.insert("intensity".into(), 50.0);
    v.values.insert("cct".into(), 4600.0);
    v.values.insert("zoom".into(), 25.0);
    render_fixture(&mode, &v, &mut d, 11);
    assert_eq!(&d[10..15], &[0x80, 0x00, 128, 191, 17]);
    v.values.insert("intensity".into(), 100.0);
    v.values.insert("cct".into(), 9000.0);
    render_fixture(&mode, &v, &mut d, 11);
    assert_eq!(&d[10..13], &[255, 255, 255]);
}

#[test]
fn profile_bicolour_mireds_full_output() {
    let bi = Bicolour {
        warm: 3200.0,
        cool: 5600.0,
    };
    let (w, c) = bicolour_split(&bi, 3200.0, 80.0);
    assert!((w - 80.0).abs() < 1e-9 && c.abs() < 1e-9);
    let (w, c) = bicolour_split(&bi, 5600.0, 80.0);
    assert!(w.abs() < 1e-9 && (c - 80.0).abs() < 1e-9);
    let mid = 1e6 / ((1e6 / 3200.0 + 1e6 / 5600.0) / 2.0);
    let (w, c) = bicolour_split(&bi, mid, 80.0);
    assert!((w - 80.0).abs() < 0.01);
    assert!((c - 80.0).abs() < 0.01);
}

#[test]
fn profile_rgbw_virtual_intensity() {
    let raw = json!({
        "footprint": 4,
        "slots": [
            { "param": "red", "ch": 1 },
            { "param": "green", "ch": 2 },
            { "param": "blue", "ch": 3 },
            { "param": "white", "ch": 4 }
        ]
    });
    let (mode, _) = norm_mode(&raw, "mode");
    let mode = mode.unwrap();
    let mut d = vec![0u8; 512];
    let mut v = RenderValues {
        cm: Some("hs".into()),
        ..Default::default()
    };
    v.values.insert("intensity".into(), 100.0);
    v.values.insert("hue".into(), 0.0);
    v.values.insert("sat".into(), 100.0);
    render_fixture(&mode, &v, &mut d, 1);
    assert_eq!(&d[0..4], &[255, 0, 0, 0]);

    v.values.insert("intensity".into(), 50.0);
    v.values.insert("sat".into(), 0.0);
    render_fixture(&mode, &v, &mut d, 1);
    assert_eq!(&d[0..4], &[0, 0, 0, 128]);

    v.cm = Some("cct".into());
    v.values.insert("intensity".into(), 100.0);
    v.values.insert("cct".into(), 3000.0);
    render_fixture(&mode, &v, &mut d, 1);
    assert!(d[0] > d[2], "warm white has more red than blue");

    v.cm = Some("emit".into());
    v.values.insert("red".into(), 10.0);
    v.values.insert("green".into(), 20.0);
    v.values.insert("blue".into(), 30.0);
    v.values.insert("white".into(), 40.0);
    render_fixture(&mode, &v, &mut d, 1);
    assert_eq!(&d[0..4], &[26, 51, 77, 102]);

    let k = kelvin_rgb(6600.0);
    let rounded: Vec<i32> = k.iter().map(|v| (v * 100.0).round() as i32).collect();
    assert_eq!(rounded, vec![100, 100, 100]);
}

#[test]
fn golden_dmx_day_interview() {
    let clock = Clock::new();
    let mut e = clock.engine(load_sample());
    e.exec(&json!({ "op": "fire", "space": "interview", "look": "day" }));
    clock.at(10_000.0);
    let u = dmx(&e, "interview", 6);
    assert_eq!(&u[0..10], &[191, 255, 195, 176, 163, 195, 0, 102, 179, 179]);
    assert_eq!(u[99], 0, "work light off");
    assert_eq!(u[10..20].iter().map(|&b| b as u32).sum::<u32>(), 0);
}

#[test]
fn base_looks_absolute_unset_goes_home() {
    let text = std::fs::read_to_string(sample_path()).unwrap();
    let mut raw: serde_json::Value = serde_json::from_str(&text).unwrap();
    raw["looks"]["keysonly"] = json!({
        "space": "interview",
        "set": { "keys": { "intensity": 50 } }
    });
    let loaded = load_show(raw);
    assert!(loaded.errors.is_empty(), "{:?}", loaded.errors);
    let clock = Clock::new();
    let mut e = clock.engine(loaded.show);
    e.exec(&json!({ "op": "fire", "look": "day" }));
    clock.at(10_000.0);
    assert!((e.space("interview")["back-l"]["intensity"] - 70.0).abs() < 0.01);
    e.exec(&json!({ "op": "fire", "look": "keysonly" }));
    clock.at(20_000.0);
    assert!(
        (e.space("interview")["back-l"]["intensity"] - 0.0).abs() < 0.01,
        "backs went home"
    );
    assert!((e.space("interview")["key-l"]["cct"] - 5600.0).abs() < 0.01);
}

#[test]
fn fades_class_time_cct_mireds_refire() {
    let clock = Clock::new();
    let show = load_sample();
    let mut e = clock.engine(show);
    e.exec(&json!({ "op": "fire", "look": "day" }));
    clock.at(1500.0);
    let back = e.space("interview")["back-l"]["intensity"];
    assert!((back - 35.0).abs() < 0.01, "halfway to 70, got {back}");
    clock.at(10_000.0);
    e.exec(&json!({ "op": "fire", "look": "night" }));
    clock.at(12_000.0);
    let s = e.space("interview");
    assert!((s["back-l"]["intensity"] - (70.0 - 10.0 * 0.5)).abs() < 0.01);
    assert!((s["bg-1"]["intensity"] - 60.0).abs() < 0.01);
    let cct = s["key-l"]["cct"];
    let expect = lerp_param("cct", 5600.0, 3600.0, 0.5);
    assert!((cct - expect).abs() < 0.01);
    clock.at(13_000.0);
    let before = format!("{:?}", all_frames(&e.show, &e.resolved(None)));
    e.exec(&json!({ "op": "fire", "look": "day" }));
    let after = format!("{:?}", all_frames(&e.show, &e.resolved(None)));
    assert_eq!(before, after, "re-fire mid-fade must not jump");
}

#[test]
fn take_idempotent() {
    let clock = Clock::new();
    let mut e = clock.engine(load_sample());
    e.exec(&json!({ "op": "fire", "look": "night" }));
    clock.at(10_000.0);
    let a = dmx(&e, "interview", 6);
    e.exec(&json!({ "op": "fire", "look": "day" }));
    clock.at(11_000.0);
    e.exec(&json!({ "op": "fire", "look": "night" }));
    clock.at(30_000.0);
    assert_eq!(dmx(&e, "interview", 6), a);
}

#[test]
fn command_fade_override() {
    let clock = Clock::new();
    let mut e = clock.engine(load_sample());
    e.exec(&json!({ "op": "fire", "look": "day", "fade": 0 }));
    assert!((e.space("interview")["back-l"]["intensity"] - 70.0).abs() < 0.01);
    e.exec(&json!({ "op": "fire", "look": "night", "fade": 10 }));
    clock.at(5000.0);
    assert!((e.space("interview")["back-l"]["intensity"] - 65.0).abs() < 0.01);
}

#[test]
fn looks_follow_presets() {
    let text = std::fs::read_to_string(sample_path()).unwrap();
    let mut raw: serde_json::Value = serde_json::from_str(&text).unwrap();
    raw["presets"]["key-day"]["values"]["keys"]["intensity"] = json!(40);
    let loaded = load_show(raw);
    assert!(loaded.errors.is_empty(), "{:?}", loaded.errors);
    let clock = Clock::new();
    let mut e = clock.engine(loaded.show);
    e.exec(&json!({ "op": "fire", "look": "day" }));
    clock.at(10_000.0);
    assert!((e.space("interview")["key-l"]["intensity"] - 40.0).abs() < 0.01);
}

#[test]
fn gm_and_safe() {
    let clock = Clock::new();
    let mut e = clock.engine(load_sample());
    e.exec(&json!({ "op": "fire", "look": "day", "fade": 0 }));
    e.exec(&json!({ "op": "gm", "space": "interview", "level": 50 }));
    let i = e.space("interview")["back-l"]["intensity"];
    assert!((i - 35.0).abs() < 0.01, "GM 50 → intensity {i}");
    e.exec(&json!({ "op": "panic", "space": "interview" }));
    assert!((e.space("interview")["work"]["intensity"] - 100.0).abs() < 0.01);
}

// silence unused imports in some rustc versions
#[allow(dead_code)]
fn _keep() {
    let _ = Rc::new(Cell::new(0));
}
