//! CIE 1931 xy colour (port of `src/look/colour.js`).
//!
//! Colour is held as xy; each fixture turns it into its own parameters at output,
//! clamped to what it can make.

use super::params::clamp;
use super::profile::Mode;

pub const TINT_DUV: f64 = 0.02; // TINT 100 = +0.02 Duv

pub const SRGB: SrgbPrimaries = SrgbPrimaries {
    r: [0.64, 0.33],
    g: [0.30, 0.60],
    b: [0.15, 0.06],
    w: [0.3127, 0.3290],
};

pub struct SrgbPrimaries {
    pub r: [f64; 2],
    pub g: [f64; 2],
    pub b: [f64; 2],
    pub w: [f64; 2],
}

const M_XYZ_RGB: [[f64; 3]; 3] = [
    [3.2404542, -1.5371385, -0.4985314],
    [-0.9692660, 1.8760108, 0.0415560],
    [0.0556434, -0.2040259, 1.0572252],
];
const M_RGB_XYZ: [[f64; 3]; 3] = [
    [0.4124564, 0.3575761, 0.1804375],
    [0.2126729, 0.7151522, 0.0721750],
    [0.0193339, 0.1191920, 0.9503041],
];

fn mul(m: [[f64; 3]; 3], v: [f64; 3]) -> [f64; 3] {
    [
        m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
        m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
        m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
    ]
}

/// Planckian locus in CIE 1931 xy, Kim et al. (2002) cubic fit, 1667..25000 K.
pub fn planck_xy(k: f64) -> [f64; 2] {
    let t = clamp(k, 1667.0, 25000.0);
    let t2 = t * t;
    let t3 = t2 * t;
    let x = if t <= 4000.0 {
        -0.2661239e9 / t3 - 0.2343589e6 / t2 + 0.8776956e3 / t + 0.179910
    } else {
        -3.0258469e9 / t3 + 2.1070379e6 / t2 + 0.2226347e3 / t + 0.240390
    };
    let x2 = x * x;
    let x3 = x2 * x;
    let y = if t <= 2222.0 {
        -1.1063814 * x3 - 1.34811020 * x2 + 2.18555832 * x - 0.20219683
    } else if t <= 4000.0 {
        -0.9549476 * x3 - 1.37418593 * x2 + 2.09137015 * x - 0.16748867
    } else {
        3.0817580 * x3 - 5.87338670 * x2 + 3.75112997 * x - 0.37001483
    };
    [x, y]
}

pub fn xy_to_uv(x: f64, y: f64) -> [f64; 2] {
    let d = -2.0 * x + 12.0 * y + 3.0;
    [4.0 * x / d, 6.0 * y / d]
}

pub fn uv_to_xy(u: f64, v: f64) -> [f64; 2] {
    let d = 2.0 * u - 8.0 * v + 4.0;
    [3.0 * u / d, 2.0 * v / d]
}

fn uv_at(k: f64) -> [f64; 2] {
    let [x, y] = planck_xy(k);
    xy_to_uv(x, y)
}

#[derive(Debug, Clone, Copy)]
pub struct CctDuv {
    pub cct: f64,
    pub duv: f64,
}

/// Nearest point on the black-body line (searched in mireds) and signed Duv.
pub fn xy_to_cct(x: f64, y: f64) -> CctDuv {
    let [u, v] = xy_to_uv(x, y);
    let d2 = |m: f64| {
        let [a, b] = uv_at(1e6 / m);
        (a - u).powi(2) + (b - v).powi(2)
    };
    let mut best = 40.0_f64;
    let mut bd = f64::INFINITY;
    let mut m = 40.0;
    while m <= 600.0 {
        let d = d2(m);
        if d < bd {
            bd = d;
            best = m;
        }
        m += 4.0;
    }
    let mut lo = (best - 4.0).max(40.0);
    let mut hi = (best + 4.0).min(600.0);
    for _ in 0..40 {
        let a = lo + (hi - lo) / 3.0;
        let b = hi - (hi - lo) / 3.0;
        if d2(a) < d2(b) {
            hi = b;
        } else {
            lo = a;
        }
    }
    let m = (lo + hi) / 2.0;
    let k = 1e6 / m;
    let [pu, pv] = uv_at(k);
    let sign = if v >= pv { 1.0 } else { -1.0 };
    CctDuv {
        cct: k,
        duv: sign * ((u - pu).powi(2) + (v - pv).powi(2)).sqrt(),
    }
}

