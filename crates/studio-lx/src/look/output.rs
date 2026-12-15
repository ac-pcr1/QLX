//! Resolved parameters → DMX frames (port of `src/look/output.js` without the sACN loop).

use std::collections::HashMap;

use super::params::clamp;
use super::profile::{render_fixture, RenderValues};
use super::resolve::{cm_from_tag, SpaceState};
use super::show::{Curve, Fixture, Show, Space};

pub fn apply_trim(values: &HashMap<String, f64>, trim: &HashMap<String, f64>) -> HashMap<String, f64> {
    if trim.is_empty() {
        return values.clone();
    }
    let mut v = values.clone();
    for (p, t) in trim {
        if let Some(cur) = v.get_mut(p) {
            *cur = if p == "intensity" {
                *cur * t / 100.0
            } else {
                *cur + t
            };
        }
    }
    v
}

pub fn apply_curve(curve: &Curve, x: f64) -> f64 {
    match curve {
        Curve::Linear => x,
        Curve::S => {
            let v = clamp(x, 0.0, 100.0) / 100.0;
            100.0 * v * v * (3.0 - 2.0 * v)
        }
        Curve::Square => {
            let v = clamp(x, 0.0, 100.0) / 100.0;
            100.0 * v * v
        }
        Curve::Log => {
            let v = clamp(x, 0.0, 100.0) / 100.0;
            100.0 * (1.0 + 9.0 * v).log10()
        }
        Curve::Points(c) if c.len() >= 2 => {
            let xv = clamp(x, 0.0, 100.0);
            if xv >= c[c.len() - 1].0 {
                return c[c.len() - 1].1;
            }
            if xv < c[0].0 {
                return c[0].1;
            }
            for k in 1..c.len() {
                let (a0, b0) = c[k - 1];
                let (a1, b1) = c[k];
                if xv < a1 {
                    return if (a1 - a0).abs() < f64::EPSILON {
                        b1
                    } else {
                        b0 + (b1 - b0) * (xv - a0) / (a1 - a0)
                    };
                }
            }
            c[c.len() - 1].1
        }
        _ => x,
    }
}

pub fn shape_fixture(values: &HashMap<String, f64>, F: &Fixture) -> HashMap<String, f64> {
    let mut v = apply_trim(values, &F.trim);
    if v.contains_key("intensity") {
        if !matches!(F.curve, Curve::Linear) {
            let i = v["intensity"];
            v.insert("intensity".into(), apply_curve(&F.curve, i));
        }
    }
    v
}

fn to_render(values: &HashMap<String, f64>) -> RenderValues {
    let cm = values.get("_cm").and_then(|n| cm_from_tag(*n)).map(|s| s.to_string());
    let mut map = values.clone();
    map.remove("_cm");
    RenderValues { values: map, cm }
}

pub fn space_frames(show: &Show, S: &Space, resolved: &SpaceState) -> HashMap<u16, Vec<u8>> {
    let mut out: HashMap<u16, Vec<u8>> = HashMap::new();
    for u in S.universes.keys() {
        out.insert(*u, vec![0u8; 512]);
    }
    for id in &S.fixtures {
        let F = &show.fixtures[id];
        let empty = HashMap::new();
        let raw = resolved.get(id).unwrap_or(&empty);
        let shaped = shape_fixture(raw, F);
        let rv = to_render(&shaped);
        if let Some(buf) = out.get_mut(&F.universe) {
            render_fixture(&F.mode, &rv, buf, F.address);
        }
        for &(u, a) in &F.also {
            if let Some(buf) = out.get_mut(&u) {
                render_fixture(&F.mode, &rv, buf, a);
            }
        }
    }
    out
}

pub fn all_frames(
    show: &Show,
    resolved_all: &HashMap<String, SpaceState>,
) -> HashMap<String, HashMap<u16, Vec<u8>>> {
    let mut out = HashMap::new();
    for (id, S) in &show.spaces {
        let empty = SpaceState::new();
        let r = resolved_all.get(id).unwrap_or(&empty);
        out.insert(id.clone(), space_frames(show, S, r));
    }
    out
}
