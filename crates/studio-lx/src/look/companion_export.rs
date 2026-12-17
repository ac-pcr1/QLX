//! Bitfocus Companion import files for Stream Deck layouts. Port of `src/look/companion-export.js`; the files are
//! the same (Companion 4.3 page format, version 12) apart from the random ids.

use super::deck::{enc, key_label, key_query, model};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

const CONNECTION: &str = "qlx";
const STATE_VAR: &str = "qlx";
const KEY_VAR: &str = "qlx_key";
const KEY_HEADER: &str = "x-qlx-companion-key";
const URL_VAR: &str = "qlx_url";
const MISS_LIMIT: u32 = 2;
const MISS_START: u32 = 9;
const WHITE: u32 = 0xffffff;
/// Idle fills by role. One calm family: blue-slate for looks, grey for navigation, near-black for system keys.
const BG_LOOK: u32 = 0x1c2733;
const BG_NAV: u32 = 0x38404a;
const BG_SYS: u32 = 0x22252a;
const BG_ONAIR: u32 = 0x3a1f22;
const OFF_BG: u32 = BG_SYS;
/// Live fills. White text on all; the mark in the label carries the state as well as the colour.
const LIVE_LOOK: u32 = 0x1d5fbf;
const LIVE_AUX: u32 = 0x9a5b00;
const LIVE_ONAIR: u32 = 0xc0262b;
/// Label size steps, largest first. A label takes the largest that fits the key; 7 when none does.
const SIZES: [u32; 3] = [14, 11, 9];
const SIZE_FLOOR: u32 = 7;
/// Keys that fire only when held this long, so a bump can't take the studio dark.
const HOLD_MS: u32 = 1000;
const GUARDED: [&str; 5] = ["onair", "blackout", "safe", "release", "output"];
/// Usable key width in px at the 72 px key, and the width of a bold sans label in em (Arial caps, +5%).
const FIT_PX: f32 = 62.0;
/// Default for `home_key` on a deck: the key that returns to page 1 on every other page. -1 turns it off.
const HOME_KEY: i64 = -2;
const PAIR_OK: u32 = 0x2fd17c;
const PAIR_DOWN: u32 = 0xe5383b;

/// (url, state, n, miss) variable names of copy A / B.
fn pv(l: char) -> (&'static str, &'static str, &'static str, &'static str) {
    if l == 'A' { ("qlx_a_url", "qlx_a", "qlx_a_n", "qlx_a_miss") } else { ("qlx_b_url", "qlx_b", "qlx_b_n", "qlx_b_miss") }
}

pub struct Opts { pub base: String, pub key: bool, pub build: String, pub pair: Option<(String, String)>, pub start: usize }

struct Ids;
impl Ids {
    fn next(&mut self) -> String {
        const A: &[u8] = b"useandom-26T198340PX75pxJACKVERYMINDBUSHWOLF_GQZbfghjklqvwyzrict";
        let mut b = [0u8; 21];
        getrandom::getrandom(&mut b).ok();
        b.iter().map(|x| A[(*x & 63) as usize] as char).collect()
    }
}

fn s(v: &str) -> String { serde_json::to_string(v).unwrap() }
fn cv(n: &str) -> String { format!("$(custom:{n})") }
fn field(v: &str, k: &str) -> String { format!("{}[{}]", cv(v), s(k)) }
fn miss_of(l: char) -> String { format!("({} ?? {MISS_START})", cv(pv(l).3)) }

