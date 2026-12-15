//! What a parsed line will do, as one short line for the bar's DOES panel (port of `src/look/cli/preview.js`).
use crate::targets::expand_targets;
use crate::util::{js_num, js_str};
use serde_json::Value;

fn up(v: &Value) -> String { if v.is_null() { String::new() } else { js_str(v).to_uppercase() } }
fn plural(n: usize, word: &str) -> String { format!("{n} {word}{}", if n == 1 { "" } else { "S" }) }
fn named(show: &Value, section: &str, id: &Value) -> String {
    let n = &show[section][js_str(id)]["name"];
    up(if n.is_null() { id } else { n })
}
fn where_(show: &Value, space: &Value) -> String { if space.as_str() == Some("all") { "ALL SPACES".into() } else { named(show, "spaces", space) } }
fn seconds(t: &Value) -> String { match t.as_f64() { Some(n) if n.is_finite() => format!(" · {}s", js_num(n)), _ => String::new() } }
fn on_off(v: &Value) -> &'static str { if v.as_bool() == Some(false) { "OFF" } else { "ON" } }

pub fn fixture_count(show: &Value, targets: &Value) -> usize {
    let Some(a) = targets.as_array().filter(|a| !a.is_empty()) else { return 0 };
    let t: Vec<String> = a.iter().filter_map(|x| x.as_str().map(String::from)).collect();
    expand_targets(show, None, &t).0.len()
}

fn signed(n: f64) -> String { format!("{}{}", if n >= 0.0 { "+" } else { "" }, js_num(n)) }

fn value_text(show: &Value, param: &str, v: &Value) -> String {
    let name = param.to_uppercase();
    if v.is_object() {
        if !v["preset"].is_null() { return format!("{name} {}", named(show, "presets", &v["preset"])); }
        if let Some(r) = v["relPercent"].as_f64() {
            return if truthy(&v["scaleOf"]) { format!("{name} / {}", js_num(r + 100.0)) } else { format!("{name} {}%", signed(r)) };
        }
        if let Some(r) = v["rel"].as_f64() { return format!("{name} {}", signed(r)); }
        return name;
    }
    if param == "intensity" { format!("{name} {}%", js_str(v)) } else { format!("{name} {}", js_str(v)) }
}