/// CCT + Duv → xy (Duv along the locus normal, plus = green).
pub fn cct_to_xy(k: f64, duv: f64) -> [f64; 2] {
    let [pu, pv] = uv_at(k);
    let [qu, qv] = uv_at(k * 1.001);
    let mut nu = -(qv - pv);
    let mut nv = qu - pu;
    let n = nu.hypot(nv);
    let n = if n == 0.0 { 1.0 } else { n };
    nu /= n;
    nv /= n;
    if nv < 0.0 {
        nu = -nu;
        nv = -nv;
    }
    uv_to_xy(pu + nu * duv, pv + nv * duv)
}

#[derive(Debug, Clone)]
pub struct XyRgb {
    pub rgb: [f64; 3],
    pub out: bool,
}

/// xy → linear RGB, brightest (max channel 1).
pub fn xy_to_rgb(x: f64, y: f64) -> XyRgb {
    let y_lum = 1.0;
    let xx = x / y * y_lum;
    let zz = (1.0 - x - y) / y * y_lum;
    let mut rgb = mul(M_XYZ_RGB, [xx, y_lum, zz]);
    let mn = rgb[0].min(rgb[1]).min(rgb[2]);
    let mut out = false;
    if mn < 0.0 {
        out = mn < -1e-4;
        let w = 1.0;
        let k = -mn / (w - mn);
        rgb = [
            rgb[0] * (1.0 - k) + w * k,
            rgb[1] * (1.0 - k) + w * k,
            rgb[2] * (1.0 - k) + w * k,
        ];
    }
    let mx = rgb[0].max(rgb[1]).max(rgb[2]);
    let mx = if mx == 0.0 { 1.0 } else { mx };
    XyRgb {
        rgb: [rgb[0].max(0.0) / mx, rgb[1].max(0.0) / mx, rgb[2].max(0.0) / mx],
        out,
    }
}

