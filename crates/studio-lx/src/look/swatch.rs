//! A fixture's resolved parameters as one display colour and level (port of `src/look/swatch.js`). Drawing only.

use serde_json::{json, Value};

use super::colour::xy_to_rgb;
use super::resolve::{cm_from_tag, FixState, SpaceState};

fn clamp01(v: f64) -> f64 {
    v.clamp(0.0, 1.0)
}

fn hex(c: [f64; 3]) -> String {
    let b = |v: f64| (clamp01(v) * 255.0).round() as u8;
    format!("#{:02x}{:02x}{:02x}", b(c[0]), b(c[1]), b(c[2]))
}

fn encode(c: f64) -> f64 {
    if c <= 0.0031308 { 12.92 * c } else { 1.055 * c.powf(1.0 / 2.4) - 0.055 }
}

/// Black-body approximation (Tanner Helland), Kelvin to 0..1 RGB.
pub fn kelvin_rgb(k: f64) -> [f64; 3] {
    let t = k.clamp(1000.0, 40000.0) / 100.0;
    let (r, g) = if t <= 66.0 {
        (255.0, 99.4708025861 * t.ln() - 161.1195681661)
    } else {
        (329.698727446 * (t - 60.0).powf(-0.1332047592), 288.1221695283 * (t - 60.0).powf(-0.0755148492))
    };
    let b = if t >= 66.0 { 255.0 } else if t <= 19.0 { 0.0 } else { 138.5177312231 * (t - 10.0).ln() - 305.0447927307 };
    [clamp01(r / 255.0), clamp01(g / 255.0), clamp01(b / 255.0)]
}

pub fn hsv_rgb(h: f64, s: f64, v: f64) -> [f64; 3] {
    let h = (((h % 360.0) + 360.0) % 360.0) / 60.0;
    let c = v * s;
    let x = c * (1.0 - (h % 2.0 - 1.0).abs());
    let m = v - c;
    let (r, g, b) = if h < 1.0 { (c, x, 0.0) } else if h < 2.0 { (x, c, 0.0) } else if h < 3.0 { (0.0, c, x) }
        else if h < 4.0 { (0.0, x, c) } else if h < 5.0 { (x, 0.0, c) } else { (c, 0.0, x) };
    [r + m, g + m, b + m]
}

/// The colour a fixture shows at full, from whichever colour model it has. `None`: a dimmer.
pub fn fixture_rgb(v: &FixState) -> Option<[f64; 3]> {
    let g = |p: &str| v.get(p).copied();
    if cm_from_tag(g("_cm").unwrap_or(0.0)) == Some("xy") {
        if let (Some(x), Some(y)) = (g("x"), g("y")) {
            let c = xy_to_rgb(x, y).rgb;
            return Some([encode(c[0]), encode(c[1]), encode(c[2])]);
        }
    }
    let emitters = ["red", "green", "blue", "white", "amber", "lime"];
    let has_em = emitters.iter().any(|p| g(p).is_some());
    if g("hue").is_some() || g("sat").is_some() {
        let base = g("cct").map(kelvin_rgb).unwrap_or([1.0, 1.0, 1.0]);
        let sat = g("sat").unwrap_or(0.0) / 100.0;
        let c = hsv_rgb(g("hue").unwrap_or(0.0), 1.0, 1.0);
        return Some([0, 1, 2].map(|i| base[i] * (1.0 - sat) + c[i] * sat));
    }
    if let Some(k) = g("cct") {
        let c = kelvin_rgb(k);
        let t = g("tint").unwrap_or(0.0) / 100.0;
        return Some([c[0] * (1.0 - t.max(0.0) * 0.25), c[1] * (1.0 - (-t).max(0.0) * 0.3), c[2] * (1.0 - t.max(0.0) * 0.25)]);
    }
    if has_em {
        let z = |p: &str| g(p).unwrap_or(0.0);
        let r = z("red") + z("white") + z("amber") + z("lime") * 0.6;
        let gr = z("green") + z("white") + z("amber") * 0.55 + z("lime");
        let b = z("blue") + z("white") * 0.9;
        let m = r.max(gr).max(b).max(1.0);
        return Some([r / m, gr / m, b / m]);
    }
    None
}

/// `(intensity 0..100 rounded, "#rrggbb" at full or "")`.
pub fn swatch(v: Option<&FixState>) -> (i64, String) {
    let Some(v) = v else { return (0, String::new()) };
    let i = v.get("intensity").copied().unwrap_or_else(|| {
        if ["red", "green", "blue", "white"].iter().any(|p| v.contains_key(*p)) {
            ["red", "green", "blue", "white"].iter().map(|p| v.get(*p).copied().unwrap_or(0.0)).fold(f64::MIN, f64::max)
        } else {
            0.0
        }
    });
    // JS Math.round: halves go up
    ((i + 0.5).floor() as i64, fixture_rgb(v).map(hex).unwrap_or_default())
}

/// A whole space in the given order: `{ "i": [levels], "c": [colours] }`.
pub fn space_swatches(order: &[String], resolved: Option<&SpaceState>) -> Value {
    let (mut i, mut c) = (Vec::new(), Vec::new());
    for id in order {
        let (a, b) = swatch(resolved.and_then(|r| r.get(id)));
        i.push(json!(a));
        c.push(json!(b));
    }
    json!({ "i": i, "c": c })
}
