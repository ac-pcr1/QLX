//! What the panel reads: the show summary and the runtime state (port of `showSummary` / `runtimeState` in
//! `src/look/server.js`). Fields the compiled `Show` does not carry come from the show document, with the
//! same defaults Node's compile applies.

use serde_json::{json, Map, Value};

use super::colour::gamut_of;
use super::engine::LookEngine;
use super::live::live_fixtures;
use super::params::{range_of, Timing, TimingVal};
use super::profile::mode_params_ordered;
use super::show::Show;
use super::swatch::swatch;
use crate::util::now_ms;

fn timing_val(v: &TimingVal) -> Value {
    match v {
        TimingVal::Missing => Value::Null,
        TimingVal::Sec(n) => json!(n),
        TimingVal::Split { up, down } => {
            let mut m = Map::new();
            if let Some(u) = up { m.insert("up".into(), json!(u)); }
            if let Some(d) = down { m.insert("down".into(), json!(d)); }
            Value::Object(m)
        }
    }
}

pub fn timing_json(t: &Timing) -> Value {
    json!({ "intensity": timing_val(&t.intensity), "color": timing_val(&t.color), "other": timing_val(&t.other), "delay": t.delay })
}

fn d<'a>(doc: &'a Value, section: &str, id: &str) -> Option<&'a Value> {
    doc.get(section).and_then(|s| s.get(id))
}

fn opt_str(v: Option<&Value>) -> Value {
    v.and_then(|v| v.as_str()).map_or(Value::Null, |s| json!(s))
}

/// `talentPositions` as compiled: name and the four role groups.
pub(crate) fn talent_positions(raw: Option<&Value>) -> Option<Value> {
    let o = raw?.as_object()?;
    let mut out = Map::new();
    for (id, p) in o {
        if id.starts_with('_') || !p.is_object() { continue; }
        let role = |r: &str| p.get(r).filter(|v| v.as_str().map_or(false, |s| !s.is_empty())).or_else(|| p.get("roles").and_then(|x| x.get(r)).filter(|v| v.as_str().map_or(false, |s| !s.is_empty()))).cloned().unwrap_or(Value::Null);
        out.insert(id.clone(), json!({
            "name": p.get("name").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).unwrap_or(id),
            "key": role("key"), "fill": role("fill"), "back": role("back"), "side": role("side"),
        }));
    }
    Some(Value::Object(out))
}

pub(crate) fn compile_talent(doc: &Value) -> Value {
    let roles = ["key", "fill", "back", "side"];
    let mut out = Map::new();
    let Some(sect) = doc.get("talent").and_then(|v| v.as_object()) else { return json!({}) };
    for (id, p) in sect {
        if id.starts_with('_') || !p.is_object() { continue; }
        let numf = |v: &Value| -> Option<f64> { match v { Value::Number(n) => n.as_f64(), Value::String(s) if !s.is_empty() => s.parse().ok(), _ => None } };
        let mut trims = Map::new();
        for r in roles { if let Some(n) = p.get("trims").and_then(|t| t.get(r)).and_then(numf) { trims.insert(r.into(), json!(n)); } }
        let mut overrides = Map::new();
        if let Some(o) = p.get("overrides").and_then(|v| v.as_object()) {
            for (pos, ov) in o {
                let mut row = Map::new();
                for r in roles { if let Some(n) = ov.get(r).and_then(numf) { row.insert(r.into(), json!(n)); } }
                if !row.is_empty() { overrides.insert(pos.clone(), Value::Object(row)); }
            }
        }
        let s = |k: &str| p.get(k).and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map_or(Value::Null, |s| json!(s));
        out.insert(id.clone(), json!({
            "name": p.get("name").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).unwrap_or(id),
            "short": s("short"),
            "tags": p.get("tags").and_then(|v| v.as_array()).map(|a| a.iter().map(|t| json!(t.as_str().map(String::from).unwrap_or_else(|| t.to_string()))).collect::<Vec<_>>()).unwrap_or_default(),
            "archived": p.get("archived").map_or(false, |v| v.as_bool().unwrap_or(!v.is_null())),
            "rundown": s("rundown"),
            "cct": p.get("cct").and_then(numf),
            "trims": trims, "overrides": overrides, "more": s("more"),
        }));
    }
    Value::Object(out)
}

