//! Which fixtures carry real levels (port of `src/look/live.js`). A fixture is live when some look, overlay or space
//! home takes its intensity above the show's floor: the most common intensity above 0 across all of them (a preheat
//! written into every look). A preset reference counts as the preset's level for that fixture; one that can't be
//! resolved counts as live.

use std::collections::{HashMap, HashSet};

use serde_json::Value;

/// The most common level above 0 (ties go to the lower level); 0 when there is none.
pub fn show_floor(levels: &[Option<f64>]) -> f64 {
    let mut count: HashMap<u64, (f64, usize)> = HashMap::new();
    for v in levels.iter().flatten() {
        if *v > 0.0 {
            count.entry(v.to_bits()).or_insert((*v, 0)).1 += 1;
        }
    }
    let (mut floor, mut best) = (0.0, 0usize);
    for (v, n) in count.values() {
        if *n > best || (*n == best && *v < floor) {
            floor = *v;
            best = *n;
        }
    }
    floor
}

pub fn live_fixtures(doc: &Value) -> HashSet<String> {
    let mut entries: Vec<(String, Value)> = Vec::new();
    let mut collect = |set: Option<&Value>| {
        if let Some(set) = set.and_then(|s| s.as_object()) {
            for (id, v) in set {
                if let Some(i) = v.as_object().and_then(|o| o.get("intensity")) {
                    entries.push((id.clone(), i.clone()));
                }
            }
        }
    };
    for section in ["looks", "overlays"] {
        if let Some(items) = doc.get(section).and_then(|v| v.as_object()) {
            for item in items.values() {
                collect(item.get("set"));
            }
        }
    }
    if let Some(spaces) = doc.get("spaces").and_then(|v| v.as_object()) {
        for space in spaces.values() {
            collect(space.get("home"));
        }
    }
    let level = |id: &str, v: &Value| -> Option<f64> {
        if let Some(n) = v.as_f64() {
            return Some(n);
        }
        let preset = v.get("preset")?.as_str()?;
        doc.get("presets")?.get(preset)?.get("values")?.get(id)?.get("intensity")?.as_f64()
    };
    let resolved: Vec<(String, Option<f64>)> = entries.iter().map(|(id, v)| (id.clone(), level(id, v))).collect();
    let floor = show_floor(&resolved.iter().map(|(_, v)| *v).collect::<Vec<_>>());
    resolved
        .into_iter()
        .filter(|(_, v)| v.map_or(true, |n| n > floor))
        .map(|(id, _)| id)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn live_is_above_the_preheat_floor() {
        let doc = json!({
            "presets": { "p1": { "values": { "c": { "intensity": 45 }, "d": { "intensity": 10 } } } },
            "looks": {
                "a": { "set": { "a": { "intensity": 20 }, "b": { "intensity": 20 }, "c": { "intensity": { "preset": "p1" } }, "d": { "intensity": { "preset": "p1" } } } },
                "b": { "set": { "a": { "intensity": 20 }, "b": { "intensity": 100 }, "e": { "intensity": { "preset": "missing" } } } }
            },
            "overlays": { "o": { "set": { "a": { "intensity": 0 }, "b": { "intensity": 20 } } } },
            "spaces": { "s": { "home": { "f": { "intensity": 35 } } } }
        });
        let mut live: Vec<_> = live_fixtures(&doc).into_iter().collect();
        live.sort();
        assert_eq!(live, vec!["b", "c", "e", "f"]);
        assert_eq!(show_floor(&[Some(20.0), Some(20.0), Some(0.0), None, Some(100.0)]), 20.0);
        assert_eq!(show_floor(&[]), 0.0);
    }
}
