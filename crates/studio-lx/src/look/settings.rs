//! App settings: the panel defaults every tablet shares (port of `src/look/app-settings.js`). Kept beside the show
//! as `<show>.settings.json`, changed only behind the Setup PIN.

use serde_json::{json, Map, Value};

struct Def {
    key: &'static str,
    bool_: bool,
    min: i64,
    max: i64,
    default: Value,
    label: &'static str,
}

fn defs() -> Vec<Def> {
    vec![
        Def { key: "cmdChips", bool_: true, min: 0, max: 0, default: json!(true), label: "COMMAND CHIPS" },
        Def { key: "chipPrefix", bool_: false, min: 15, max: 100, default: json!(40), label: "CHIP PREFIX FADE" },
        Def { key: "popupOpacity", bool_: false, min: 50, max: 100, default: json!(100), label: "PANEL OPACITY" },
        Def { key: "wheelFine", bool_: true, min: 0, max: 0, default: json!(false), label: "LEVEL WHEEL FINE" },
        Def { key: "talentTimeout", bool_: false, min: 0, max: 720, default: json!(60), label: "TALENT TIMEOUT MIN" },
        Def { key: "manualAfterAuto", bool_: true, min: 0, max: 0, default: json!(true), label: "MANUAL AFTER AUTO" },
        Def { key: "cmdPanel", bool_: true, min: 0, max: 0, default: json!(false), label: "COMMAND DETAILS" },
    ]
}

/// `defs` as the panel reads it.
pub fn definitions() -> Value {
    let mut o = Map::new();
    for d in defs() {
        let mut m = Map::new();
        m.insert("type".into(), json!(if d.bool_ { "bool" } else { "int" }));
        if !d.bool_ {
            m.insert("min".into(), json!(d.min));
            m.insert("max".into(), json!(d.max));
        }
        m.insert("default".into(), d.default.clone());
        m.insert("label".into(), json!(d.label));
        o.insert(d.key.into(), Value::Object(m));
    }
    Value::Object(o)
}

fn check(d: &Def, v: &Value) -> Result<Value, String> {
    if d.bool_ {
        return v.as_bool().map(|b| json!(b)).ok_or_else(|| format!("{} MUST BE ON OR OFF", d.label));
    }
    let n = match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) if !s.trim().is_empty() => s.trim().parse().ok(),
        _ => None,
    }
    .filter(|n| n.is_finite())
    .ok_or_else(|| format!("{} MUST BE A NUMBER", d.label))?;
    let r = (n + 0.5).floor() as i64; // JS Math.round
    if r < d.min || r > d.max {
        return Err(format!("{} {}\u{2013}{}", d.label, d.min, d.max));
    }
    Ok(json!(r))
}

pub fn defaults() -> Value {
    Value::Object(defs().into_iter().map(|d| (d.key.to_string(), d.default)).collect())
}

/// The settings file as read: anything unknown or out of range falls back to the default.
pub fn from_raw(raw: Option<&Value>) -> Value {
    let mut out = defaults();
    if let Some(o) = raw.and_then(|v| v.as_object()) {
        for d in defs() {
            if let Some(v) = o.get(d.key) {
                if let Ok(v) = check(&d, v) {
                    out[d.key] = v;
                }
            }
        }
    }
    out
}

/// A change from TABLET DEFAULTS: `{ key: value }`, null puts a key back to its default. All or nothing.
/// `Ok((settings, message))` or `Err(message)`.
pub fn edit(current: &Value, patch: Option<&Value>) -> Result<(Value, String), String> {
    let Some(p) = patch.and_then(|v| v.as_object()).filter(|o| !o.is_empty()) else { return Err("NOTHING TO SET".into()) };
    let mut next = from_raw(Some(current));
    let mut changed = Vec::new();
    for (k, v) in p {
        let Some(d) = defs().into_iter().find(|d| d.key == k) else { return Err(format!("NO SETTING {}", k.to_uppercase())) };
        next[d.key] = if v.is_null() { d.default.clone() } else { check(&d, v)? };
        changed.push(d.label);
    }
    Ok((next, format!("TABLET DEFAULTS \u{b7} {}", changed.join(", "))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edits_and_limits() {
        let cur = defaults();
        let (n, m) = edit(&cur, Some(&json!({ "chipPrefix": 55, "cmdChips": false }))).unwrap();
        assert_eq!(n["chipPrefix"], 55);
        assert_eq!(n["cmdChips"], false);
        assert_eq!(m, "TABLET DEFAULTS \u{b7} CHIP PREFIX FADE, COMMAND CHIPS");
        assert_eq!(edit(&cur, Some(&json!({ "chipPrefix": 5 }))).unwrap_err(), "CHIP PREFIX FADE 15\u{2013}100");
        assert_eq!(edit(&cur, Some(&json!({ "nope": 1 }))).unwrap_err(), "NO SETTING NOPE");
        assert_eq!(from_raw(Some(&json!({ "chipPrefix": 999, "wheelFine": true })))["chipPrefix"], 40);
    }
}