/// The show summary (`GET /api/look` → `show`, and the WebSocket `show` message).
pub fn show_summary(eng: &LookEngine, doc: &Value, show_seq: u64, warnings: &[String]) -> Value {
    let s: &Show = &eng.show;
    let live = live_fixtures(doc);
    let profile_name = |p: &str| doc.get("profiles").and_then(|x| x.get(p)).and_then(|x| x.get("name")).and_then(|v| v.as_str()).filter(|s| !s.is_empty()).unwrap_or(p).to_string();

    let spaces: Vec<Value> = s.spaces.values().map(|S| {
        let universes: Map<String, Value> = S.universes.iter().map(|(n, u)| (n.to_string(), json!({ "priority": u.priority }))).collect();
        let raw = d(doc, "spaces", &S.id);
        let mut o = json!({
            "id": S.id, "name": S.name, "universes": universes, "sync": S.sync, "fade": timing_json(&S.fade),
            "manualOnTake": S.manual_on_take, "tsl": raw.and_then(|r| r.get("tsl")).filter(|t| t.is_object()).cloned().unwrap_or(Value::Null),
            "fixtures": S.fixtures, "homePalette": S.home_palette, "hasSafe": !S.safe.is_empty(),
        });
        if let Some(tp) = talent_positions(raw.and_then(|r| r.get("talentPositions"))) {
            o.as_object_mut().unwrap().insert("talentPositions".into(), tp);
        }
        o
    }).collect();

    let mut fixtures = Map::new();
    for (id, F) in &s.fixtures {
        let params = mode_params_ordered(&F.mode);
        let mut o = json!({
            "label": F.label, "space": F.space, "universe": F.universe, "address": F.address, "footprint": F.mode.footprint,
            "profile": F.profile, "type": profile_name(&F.profile), "params": params,
        });
        let m = o.as_object_mut().unwrap();
        if live.contains(id) { m.insert("live".into(), json!(true)); }
        if let Some((x, y)) = F.map { m.insert("map".into(), json!({ "x": x, "y": y })); }
        if !F.trim.is_empty() {
            let mut keys: Vec<_> = F.trim.keys().collect();
            keys.sort();
            m.insert("trim".into(), Value::Object(keys.into_iter().map(|k| (k.clone(), json!(F.trim[k]))).collect()));
        }
        let mut ranges = Map::new();
        for p in &params {
            let mut rs: Vec<[f64; 2]> = F.mode.slots.iter().filter(|sl| &sl.param == p && sl.fixed.is_none()).map(|sl| [sl.min, sl.max]).collect();
            if p == "cct" {
                if let Some(b) = &F.mode.bicolour { rs.push([b.warm.min(b.cool), b.warm.max(b.cool)]); }
            }
            if rs.is_empty() { continue; }
            let (lo, hi) = range_of(p);
            let min = rs.iter().fold(lo, |a, r| a.max(r[0]));
            let max = rs.iter().fold(hi, |a, r| a.min(r[1]));
            ranges.insert(p.clone(), json!([min, max]));
        }
        m.insert("ranges".into(), Value::Object(ranges));
        fixtures.insert(id.clone(), o);
    }

    let groups: Map<String, Value> = s.groups.iter().map(|(id, g)| (id.clone(), json!({ "name": g.name, "number": g.number, "members": g.members }))).collect();

    let preset_colour = |pid: &str| -> Option<String> {
        let raw = d(doc, "presets", pid)?;
        if raw.get("palette").and_then(|v| v.as_str()) != Some("color") { return None; }
        let P = s.presets.get(pid)?;
        for vals in P.values.values() {
            let c = swatch(Some(&vals.iter().map(|(k, v)| (k.clone(), *v)).collect())).1;
            if !c.is_empty() { return Some(c); }
        }
        None
    };
    let presets: Map<String, Value> = s.presets.iter().map(|(id, P)| {
        let raw = d(doc, "presets", id);
        let mut o = json!({ "name": P.name, "number": raw.and_then(|r| r.get("number")).cloned().unwrap_or(Value::Null), "palette": opt_str(raw.and_then(|r| r.get("palette"))) });
        let m = o.as_object_mut().unwrap();
        if let Some(g) = raw.and_then(|r| r.get("gel")).and_then(|v| v.as_str()) { m.insert("gel".into(), json!(g.chars().take(40).collect::<String>())); }
        if let Some(c) = preset_colour(id) { m.insert("colour".into(), json!(c)); }
        (id.clone(), o)
    }).collect();

    let looks: Map<String, Value> = s.looks.iter().map(|(id, L)| {
        let raw = d(doc, "looks", id);
        let mut o = json!({ "name": L.name, "space": L.space, "tags": L.tags, "number": raw.and_then(|r| r.get("number")).cloned().unwrap_or(Value::Null) });
        if raw.and_then(|r| r.get("archived")).and_then(|v| v.as_bool()) == Some(true) { o["archived"] = json!(true); }
        (id.clone(), o)
    }).collect();

    let overlays: Map<String, Value> = s.overlays.iter().map(|(id, O)| {
        let raw = d(doc, "overlays", id);
        let hit = O.hit.as_ref().map(|h| json!({ "hold": h.hold, "retrigger": h.retrigger })).unwrap_or(Value::Null);
        (id.clone(), json!({ "name": O.name, "space": O.space, "number": raw.and_then(|r| r.get("number")).cloned().unwrap_or(Value::Null),
            "hit": hit, "exclusive": O.exclusive, "merge": O.merge, "priority": O.priority }))
    }).collect();

    let fx: Map<String, Value> = s.fx.iter().map(|(id, X)| (id.clone(), json!({
        "name": X.name, "space": X.space, "number": X.number, "type": X.type_, "exclusive": X.exclusive, "stopOnTake": X.stop_on_take, "param": X.param,
    }))).collect();

    let recipes: Map<String, Value> = s.effects_bus.recipes.iter().map(|(id, R)| (id.clone(), json!({
        "name": R.fx.name, "space": R.fx.space, "kind": R.kind, "type": R.fx.type_, "exclusive": R.fx.exclusive, "param": R.fx.param,
    }))).collect();

    let decks: Map<String, Value> = doc.get("decks").and_then(|v| v.as_object()).map(|o| o.iter().filter(|(k, v)| !k.starts_with('_') && v.is_object()).map(|(id, D)| (id.clone(), json!({
        "name": D.get("name").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).unwrap_or(id), "model": D.get("model").cloned().unwrap_or(Value::Null),
        "pages": D.get("pages").and_then(|v| v.as_array()).map_or(0, |a| a.len()),
    }))).collect()).unwrap_or_default();

    let mut gamuts = Map::new();
    for F in s.fixtures.values() {
        if gamuts.contains_key(&F.profile) { continue; }
        let g = gamut_of(Some(&F.mode));
        gamuts.insert(F.profile.clone(), json!({ "kind": g.kind, "cct": g.cct, "tint": g.tint, "emitters": g.emitters, "name": profile_name(&F.profile) }));
    }

    json!({
        "name": s.name, "seq": show_seq, "warnings": warnings, "firstStart": false, "strobe": s.output.strobe,
        "spaces": spaces, "fixtures": fixtures, "groups": groups, "presets": presets, "looks": looks, "overlays": overlays, "fx": fx,
        "effectsBus": { "recipes": recipes },
        "talent": compile_talent(doc), "decks": decks,
        "triggers": triggers(doc),
        "gamuts": gamuts,
    })
}

