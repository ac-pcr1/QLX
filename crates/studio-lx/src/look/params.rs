//! Logical parameters, fade class, and interpolation (port of `src/look/params.js`).

pub const PARAMS: &[&str] = &[
    "intensity", "cct", "tint", "hue", "sat", "x", "y", "red", "green", "blue", "white", "amber",
    "lime", "strobe",
];

pub const EMITTERS: &[&str] = &["red", "green", "blue", "white", "amber", "lime"];

const COLOR: &[&str] = &[
    "cct", "tint", "hue", "sat", "x", "y", "red", "green", "blue", "white", "amber", "lime",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ParamClass {
    Intensity,
    Color,
    Other,
}

pub fn is_strobe(p: &str) -> bool {
    p.starts_with("strobe") || p.starts_with("shutter")
}

pub fn class_of(p: &str) -> ParamClass {
    if p == "intensity" {
        ParamClass::Intensity
    } else if COLOR.contains(&p) {
        ParamClass::Color
    } else {
        ParamClass::Other
    }
}

pub fn range_of(p: &str) -> (f64, f64) {
    match p {
        "intensity" => (0.0, 100.0),
        "cct" => (1000.0, 20_000.0),
        "tint" => (-100.0, 100.0),
        "hue" => (0.0, 360.0),
        "sat" => (0.0, 100.0),
        "x" => (0.0, 0.8),
        "y" => (0.0, 0.9),
        _ => (0.0, 100.0),
    }
}

pub fn home_default(p: &str) -> Option<f64> {
    match p {
        "intensity" => Some(0.0),
        "cct" => Some(5600.0),
        "tint" | "hue" | "sat" | "strobe" => Some(0.0),
        _ => None,
    }
}

#[inline]
pub fn clamp(v: f64, lo: f64, hi: f64) -> f64 {
    if v < lo {
        lo
    } else if v > hi {
        hi
    } else {
        v
    }
}

/// Interpolate one parameter from `a` to `b`, `f` in 0..1.
/// CCT moves in mireds; hue takes the short way round the wheel.
pub fn lerp_param(p: &str, a: f64, b: f64, f: f64) -> f64 {
    if f <= 0.0 || a == b {
        return if f >= 1.0 { b } else { a };
    }
    if f >= 1.0 {
        return b;
    }
    if p == "cct" && a > 0.0 && b > 0.0 {
        return 1e6 / (1e6 / a + (1e6 / b - 1e6 / a) * f);
    }
    if p == "hue" {
        let d = ((b - a).rem_euclid(360.0) + 540.0).rem_euclid(360.0) - 180.0;
        return ((a + d * f).rem_euclid(360.0) + 360.0).rem_euclid(360.0);
    }
    a + (b - a) * f
}

/// Fade progress 0..1 for something that started at `at` (ms) with delay/time in seconds.
pub fn progress(now: f64, at: f64, time_s: f64, delay_s: f64) -> f64 {
    let t = now - at - delay_s * 1000.0;
    if t < 0.0 {
        return 0.0;
    }
    if !(time_s > 0.0) {
        return 1.0;
    }
    (t / (time_s * 1000.0)).min(1.0)
}

/// Timing object: intensity may be a number or `{ up, down }`.
#[derive(Debug, Clone, Default)]
pub struct Timing {
    pub intensity: TimingVal,
    pub color: TimingVal,
    pub other: TimingVal,
    pub delay: Option<f64>,
}

#[derive(Debug, Clone, Default)]
pub enum TimingVal {
    #[default]
    Missing,
    Sec(f64),
    Split { up: Option<f64>, down: Option<f64> },
}

impl TimingVal {
    fn pick(&self, rising: bool) -> Option<f64> {
        match self {
            TimingVal::Missing => None,
            TimingVal::Sec(v) => Some(*v),
            TimingVal::Split { up, down } => {
                if rising {
                    up.or(*down)
                } else {
                    down.or(*up)
                }
            }
        }
    }
}

pub fn class_time(timing: Option<&Timing>, dflt: Option<&Timing>, cls: ParamClass, rising: bool) -> f64 {
    let pick = |t: Option<&Timing>| -> Option<f64> {
        let t = t?;
        let v = match cls {
            ParamClass::Intensity => &t.intensity,
            ParamClass::Color => &t.color,
            ParamClass::Other => &t.other,
        };
        v.pick(rising)
    };
    pick(timing).or_else(|| pick(dflt)).unwrap_or(0.0)
}

pub fn delay_of(timing: Option<&Timing>, dflt: Option<&Timing>) -> f64 {
    timing
        .and_then(|t| t.delay)
        .or_else(|| dflt.and_then(|t| t.delay))
        .unwrap_or(0.0)
}

/// Colour-model tag when a look sets a colour parameter (`fx.js` `cmOf`).
pub fn cm_of(p: &str) -> Option<&'static str> {
    match p {
        "x" | "y" => Some("xy"),
        "hue" | "sat" => Some("hs"),
        "cct" | "tint" => Some("cct"),
        "red" | "green" | "blue" | "white" | "amber" | "lime" => Some("emit"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cct_lerp_is_mired() {
        let mid = lerp_param("cct", 5600.0, 3600.0, 0.5);
        let expect = 1e6 / ((1e6 / 5600.0 + 1e6 / 3600.0) / 2.0);
        assert!((mid - expect).abs() < 0.01);
    }
}