fn lit_color(d: &str) -> u32 {
    match d { "look" => LIVE_LOOK, "overlay" | "fx" | "handover" => LIVE_AUX, _ => LIVE_ONAIR }
}
fn lit_mark(d: &str) -> &'static str {
    match d { "look" => "\u{25cf}", "overlay" | "fx" | "handover" => "\u{25c6}", "output" => "\u{25bc}", _ => "\u{25a0}" }
}
fn idle_bg(d: &str) -> u32 {
    match d { "look" | "overlay" | "fx" | "line" => BG_LOOK, "page" | "home" => BG_NAV, "onair" | "output" => BG_ONAIR, _ => BG_SYS }
}
fn glyph_em(c: char) -> f32 {
    match c {
        'A' | 'K' | 'V' | 'X' | 'Y' | 'B' | 'E' | 'P' | 'S' => 0.667,
        'C' | 'D' | 'H' | 'N' | 'R' | 'U' => 0.722,
        'F' | 'T' | 'Z' => 0.611,
        'G' | 'O' | 'Q' => 0.778,
        'I' | ' ' | '/' => 0.278,
        'J' => 0.5,
        'L' => 0.556,
        'M' => 0.833,
        'W' => 0.944,
        '0'..='9' => 0.556,
        '-' => 0.333,
        '%' => 0.889,
        '\u{25b6}' | '\u{25c0}' => 1.0,
        _ => 0.6,
    }
}
/// Size step for a label: by its widest word.
pub fn label_px(text: &str) -> u32 {
    let em = text.split_whitespace().map(|w| w.chars().map(glyph_em).sum::<f32>()).fold(0.0, f32::max);
    SIZES.into_iter().find(|s| em * *s as f32 * 1.05 <= FIT_PX).unwrap_or(SIZE_FLOOR)
}
/// Keys of one kind on a page share one size: the smallest any of them needs.
fn group(kd: &str) -> usize { if matches!(kd, "look" | "overlay" | "fx" | "line") { 0 } else { 1 } }

fn lit_var(key: &Value) -> Option<String> {
    let id = key["id"].as_str().unwrap_or("");
    match key["do"].as_str()? {
        "look" => Some(format!("look_{id}")),
        "overlay" => Some(format!("overlay_{id}")),
        "fx" => Some(format!("fx_{id}")),
        d @ ("onair" | "blackout" | "safe") => Some(format!("{}_{d}", key["space"].as_str().unwrap_or(""))),
        "handover" => Some("pair_armed".into()),
        "output" => Some("out_killed".into()),
        _ => None,
    }
}

fn header_opt(key: bool) -> String { if key { json!({ KEY_HEADER: format!("$(custom:{KEY_VAR})") }).to_string() } else { String::new() } }

fn http_get(ids: &mut Ids, url: &str, o: &Opts, store: &str) -> Value {
    json!({
        "id": ids.next(), "type": "action", "definitionId": "get", "connectionId": CONNECTION, "upgradeIndex": 2,
        "options": {
            "url": { "isExpression": false, "value": url },
            "header": { "isExpression": false, "value": header_opt(o.key) },
            "jsonResultDataVariable": { "isExpression": false, "value": store },
            "result_stringify": { "isExpression": false, "value": store.is_empty() },
            "statusCodeVariable": { "isExpression": false, "value": "" },
        },
    })
}
fn at(o: &Opts, p: &str) -> String { if o.pair.is_some() { format!("$(custom:{URL_VAR}){p}") } else { p.to_string() } }
fn refresh(ids: &mut Ids, o: &Opts) -> Value { http_get(ids, &at(o, "/api/companion"), o, STATE_VAR) }

fn set_var(ids: &mut Ids, name: &str, expr: &str) -> Value {
    json!({ "id": ids.next(), "type": "action", "definitionId": "custom_variable_set_value", "connectionId": "internal",
        "options": { "name": { "isExpression": false, "value": name }, "create": { "isExpression": false, "value": true }, "value": { "isExpression": true, "value": expr } } })
}
fn sequence(ids: &mut Ids, children: Vec<Value>) -> Value {
    json!({ "id": ids.next(), "type": "action", "definitionId": "action_group", "connectionId": "internal",
        "options": { "execution_mode": { "isExpression": false, "value": "sequential" } }, "children": { "default": children } })
}