fn describe(show: &Value, cmd: &Value) -> Option<String> {
    let op = cmd["op"].as_str().unwrap_or("");
    let space = &cmd["space"];
    Some(match op {
        "set" => {
            let mut what: Vec<String> = cmd["values"].as_object().map(|o| o.iter().map(|(p, v)| value_text(show, p, v)).collect()).unwrap_or_default();
            if let Some(a) = cmd["presets"].as_array() { what.extend(a.iter().map(|id| named(show, "presets", id))); }
            let w = if what.is_empty() { "NO VALUES".to_string() } else { what.join(" · ") };
            format!("{} · {w} · {}{}", plural(fixture_count(show, &cmd["targets"]), "FIXTURE"), up(&cmd["layer"]), seconds(&cmd["time"]))
        }
        "clear" => if cmd["targets"].as_array().map_or(false, |a| !a.is_empty()) {
            format!("TAKE {} OUT OF {}{}", plural(fixture_count(show, &cmd["targets"]), "FIXTURE"), up(&cmd["layer"]), seconds(&cmd["time"]))
        } else { format!("EMPTY {} · {}", up(&cmd["layer"]), where_(show, space)) },
        "fire" => format!("{} → {}{}", where_(show, space), named(show, "looks", &cmd["look"]), seconds(&cmd["fade"])),
        "overlay" => format!("OVERLAY {} {} · {}", named(show, "overlays", &cmd["overlay"]), if truthy(&cmd["on"]) { "IN" } else { "OUT" }, where_(show, space)),
        "release" => format!("{} → HOME (LOOK, OVERLAYS, MANUAL, PROGRAMMER)", where_(show, space)),
        "back" => format!("{} → THE LOOK BEFORE{}", where_(show, space), seconds(&cmd["fade"])),
        "fx" => if cmd["fx"].as_str() == Some("all") {
            format!("STOP EVERY FX · {}{}", where_(show, space), if truthy(&cmd["cut"]) { " · CUT" } else { "" })
        } else { format!("FX {} {}{}", named(show, "fx", &cmd["fx"]), if truthy(&cmd["on"]) { "START" } else { "STOP" }, if truthy(&cmd["cut"]) { " · CUT" } else { "" }) },
        "fxrate" => {
            let r = match cmd["rate"].as_object() { None => "RESET".to_string(), Some(o) => o.iter().map(|(k, v)| format!("{} {}", js_str(v), k.to_uppercase())).collect::<Vec<_>>().join(" ") };
            format!("FX {} RATE {r}", named(show, "fx", &cmd["fx"]))
        }
        "panic" => format!("SAFE {} · {}", on_off(&cmd["on"]), where_(show, space)),
        "blackout" => format!("BLACKOUT {} · {}", on_off(&cmd["on"]), where_(show, space)),
        "onair" => format!("ON AIR {} · {} (PROGRAMMER {})", on_off(&cmd["on"]), where_(show, space), if truthy(&cmd["on"]) { "HELD OFF STAGE" } else { "BACK ON STAGE" }),
        "gm" => format!("GRAND MASTER {}% · {}{}", js_str(&cmd["level"]), where_(show, space), seconds(&cmd["time"])),
        "talent" => {
            let pn = &show["spaces"][js_str(space)]["talentPositions"][js_str(&cmd["position"])]["name"];
            let pos = up(if pn.is_null() { &cmd["position"] } else { pn });
            if up(&cmd["person"]) == "NONE" { format!("CLEAR TALENT ON {pos} · {}", where_(show, space)) } else { format!("{pos} → {} · TRIMS ON ITS LIGHTS", named(show, "talent", &cmd["person"])) }
        }
        "record" => {
            if cmd["kind"].as_str() == Some("safe") {
                format!("{} WORK LIGHTS (SAFE) · {}", if cmd["mode"].as_str() == Some("update") { "ADD THE PROGRAMMER TO" } else { "PROGRAMMER BECOMES" }, where_(show, space))
            } else {
                let sec = match cmd["kind"].as_str() { Some("look") => "looks", Some("overlay") => "overlays", Some("fx") => "fx", Some("group") => "groups", _ => "" };
                let n = &show[sec][js_str(&cmd["id"])]["name"];
                format!("{} {} {}", if cmd["mode"].as_str() == Some("update") { "UPDATE" } else { "RECORD" }, up(&cmd["kind"]), up(if n.is_null() { &cmd["id"] } else { n }))
            }
        }
        "delete" => format!("DELETE {} {}", up(&cmd["kind"]), up(&cmd["id"])),
        "undo" => "UNDO THE LAST SHOW EDIT".into(),
        "redo" => "REDO THE LAST SHOW EDIT".into(),
        _ => return None,
    })
}

fn truthy(v: &Value) -> bool { match v { Value::Null => false, Value::Bool(b) => *b, Value::Number(n) => n.as_f64().map_or(false, |x| x != 0.0), Value::String(s) => !s.is_empty(), _ => true } }

/// A clear that names targets is sent only on a second Enter.
pub fn needs_second_enter(parsed: &Value) -> bool {
    parsed["ok"] == true && parsed["commands"].as_array().map_or(false, |a| a.iter().any(|c| c["op"] == "clear" && c["targets"].as_array().map_or(false, |t| !t.is_empty())))
}

/// '' when there is nothing to say (an empty line, help, or not ok).
pub fn preview_line(show: &Value, parsed: &Value) -> String {
    if parsed["ok"] != true || !parsed["help"].is_null() { return String::new(); }
    let cmds: &[Value] = parsed["commands"].as_array().map_or(&[], |a| a.as_slice());
    let parts: Vec<Option<String>> = cmds.iter().map(|c| describe(show, c)).collect();
    if parts.is_empty() && truthy(&parsed["selection"]) { return format!("SELECT {}", plural(fixture_count(show, &parsed["selection"]), "FIXTURE")); }
    if parts.iter().any(|p| p.is_none()) { return js_str_or_empty(&parsed["echo"]); }
    parts.into_iter().flatten().collect::<Vec<_>>().join(" ; ")
}
fn js_str_or_empty(v: &Value) -> String { if truthy(v) { js_str(v) } else { String::new() } }
