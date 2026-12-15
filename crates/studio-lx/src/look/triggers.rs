//! Look-engine RossTalk verbs (port of `src/look/triggers.js` bus / FXGM slice + shared FX/GM).
//!
//! Full look-server TCP RossTalk listener remains Node-first; these parsers keep command parity.

use serde_json::{json, Value};

fn lc(s: &str) -> String {
    s.to_lowercase()
}

fn space_arg(s: &str) -> &str {
    if lc(s) == "all" {
        "all"
    } else {
        s
    }
}

/// Parse one RossTalk line into a look-engine command JSON, or an error string.
pub fn ross_talk_command(line: &str) -> Option<Result<Value, String>> {
    let text = line.trim_end_matches(['\r', '\n']);
    if text.trim().is_empty() {
        return None;
    }
    let input = text;

    // BUS <space> ALL OFF
    if let Some(caps) = regex_capture(r"(?i)^BUS\s+(\S+)\s+ALL\s+OFF$", input) {
        return Some(Ok(json!({
            "op": "bus",
            "space": caps[0],
            "recipe": "all",
            "on": false,
        })));
    }
    // BUS <space> <recipe> [ON|OFF]
    if let Some(caps) = regex_capture(r"(?i)^BUS\s+(\S+)\s+(\S+)(?:\s+(ON|OFF))?$", input) {
        let on = caps
            .get(2)
            .map(|s| lc(s) == "on")
            .unwrap_or(true);
        return Some(Ok(json!({
            "op": "bus",
            "space": caps[0],
            "recipe": caps[1],
            "on": on,
        })));
    }
    // FXGM <space>|ALL <level> [TIME t]
    if let Some(caps) =
        regex_capture(r"(?i)^FXGM\s+(\S+)\s+(\d+(?:\.\d+)?)(?:\s+TIME\s+(\d+(?:\.\d+)?))?$", input)
    {
        let mut cmd = json!({
            "op": "fxgm",
            "space": space_arg(&caps[0]),
            "level": caps[1].parse::<f64>().unwrap_or(0.0),
        });
        if let Some(t) = caps.get(2) {
            cmd.as_object_mut()
                .unwrap()
                .insert("time".into(), json!(t.parse::<f64>().unwrap_or(0.0)));
        }
        return Some(Ok(cmd));
    }
    // FX <space> ALL OFF
    if let Some(caps) = regex_capture(r"(?i)^FX\s+(\S+)\s+ALL\s+OFF$", input) {
        return Some(Ok(json!({
            "op": "fx",
            "space": caps[0],
            "fx": "all",
            "on": false,
        })));
    }
    // FX <space> <fx> [ON|OFF]
    if let Some(caps) = regex_capture(r"(?i)^FX\s+(\S+)\s+(\S+)(?:\s+(ON|OFF))?$", input) {
        let on = caps
            .get(2)
            .map(|s| lc(s) == "on")
            .unwrap_or(true);
        return Some(Ok(json!({
            "op": "fx",
            "space": caps[0],
            "fx": caps[1],
            "on": on,
        })));
    }
    // GM <space>|ALL <level> [TIME t]
    if let Some(caps) =
        regex_capture(r"(?i)^GM\s+(\S+)\s+(\d+(?:\.\d+)?)(?:\s+TIME\s+(\d+(?:\.\d+)?))?$", input)
    {
        let mut cmd = json!({
            "op": "gm",
            "space": space_arg(&caps[0]),
            "level": caps[1].parse::<f64>().unwrap_or(0.0),
        });
        if let Some(t) = caps.get(2) {
            cmd.as_object_mut()
                .unwrap()
                .insert("time".into(), json!(t.parse::<f64>().unwrap_or(0.0)));
        }
        return Some(Ok(cmd));
    }

    Some(Err("UNMAPPED".into()))
}

/// Minimal capture helper (no regex crate): returns group strings for a tiny set of patterns.
fn regex_capture(pat: &str, text: &str) -> Option<Vec<String>> {
    // Hand-rolled matchers for the patterns we need — avoids adding a regex dependency.
    match pat {
        r"(?i)^BUS\s+(\S+)\s+ALL\s+OFF$" => {
            let parts: Vec<&str> = text.split_whitespace().collect();
            if parts.len() == 4
                && parts[0].eq_ignore_ascii_case("BUS")
                && parts[2].eq_ignore_ascii_case("ALL")
                && parts[3].eq_ignore_ascii_case("OFF")
            {
                Some(vec![parts[1].to_string()])
            } else {
                None
            }
        }
        r"(?i)^BUS\s+(\S+)\s+(\S+)(?:\s+(ON|OFF))?$" => {
            let parts: Vec<&str> = text.split_whitespace().collect();
            if parts.len() >= 3
                && parts[0].eq_ignore_ascii_case("BUS")
                && !parts[2].eq_ignore_ascii_case("ALL")
            {
                let mut out = vec![parts[1].to_string(), parts[2].to_string()];
                if parts.len() >= 4 {
                    out.push(parts[3].to_string());
                }
                Some(out)
            } else {
                None
            }
        }
        r"(?i)^FXGM\s+(\S+)\s+(\d+(?:\.\d+)?)(?:\s+TIME\s+(\d+(?:\.\d+)?))?$" => {
            let parts: Vec<&str> = text.split_whitespace().collect();
            if parts.len() >= 3 && parts[0].eq_ignore_ascii_case("FXGM") {
                let level = parts[2];
                if level.parse::<f64>().is_err() {
                    return None;
                }
                let mut out = vec![parts[1].to_string(), level.to_string()];
                if parts.len() >= 5 && parts[3].eq_ignore_ascii_case("TIME") {
                    out.push(parts[4].to_string());
                } else if parts.len() > 3 && !parts[3].eq_ignore_ascii_case("TIME") {
                    return None;
                }
                Some(out)
            } else {
                None
            }
        }
        r"(?i)^FX\s+(\S+)\s+ALL\s+OFF$" => {
            let parts: Vec<&str> = text.split_whitespace().collect();
            if parts.len() == 4
                && parts[0].eq_ignore_ascii_case("FX")
                && parts[2].eq_ignore_ascii_case("ALL")
                && parts[3].eq_ignore_ascii_case("OFF")
            {
                Some(vec![parts[1].to_string()])
            } else {
                None
            }
        }
        r"(?i)^FX\s+(\S+)\s+(\S+)(?:\s+(ON|OFF))?$" => {
            let parts: Vec<&str> = text.split_whitespace().collect();
            if parts.len() >= 3
                && parts[0].eq_ignore_ascii_case("FX")
                && !parts[2].eq_ignore_ascii_case("ALL")
            {
                let mut out = vec![parts[1].to_string(), parts[2].to_string()];
                if parts.len() >= 4 {
                    out.push(parts[3].to_string());
                }
                Some(out)
            } else {
                None
            }
        }
        r"(?i)^GM\s+(\S+)\s+(\d+(?:\.\d+)?)(?:\s+TIME\s+(\d+(?:\.\d+)?))?$" => {
            let parts: Vec<&str> = text.split_whitespace().collect();
            if parts.len() >= 3 && parts[0].eq_ignore_ascii_case("GM") {
                if parts[2].parse::<f64>().is_err() {
                    return None;
                }
                let mut out = vec![parts[1].to_string(), parts[2].to_string()];
                if parts.len() >= 5 && parts[3].eq_ignore_ascii_case("TIME") {
                    out.push(parts[4].to_string());
                }
                Some(out)
            } else {
                None
            }
        }
        _ => None,
    }
}