fn pair_poll(ids: &mut Ids, o: &Opts) -> Vec<Value> {
    let (a, b) = o.pair.clone().unwrap();
    let (au, astate, an, am) = pv('A');
    let (bu, bstate, bn, bm) = pv('B');
    let url = |u: &str| format!("($(this:current) ?? \"\") == \"\" ? {} : $(this:current)", s(u));
    let miss = |l: char| {
        let (_, st, n, _) = pv(l);
        let nn = format!("({} ?? -1)", field(st, "pair_n"));
        format!("({nn} == -1 || {nn} == ({} ?? -1)) ? (($(this:current) ?? {MISS_START}) >= 99 ? 99 : ($(this:current) ?? {MISS_START}) + 1) : 0", cv(n))
    };
    let nexp = |l: char| { let (_, st, _, _) = pv(l); format!("{} ?? -1", field(st, "pair_n")) };
    let route = format!("{} < {MISS_LIMIT} && {} == 1 ? {} : {} < {MISS_LIMIT} && {} == 1 ? {} : {} < {MISS_LIMIT} ? {} : {} < {MISS_LIMIT} ? {} : ($(this:current) ?? \"\")",
        miss_of('A'), field("qlx_a", "pair_lead"), cv(au), miss_of('B'), field("qlx_b", "pair_lead"), cv(bu), miss_of('A'), cv(au), miss_of('B'), cv(bu));
    let children = vec![
        set_var(ids, au, &url(&a)), set_var(ids, bu, &url(&b)),
        set_var(ids, am, &miss('A')), set_var(ids, an, &nexp('A')),
        set_var(ids, bm, &miss('B')), set_var(ids, bn, &nexp('B')),
        set_var(ids, URL_VAR, &route),
    ];
    let seq = sequence(ids, children);
    let ga = http_get(ids, &format!("{}/api/companion", cv(au)), o, astate);
    let gb = http_get(ids, &format!("{}/api/companion", cv(bu)), o, bstate);
    let r = refresh(ids, o);
    vec![seq, ga, gb, r]
}

fn set_page(ids: &mut Ids, offset: i64) -> Value {
    let page = if offset != 0 { json!({ "isExpression": true, "value": format!("$(this:page) {} {}", if offset > 0 { "+" } else { "-" }, offset.abs()) }) } else { json!({ "isExpression": false, "value": "0" }) };
    json!({ "id": ids.next(), "type": "action", "definitionId": "set_page", "connectionId": "internal",
        "options": { "surfaceId": { "isExpression": false, "value": "self" }, "page": page } })
}

fn lit_feedback(ids: &mut Ids, bg: u32, expr: &str, text: Option<String>) -> Value {
    let mut style = json!({ "bgcolor": bg, "color": WHITE });
    if let Some(t) = text { style["text"] = json!(t); }
    json!({ "id": ids.next(), "type": "feedback", "definitionId": "check_expression", "connectionId": "internal",
        "options": { "expression": { "isExpression": false, "value": expr } },
        "isInverted": { "isExpression": false, "value": false }, "style": style })
}

struct Steps { down: Vec<Value>, up: Vec<Value>, left: Vec<Value>, right: Vec<Value> }
fn button(text: &str, bg: u32, st: Steps, feedbacks: Vec<Value>, rotary: bool, text_expr: bool, size: u32, hold: bool) -> Value {
    let size = size.to_string();
    let mut sets = Map::new();
    let mut held = json!([]);
    if hold {
        sets.insert("down".into(), json!([]));
        sets.insert(HOLD_MS.to_string(), json!(st.down));
        held = json!([HOLD_MS]);
    } else {
        sets.insert("down".into(), json!(st.down));
    }
    sets.insert("up".into(), json!(st.up));
    if rotary { sets.insert("rotate_left".into(), json!(st.left)); sets.insert("rotate_right".into(), json!(st.right)); }
    json!({
        "type": "button", "options": { "stepProgression": "auto", "rotaryActions": rotary },
        "style": { "text": text, "textExpression": text_expr, "size": size, "alignment": "center:center", "pngalignment": "center:center", "color": WHITE, "bgcolor": bg, "show_topbar": false, "png64": null },
        "feedbacks": feedbacks,
        "steps": { "0": { "action_sets": Value::Object(sets), "options": { "runWhileHeld": held } } },
        "localVariables": [],
    })
}
fn steps(down: Vec<Value>, up: Vec<Value>) -> Steps { Steps { down, up, left: vec![], right: vec![] } }

fn connection(base: &str) -> Value {
    json!({ CONNECTION: { "label": CONNECTION, "moduleId": "generic-http", "enabled": true, "sortOrder": 0, "isFirstInit": false, "lastUpgradeIndex": 2,
        "config": { "prefix": base, "proxyAddress": "", "rejectUnauthorized": true, "insecureHTTPParser": false } } })
}