pub fn rgb_to_xy(r: f64, g: f64, b: f64) -> [f64; 2] {
    let [x, y, z] = mul(M_RGB_XYZ, [r, g, b]);
    let s = x + y + z;
    if s > 0.0 {
        [x / s, y / s]
    } else {
        SRGB.w
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Hs {
    pub hue: f64,
    pub sat: f64,
}

/// Linear RGB → hue 0..360, sat 0..100.
pub fn rgb_to_hs(rgb: [f64; 3]) -> Hs {
    let [r, g, b] = rgb;
    let mx = r.max(g).max(b);
    let mn = r.min(g).min(b);
    let d = mx - mn;
    if mx <= 0.0 || d <= 1e-9 {
        return Hs { hue: 0.0, sat: 0.0 };
    }
    let mut h = if mx == r {
        ((g - b) / d) % 6.0
    } else if mx == g {
        (b - r) / d + 2.0
    } else {
        (r - g) / d + 4.0
    };
    h *= 60.0;
    if h < 0.0 {
        h += 360.0;
    }
    Hs {
        hue: h,
        sat: d / mx * 100.0,
    }
}

pub fn hs_to_rgb(h: f64, s: f64) -> [f64; 3] {
    let s = clamp(s, 0.0, 100.0) / 100.0;
    let hh = (((h % 360.0) + 360.0) % 360.0) / 60.0;
    let i = hh.floor() as usize;
    let f = hh - i as f64;
    let p = 1.0 - s;
    let q = 1.0 - s * f;
    let t = 1.0 - s * (1.0 - f);
    let rows: [[f64; 3]; 6] = [
        [1.0, t, p],
        [q, 1.0, p],
        [p, 1.0, t],
        [p, q, 1.0],
        [t, p, 1.0],
        [1.0, p, q],
    ];
    rows[i % 6]
}

#[derive(Debug, Clone, Copy)]
pub struct HsOut {
    pub hue: f64,
    pub sat: f64,
    pub out: bool,
}

pub fn xy_to_hs(x: f64, y: f64) -> HsOut {
    let XyRgb { rgb, out } = xy_to_rgb(x, y);
    let hs = rgb_to_hs(rgb);
    HsOut {
        hue: hs.hue,
        sat: hs.sat,
        out,
    }
}

pub fn hs_to_xy(h: f64, s: f64) -> [f64; 2] {
    let [r, g, b] = hs_to_rgb(h, s);
    rgb_to_xy(r, g, b)
}

pub const EMITTER_ORDER: &[&str] = &["red", "green", "blue", "white", "amber", "lime"];

#[derive(Debug, Clone)]
pub struct EmitterModel {
    pub xy: [f64; 2],
    pub y: f64,
}

fn emitter_model(p: &str) -> Option<EmitterModel> {
    Some(match p {
        "red" => EmitterModel {
            xy: SRGB.r,
            y: 0.2126,
        },
        "green" => EmitterModel {
            xy: SRGB.g,
            y: 0.7152,
        },
        "blue" => EmitterModel {
            xy: SRGB.b,
            y: 0.0722,
        },
        "white" => EmitterModel {
            xy: SRGB.w,
            y: 1.0,
        },
        "amber" => EmitterModel {
            xy: [0.570, 0.425],
            y: 0.5,
        },
        "lime" => EmitterModel {
            xy: [0.410, 0.560],
            y: 0.8,
        },
        _ => return None,
    })
}

#[derive(Debug, Clone)]
pub struct EmitMix {
    pub xy: [f64; 2],
    pub y: f64,
    pub rgb: [f64; 3],
}

/// Levels { red: 0..100, ... } → mixed colour, or None if dark.
pub fn emit_mix(levels: &std::collections::HashMap<String, f64>) -> Option<EmitMix> {
    let mut x_sum = 0.0;
    let mut y_sum = 0.0;
    let mut z_sum = 0.0;
    for p in EMITTER_ORDER {
        let Some(e) = emitter_model(p) else { continue };
        let k = clamp(levels.get(*p).copied().unwrap_or(0.0), 0.0, 100.0) / 100.0;
        if k == 0.0 {
            continue;
        }
        let [x, y] = e.xy;
        let l = k * e.y;
        x_sum += l * x / y;
        y_sum += l;
        z_sum += l * (1.0 - x - y) / y;
    }
    if !(y_sum > 0.0) {
        return None;
    }
    let s = x_sum + y_sum + z_sum;
    let mut rgb = mul(M_XYZ_RGB, [x_sum, y_sum, z_sum]);
    rgb = [rgb[0].max(0.0), rgb[1].max(0.0), rgb[2].max(0.0)];
    let mx = 1.0_f64.max(rgb[0]).max(rgb[1]).max(rgb[2]);
    Some(EmitMix {
        xy: [x_sum / s, y_sum / s],
        y: y_sum,
        rgb: [rgb[0] / mx, rgb[1] / mx, rgb[2] / mx],
    })
}

pub fn xy_to_emit(x: f64, y: f64, have: &[&str]) -> std::collections::HashMap<String, f64> {
    let XyRgb { rgb, .. } = xy_to_rgb(x, y);
    let mut r = rgb[0];
    let mut g = rgb[1];
    let mut b = rgb[2];
    let mut out = std::collections::HashMap::new();
    if have.iter().any(|p| *p == "white") {
        let w = r.min(g).min(b);
        out.insert("white".into(), w * 100.0);
        r -= w;
        g -= w;
        b -= w;
    }
    if have.iter().any(|p| *p == "red") {
        out.insert("red".into(), r * 100.0);
    }
    if have.iter().any(|p| *p == "green") {
        out.insert("green".into(), g * 100.0);
    }
    if have.iter().any(|p| *p == "blue") {
        out.insert("blue".into(), b * 100.0);
    }
    for p in have {
        out.entry((*p).to_string()).or_insert(0.0);
    }
    out
}

#[derive(Debug, Clone)]
pub struct Gamut {
    pub kind: Option<&'static str>, // "hs" | "cct" | "rgb"
    pub cct: Option<[f64; 2]>,
    pub tint: bool,
    pub emitters: Vec<String>,
}

fn slot<'a>(mode: &'a Mode, p: &str) -> Option<&'a super::profile::Slot> {
    mode.slots
        .iter()
        .find(|s| s.param == p && s.fixed.is_none())
}