/// `triggers` as compiled: three sections, each key → command.
fn triggers(doc: &Value) -> Value {
    let mut out = Map::new();
    for sect in ["gpi", "rosstalk", "closures"] {
        out.insert(sect.into(), doc.get("triggers").and_then(|t| t.get(sect)).filter(|v| v.is_object()).cloned().unwrap_or(json!({})));
    }
    Value::Object(out)
}

/// What the output banner needs from the sender.
#[derive(Clone, Default)]
pub struct OutInfo {
    pub enabled: bool,
    pub hold: bool,
    pub killed: bool,
    /// When the last frame went out, and each universe's priorities.
    pub last_send: Option<super::sacn::LastSend>,
    /// OUTPUTS mode (on, backup, off); empty is on.
    pub mode: String,
    /// OUTPUTS kill `{how, at, by}`.
    pub kill: Option<Value>,
    /// The other console that backs QLX up `{name, priority}`.
    pub other: Option<Value>,
    /// The pair's status (`paired: false` when running alone).
    pub pair: Option<Value>,
}

const SEND_STALE_MS: f64 = 1500.0;

fn range(list: &[i64]) -> String {
    let mut v: Vec<i64> = list.to_vec();
    v.sort();
    v.dedup();
    match (v.first(), v.last()) {
        (Some(a), Some(b)) if a == b => a.to_string(),
        (Some(a), Some(b)) => format!("{a}-{b}"),
        _ => "\u{2014}".into(),
    }
}

