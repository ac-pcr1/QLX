//! Colour / CIE xy parity tests (Node `test/look-colour.test.js` maths + gamut).

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use serde_json::json;

use super::colour::{
    cct_to_xy, gamut_of, hs_to_xy, native_xy, planck_xy, xy_for, xy_to_cct, xy_to_hs,
};
use super::engine::LookEngine;
use super::profile::{gamut, norm_mode, render_fixture, RenderValues};
use super::show::load_show_file;

fn near(a: f64, b: f64, tol: f64, msg: &str) {
    assert!(
        (a - b).abs() <= tol,
        "{msg}: {a} vs {b} (tol {tol})"
    );
}

fn sample_path() -> std::path::PathBuf {
    let mut p = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    p.push("../../test/fixtures/sample-show.qlx.json");
    p
}

#[test]
fn planck_xy_to_cct_round_trip() {
    let d65 = xy_to_cct(0.3127, 0.3290);
    near(d65.cct, 6504.0, 60.0, "D65 CCT");
    near(d65.duv, 0.0032, 0.001, "D65 Duv");
    for &k in &[2700.0, 3200.0, 4300.0, 5600.0, 10000.0] {
        for &duv in &[-0.01, 0.0, 0.012] {
            let [x, y] = cct_to_xy(k, duv);
            let r = xy_to_cct(x, y);
            near(r.cct, k, k * 0.004, &format!("CCT {k}"));
            near(r.duv, duv, 0.0005, &format!("Duv at {k}"));
        }
    }
    for &(h, s) in &[(0.0, 100.0), (120.0, 60.0), (220.0, 85.0), (300.0, 30.0)] {
        let [x, y] = hs_to_xy(h, s);
        let r = xy_to_hs(x, y);
        near(r.hue, h, 0.5, "hue");
        near(r.sat, s, 0.5, "sat");
        assert!(!r.out);
    }
    let _ = planck_xy(5600.0);
}

#[test]
fn xy_for_panel_and_rgb_modes() {
    let panel = json!({
        "footprint": 4,
        "slots": [
            { "param": "intensity", "ch": 1 },
            { "param": "cct", "ch": 2, "min": 2700, "max": 6500 },
            { "param": "tint", "ch": 3 },
            { "param": "strobe", "ch": 4 }
        ]
    });
    let no_tint = json!({
        "footprint": 2,
        "slots": [
            { "param": "intensity", "ch": 1 },
            { "param": "cct", "ch": 2, "min": 3200, "max": 5600 }
        ]
    });
    let rgb = json!({
        "footprint": 3,
        "slots": [
            { "param": "red", "ch": 1 },
            { "param": "green", "ch": 2 },
            { "param": "blue", "ch": 3 }
        ]
    });
    let (panel, _) = norm_mode(&panel, "panel");
    let (no_tint, _) = norm_mode(&no_tint, "no_tint");
    let (rgb, _) = norm_mode(&rgb, "rgb");
    let panel = panel.unwrap();
    let no_tint = no_tint.unwrap();
    let rgb = rgb.unwrap();

    assert_eq!(gamut(&panel).kind, Some("cct"));
    assert_eq!(gamut(&panel).cct, Some([2700.0, 6500.0]));
    assert!(gamut(&panel).tint);
    assert_eq!(gamut(&rgb).kind, Some("rgb"));

    let [x, y] = cct_to_xy(4300.0, 0.006);
    let a = xy_for(&gamut(&panel), x, y).unwrap();
    near(a.values["cct"], 4300.0, 20.0, "in range");
    near(a.values["tint"], 30.0, 2.0, "tint");
    assert!(!a.out);

    let b = xy_for(&gamut(&no_tint), x, y).unwrap();
    near(b.values["cct"], 4300.0, 20.0, "cct");
    assert!(!b.values.contains_key("tint"));
    assert!(b.out, "no tint: off the line");

    let c = xy_for(&gamut(&panel), cct_to_xy(10000.0, 0.0)[0], cct_to_xy(10000.0, 0.0)[1]).unwrap();
    assert_eq!(c.values["cct"], 6500.0);
    assert!(c.out);

    let red = xy_for(&gamut(&rgb), 0.69, 0.30).unwrap();
    assert!(red.out);
    assert_eq!(red.cm, "hs");

    let mut data = vec![0u8; 512];
    let mut v = RenderValues {
        cm: Some("xy".into()),
        ..Default::default()
    };
    v.values.insert("intensity".into(), 100.0);
    v.values.insert("x".into(), x);
    v.values.insert("y".into(), y);
    render_fixture(&panel, &v, &mut data, 1);
    near(
        data[1] as f64,
        ((4300.0_f64 - 2700.0) / (6500.0 - 2700.0) * 255.0).round(),
        3.0,
        "cct slot",
    );
    assert!(data[2] > 128, "green tint above midpoint");

    let mut d2 = vec![0u8; 512];
    v.values.insert("x".into(), 0.69);
    v.values.insert("y".into(), 0.30);
    render_fixture(&rgb, &v, &mut d2, 1);
    assert!(d2[0] > 200 && d2[1] < 60 && d2[2] < 60, "red: {:?}", &d2[0..3]);
}

#[test]
fn native_xy_hs_and_cct() {
    let mut hs = HashMap::new();
    hs.insert("hue".into(), 0.0);
    hs.insert("sat".into(), 100.0);
    let [x, y] = native_xy(Some("hs"), &hs).unwrap();
    let back = xy_to_hs(x, y);
    near(back.hue, 0.0, 0.5, "hs hue");
    near(back.sat, 100.0, 0.5, "hs sat");

    let mut cct = HashMap::new();
    cct.insert("cct".into(), 5600.0);
    cct.insert("tint".into(), 0.0);
    let [x, y] = native_xy(Some("cct"), &cct).unwrap();
    let r = xy_to_cct(x, y);
    near(r.cct, 5600.0, 30.0, "cct native");

    let mut xy = HashMap::new();
    xy.insert("x".into(), 0.4);
    xy.insert("y".into(), 0.4);
    assert_eq!(native_xy(Some("xy"), &xy), Some([0.4, 0.4]));
}

#[test]
fn sample_show_modes_have_xy_gamut() {
    let loaded = load_show_file(sample_path()).unwrap();
    assert!(loaded.errors.is_empty(), "{:?}", loaded.errors);
    let show = loaded.show;
    let panel = &show.fixtures["key-l"].mode;
    let g = gamut_of(Some(panel));
    assert_eq!(g.kind, Some("cct"));
    let bg = &show.fixtures["bg-1"].mode;
    let g2 = gamut_of(Some(bg));
    assert!(matches!(g2.kind, Some("hs") | Some("rgb")));
}

#[test]
fn xy_render_through_engine_day_untouched() {
    // Existing golden still holds with colour wired in.
    let t = Arc::new(Mutex::new(1_000_000.0));
    let loaded = load_show_file(sample_path()).unwrap();
    let clock = Arc::clone(&t);
    let mut e = LookEngine::with_now(loaded.show, Box::new(move || *clock.lock().unwrap()));
    e.exec(&json!({ "op": "fire", "space": "interview", "look": "day" }));
    *t.lock().unwrap() = 1_010_000.0;
    let frames = e.frames();
    let u = &frames["interview"][&6];
    assert_eq!(&u[0..10], &[191, 255, 195, 176, 163, 195, 0, 102, 179, 179]);
}