/// From a normalized mode: what colour it can make.
pub fn gamut_of(mode: Option<&Mode>) -> Gamut {
    let Some(mode) = mode else {
        return Gamut {
            kind: None,
            cct: None,
            tint: false,
            emitters: vec![],
        };
    };
    let emitters: Vec<String> = EMITTER_ORDER
        .iter()
        .filter(|p| slot(mode, p).is_some())
        .map(|p| (*p).to_string())
        .collect();
    let cct = if let Some(cs) = slot(mode, "cct") {
        Some([cs.min.min(cs.max), cs.min.max(cs.max)])
    } else if let Some(bi) = &mode.bicolour {
        Some([bi.warm.min(bi.cool), bi.warm.max(bi.cool)])
    } else {
        None
    };
    let tint = slot(mode, "tint").is_some();
    if slot(mode, "hue").is_some() {
        return Gamut {
            kind: Some("hs"),
            cct,
            tint,
            emitters,
        };
    }
    if cct.is_some() {
        return Gamut {
            kind: Some("cct"),
            cct,
            tint,
            emitters,
        };
    }
    if ["red", "green", "blue"]
        .iter()
        .all(|p| slot(mode, p).is_some())
    {
        return Gamut {
            kind: Some("rgb"),
            cct: None,
            tint: false,
            emitters,
        };
    }
    Gamut {
        kind: None,
        cct: None,
        tint: false,
        emitters,
    }
}

#[derive(Debug, Clone)]
pub struct XyFor {
    pub values: std::collections::HashMap<String, f64>,
    pub xy: [f64; 2],
    pub out: bool,
    pub cm: &'static str,
}

/// A target xy as one fixture's own parameters.
pub fn xy_for(gamut: &Gamut, x: f64, y: f64) -> Option<XyFor> {
    let kind = gamut.kind?;
    if kind == "hs" || kind == "rgb" {
        let XyRgb { rgb, out } = xy_to_rgb(x, y);
        let hs = rgb_to_hs(rgb);
        let mut values = std::collections::HashMap::new();
        values.insert("hue".into(), (hs.hue * 10.0).round() / 10.0);
        values.insert("sat".into(), (hs.sat * 10.0).round() / 10.0);
        return Some(XyFor {
            values,
            xy: rgb_to_xy(rgb[0], rgb[1], rgb[2]),
            out,
            cm: "hs",
        });
    }
    let CctDuv { cct, duv } = xy_to_cct(x, y);
    let [lo, hi] = gamut.cct.unwrap_or([1667.0, 25000.0]);
    let k = clamp(cct, lo, hi);
    let tint = if gamut.tint {
        clamp(duv / TINT_DUV * 100.0, -100.0, 100.0)
    } else {
        0.0
    };
    let xy = cct_to_xy(k, tint / 100.0 * TINT_DUV);
    let [u0, v0] = xy_to_uv(xy[0], xy[1]);
    let [u1, v1] = xy_to_uv(x, y);
    let out = (k - cct).abs() > 1.0 || (u0 - u1).hypot(v0 - v1) > 0.0015;
    let mut values = std::collections::HashMap::new();
    values.insert("cct".into(), k.round());
    if gamut.tint {
        values.insert("tint".into(), (tint * 10.0).round() / 10.0);
    }
    Some(XyFor {
        values,
        xy,
        out,
        cm: "cct",
    })
}

/// The xy a fixture's own colour values make (for fading into an xy colour).
/// `cm` is the string colour model (`"xy"`, `"hs"`, …); values are physical params.
pub fn native_xy(cm: Option<&str>, values: &std::collections::HashMap<String, f64>) -> Option<[f64; 2]> {
    if cm == Some("xy") {
        let x = values.get("x")?;
        let y = values.get("y")?;
        return Some([*x, *y]);
    }
    if cm == Some("hs") || (cm.is_none() && values.get("sat").copied().unwrap_or(0.0) > 0.0) {
        return Some(hs_to_xy(
            values.get("hue").copied().unwrap_or(0.0),
            values.get("sat").copied().unwrap_or(0.0),
        ));
    }
    if let Some(&cct) = values.get("cct") {
        return Some(cct_to_xy(
            cct,
            values.get("tint").copied().unwrap_or(0.0) / 100.0 * TINT_DUV,
        ));
    }
    None
}