fn grid_size(m: &str, cols: usize, rows: usize) -> Value {
    match m {
        "studio" => json!({ "minColumn": 0, "maxColumn": 17, "minRow": 0, "maxRow": rows - 1 }),
        "plus" => json!({ "minColumn": 0, "maxColumn": cols - 1, "minRow": 0, "maxRow": 3 }),
        _ => json!({ "minColumn": 0, "maxColumn": cols - 1, "minRow": 0, "maxRow": rows - 1 }),
    }
}

fn base_url(o: &Opts) -> String { let b = if o.base.is_empty() { "http://CONTROLLER:8080" } else { &o.base }; b.strip_suffix('/').unwrap_or(b).to_string() }

fn page_content(doc: &Value, deck_id: &str, d: &Value, n: usize, o: &Opts, ids: &mut Ids) -> Result<Value, String> {
    let m = d["model"].as_str().unwrap_or("");
    let (_, cols, rows, dials) = model(m).ok_or_else(|| format!("deck {deck_id}: unknown model"))?;
    let page = d["pages"].get(n).ok_or_else(|| format!("deck {deck_id}: no page {}", n + 1))?;
    let mut controls: BTreeMap<usize, BTreeMap<usize, Value>> = BTreeMap::new();
    let home = home_slot(d, m, cols, rows).unwrap_or(-1);
    let mut slots: Vec<Option<Value>> = (0..cols * rows).map(|k| page["keys"].get(k.to_string()).filter(|x| !x.is_null()).cloned()).collect();
    let mut is_home = vec![false; cols * rows];
    if n > 0 && home >= 0 && (home as usize) < slots.len() {
        let h = home as usize;
        // A key already on the home slot moves to the first empty one; a page key back to page 1 is just replaced.
        if let Some(old) = slots[h].take() {
            let back = old["do"] == "page" && old["page"].as_i64() == Some(0);
            if !back { if let Some(e) = slots.iter().position(|x| x.is_none()) { slots[e] = Some(old); } }
        }
        slots[h] = Some(json!({ "do": "page", "page": 0, "label": "\u{25c0} STUDIO" }));
        is_home[h] = true;
    }
    // First pass: label and size per key.
    let mut labels: Vec<Option<(String, String)>> = vec![None; cols * rows];
    let mut min_px = [u32::MAX; 2];
    for k in 0..cols * rows {
        let Some(key) = &slots[k] else { continue };
        if home >= 0 && n > 0 && !is_home[k] && key["do"] == "page" && key["page"].as_i64() == Some(0) { slots[k] = None; continue; }
        let kd = key["do"].as_str().unwrap_or("").to_string();
        let mut text = key_label(doc, key).to_uppercase();
        if kd == "release" && key.get("label").map_or(true, |l| l.is_null()) && label_px(&text) < SIZES[0] { text = "SPACE OFF".into(); }
        let g = group(&kd);
        min_px[g] = min_px[g].min(label_px(&text));
        let shown = if GUARDED.contains(&kd.as_str()) { format!("{text}\\nHOLD") } else { text };
        labels[k] = Some((kd, shown));
    }
    for k in 0..cols * rows {
        let Some(key) = &slots[k] else { continue };
        let Some((kd, text)) = labels[k].clone() else { continue };
        let kd = kd.as_str();
        let is_home = is_home[k];
        let pos = (k / cols, k % cols + (m == "studio") as usize);
        let px = min_px[group(kd)];
        let bg = if is_home { idle_bg("home") } else { idle_bg(kd) };
        let hold = GUARDED.contains(&kd);
        let c = if kd == "page" {
            let sp = set_page(ids, key["page"].as_i64().unwrap_or(0) - n as i64);
            button(&text, bg, steps(vec![sp], vec![]), vec![], false, false, px, false)
        } else if kd == "pair" {
            let st = cv(STATE_VAR);
            let r = refresh(ids, o);
            let f1 = lit_feedback(ids, PAIR_OK, &format!("{st}[\"pair_on\"] == 1 && {st}[\"pair_peer_ok\"] == 1"), None);
            let f2 = lit_feedback(ids, PAIR_DOWN, &format!("{st}[\"pair_on\"] == 1 && {st}[\"pair_peer_ok\"] != 1"), None);
            button(&format!("{st}[\"pair_text\"] ?? {}", s(&text)), bg, steps(vec![r], vec![]), vec![f1, f2], false, true, 14, false)
        } else {
            let kq = key_query(key);
            let url = at(o, &format!("/api/deck/press?deck={}&page={n}&key={k}{}", enc(deck_id), if kq.is_empty() { String::new() } else { format!("&{kq}") }));
            let press = http_get(ids, &url, o, "");
            let up = refresh(ids, o);
            let fb = match lit_var(key) { Some(v) => vec![lit_feedback(ids, lit_color(kd), &format!("{}[{}] == 1", cv(STATE_VAR), s(&v)), Some(if kd == "output" { "\u{25bc} OUTPUT\\nKILLED\\nHOLD".to_string() } else { format!("{} {text}", lit_mark(kd)) }))], None => vec![] };
            button(&text, bg, steps(vec![press], vec![up]), fb, false, false, px, hold)
        };
        controls.entry(pos.0).or_default().insert(pos.1, c);
    }
    for i in 0..dials {
        let Some(sp) = d["dials"].get(i).and_then(|x| x.as_str()).filter(|x| !x.is_empty()) else { continue };
        let pos = match m { "studio" => (0, if i > 0 { 17 } else { 0 }), "plus" => (3, i), _ => continue };
        let dial = at(o, &format!("/api/deck/dial?deck={}&dial={i}", enc(deck_id)));
        let name = doc["spaces"][sp]["name"].as_str().filter(|x| !x.is_empty()).unwrap_or(sp).to_uppercase();
        let down = vec![http_get(ids, &format!("{dial}&push=1"), o, "")];
        let up = vec![refresh(ids, o)];
        let left = vec![http_get(ids, &format!("{dial}&step=-1"), o, "")];
        let right = vec![http_get(ids, &format!("{dial}&step=1"), o, "")];
        controls.entry(pos.0).or_default().insert(pos.1, button(&format!("{name}\\nLOOKS"), OFF_BG, Steps { down, up, left, right }, vec![], true, false, 14, false));
    }
    let ctl: Map<String, Value> = controls.into_iter().map(|(r, row)| (r.to_string(), Value::Object(row.into_iter().map(|(c, v)| (c.to_string(), v)).collect()))).collect();
    let name = page["name"].as_str().filter(|x| !x.is_empty()).map(String::from).unwrap_or_else(|| format!("{} {}", d["name"].as_str().filter(|x| !x.is_empty()).unwrap_or(deck_id), n + 1));
    Ok(json!({ "name": name.to_uppercase(), "controls": Value::Object(ctl), "gridSize": grid_size(m, cols, rows) }))
}