/// The banner (Node `outputStatus`, unpaired). Every field comes from what this copy does now.
pub fn output_status(show: &Show, o: &OutInfo, self_url: Option<&str>) -> Value {
    use super::sacn::Sent;
    let now = now_ms();
    let fresh = o.last_send.as_ref().map_or(false, |l| now - l.at <= SEND_STALE_MS);
    let ls = o.last_send.as_ref().filter(|_| fresh);
    let sent: Vec<u16> = ls.map_or(vec![], |l| l.universes.keys().copied().collect());
    let pris: Vec<i64> = ls.map_or(vec![], |l| l.universes.values().flatten().filter_map(|s| if let Sent::Pri(p) = s { Some(*p) } else { None }).collect());
    let artnet = ls.map_or(false, |l| l.universes.values().flatten().any(|s| *s == Sent::Art));
    let pair = o.pair.clone().unwrap_or(json!({ "paired": false }));
    let kill_how = o.kill.as_ref().and_then(|k| k["how"].as_str());
    let (state, reason) = if o.kill.is_some() { ("off", format!("KILLED \u{b7} {}", if kill_how == Some("terminate") { "TERMINATED" } else { "STOPPED" })) }
        else if !o.enabled { ("off", "SACN OUT DISABLED".to_string()) }
        else if o.mode == "off" { ("off", "MODE OFF".to_string()) }
        else if o.hold { ("off", "SYNCING \u{b7} HELD".to_string()) }
        else if ls.is_none() || sent.is_empty() { ("off", "NOTHING SENT".to_string()) }
        else if ls.map_or(0, |l| l.offset) > 0 { ("standby", if pair["paired"] == true && pair["role"] == "follower" { format!("\u{2212}{} BELOW SHOW", ls.map_or(0, |l| l.offset)) } else { "MODE BACKUP".to_string() }) }
        else { ("live", String::new()) };
    let label = match state { "live" => "LIVE", "standby" => "STANDBY", _ => "OUTPUT OFF" };
    // Primary / secondary. Paired: the leader is primary.
    let (mut primary, mut secondary) = (Value::Null, Value::Null);
    if pair["paired"] == true {
        let peer_node = pair["peer"]["node"].as_str().map(String::from).unwrap_or_else(|| if pair["node"] == "A" { "B".into() } else { "A".into() });
        let peer_url = pair["peerUrl"].as_str().unwrap_or("").trim_start_matches("http://").trim_start_matches("https://").trim_end_matches('/').to_string();
        let me = json!({ "node": pair["node"], "self": true, "url": self_url, "ok": true });
        let peer = json!({ "node": peer_node, "self": false, "url": if peer_url.is_empty() { Value::Null } else { json!(peer_url) }, "ok": pair["peer"]["ok"] == true });
        if pair["role"] == "leader" { primary = me; secondary = peer; }
        else if pair["peer"]["role"] == "leader" && pair["peer"]["ok"] == true { primary = peer; secondary = me; }
        else { secondary = me; }
    }
    let universes = if sent.is_empty() { universes_text(show) } else { universes_list(&sent) };
    json!({
        "state": state, "label": label, "reason": reason, "paired": pair["paired"] == true, "node": if pair["paired"] == true { pair["node"].clone() } else { Value::Null }, "role": if pair["paired"] == true { pair["role"].clone() } else { Value::Null },
        "primary": primary, "secondary": secondary, "backup": o.other.as_ref().map(|x| json!({ "name": x["name"], "priority": x["priority"] })), "other": o.other,
        "priority": if pris.is_empty() { Value::Null } else { json!(range(&pris)) }, "artnet": artnet,
        "universes": universes, "sentUniverses": sent,
        "control": if state == "off" { Value::Null } else { json!({ "text": "QLX", "kind": "self" }) },
        "kill": o.kill, "warnings": pair_warnings(&pair), "health": super::pair_health::health_json(&pair),
    })
}

fn pair_warnings(pair: &Value) -> Vec<String> {
    let (_, text, alert) = super::pair_health::pair_health(pair);
    if alert { vec![format!("PAIR: {text}")] } else { vec![] }
}

/// Runtime state (`GET /api/look` → `state`, and the WebSocket `state` message).
pub fn runtime_state(eng: &LookEngine, show_seq: u64, saved: &Value, out: &OutInfo) -> Value {
    let mut spaces = Map::new();
    for (id, mut st) in eng.status(None) {
        let rt = eng.rt_ref(&id);
        if let Some(o) = st.as_object_mut() {
            if let Some(back) = rt.and_then(|r| r.prev.clone()) { o.insert("back".into(), json!(back)); }
        }
        spaces.insert(id, st);
    }
    json!({
        "seq": eng.runtime.seq, "showSeq": show_seq, "spaces": spaces, "saved": saved,
        "pair": out.pair.clone().unwrap_or(json!({ "paired": false, "node": "A", "role": null, "enabled": false })),
        "output": output_status(&eng.show, out, None),
    })
}

fn universes_list(u: &[u16]) -> String {
    let mut u = u.to_vec();
    u.sort();
    u.dedup();
    let mut out = Vec::new();
    let mut i = 0;
    while i < u.len() {
        let mut j = i;
        while j + 1 < u.len() && u[j + 1] == u[j] + 1 { j += 1; }
        out.push(if j > i { format!("{}-{}", u[i], u[j]) } else { u[i].to_string() });
        i = j + 1;
    }
    out.join(",")
}

/// `[1,2,3,4,9]` → `"1-4,9"` (Node `universesText`).
fn universes_text(show: &Show) -> String {
    let u: Vec<u16> = show.spaces.values().flat_map(|s| s.universes.keys().copied()).collect();
    universes_list(&u)
}