/// Key index that returns to page 1 on pages 2 and up (None when off). Default: bottom row, second key.
pub fn home_slot(d: &Value, m: &str, cols: usize, rows: usize) -> Option<i64> {
    let h = d.get("home_key").and_then(|v| v.as_i64()).unwrap_or(HOME_KEY);
    if h == HOME_KEY { return Some(if m == "studio" { (cols * rows - 1) as i64 } else { ((rows - 1) * cols + 1) as i64 }); }
    (h >= 0).then_some(h)
}

pub fn page_export(doc: &Value, deck_id: &str, d: &Value, n: usize, o: &Opts) -> Result<Value, String> {
    let mut ids = Ids;
    let page = page_content(doc, deck_id, d, n, o, &mut ids)?;
    Ok(json!({ "version": 12, "type": "page", "companionBuild": o.build, "page": page, "instances": connection(&base_url(o)), "oldPageNumber": n + 1 }))
}

fn poll_triggers(o: &Opts, ids: &mut Ids) -> Value {
    let tid = ids.next();
    let actions = if o.pair.is_some() { pair_poll(ids, o) } else { vec![refresh(ids, o)] };
    let eid = ids.next();
    json!({ tid: { "type": "trigger", "options": { "name": "QLX TALLY POLL", "enabled": true, "sortOrder": 0 }, "actions": actions, "condition": [],
        "events": [{ "id": eid, "type": "interval", "enabled": true, "options": { "seconds": 1 } }], "localVariables": [] } })
}

pub fn poll_export(o: &Opts) -> Value {
    let mut ids = Ids;
    json!({ "version": 12, "type": "trigger_list", "companionBuild": o.build, "triggers": poll_triggers(o, &mut ids), "instances": connection(&base_url(o)) })
}

pub fn deck_export(doc: &Value, deck_id: &str, d: &Value, o: &Opts) -> Result<Value, String> {
    let mut ids = Ids;
    if model(d["model"].as_str().unwrap_or("")).is_none() { return Err(format!("deck {deck_id}: unknown model")); }
    let start = o.start.max(1);
    let mut pages = Map::new();
    for n in 0..d["pages"].as_array().map_or(0, |a| a.len()) { pages.insert((start + n).to_string(), page_content(doc, deck_id, d, n, o, &mut ids)?); }
    if pages.is_empty() { return Err(format!("deck {deck_id}: no pages")); }
    let triggers = poll_triggers(o, &mut ids);
    let mut cvars = Map::new();
    cvars.insert(STATE_VAR.into(), json!({ "description": "QLX /api/companion (key feedback)", "defaultValue": "", "persistCurrentValue": false, "sortOrder": 0 }));
    if o.key { cvars.insert(KEY_VAR.into(), json!({ "description": format!("QLX {KEY_HEADER} value (set on this machine)"), "defaultValue": "", "persistCurrentValue": true, "sortOrder": 1 })); }
    if let Some((a, b)) = &o.pair {
        let mut so = 10;
        let mut v = |name: &str, desc: &str, dv: Value, p: bool| { cvars.insert(name.into(), json!({ "description": desc, "defaultValue": dv, "persistCurrentValue": p, "sortOrder": so })); so += 1; };
        v(URL_VAR, "QLX pair: copy the keys talk to (set by QLX TALLY POLL)", json!(""), false);
        v("qlx_a_url", "QLX pair: copy A base URL", json!(a), true);
        v("qlx_b_url", "QLX pair: copy B base URL", json!(b), true);
        v("qlx_a", "QLX pair: copy A /api/companion", json!(""), false);
        v("qlx_b", "QLX pair: copy B /api/companion", json!(""), false);
        v("qlx_a_n", "QLX pair: copy A last pair_n", json!(-1), false);
        v("qlx_b_n", "QLX pair: copy B last pair_n", json!(-1), false);
        v("qlx_a_miss", "QLX pair: polls since copy A answered", json!(MISS_START), false);
        v("qlx_b_miss", "QLX pair: polls since copy B answered", json!(MISS_START), false);
    }
    Ok(json!({ "version": 12, "type": "full", "companionBuild": o.build, "pages": Value::Object(pages), "triggers": triggers,
        "custom_variables": Value::Object(cvars), "instances": connection(&base_url(o)) }))
}

pub fn file_slug(t: &str) -> String {
    let mut o = String::new();
    for c in t.to_lowercase().chars() { if c.is_ascii_lowercase() || c.is_ascii_digit() { o.push(c) } else if !o.ends_with('-') { o.push('-') } }
    let o = o.trim_matches('-').to_string();
    if o.is_empty() { "deck".into() } else { o }
}

/// JSON.stringify(v, null, 1).
pub fn pretty(v: &Value) -> String {
    use serde::Serialize;
    let mut buf = Vec::new();
    let mut ser = serde_json::Serializer::with_formatter(&mut buf, serde_json::ser::PrettyFormatter::with_indent(b" "));
    v.serialize(&mut ser).ok();
    String::from_utf8(buf).unwrap_or_default()
}

/// The Companion build sheet (markdown) for one deck.
pub fn sheet(doc: &Value, id: &str, d: &Value, base: &str) -> String {
    let (mname, cols, rows, dials) = model(d["model"].as_str().unwrap_or("")).unwrap_or(("", 0, 0, 0));
    let dname = d["name"].as_str().filter(|x| !x.is_empty()).unwrap_or(id);
    let mut l: Vec<String> = vec![format!("# Companion: {dname} ({mname}, {rows} \u{d7} {cols}{})", if dials > 0 { format!(", {dials} dials") } else { String::new() }), String::new(),
        format!("Each key is a Generic HTTP GET. Keys light from what is live on the controller (whoever fired it): poll `{base}/api/companion` (JSON into custom variables, every 250 to 500 ms) and add a \"Variable: check value = 1\" feedback per key."), String::new()];
    for (n, p) in d["pages"].as_array().cloned().unwrap_or_default().iter().enumerate() {
        l.push(format!("## Page {}: {}", n + 1, p["name"].as_str().unwrap_or("")));
        l.push(String::new());
        l.push("| Row | Key | Label | Press (GET) | Lit when |".into());
        l.push("|---|---|---|---|---|".into());
        for k in 0..cols * rows {
            let Some(key) = p["keys"].get(k.to_string()).filter(|x| !x.is_null()) else { continue };
            let kq = key_query(key);
            let kd = key["do"].as_str().unwrap_or("");
            let press = if kd == "page" { format!("Companion: go to page {}", key["page"].as_i64().unwrap_or(-1) + 1) } else { format!("`{base}/api/deck/press?deck={id}&page={n}&key={k}{}`", if kq.is_empty() { String::new() } else { format!("&{kq}") }) };
            let lit = match kd {
                "look" | "overlay" | "fx" => lit_var(key).unwrap_or_default(),
                "onair" | "blackout" | "safe" => lit_var(key).unwrap_or_default(),
                "fxstop" => format!("{}_fx_running", key["space"].as_str().unwrap_or("")),
                "handover" => "pair_armed".into(),
                "pair" => "pair_peer_ok".into(),
                "output" => "out_killed".into(),
                _ => String::new(),
            };
            l.push(format!("| {} | {} | {} | {press} | {} |", k / cols + 1, k % cols + 1, key_label(doc, key).to_uppercase(), if lit.is_empty() { String::new() } else { format!("`$(generic:{lit})` = 1") }));
        }
        l.push(String::new());
    }
    if dials > 0 {
        l.push("## Dials".into()); l.push(String::new());
        l.push("| Dial | Space | Turn left | Turn right | Push | Text |".into());
        l.push("|---|---|---|---|---|---|".into());
        for i in 0..dials {
            let Some(sp) = d["dials"].get(i).and_then(|x| x.as_str()).filter(|x| !x.is_empty()) else { continue };
            let name = doc["spaces"][sp]["name"].as_str().filter(|x| !x.is_empty()).unwrap_or(sp).to_uppercase();
            l.push(format!("| {} | {name} | `{base}/api/deck/dial?deck={id}&dial={i}&step=-1` | `{base}/api/deck/dial?deck={id}&dial={i}&step=1` | `{base}/api/deck/dial?deck={id}&dial={i}&push=1` | `{base}/api/deck/dial?deck={id}&dial={i}` (text) |", i + 1));
        }
        l.push(String::new());
    }
    l.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn label_sizes_are_steps() {
        for w in ["ON AIR", "MIDDAY", "STUDIO OFF", "NIGHT", "SPACES", "ATG"] { assert_eq!(label_px(w), 14, "{w}"); }
        assert_eq!(label_px("MORNING"), 11);
        assert_eq!(label_px("WEEKEND MORNING"), 11);
        assert_eq!(label_px("AFTERNOON"), 9);
        assert_eq!(label_px("ABCDEFGHIJKLMNOP"), 7);
    }

    fn deck() -> (Value, Value) {
        let doc = json!({ "looks": { "a": { "name": "A", "space": "s" }, "b": { "name": "B", "space": "s" } }, "spaces": { "s": { "name": "S" } } });
        let d = json!({ "model": "xl_placeholder", "pages": [] });
        (doc, d)
    }

    #[test]
    fn home_slot_default_and_off() {
        let (_, mut d) = deck();
        assert_eq!(home_slot(&d, "mk2", 5, 3), Some(11));
        assert_eq!(home_slot(&d, "studio", 16, 2), Some(31));
        d["home_key"] = json!(-1);
        assert_eq!(home_slot(&d, "mk2", 5, 3), None);
        d["home_key"] = json!(4);
        assert_eq!(home_slot(&d, "mk2", 5, 3), Some(4));
    }

    #[test]
    fn every_page_after_the_first_has_the_studio_key_in_one_place() {
        let (doc, mut d) = deck();
        let m = ["mk2", "original", "xl"].into_iter().find(|m| model(m).map_or(false, |x| x.1 == 5 && x.2 == 3)).expect("a 3x5 model");
        d["model"] = json!(m);
        let page = |keys: Value| json!({ "name": "P", "keys": keys });
        d["pages"] = json!([
            page(json!({ "0": { "do": "look", "id": "a" }, "9": { "do": "page", "page": 1 } })),
            page(json!({ "0": { "do": "look", "id": "b" }, "11": { "do": "look", "id": "a" }, "9": { "do": "page", "page": 0, "label": "MAIN" } })),
        ]);
        let o = Opts { base: "http://x:1".into(), key: false, build: "t".into(), pair: None, start: 1 };
        let p0 = page_export(&doc, "d", &d, 0, &o).unwrap();
        assert!(p0["page"]["controls"]["2"]["1"].is_null(), "no home key on page 1");
        let p1 = page_export(&doc, "d", &d, 1, &o).unwrap();
        let c = &p1["page"]["controls"];
        assert_eq!(c["2"]["1"]["style"]["text"], "\u{25c0} STUDIO");
        assert_eq!(c["2"]["1"]["steps"]["0"]["action_sets"]["down"][0]["definitionId"], "set_page");
        assert_eq!(c["2"]["1"]["steps"]["0"]["action_sets"]["down"][0]["options"]["page"]["value"], "$(this:page) - 1");
        assert!(c["1"]["4"].is_null(), "old back-to-page-1 key dropped");
        // the look that sat on the home slot moved to the first empty key
        assert_eq!(c["0"]["1"]["style"]["text"], "A");
        for r in c.as_object().unwrap().values() { for b in r.as_object().unwrap().values() { assert_eq!(b["style"]["size"], "14"); } }
    }

    #[test]
    fn on_air_and_release_fire_on_hold_only() {
        let (doc, mut d) = deck();
        d["model"] = json!("mk2");
        d["pages"] = json!([{ "name": "P", "keys": { "0": { "do": "onair", "space": "s" }, "1": { "do": "release", "space": "s" }, "2": { "do": "look", "id": "a" } } }]);
        let o = Opts { base: "http://x:1".into(), key: false, build: "t".into(), pair: None, start: 1 };
        let c = page_export(&doc, "d", &d, 0, &o).unwrap()["page"]["controls"].clone();
        for k in ["0", "1"] {
            let st = &c["0"][k]["steps"]["0"];
            assert_eq!(st["action_sets"]["down"].as_array().unwrap().len(), 0, "{k}");
            assert_eq!(st["action_sets"]["1000"].as_array().unwrap().len(), 1, "{k}");
            assert_eq!(st["options"]["runWhileHeld"], json!([1000]));
            assert!(c["0"][k]["style"]["text"].as_str().unwrap().ends_with("\\nHOLD"));
        }
        let look = &c["0"]["2"]["steps"]["0"];
        assert_eq!(look["action_sets"]["down"].as_array().unwrap().len(), 1);
        assert!(look["action_sets"].get("1000").is_none());
    }

    #[test]
    fn output_key_is_held_red_and_lit_from_out_killed() {
        let (doc, mut d) = deck();
        d["model"] = json!("mk2");
        d["pages"] = json!([{ "name": "P", "keys": { "11": { "do": "output" } } }]);
        let o = Opts { base: "http://x:1".into(), key: false, build: "t".into(), pair: None, start: 1 };
        let b = &page_export(&doc, "d", &d, 0, &o).unwrap()["page"]["controls"]["2"]["1"];
        assert_eq!(b["style"]["text"], "OUTPUT KILL\\nHOLD");
        assert_eq!(b["steps"]["0"]["action_sets"]["down"].as_array().unwrap().len(), 0);
        assert_eq!(b["steps"]["0"]["action_sets"]["1000"].as_array().unwrap().len(), 1);
        let url = b["steps"]["0"]["action_sets"]["1000"][0]["options"]["url"]["value"].as_str().unwrap();
        assert!(url.ends_with("&do=output"), "{url}");
        let f = &b["feedbacks"][0];
        assert!(f["options"]["expression"]["value"].as_str().unwrap().contains("out_killed"));
        assert_eq!(f["style"]["bgcolor"], LIVE_ONAIR);
        assert_eq!(f["style"]["text"], "\u{25bc} OUTPUT\\nKILLED\\nHOLD");
    }
}
