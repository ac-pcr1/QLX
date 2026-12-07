//! Core engine: looks, fades, on-air lockout, work light (panic), timed shutoff, rooftop sensor,
//! green screen trims, color temperature, versioned looks with rollback, chases (the main studio's hits),
//! and whole-state snapshots for the peer copy. A line-for-line port of src/engine.js.
use crate::config::{ChaseDef, Config, Controller, Fade, GroupCfg, LookDef, SpaceCfg, LOOK_PRIORITY_DEFAULT};
pub const SUB_PRIORITY_DEFAULT: i64 = 8;
use crate::util::{clamp, iso, js_round, num, round1, truthy};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

mod cuelists;
pub use cuelists::{Cue, CueList, ListRt, Touch};

pub const SOURCES_ALLOWED_ON_AIR: [&str; 7] = ["rosstalk", "gpi", "cc", "closure", "rundown", "shutoff", "system"];
pub type Frames = BTreeMap<u16, Vec<f32>>;
pub type Frames64 = BTreeMap<u16, Vec<f64>>;
pub type Clock = Box<dyn Fn() -> f64 + Send>;

/// DMX addresses with levels, as Node's parseAddressList: {"1/41": 85} or "1/1, 1/1-24, 2/5@40" (bare = 100%).
pub fn parse_address_list(spec: &Value) -> Result<IndexMap<String, f64>, String> {
    let mut out = IndexMap::new();
    let r1 = |v: f64| (v * 10.0).round() / 10.0;
    if let Some(m) = spec.as_object() {
        for (k, v) in m {
            let p: Vec<&str> = k.split('/').collect();
            let (u, c) = match (p.first().and_then(|x| x.parse::<u32>().ok()), p.get(1).and_then(|x| x.parse::<u32>().ok())) { (Some(u), Some(c)) if p.len() == 2 => (u, c), _ => return Err(format!("Bad address {k}")) };
            if u < 1 || c < 1 || c > 512 { return Err(format!("Bad address {k}")); }
            let pct = v.as_f64().or_else(|| v.as_str().and_then(|x| x.trim().parse().ok())).unwrap_or(f64::NAN);
            if !(0.0..=100.0).contains(&pct) { return Err(format!("Level for {k} is 0 to 100")); }
            out.insert(format!("{u}/{c}"), r1(pct));
        }
    } else {
        let text = spec.as_str().map(String::from).unwrap_or_default();
        for part in text.split(',').map(|x| x.trim()).filter(|x| !x.is_empty()) {
            let bad = || format!("Bad address {part}. Use 1/1, 1/1-24 or 2/5@40");
            let (addr, pct) = match part.split_once('@') { Some((a, l)) => (a, l.parse::<f64>().map_err(|_| bad())?), None => (part, 100.0) };
            let (u, rest) = addr.split_once('/').ok_or_else(bad)?;
            let u: u32 = u.parse().map_err(|_| bad())?;
            let (a, b) = match rest.split_once('-') { Some((a, b)) => (a.parse::<u32>().map_err(|_| bad())?, b.parse::<u32>().map_err(|_| bad())?), None => { let a = rest.parse::<u32>().map_err(|_| bad())?; (a, a) } };
            if u < 1 || a < 1 || b > 512 || b < a || !(0.0..=100.0).contains(&pct) { return Err(format!("Bad address {part}")); }
            for c in a..=b { out.insert(format!("{u}/{c}"), r1(pct)); }
        }
    }
    if out.is_empty() { return Err("Name at least one address".into()); }
    Ok(out)
}
/// Fixture channels, as Node's parseFixtureChannels: "101-110, 205@40" or {"101": 100}. A bare channel is 100%.
pub fn parse_fixture_channels(spec: &Value) -> Result<IndexMap<String, f64>, String> {
    let mut out = IndexMap::new();
    let mut put = |c: i64, pct: f64| -> Result<(), String> {
        if c < 1 || c > 99999 { return Err(format!("Bad channel {c}")); }
        if !(0.0..=100.0).contains(&pct) { return Err(format!("Level for channel {c} is 0 to 100")); }
        out.insert(c.to_string(), (pct * 10.0).round() / 10.0); Ok(())
    };
    if let Some(m) = spec.as_object() {
        for (k, v) in m { put(k.parse().map_err(|_| format!("Bad channel {k}"))?, v.as_f64().or_else(|| v.as_str().and_then(|x| x.parse().ok())).unwrap_or(f64::NAN))?; }
    } else {
        let text = match spec { Value::String(x) => x.clone(), Value::Number(n) => n.to_string(), _ => String::new() };
        for part in text.split(',').map(|x| x.trim()).filter(|x| !x.is_empty()) {
            let bad = || format!("Bad channel {part}. Use 101, 101-110 or 205@40");
            let (rng, pct) = match part.split_once('@') { Some((a, l)) => (a, l.parse::<f64>().map_err(|_| bad())?), None => (part, 100.0) };
            let (a, b) = match rng.split_once('-') { Some((a, b)) => (a.parse::<i64>().map_err(|_| bad())?, b.parse::<i64>().map_err(|_| bad())?), None => { let a = rng.parse::<i64>().map_err(|_| bad())?; (a, a) } };
            if b < a || b - a > 5000 { return Err(format!("Bad channel {part}")); }
            for c in a..=b { put(c, pct)?; }
        }
    }
    drop(put);
    if out.is_empty() { return Err("Name at least one channel".into()); }
    Ok(out)
}
pub fn parse_channels(spec: &Value) -> Result<Vec<u16>, String> {
    match spec {
        Value::Array(a) => {
            let mut out = vec![];
            for x in a { out.extend(parse_channels(x)?); }
            Ok(out)
        }
        Value::Number(n) => {
            let c = n.as_f64().unwrap_or(0.0);
            if !(1.0..=512.0).contains(&c) { return Err(format!("Channel out of range: {}", c)); }
            Ok(vec![c as u16])
        }
        Value::String(s) => parse_channel_str(s),
        _ => Err(format!("Bad channel list: {}", spec)),
    }
}
pub fn parse_channel_str(s: &str) -> Result<Vec<u16>, String> {
    let mut out = vec![];
    for part in s.split(',') {
        let p = part.trim();
        let (range, step) = match p.split_once('/') { Some((r, st)) => (r, Some(st)), None => (p, None) };
        let (a, b) = match range.split_once('-') { Some((a, b)) => (a, Some(b)), None => (range, None) };
        let pa = |x: &str| -> Result<i64, String> {
            if x.is_empty() || !x.bytes().all(|c| c.is_ascii_digit()) { return Err(format!("Bad channel list: {}", part)); }
            x.parse::<i64>().map_err(|_| format!("Bad channel list: {}", part))
        };
        let a = pa(a)?;
        let b = match b { Some(b) => pa(b)?, None => a };
        let step = match step { Some(s) => pa(s)?, None => 1 };
        if step < 1 { return Err(format!("Bad channel list: {}", part)); }
        let mut c = a;
        while c <= b {
            if !(1..=512).contains(&c) { return Err(format!("Channel out of range: {}", c)); }
            out.push(c as u16);
            c += step;
        }
    }
    Ok(out)
}

/// Piecewise-linear on log10(lux + 1), so dusk and night get most of the resolution.
pub fn lux_to_level(curve: &[(f64, f64)], lux: f64) -> f64 {
    let x = (lux.max(0.0) + 1.0).log10();
    let pts: Vec<(f64, f64)> = curve.iter().map(|(l, v)| ((l + 1.0).log10(), *v)).collect();
    if pts.is_empty() { return 0.0; }
    if x <= pts[0].0 { return pts[0].1; }
    for i in 1..pts.len() {
        if x <= pts[i].0 {
            let (x0, y0) = pts[i - 1];
            let (x1, y1) = pts[i];
            return y0 + (y1 - y0) * (x - x0) / (x1 - x0);
        }
    }
    pts[pts.len() - 1].1
}

#[derive(Debug, Clone)]
pub struct Group { pub u: u16, pub ch: Vec<u16> }

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Sensor {
    pub auto: bool,
    pub lux: Option<f64>,
    pub smooth: Option<f64>,
    pub hold: bool,
    pub trim: f64,
    pub floor: f64,
    pub ceiling: f64,
    pub level: Option<f64>,
    pub applied: Option<f64>,
}

#[derive(Debug, Clone)]
pub struct Chase {
    pub name: String,
    pub step: usize,
    pub step_at: f64,
    pub started_at: f64,
    pub ends_at: Option<f64>,
    pub looped: bool,
    pub prev_look: Option<String>,
    pub source: String,
    pub by: String,
}

pub struct Space {
    pub cfg: SpaceCfg,
    pub id: String,
    pub groups: IndexMap<String, Group>,
    pub universes: Vec<u16>,
    pub chases: IndexMap<String, ChaseDef>,
    pub look: Option<String>,
    pub on_air: bool,
    pub panic: bool,
    pub linked_to: Option<String>,
    pub cur: Frames,
    pub from: Frames,
    pub target: Frames,
    pub fade_start: f64,
    pub fade_ms: f64,
    /// per-direction times (ms): each address fades on UP or DOWN by its own direction
    pub fade_up: f64,
    pub fade_down: f64,
    pub delay_up: f64,
    pub delay_down: f64,
    pub fading: bool,
    /// per-address fades: start (ms), up and down times and delays (ms), and the cue list that started it (tag)
    pub fs: Frames64, pub fu: Frames64, pub fd: Frames64, pub fdu: Frames64, pub fdd: Frames64,
    pub ft: BTreeMap<u16, Vec<u16>>,
    pub fade_end: f64,
    /// stack look -> take order, merged against cue lists
    pub taken_at: std::collections::HashMap<String, u64>,
    /// cue list id -> playback
    pub lists: IndexMap<String, ListRt>,
    /// fade tag n -> cue list id (0 = not a list)
    pub tags: Vec<String>,
    /// fade tags a HOLD froze
    pub frozen: std::collections::HashSet<u16>,
    pub trims: IndexMap<String, f64>,
    pub cct: Option<f64>,
    pub sensor: Option<Sensor>,
    pub last_activity: f64,
    pub shutoff_warned: bool,
    pub chase: Option<Chase>,
    /// a look being edited, shown live in place of the look
    pub preview: Option<LookDef>,
    /// ltp spaces: looks in the order fired
    pub stack: Vec<String>,
    /// on-air edit lock: look name -> version still on output until the look is fired again
    pub held: IndexMap<String, u32>,
    /// MANUAL (stack level 5): "u/ch" -> percent, over looks, FX and subs
    pub manual: IndexMap<String, f64>,
    /// PARK (stack level 6): "u/ch" -> percent, over manual; survives TAKE and CLEAR MANUAL
    pub park: IndexMap<String, f64>,
    /// submaster faders (stack level 4): id -> 0-100. The recorded contents live in rig_state._subs.
    pub sub_level: IndexMap<String, f64>,
    /// running sub fades: id -> (from, to, start ms, duration ms)
    pub sub_fade: IndexMap<String, (f64, f64, f64, f64)>,
    /// output ramp state: (last output time, address -> last shaped 0..1)
    pub ramp: std::sync::Mutex<(std::collections::HashMap<u16, f64>, std::collections::HashMap<(u16, usize), f64>)>,
    /// fixtures, profiles and palettes (station file, or rig.json once edited on the Node build's Setup screens)
    pub rig: crate::rig::Rig,
    /// each group's fixtures (indexes into rig.fixtures), for palette references
    pub group_fx: std::collections::HashMap<String, Vec<usize>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Version { pub v: u32, pub at: String, pub by: String, #[serde(default)] pub note: String, pub def: LookDef }
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LookRec { pub current: u32, pub versions: Vec<Version> }
pub type Looks = IndexMap<String, IndexMap<String, LookRec>>;

/// Who asked, from where, and whether an on-air override was confirmed.
#[derive(Debug, Clone)]
pub struct Opts { pub source: String, pub by: String, pub override_: bool }
impl Opts {
    pub fn new(source: &str) -> Self { Opts { source: source.into(), by: source.into(), override_: false } }
    pub fn by(source: &str, by: &str) -> Self { Opts { source: source.into(), by: by.into(), override_: false } }
    pub fn with_override(mut self, o: bool) -> Self { self.override_ = o; self }
}

#[derive(Debug, Clone, Default)]
pub struct SensorMode { pub auto: Option<bool>, pub hold: Option<bool>, pub trim: Option<f64>, pub floor: Option<f64>, pub ceiling: Option<f64> }

pub struct OutUniverse { pub data: [u8; 512], pub priority: u8 }

pub type R = Result<Value, String>;

pub struct Engine {
    pub ctl: Controller,
    /// Product name, short name, colour and logo URL, from the station profile (logo set by the server when it serves one).
    pub product: Value,
    pub now: Clock,
    /// 'leader' sends at the space priority, 'follower' at the backup priority, 'syncing' sends nothing.
    pub output_role: String,
    /// sACN out mode BACKUP (Config, per machine): a standby PC sends at the backup priority even when it leads.
    pub sacn_backup: bool,
    /// a follower mirrors the leader: no sensor, shutoff or hit-timer decisions of its own
    pub passive: bool,
    pub looks_tag: String,
    pub spaces: IndexMap<String, Space>,
    pub looks: Looks,
    /// new log entries; the owner drains them (file, WebSocket, recent list)
    pub logs: Vec<Value>,
    /// something changed that the panel should see
    pub changed: bool,
    /// saved looks changed and should be written to looks.json
    pub looks_dirty: bool,
    /// station profile: {id, name}, the panel layout, and warnings from checking the station file
    pub station: (String, String),
    pub panel: Value,
    pub warnings: Vec<String>,
    /// shared rundown: None rows = the Studio's dayparts
    pub rundown_rows: Option<Vec<(String, String)>>,
    pub rundown_next: usize,
    /// rig edits made on the Node build's Setup screens ({space: {fixtures, fixtureTypes, groups, palettes, at, by}}),
    /// kept and passed on to the peer copy as the Node build does; empty = every space as its station file
    pub rig_state: Map<String, Value>,
    /// each space's station-file entry, to go back to when an edit is reset
    pub station_rig: std::collections::HashMap<String, Value>,
    /// rig_state changed and should be written to rig.json
    pub rig_dirty: bool,
    /// Extra fixture profiles offered on the Patch screen (config/fixtures and the station's fixtures folder).
    pub library: Map<String, Value>,
    /// Rig changes not yet told to the panels: the space id, or null for the whole rig (the server drains these).
    pub rig_notes: Vec<Value>,
    /// The last 300 triggers (RossTalk, closures, Companion, panel) and what each one fired.
    pub trigger_log: Vec<Value>,
    /// Log lines caught while a trigger runs, so they can be tied to the input that caused them.
    cap: Option<Vec<Value>>,
    last_tick: f64,
    /// cue lists per space (cuelists.json): list id -> list
    pub cue_lists: IndexMap<String, IndexMap<String, CueList>>,
    /// cue lists changed and should be written to cuelists.json
    pub lists_dirty: bool,
    /// take order for looks pushed on the stack and cue lists
    pub seq: u64,
}

fn buf(universes: &[u16]) -> Frames { universes.iter().map(|u| (*u, vec![0f32; 512])).collect() }

impl Engine {
    pub fn new(config: &Config, now: Clock, looks_state: Option<&Value>) -> Result<Engine, String> {
        // Station profile: checked before anything runs.
        let chk = crate::station::check(&config.raw);
        if !chk.errors.is_empty() {
            let n = chk.errors.len();
            return Err(format!("Station file has {} problem{}:\n  {}", n, if n > 1 { "s" } else { "" }, chk.errors.join("\n  ")));
        }
        let mut e = Engine {
            ctl: config.controller.clone(), now, output_role: "leader".into(), sacn_backup: false, passive: false, looks_tag: String::new(),
            spaces: IndexMap::new(), looks: IndexMap::new(), logs: vec![], changed: true, looks_dirty: false,
            station: crate::station::station_of(&config.raw), panel: crate::station::resolve_panel(&config.raw), warnings: chk.warnings,
            product: { let mut p = crate::station::product_of(&config.raw); p["logo"] = Value::Null; p },
            rundown_rows: None, rundown_next: 0,
            rig_state: Map::new(), station_rig: std::collections::HashMap::new(), rig_dirty: false, library: Map::new(), rig_notes: vec![],
            trigger_log: vec![], cap: None,
            last_tick: 0.0,
            cue_lists: IndexMap::new(), lists_dirty: false, seq: 0,
        };
        for cfg in &config.spaces {
            let saved: IndexMap<String, LookRec> = looks_state
                .and_then(|v| v.get(&cfg.id))
                .and_then(|v| serde_json::from_value(v.clone()).ok())
                .unwrap_or_default();
            let raw = config.raw["spaces"].as_array().and_then(|a| a.iter().find(|s| s["id"] == json!(cfg.id))).cloned().unwrap_or(json!({}));
            e.station_rig.insert(cfg.id.clone(), raw.clone());
            e.add_space(cfg.clone(), saved, &raw)?;
            e.rebuild_space(&cfg.id);
        }
        e.update_looks_tag();
        e.last_tick = (e.now)();
        Ok(e)
    }

    fn add_space(&mut self, cfg: SpaceCfg, saved: IndexMap<String, LookRec>, raw: &Value) -> Result<(), String> {
        let mut groups = IndexMap::new();
        let mut universes: Vec<u16> = vec![];
        for (g, def) in &cfg.groups {
            // A group may name its own universe; otherwise it uses the space's "universe".
            let uv = def.u.as_ref().or(cfg.universe.as_ref()).map(crate::util::to_num).unwrap_or(f64::NAN);
            if !(uv.fract() == 0.0 && (1.0..=63999.0).contains(&uv)) {
                return Err(format!("Space {}, group {}: no valid universe (set \"u\" on the group or \"universe\" on the space)", cfg.id, g));
            }
            let u = uv as u16;
            groups.insert(g.clone(), Group { u, ch: parse_channels(&def.ch)? });
            if !universes.contains(&u) { universes.push(u); }
        }
        let mut chases = IndexMap::new();
        for (name, v) in &cfg.chases {
            if v.get("steps").is_some() {
                let d: ChaseDef = serde_json::from_value(v.clone()).map_err(|e| format!("Chase {}: {}", name, e))?;
                chases.insert(name.clone(), d);
            }
        }
        let now = (self.now)();
        let rig = crate::rig::Rig::from_value(raw);
        let group_fx = groups.iter().map(|(g, d): (&String, &Group)| (g.clone(), rig.group_fixtures(d.u, &d.ch))).collect();
        let s = Space {
            id: cfg.id.clone(), groups, universes: universes.clone(), chases,
            look: None, on_air: false, panic: false, linked_to: None,
            cur: buf(&universes), from: buf(&universes), target: buf(&universes), fade_start: 0.0, fade_ms: 0.0, fade_up: 0.0, fade_down: 0.0, delay_up: 0.0, delay_down: 0.0, fading: false,
            fs: BTreeMap::new(), fu: BTreeMap::new(), fd: BTreeMap::new(), fdu: BTreeMap::new(), fdd: BTreeMap::new(), ft: BTreeMap::new(), fade_end: 0.0,
            taken_at: Default::default(), lists: IndexMap::new(), tags: vec![String::new()], frozen: Default::default(),
            trims: cfg.trims.as_ref().map(|t| t.keys().map(|k| (k.clone(), 0.0)).collect()).unwrap_or_default(),
            cct: cfg.cct.as_ref().map(|c| c.default),
            sensor: cfg.sensor.as_ref().map(|sc| Sensor { floor: sc.floor.unwrap_or(0.0), ceiling: sc.ceiling.unwrap_or(100.0), ..Default::default() }),
            last_activity: now, shutoff_warned: false, chase: None, preview: None, stack: vec![], held: IndexMap::new(), manual: IndexMap::new(), park: IndexMap::new(), sub_level: IndexMap::new(), sub_fade: IndexMap::new(), ramp: Default::default(),
            rig, group_fx,
            cfg,
        };
        let mut looks = IndexMap::new();
        for (name, def) in &s.cfg.looks {
            let rec = saved.get(name).cloned().unwrap_or_else(|| LookRec {
                current: 1,
                versions: vec![Version { v: 1, at: iso(now), by: "config".into(), note: "From config".into(), def: def.clone() }],
            });
            looks.insert(name.clone(), rec);
        }
        for (name, rec) in saved { if !looks.contains_key(&name) { looks.insert(name, rec); } }
        self.looks.insert(s.id.clone(), looks);
        self.spaces.insert(s.id.clone(), s);
        Ok(())
    }

    // ---------- helpers ----------
    pub fn now(&self) -> f64 { (self.now)() }
    /// Cue lists from cuelists.json ({space: {list: {...}}}), read once at start.
    pub fn load_lists(&mut self, v: &Value) {
        if let Ok(cl) = serde_json::from_value(v.clone()) { self.cue_lists = cl; self.update_looks_tag(); }
    }
    pub fn space(&self, id: &str) -> Result<&Space, String> { self.spaces.get(id).ok_or_else(|| format!("Unknown space: {}", id)) }
    fn space_mut(&mut self, id: &str) -> &mut Space { self.spaces.get_mut(id).expect("space") }
    pub fn look_def(&self, space: &str, name: &str) -> Option<&LookDef> {
        let rec = self.looks.get(space)?.get(name)?;
        rec.versions.iter().find(|v| v.v == rec.current).map(|v| &v.def)
    }
    /// The version a space is putting out: the saved one, unless an edit was saved while the space was on air.
    pub fn live_def(&self, s: &Space, name: &str) -> Option<&LookDef> {
        if let Some(v) = s.held.get(name) {
            if let Some(d) = self.looks.get(&s.id).and_then(|l| l.get(name)).and_then(|r| r.versions.iter().find(|x| x.v == *v)) { return Some(&d.def); }
        }
        self.look_def(&s.id, name)
    }
    pub fn chase_def(&self, space: &str, name: &str) -> Option<&ChaseDef> { self.spaces.get(space)?.chases.get(name) }
    pub fn update_looks_tag(&mut self) {
        // FNV-1a over the looks as JSON: only ever compared for equality.
        let mut s = serde_json::to_string(&self.looks).unwrap_or_default();
        if !self.rig_state.is_empty() { s += &serde_json::to_string(&self.rig_state).unwrap_or_default(); }
        if !self.cue_lists.is_empty() { s += &serde_json::to_string(&self.cue_lists).unwrap_or_default(); }
        let mut h: u32 = 0x811c9dc5;
        for b in s.bytes() { h ^= b as u32; h = h.wrapping_mul(0x01000193); }
        self.looks_tag = format!("{:08x}:{}", h, s.len());
    }
    pub fn log(&mut self, typ: &str, data: Value) -> Value {
        let mut m = Map::new();
        m.insert("t".into(), json!(iso(self.now())));
        m.insert("type".into(), json!(typ));
        if let Value::Object(d) = data { for (k, v) in d { m.insert(k, v); } }
        let v = Value::Object(m);
        if typ != "trigger" { if let Some(c) = self.cap.as_mut() { c.push(v.clone()); } }
        self.logs.push(v.clone());
        self.changed = true;
        v
    }
    fn touch_space(&mut self, id: &str) { let now = self.now(); let s = self.space_mut(id); s.last_activity = now; s.shutoff_warned = false; }
    fn allowed_on_air(source: &str) -> bool { SOURCES_ALLOWED_ON_AIR.contains(&source) }

    // ---------- rendering a look to channel levels (0-255) ----------
    fn render(&self, s: &Space, def: Option<&LookDef>, mods: bool) -> Frames {
        let mut out = buf(&s.universes);
        if let Some(d) = def { self.apply_def(s, d, &mut out, mods, true); }
        out
    }
    /// Write a look (or one chase step) into out. Only the groups and channels it names are touched.
    fn apply_def(&self, s: &Space, def: &LookDef, out: &mut Frames, mods: bool, cct: bool) -> bool {
        let mut any = false;
        for (g, pct) in &def.groups {
            let Some(grp) = s.groups.get(g) else { continue };
            let mult = if mods { s.trims.get(g).map(|t| (100.0 + t) / 100.0).unwrap_or(1.0) } else { 1.0 };
            let v = (clamp(pct * mult, 0.0, 100.0) * 2.55) as f32;
            if let Some(buf) = out.get_mut(&grp.u) { for c in &grp.ch { buf[*c as usize - 1] = v; } }
            if *pct > 0.0 { any = true; }
        }
        if let Some(chs) = &def.channels {
            for (key, pct) in chs {
                let mut it = key.split('/');
                let (Some(u), Some(c)) = (it.next().and_then(|x| x.parse::<u16>().ok()), it.next().and_then(|x| x.parse::<usize>().ok())) else { continue };
                if let Some(buf) = out.get_mut(&u) { if (1..=512).contains(&c) { buf[c - 1] = (clamp(*pct, 0.0, 100.0) * 2.55) as f32; } }
                if *pct > 0.0 { any = true; }
            }
        }
        if let Some(refs) = &def.palettes { if s.rig.apply_refs(refs, &s.group_fx, out) { any = true; } }
        // a cue list's state: (u*512 + i, DMX level), already rendered
        if let Some(raw) = &def.raw { for (k, v) in raw.iter() { if let Some(b) = out.get_mut(&((k / 512) as u16)) { b[(k % 512) as usize] = *v; } } }
        if mods && cct && any {
            if let (Some(cc), Some(k)) = (&s.cfg.cct, s.cct) {
                if let Some(grp) = s.groups.get(&cc.group) {
                    let f = clamp((k - cc.min) / (cc.max - cc.min), 0.0, 1.0);
                    if let Some(buf) = out.get_mut(&grp.u) { for c in &grp.ch { buf[*c as usize - 1] = (f * 255.0) as f32; } }
                }
            }
        }
        any
    }
    fn presets_by_level(&self, s: &Space) -> Vec<(String, LookDef)> {
        let mut ps: Vec<(String, LookDef)> = s.cfg.presets.clone().unwrap_or_default().into_iter()
            .filter_map(|n| self.look_def(&s.id, &n).cloned().map(|d| (n, d)))
            .filter(|(_, d)| d.level.is_some()).collect();
        ps.sort_by(|a, b| b.1.level.unwrap().partial_cmp(&a.1.level.unwrap()).unwrap_or(std::cmp::Ordering::Equal));
        ps
    }
    fn is_intensity(s: &Space, u: u16, i: usize) -> bool {
        match s.cfg.cct.as_ref().and_then(|c| s.groups.get(&c.group)) {
            Some(g) => !(g.u == u && g.ch.contains(&((i + 1) as u16))),
            None => true,
        }
    }
    /// Rooftop: blend between the two presets that bracket the wanted level.
    fn render_level(&self, s: &Space, level: f64) -> Frames {
        let ps = self.presets_by_level(s);
        if ps.is_empty() { return self.render(s, None, true); }
        let (mut hi, mut lo) = (&ps[0], &ps[ps.len() - 1]);
        for i in 0..ps.len() - 1 {
            let (a, b) = (ps[i].1.level.unwrap(), ps[i + 1].1.level.unwrap());
            if level <= a && level >= b { hi = &ps[i]; lo = &ps[i + 1]; break; }
        }
        let mut a = self.render(s, Some(&hi.1), true);
        let mut b = self.render(s, Some(&lo.1), true);
        let top = ps[0].1.level.unwrap();
        let bottom = ps[ps.len() - 1].1.level.unwrap();
        if level >= top {
            let k = level / top;
            for (u, arr) in a.iter_mut() { for i in 0..512 { if Self::is_intensity(s, *u, i) { arr[i] = ((arr[i] as f64) * k).min(255.0) as f32; } } }
            return a;
        }
        if level <= bottom {
            let k = level / bottom;
            for (u, arr) in b.iter_mut() { for i in 0..512 { if Self::is_intensity(s, *u, i) { arr[i] = ((arr[i] as f64) * k) as f32; } } }
            return b;
        }
        let (hl, ll) = (hi.1.level.unwrap(), lo.1.level.unwrap());
        let t = if hl == ll { 1.0 } else { (level - ll) / (hl - ll) };
        let mut out = buf(&s.universes);
        for (u, o) in out.iter_mut() {
            let (av, bv) = (&a[u], &b[u]);
            for i in 0..512 { o[i] = (bv[i] as f64 + (av[i] as f64 - bv[i] as f64) * t) as f32; }
        }
        out
    }
    /// Priority stack, bottom to top: looks, FX, manual, park, work-light hold, then the work light (panic).
    /// Panic is the last word: nothing below it (a manual or parked 0) may dim it.
    fn compute_target(&self, id: &str) -> Frames {
        let mut out = self.compute_target_raw(id);
        let s = &self.spaces[id];
        if s.panic { return out; }
        self.apply_subs(s, &mut out);
        for vals in [&s.manual, &s.park] {
            for (k, pct) in vals {
                let Some((u, c)) = k.split_once('/').and_then(|(u, c)| Some((u.parse::<u16>().ok()?, c.parse::<usize>().ok()?))) else { continue };
                if let Some(a) = out.get_mut(&u) { if c >= 1 && c <= 512 { a[c - 1] = (clamp(*pct, 0.0, 100.0) * 2.55) as f32; } }
            }
        }
        if let Some(g) = self.work_lights_held(s) {
            for c in &g.ch { if let Some(u) = out.get_mut(&g.u) { u[*c as usize - 1] = 0.0; } }
        }
        out
    }
    /// Work lights default to off in every look: a space with workLights {group, inLooks "off"} holds that
    /// group at zero unless the work light (panic) is on, or the look up (or previewed) is the work look or
    /// is marked workLights. Recorded levels stay as they are.
    fn work_lights_held<'a>(&self, s: &'a Space) -> Option<&'a Group> {
        let w = s.cfg.work_lights.as_ref()?;
        if w.in_looks.as_deref().unwrap_or("off") != "off" || s.panic { return None; }
        let g = s.groups.get(&w.group)?;
        if let Some(p) = &s.preview { return if p.work_lights == Some(true) { None } else { Some(g) }; }
        let wants = |n: &str| n == "work" || self.live_def(s, n).and_then(|d| d.work_lights) == Some(true);
        let up = if s.cfg.ltp { s.stack.iter().any(|n| wants(n)) } else { s.look.as_deref().map(wants).unwrap_or(false) };
        if up { None } else { Some(g) }
    }
    /// A look's levels as DMX, rendered on its own without touching output (the 3D model's look preview).
    /// A layered (ltp) look brings its "then" looks with it, as firing it would; work lights follow the hold.
    pub fn render_look(&self, id: &str, name: &str) -> Result<BTreeMap<u16, Vec<u8>>, String> {
        let s = self.spaces.get(id).ok_or_else(|| format!("Unknown space: {id}"))?;
        let def = self.look_def(id, name).ok_or_else(|| format!("Unknown look: {name}"))?;
        let mut out = self.render(s, None, true);
        let mut names = vec![name.to_string()];
        if s.cfg.ltp { names.extend(def.then.clone().unwrap_or_default()); }
        let defs: Vec<&LookDef> = names.iter().filter_map(|n| self.look_def(id, n)).collect();
        self.merge_looks(s, &defs, &mut out);
        if let Some(w) = &s.cfg.work_lights {
            let wants = names.iter().any(|n| n == "work" || self.look_def(id, n).and_then(|d| d.work_lights) == Some(true));
            if w.in_looks.as_deref().unwrap_or("off") == "off" && !wants {
                if let Some(g) = s.groups.get(&w.group) { for c in &g.ch { if let Some(u) = out.get_mut(&g.u) { u[*c as usize - 1] = 0.0; } } }
            }
        }
        Ok(out.into_iter().map(|(u, a)| (u, a.iter().map(|v| v.round().clamp(0.0, 255.0) as u8).collect())).collect())
    }
    fn compute_target_raw(&self, id: &str) -> Frames {
        let s = &self.spaces[id];
        if s.panic {
            let w = self.look_def(id, "work").cloned().unwrap_or_default();
            return self.render(s, Some(&w), false);
        }
        let mut out = self.compute_looks(s);
        // FX is a layer (level 3) over the looks: a step replaces only what it names, and whatever the looks
        // underneath do (including a look fired while the FX runs) carries on beneath it.
        if let Some(c) = &s.chase {
            if let Some(step) = s.chases.get(&c.name).and_then(|d| d.steps.get(c.step)) { self.apply_def(s, step, &mut out, true, false); }
        }
        out
    }
    fn compute_looks(&self, s: &Space) -> Frames {
        if let Some(p) = &s.preview { return self.render(s, Some(p), true); }
        if s.cfg.ltp { return self.render_stack(s); }
        let mut lists = self.active_lists(s);
        lists.sort_by(|a, b| a.order.partial_cmp(&b.order).unwrap_or(std::cmp::Ordering::Equal));
        let over = |mut out: Frames| { if !lists.is_empty() { let d: Vec<&LookDef> = lists.iter().map(|x| x.def.as_ref()).collect(); self.merge_looks(s, &d, &mut out); } out };
        if let Some(sen) = &s.sensor { if sen.auto { if let Some(l) = sen.level { return over(self.render_level(s, l)); } } }
        let def = s.look.as_deref().and_then(|l| self.live_def(s, l));
        if let (Some(sen), Some(d)) = (&s.sensor, def) {
            if let Some(level) = d.level { if sen.trim != 0.0 { return over(self.render_level(s, clamp(level + sen.trim, 0.0, 100.0))); } }
        }
        if !lists.is_empty() {
            let mut out = self.render(s, None, true);
            let mut d: Vec<&LookDef> = def.into_iter().collect();
            d.extend(lists.iter().map(|x| x.def.as_ref()));
            self.merge_looks(s, &d, &mut out);
            return out;
        }
        self.render(s, def, true)
    }
    /// Latest takes precedence, as an Eos fader stack: each look writes only the addresses it names.
    /// Playback priority comes first, as on Eos: a higher-priority look keeps the addresses it names until a base look clears the stack.
    fn render_stack(&self, s: &Space) -> Frames {
        let mut out = self.render(s, None, true);
        let items = self.level_two(s);
        let defs: Vec<&LookDef> = items.iter().map(|x| x.def.as_ref()).collect();
        self.merge_looks(s, &defs, &mut out);
        out
    }
    /// Merge looks, oldest first. Per address the highest priority wins; at equal priority the later look wins,
    /// except an HTP look takes the higher of its intensity and what is there. All-default looks take the plain path.
    fn merge_looks(&self, s: &Space, defs: &[&LookDef], out: &mut Frames) {
        if defs.iter().all(|d| d.playback_priority() == LOOK_PRIORITY_DEFAULT && !d.htp()) {
            for d in defs { self.apply_def(s, d, out, true, true); }
            return;
        }
        let ni = s.rig.non_intensity();
        let mut own: BTreeMap<u16, Vec<i64>> = BTreeMap::new();
        for d in defs {
            let (p, htp) = (d.playback_priority(), d.htp());
            // render over a copy of what is there, and over -1 everywhere to find the addresses it names
            let mut val = out.clone();
            let mut mark: Frames = out.keys().map(|u| (*u, vec![-1f32; 512])).collect();
            self.apply_def(s, d, &mut val, true, true);
            self.apply_def(s, d, &mut mark, true, true);
            for (u, m) in &mark {
                let (Some(v), Some(o)) = (val.get(u), out.get_mut(u)) else { continue };
                let w = own.entry(*u).or_insert_with(|| vec![0; 512]);
                for i in 0..512 {
                    if m[i] == -1.0 { continue; }
                    if p > w[i] { o[i] = v[i]; w[i] = p; }
                    else if p == w[i] { o[i] = if htp && !ni.contains(&(*u, i)) && Self::is_intensity(s, *u, i) { o[i].max(v[i]) } else { v[i] }; }
                }
            }
        }
    }
    fn push_stack(&mut self, id: &str, name: &str) {
        let Some(def) = self.look_def(id, name).cloned() else { return };
        let s = self.space_mut(id);
        if def.base == Some(true) || name == "off" { s.stack.clear(); }
        s.stack.retain(|n| n != name);
        s.stack.push(name.into());
        self.seq += 1;
        let seq = self.seq;
        let s = self.space_mut(id);
        s.taken_at.insert(name.into(), seq);
        if s.stack.len() > 8 { s.stack.remove(0); }
    }
    fn stack_label(&self, s: &Space) -> Value {
        let l: Vec<String> = s.stack.iter().map(|n| self.look_def(&s.id, n).and_then(|d| d.label.clone()).unwrap_or_else(|| n.clone())).collect();
        if l.is_empty() { Value::Null } else { json!(l.join(" + ")) }
    }
    fn retarget(&mut self, id: &str, fade_sec: Option<f64>) {
        let f = match fade_sec { Some(x) => Fade::uniform(x.max(0.0)), None => Fade::uniform(self.ctl.default_fade_sec.unwrap_or(3.0)) };
        self.retarget_fade(id, f);
    }
    fn retarget_fade(&mut self, id: &str, f: Fade) { self.retarget_opts(id, f, 0, None, None, Touch::None); }
    /// Fades are per address: only the addresses whose target changes (or that a TAKE or GO names, in touch) start
    /// a new fade, from where they are now. The rest finish the fade they were in. Each address picks UP or DOWN by
    /// its own direction. tag: the cue list that started the fade; discrete: per-address times; start: when it began.
    fn retarget_opts(&mut self, id: &str, f: Fade, tag: u16, discrete: Option<&std::collections::HashMap<u32, Fade>>, start: Option<f64>, touch: Touch) {
        let tgt = self.compute_target(id);
        let now = self.now();
        let t0 = start.unwrap_or(now);
        let ms = |x: &Fade| (x.up * 1000.0, x.down * 1000.0, x.delay_up * 1000.0, x.delay_down * 1000.0);
        let base = ms(&f);
        let s = self.space_mut(id);
        Self::ensure_fade_bufs(s);
        let mut end = if s.fading { s.fade_end } else { 0.0 };
        for u in s.universes.clone() {
            let tm = match &touch { Touch::Marks(m) => m.get(&u), _ => None };
            let all = matches!(touch, Touch::All);
            for i in 0..512 {
                let nt = tgt.get(&u).map(|a| a[i]).unwrap_or(0.0);
                let to = s.target[&u][i];
                if nt == to && !all && !tm.map(|m| m[i] != -1.0).unwrap_or(false) { continue; }
                let x = discrete.and_then(|d| d.get(&(u as u32 * 512 + i as u32))).map(ms).unwrap_or(base);
                let cur = s.cur[&u][i];
                s.from.get_mut(&u).unwrap()[i] = cur;
                s.target.get_mut(&u).unwrap()[i] = nt;
                s.fs.get_mut(&u).unwrap()[i] = t0;
                s.fu.get_mut(&u).unwrap()[i] = x.0; s.fd.get_mut(&u).unwrap()[i] = x.1;
                s.fdu.get_mut(&u).unwrap()[i] = x.2; s.fdd.get_mut(&u).unwrap()[i] = x.3;
                s.ft.get_mut(&u).unwrap()[i] = tag;
                let e = t0 + if nt >= cur { x.2 + x.0 } else { x.3 + x.1 };
                if e > end { end = e; }
            }
        }
        s.fade_start = t0;
        s.fade_up = base.0; s.fade_down = base.1; s.delay_up = base.2; s.delay_down = base.3;
        s.fade_ms = (base.2 + base.0).max(base.3 + base.1).max(0.0);
        s.fade_end = end.max(t0);
        s.fading = true;
        Self::step(s, now);
        self.changed = true;
    }
    fn ensure_fade_bufs(s: &mut Space) {
        for u in s.universes.clone() {
            for m in [&mut s.fs, &mut s.fu, &mut s.fd, &mut s.fdu, &mut s.fdd] { m.entry(u).or_insert_with(|| vec![0.0; 512]); }
            s.ft.entry(u).or_insert_with(|| vec![0; 512]);
            for m in [&mut s.cur, &mut s.from, &mut s.target] { m.entry(u).or_insert_with(|| vec![0.0; 512]); }
        }
    }
    fn step(s: &mut Space, now: f64) -> bool {
        if !s.fading { return false; }
        Self::ensure_fade_bufs(s);
        let frozen = !s.frozen.is_empty();
        for u in s.universes.clone() {
            let (a, b) = (&s.from[&u], &s.target[&u]);
            let (fs, fu, fd, fdu, fdd, ft) = (&s.fs[&u], &s.fu[&u], &s.fd[&u], &s.fdu[&u], &s.fdd[&u], &s.ft[&u]);
            let c = s.cur.get_mut(&u).unwrap();
            for i in 0..512 {
                if c[i] == b[i] { continue; }
                if frozen && ft[i] != 0 && s.frozen.contains(&ft[i]) { continue; }
                let up = b[i] >= a[i];
                let (d, len, el) = (if up { fdu[i] } else { fdd[i] }, if up { fu[i] } else { fd[i] }, now - fs[i]);
                let t = if len <= 0.0 { if el >= d { 1.0 } else { 0.0 } } else { clamp((el - d) / len, 0.0, 1.0) };
                c[i] = if t >= 1.0 { b[i] } else { (a[i] as f64 + (b[i] as f64 - a[i] as f64) * t) as f32 };
            }
        }
        if now >= s.fade_end && !frozen { s.fading = false; }
        true
    }

    // ---------- actions ----------
    pub fn fire(&mut self, id: &str, look: &str, o: &Opts, fade: Option<f64>) -> R { self.fire_inner(id, look, o, fade.map(|x| json!(x)), false) }
    /// fade: seconds, "5/3", "5/3 0/1" or {up, down, delayUp, delayDown}; None = the look's own fade.
    pub fn fire_fade(&mut self, id: &str, look: &str, o: &Opts, fade: Option<Value>) -> R { self.fire_inner(id, look, o, fade, false) }
    fn fire_inner(&mut self, id: &str, look: &str, o: &Opts, fade: Option<Value>, linked: bool) -> R {
        let name = self.space(id)?.cfg.name.clone();
        let def = self.look_def(id, look).cloned().ok_or_else(|| format!("Unknown look \"{}\" for {}", look, name))?;
        if self.spaces[id].on_air && !Self::allowed_on_air(&o.source) && !o.override_ {
            self.log("refused", json!({"space": id, "look": look, "source": o.source, "by": o.by, "reason": "on-air lockout"}));
            return Ok(json!({"ok": false, "refused": "on-air lockout", "message": format!("{} ON AIR. Locked.", name)}));
        }
        let stopped = {
            let s = self.space_mut(id);
            // FX is a layer over the looks: firing a look under a running FX leaves the FX running.
            let stopped: Option<String> = None;
            s.preview = None;
            s.look = Some(look.into());
            if let Some(sen) = s.sensor.as_mut() { sen.auto = false; }
            // An explicit fire sends the saved version, ending any on-air hold on this look and the looks it brings.
            s.held.shift_remove(look);
            for n in def.then.clone().unwrap_or_default() { s.held.shift_remove(&n); }
            stopped
        };
        if !self.spaces[id].cfg.ltp || def.base == Some(true) || look == "off" { self.release_on_base(id); }
        if self.spaces[id].cfg.ltp {
            self.push_stack(id, look);
            for n in def.then.clone().unwrap_or_default() { self.push_stack(id, &n); }
        }
        self.touch_space(id);
        let pf = Fade::parse(fade.as_ref().filter(|v| !v.is_null()).or(def.fade.as_ref()), self.ctl.default_fade_sec.unwrap_or(3.0));
        let fade_sec = if pf.is_uniform() { json!(num(pf.up)) } else { json!({"up": num(pf.up), "down": num(pf.down), "delayUp": num(pf.delay_up), "delayDown": num(pf.delay_down)}) };
        let touch = {
            let s = &self.spaces[id];
            let mut defs: Vec<&LookDef> = vec![&def];
            if s.cfg.ltp { for n in def.then.clone().unwrap_or_default() { if let Some(d) = self.look_def(id, &n) { defs.push(d); } } }
            Touch::Marks(self.marks(s, &defs))
        };
        self.retarget_opts(id, pf, 0, None, None, touch);
        if let Some(ch) = stopped {
            self.log("chase-stop", json!({"space": id, "chase": ch, "reason": format!("look {} fired", look), "source": o.source, "by": o.by}));
        }
        let version = self.looks[id][look].current;
        let mut entry = json!({"space": id, "look": look, "source": o.source, "by": o.by, "version": version});
        if o.override_ { entry["override"] = json!(true); }
        if self.spaces[id].panic { entry["note"] = json!("work light still on: look will show on release"); }
        self.log("fire", entry);
        if !linked {
            if let Some(l) = self.spaces[id].linked_to.clone() {
                if self.spaces.contains_key(&l) && self.look_def(&l, look).is_some() { self.fire_inner(&l, look, o, fade.clone(), true)?; }
            }
        }
        let mut res = json!({"ok": true, "space": id, "look": look, "version": version, "fade": fade_sec, "onAir": self.spaces[id].on_air});
        if o.override_ { res["override"] = json!(true); }
        Ok(res)
    }

    fn targets(&self, target: &str) -> Result<Vec<String>, String> {
        if target == "all" { Ok(self.spaces.keys().cloned().collect()) } else { self.space(target)?; Ok(vec![target.to_string()]) }
    }
    pub fn panic(&mut self, target: &str, o: &Opts) -> R {
        let list = self.targets(target)?;
        let mut stopped = vec![];
        for id in &list {
            let s = self.space_mut(id);
            if let Some(c) = s.chase.take() { stopped.push(format!("{}:{}", id, c.name)); s.look = c.prev_look; }
            s.panic = true;
            self.touch_space(id);
            self.retarget_opts(id, Fade::uniform(0.0), 0, None, None, Touch::All);
        }
        let mut e = json!({"space": target, "by": o.by, "source": o.source});
        if !stopped.is_empty() { e["chasesStopped"] = json!(stopped); }
        self.log("panic", e);
        Ok(json!({"ok": true}))
    }
    pub fn release(&mut self, target: &str, o: &Opts) -> R {
        let list = self.targets(target)?;
        let f = self.ctl.default_fade_sec.unwrap_or(3.0);
        for id in &list {
            if !self.spaces[id].panic { continue; }
            self.space_mut(id).panic = false;
            self.touch_space(id);
            self.retarget_opts(id, Fade::uniform(f.max(0.0)), 0, None, None, Touch::All);
        }
        self.log("release", json!({"space": target, "by": o.by, "source": o.source}));
        Ok(json!({"ok": true}))
    }
    /// MANUAL and PARK: channels sets or replaces addresses, release drops keys, clear drops all. Locked on air.
    pub fn set_held_values(&mut self, park: bool, id: &str, channels: Option<&Value>, release: Option<&Value>, clear: bool, o: &Opts, ovr: bool) -> R {
        self.space(id)?;
        if self.spaces[id].on_air && !ovr {
            let what = if park { "Park is" } else { "Manual values are" };
            return Ok(json!({"ok": false, "refused": "on-air lockout", "message": format!("{} ON AIR. {} locked until it is off air.", self.spaces[id].cfg.name, what)}));
        }
        let set = match channels.filter(|v| !(v.is_null() || v.as_str().map(|x| x.trim().is_empty()).unwrap_or(false) || v.as_object().map(|m| m.is_empty()).unwrap_or(false))) {
            Some(v) => Some(parse_address_list(v)?), None => None,
        };
        let rel: Vec<String> = match release { Some(Value::Array(a)) => a.iter().filter_map(|x| x.as_str().map(String::from)).collect(), Some(Value::String(x)) => vec![x.clone()], _ => vec![] };
        let has_set = set.is_some();
        {
            let s = self.space_mut(id);
            let m = if park { &mut s.park } else { &mut s.manual };
            if clear { m.clear(); }
            for k in &rel { m.shift_remove(k); }
            if let Some(v) = set { for (k, p) in v { m.insert(k, p); } }
        }
        self.retarget(id, Some(0.0));
        let msg = if park { if clear { "Unparked all" } else if !rel.is_empty() && !has_set { "Unparked" } else { "Parked" } } else if clear { "Manual cleared" } else { "Manual values set" };
        let logm = if park { if clear { "Unpark all" } else if !rel.is_empty() && !has_set { "Unpark" } else { "Park" } } else if clear { "Manual cleared" } else { "Manual values" };
        self.log("setup", json!({"space": id, "by": o.by, "message": logm}));
        let vals = if park { &self.spaces[id].park } else { &self.spaces[id].manual };
        let vals: Map<String, Value> = vals.iter().map(|(k, v)| (k.clone(), num(*v))).collect();
        Ok(json!({"ok": true, (if park { "park" } else { "manual" }): vals, "message": msg}))
    }
    pub fn set_on_air(&mut self, id: &str, on: bool, o: &Opts) -> R {
        self.space(id)?;
        self.space_mut(id).on_air = on;
        self.touch_space(id);
        // Going on air ends an Edit preview, so output goes back to the look that was fired.
        if on && self.spaces[id].preview.is_some() {
            self.space_mut(id).preview = None;
            self.retarget(id, Some(0.5));
            self.log("preview", json!({"space": id, "on": false, "by": o.by, "note": "ended: on air"}));
        }
        self.log("onair", json!({"space": id, "on": on, "by": o.by, "source": o.source}));
        Ok(json!({"ok": true, "onAir": on}))
    }
    pub fn set_link(&mut self, id: &str, other: Option<&str>, o: &Opts) -> R {
        self.space(id)?;
        if let Some(x) = other { self.space(x)?; }
        self.space_mut(id).linked_to = other.map(String::from);
        self.log("link", json!({"space": id, "linkedTo": other, "by": o.by}));
        Ok(json!({"ok": true}))
    }
    pub fn set_trim(&mut self, id: &str, group: &str, value: f64, o: &Opts) -> R {
        let name = self.space(id)?.cfg.name.clone();
        if !self.spaces[id].trims.contains_key(group) { return Err(format!("{} has no trim \"{}\"", name, group)); }
        let v = clamp(value, -50.0, 50.0);
        if v.is_nan() { return Err("Trim must be a number".into()); }
        self.space_mut(id).trims.insert(group.into(), v);
        self.touch_space(id);
        self.retarget(id, Some(0.3));
        self.log("trim", json!({"space": id, "group": group, "value": num(v), "by": o.by}));
        Ok(json!({"ok": true, "value": num(v)}))
    }
    pub fn set_cct(&mut self, id: &str, kelvin: f64, o: &Opts) -> R {
        let s = self.space(id)?;
        let Some(cc) = s.cfg.cct.clone() else { return Err(format!("{} has no color temperature control", s.cfg.name)) };
        if kelvin.is_nan() { return Err("Kelvin must be a number".into()); }
        let k = js_round(clamp(kelvin, cc.min, cc.max));
        self.space_mut(id).cct = Some(k);
        self.touch_space(id);
        self.retarget(id, Some(1.0));
        self.log("cct", json!({"space": id, "kelvin": num(k), "by": o.by}));
        Ok(json!({"ok": true, "kelvin": num(k)}))
    }
    /// match every space that has CCT control to one target
    pub fn set_cct_all(&mut self, kelvin: f64, o: &Opts) -> R {
        let ids: Vec<String> = self.spaces.values().filter(|s| s.cfg.cct.is_some()).map(|s| s.id.clone()).collect();
        for id in ids { self.set_cct(&id, kelvin, o)?; }
        Ok(json!({"ok": true}))
    }
    pub fn touch(&mut self, id: &str, o: &Opts) -> R {
        self.space(id)?;
        self.touch_space(id);
        self.log("keep-on", json!({"space": id, "by": o.by}));
        Ok(json!({"ok": true}))
    }

    // ---------- chases (the "hits" bank) ----------
    fn step_ms(step: &LookDef) -> f64 { ((step.fade_secs().unwrap_or(0.0) + step.hold.unwrap_or(0.5)) * 1000.0).max(50.0) }

    pub fn fire_chase(&mut self, id: &str, name: &str, o: &Opts, looped: Option<bool>) -> R {
        let sname = self.space(id)?.cfg.name.clone();
        let def = match self.chase_def(id, name) { Some(d) if !d.steps.is_empty() => d.clone(), _ => return Err(format!("Unknown chase \"{}\" for {}", name, sname)) };
        if self.spaces[id].on_air && !Self::allowed_on_air(&o.source) && !o.override_ {
            self.log("refused", json!({"space": id, "chase": name, "source": o.source, "by": o.by, "reason": "on-air lockout"}));
            return Ok(json!({"ok": false, "refused": "on-air lockout", "message": format!("{} ON AIR. Locked.", sname)}));
        }
        if self.spaces[id].panic {
            self.log("refused", json!({"space": id, "chase": name, "source": o.source, "by": o.by, "reason": "work light on"}));
            return Ok(json!({"ok": false, "refused": "work light", "message": format!("{} PANIC active. Release first.", sname)}));
        }
        let now = self.now();
        let do_loop = looped.unwrap_or(def.looped);
        let run = def.run_sec.unwrap_or(20.0);
        let prev = {
            let s = self.space_mut(id);
            // a hit fired over a hit still returns to the look underneath
            let prev = match &s.chase { Some(c) => c.prev_look.clone(), None => s.look.clone() };
            s.preview = None;
            s.chase = Some(Chase { name: name.into(), step: 0, step_at: now, started_at: now, ends_at: if do_loop { None } else { Some(now + run * 1000.0) },
                looped: do_loop, prev_look: prev.clone(), source: o.source.clone(), by: o.by.clone() });
            if let Some(sen) = s.sensor.as_mut() { sen.auto = false; }
            prev
        };
        self.touch_space(id);
        self.retarget(id, Some(def.steps[0].fade_secs().unwrap_or(0.0)));
        let mut e = json!({"space": id, "chase": name, "loop": do_loop, "runSec": if do_loop { Value::Null } else { num(run) }, "returnTo": prev, "source": o.source, "by": o.by});
        if o.override_ { e["override"] = json!(true); }
        self.log("chase", e);
        Ok(json!({"ok": true, "space": id, "chase": name, "loop": do_loop}))
    }

    pub fn stop_chase(&mut self, id: &str, o: &Opts, reason: &str) -> R {
        let sname = self.space(id)?.cfg.name.clone();
        let Some(c) = self.spaces[id].chase.clone() else { return Ok(json!({"ok": true, "running": false})) };
        if self.spaces[id].on_air && !Self::allowed_on_air(&o.source) && !o.override_ {
            self.log("refused", json!({"space": id, "chase": c.name, "action": "stop", "source": o.source, "by": o.by, "reason": "on-air lockout"}));
            return Ok(json!({"ok": false, "refused": "on-air lockout", "message": format!("{} ON AIR. Locked.", sname)}));
        }
        let rf = self.chase_def(id, &c.name).and_then(|d| d.return_fade_sec).unwrap_or(2.0);
        // the looks underneath are already there (including one fired while the FX ran): the layer just goes
        let back = { let s = self.space_mut(id); s.chase = None; s.look.clone() };
        self.touch_space(id);
        self.retarget(id, Some(rf));
        self.log("chase-stop", json!({"space": id, "chase": c.name, "reason": reason, "returnTo": back, "source": o.source, "by": o.by}));
        Ok(json!({"ok": true, "running": false, "returnTo": back}))
    }

    /// Advance a running chase. The timeline is fixed by the start time, so two copies stay in step.
    fn advance_chase(&mut self, id: &str, now: f64) {
        let Some(c) = self.spaces[id].chase.clone() else { return };
        let Some(def) = self.chase_def(id, &c.name).cloned() else { self.space_mut(id).chase = None; return };
        if !self.passive { if let Some(end) = c.ends_at { if now >= end {
            let _ = self.stop_chase(id, &Opts::by("system", "chase timer"), "run time over");
            return;
        } } }
        let (mut step, mut at, mut moved, mut guard) = (c.step, c.step_at, false, 0);
        while now >= at + Self::step_ms(&def.steps[step]) && guard < 1000 {
            at += Self::step_ms(&def.steps[step]);
            step = (step + 1) % def.steps.len();
            moved = true;
            guard += 1;
        }
        if moved {
            if let Some(ch) = self.space_mut(id).chase.as_mut() { ch.step = step; ch.step_at = at; }
            // the step's fade starts at its place on the timeline, not at whichever tick noticed it
            self.retarget_opts(id, Fade::uniform(def.steps[step].fade_secs().unwrap_or(0.0).max(0.0)), 0, None, Some(now.min(at)), Touch::None);
        }
    }

    // ---------- rooftop sensor ----------
    pub fn sensor_reading(&mut self, id: &str, lux: f64) -> R {
        let s = self.space(id)?;
        if s.sensor.is_none() { return Err(format!("{} has no light sensor", s.cfg.name)); }
        if lux.is_nan() { return Err("Lux must be a number".into()); }
        let sen = self.space_mut(id).sensor.as_mut().unwrap();
        sen.lux = Some(lux.max(0.0));
        if sen.smooth.is_none() { sen.smooth = sen.lux; }
        Ok(json!({"ok": true}))
    }
    pub fn set_sensor_mode(&mut self, id: &str, m: &SensorMode, o: &Opts) -> R {
        let s = self.space(id)?;
        if s.sensor.is_none() { return Err(format!("{} has no light sensor", s.cfg.name)); }
        if m.auto.is_some() && s.on_air && !Self::allowed_on_air(&o.source) && !o.override_ {
            return Ok(json!({"ok": false, "refused": "on-air lockout", "message": format!("{} ON AIR. Locked.", s.cfg.name)}));
        }
        {
            let s = self.space_mut(id);
            let sen = s.sensor.as_mut().unwrap();
            if let Some(a) = m.auto { sen.auto = a; }
            if let Some(h) = m.hold { sen.hold = h; }
            if let Some(t) = m.trim { if !t.is_nan() { sen.trim = clamp(t, -30.0, 30.0); } }
            if let Some(f) = m.floor { if !f.is_nan() { sen.floor = clamp(f, 0.0, 100.0); } }
            if let Some(c) = m.ceiling { if !c.is_nan() { sen.ceiling = clamp(c, 0.0, 100.0); } }
            if m.auto == Some(true) { s.look = Some("auto".into()); }
        }
        self.touch_space(id);
        self.update_sensor_level(id, true);
        { let sen = self.space_mut(id).sensor.as_mut().unwrap(); sen.applied = sen.level; }
        self.retarget(id, Some(1.0));
        let sen = self.spaces[id].sensor.clone().unwrap();
        self.log("sensor", json!({"space": id, "auto": sen.auto, "hold": sen.hold, "trim": num(sen.trim), "floor": num(sen.floor), "ceiling": num(sen.ceiling), "by": o.by}));
        Ok(json!({"ok": true}))
    }
    fn update_sensor_level(&mut self, id: &str, force: bool) -> bool {
        let curve = match &self.spaces[id].cfg.sensor { Some(c) => c.curve.clone(), None => return false };
        let sen = self.space_mut(id).sensor.as_mut().unwrap();
        let Some(smooth) = sen.smooth else { return false };
        if sen.hold && !force && sen.level.is_some() { return false; }
        let base = lux_to_level(&curve, smooth);
        sen.level = Some(clamp(clamp(base + sen.trim, sen.floor, sen.ceiling), 0.0, 100.0));
        true
    }

    // ---------- versioned looks ----------
    pub fn save_look(&mut self, id: &str, name: &str, def: &LookDef, by: &str, note: &str) -> R {
        self.space(id)?;
        if name.is_empty() || name.len() > 32 || !name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-') {
            return Err("Look names are letters, numbers, - and _ (32 max)".into());
        }
        let prev = self.looks[id].get(name).filter(|r| r.current > 0).and_then(|_| self.look_def(id, name)).cloned();
        let was = self.looks[id].get(name).map(|r| r.current).unwrap_or(0);
        let now = self.now();
        let clean = LookDef {
            label: Some(def.label.clone().or(prev.as_ref().and_then(|p| p.label.clone())).unwrap_or_else(|| name.into())),
            fade: Some(def.fade.clone().filter(|v| !v.is_null()).or(prev.as_ref().and_then(|p| p.fade.clone())).unwrap_or(json!(3))),
            level: def.level.or(prev.as_ref().and_then(|p| p.level)),
            groups: def.groups.clone(),
            channels: def.channels.clone(),
            hold: None,
            layer: def.layer.clone().or(prev.as_ref().and_then(|p| p.layer.clone())),
            base: def.base.or(prev.as_ref().and_then(|p| p.base)),
            then: def.then.clone().or(prev.as_ref().and_then(|p| p.then.clone())),
            work_lights: def.work_lights.or(prev.as_ref().and_then(|p| p.work_lights)),
            palettes: def.palettes.clone().filter(|p| p.as_object().map(|o| !o.is_empty()).unwrap_or(false)),
            priority: def.priority.or(prev.as_ref().and_then(|p| p.priority)).filter(|p| *p != LOOK_PRIORITY_DEFAULT),
            raw: None,
            intensity: def.intensity.clone().or(prev.as_ref().and_then(|p| p.intensity.clone())).filter(|i| i != "ltp"),
        };
        if let Some(p) = def.priority { if !(1..=10).contains(&p) { return Err("Look priority is a whole number from 1 to 10 (5 is normal)".into()); } }
        if let Some(i) = &def.intensity { if i != "ltp" && i != "htp" { return Err("Look intensity is ltp or htp".into()); } }
        let rec = self.looks.get_mut(id).unwrap().entry(name.to_string()).or_insert(LookRec { current: 0, versions: vec![] });
        let v = rec.versions.last().map(|x| x.v).unwrap_or(0) + 1;
        rec.versions.push(Version { v, at: iso(now), by: by.into(), note: note.into(), def: clean });
        rec.current = v;
        self.update_looks_tag();
        self.looks_dirty = true;
        self.log("save", json!({"space": id, "look": name, "version": v, "by": by, "note": note}));
        let s = &self.spaces[id];
        let live = s.look.as_deref() == Some(name) || s.stack.iter().any(|n| n == name) || s.chase.as_ref().and_then(|c| c.prev_look.as_deref()) == Some(name)
            || s.lists.iter().any(|(lid, rt)| rt.q.is_some() && self.list_def(id, lid).map(|l| l.cues.iter().any(|c| c.look.as_deref() == Some(name))).unwrap_or(false));
        if live && s.on_air {
            // On-air edit lock: the new version is saved, but output keeps the version that was fired until it is fired again.
            let sname = s.cfg.name.clone();
            let sp = self.space_mut(id);
            if was > 0 && !sp.held.contains_key(name) { sp.held.insert(name.to_string(), was); }
            let on_output = sp.held.get(name).copied();
            self.log("held", json!({"space": id, "look": name, "version": v, "onOutput": on_output, "by": by}));
            self.changed = true;
            return Ok(json!({"ok": true, "version": v, "held": true, "message": format!("Saved v{}. {} is ON AIR: output keeps the old version until you fire it.", v, sname)}));
        }
        self.space_mut(id).held.shift_remove(name);
        if live { self.retarget(id, Some(1.0)); }
        Ok(json!({"ok": true, "version": v}))
    }
    /// Save what the space is putting out right now as a look (channel levels)
    pub fn save_current_as_look(&mut self, id: &str, name: &str, label: Option<&str>, by: &str, note: &str) -> R {
        let s = self.space(id)?;
        let mut channels = IndexMap::new();
        for u in &s.universes { for (i, v) in s.cur[u].iter().enumerate() { if *v > 0.5 { channels.insert(format!("{}/{}", u, i + 1), round1(*v as f64 / 2.55)); } } }
        let def = LookDef { label: Some(label.unwrap_or(name).into()), channels: Some(channels), ..Default::default() };
        self.save_look(id, name, &def, by, note)
    }
    /// Capture from another console (e.g. Eos) via sACN frames {universe: [u8; 512]}
    pub fn capture_look(&mut self, id: &str, name: &str, frames: &BTreeMap<u16, Vec<u8>>, label: Option<&str>, by: &str, note: Option<&str>) -> R {
        let s = self.space(id)?;
        let mut channels = IndexMap::new();
        let mut n = 0;
        for u in &s.universes {
            let Some(f) = frames.get(u) else { continue };
            n += 1;
            for (i, v) in f.iter().enumerate().take(512) { if *v > 0 { channels.insert(format!("{}/{}", u, i + 1), round1(*v as f64 / 2.55)); } }
        }
        if n == 0 {
            let us: Vec<String> = s.universes.iter().map(|u| u.to_string()).collect();
            return Err(format!("No sACN seen yet on universe {}", us.join(", ")));
        }
        let def = LookDef { label: Some(label.unwrap_or(name).into()), channels: Some(channels), ..Default::default() };
        self.save_look(id, name, &def, by, note.unwrap_or("Captured from sACN"))
    }
    pub fn rollback(&mut self, id: &str, name: &str, version: f64, by: &str) -> R {
        let rec = self.looks.get(id).and_then(|l| l.get(name)).ok_or_else(|| format!("Unknown look {}", name))?;
        let old = rec.versions.iter().find(|v| v.v as f64 == version).cloned().ok_or_else(|| format!("No version {} of {}", version, name))?;
        self.save_look(id, name, &old.def, by, &format!("Rollback to v{}", old.v))
    }
    /// Delete a recorded look. Looks from the station file stay; edit them instead.
    /// Cue edits from the KGO 3D cue editor: each cue's levels by channel number, saved as one look per cue.
    /// Channels map to addresses through the space's patch (the intensity parameter); channels it lacks are reported, not guessed.
    pub fn save_cue_looks(&mut self, id: &str, cues: &Value, by: &str, note: &str) -> R {
        self.space(id)?;
        let list = cues.as_array().filter(|a| !a.is_empty()).ok_or("No cues to save")?.clone();
        let rig = self.rig_of(id);
        let fx = rig["fixtures"].as_array().cloned().unwrap_or_default();
        let types = rig["fixtureTypes"].clone();
        // None: not in the patch. Some((outs, virtual)): addresses and levels; empty when nothing carries light.
        // Eos profiles call intensity "Intens". No intensity parameter = virtual intensity: colour emitters scaled by the level.
        let is_int = |p: &Value| p[0].as_str().map(|n| ["intens", "intensity", "dimmer"].iter().any(|k| n.eq_ignore_ascii_case(k))).unwrap_or(false);
        let out_of = |ch: f64, lv: f64, col: &Value| -> Option<(Vec<(String, f64)>, bool)> {
            let f = fx.iter().find(|f| f[0].as_f64() == Some(ch))?;
            let t = f[1].as_str().map(|s| s.to_string()).unwrap_or_else(|| f[1].to_string());
            let ps = types[&t]["params"].as_array().cloned().unwrap_or_default();
            let at = |p: &Value| format!("{}/{}", f[2].as_u64().unwrap_or(0), f[3].as_u64().unwrap_or(0) + p[1].as_u64().unwrap_or(1) - 1);
            let cv = |p: &Value| -> Option<f64> { let k = p[0].as_str().unwrap_or("").to_lowercase().replace([' ', '-'], "_"); col.get(&k).and_then(|v| v.as_f64()).map(|v| v.clamp(0.0, 100.0)) };
            let em: Vec<&Value> = ps.iter().filter(|p| crate::rig::is_emitter(p[0].as_str().unwrap_or(""))).collect();
            let ip = if types[&t]["virtualIntensity"].as_bool().unwrap_or(false) { None } else { ps.iter().find(|p| is_int(p)) };
            Some(match ip {
                Some(ip) => { let mut v = vec![(at(ip), lv)]; v.extend(em.iter().filter_map(|p| cv(p).map(|c| (at(p), c)))); (v, false) }
                None => (em.iter().map(|p| (at(p), (cv(p).unwrap_or(100.0) * lv / 100.0 * 100.0).round() / 100.0)).collect(), true),
            })
        };
        let (mut saved, mut deleted, mut missing, mut no_int, mut virt) = (vec![], vec![], std::collections::BTreeSet::new(), std::collections::BTreeSet::new(), std::collections::BTreeSet::new());
        let note = if note.is_empty() { "From the KGO 3D cue editor" } else { note };
        for c in &list {
            let name = c["look"].as_str().unwrap_or("").to_string();
            if c["delete"].as_bool().unwrap_or(false) {
                if self.looks.get(id).and_then(|l| l.get(&name)).map(|r| r.current > 0).unwrap_or(false) { self.delete_look(id, &name, by)?; deleted.push(name); }
                continue;
            }
            let mut channels = IndexMap::new();
            if let Some(lv) = c["levels"].as_object() {
                for (ch, v) in lv {
                    let n: f64 = ch.parse().unwrap_or(-1.0);
                    match out_of(n, v.as_f64().unwrap_or(0.0).clamp(0.0, 100.0), &c["colors"][ch.as_str()]) {
                        None => { missing.insert(n as i64); }
                        Some((o, _)) if o.is_empty() => { no_int.insert(n as i64); }
                        Some((o, vi)) => { if vi { virt.insert(n as i64); } for (a, x) in o { channels.insert(a, x); } }
                    }
                }
            }
            let label: String = c["label"].as_str().unwrap_or(&name).chars().take(60).collect();
            let def: LookDef = serde_json::from_value(json!({"label": label, "groups": {}, "channels": channels})).map_err(|e| e.to_string())?;
            let r = self.save_look(id, &name, &def, by, note)?;
            saved.push(json!({"look": name, "version": r["version"]}));
        }
        let miss: Vec<i64> = missing.into_iter().collect();
        let noi: Vec<i64> = no_int.into_iter().collect();
        let mut msg = format!("{} cue{} saved as looks", saved.len(), if saved.len() == 1 { "" } else { "s" });
        if !deleted.is_empty() { msg += &format!(", {} deleted", deleted.len()); }
        if !miss.is_empty() { msg += &format!(" · not in the patch, left out: CH {}", miss.iter().map(|n| n.to_string()).collect::<Vec<_>>().join(", ")); }
        let vi: Vec<i64> = virt.into_iter().collect();
        if !vi.is_empty() { msg += &format!(" · {} CH by virtual intensity (colour scaled)", vi.len()); }
        if !noi.is_empty() { msg += &format!(" · nothing that carries light, left out: CH {}", noi.iter().map(|n| n.to_string()).collect::<Vec<_>>().join(", ")); }
        Ok(json!({"ok": true, "saved": saved, "deleted": deleted, "missing": miss, "noIntensity": noi, "virtualIntensity": vi, "message": msg}))
    }
    pub fn delete_look(&mut self, id: &str, name: &str, by: &str) -> R {
        let s = self.space(id)?;
        let rec = self.looks.get(id).and_then(|l| l.get(name)).ok_or_else(|| format!("Unknown look {}", name))?;
        let versions = rec.versions.len();
        if s.cfg.looks.contains_key(name) { return Err(format!("{}: station file look. Cannot delete.", name)); }
        if s.look.as_deref() == Some(name) || s.chase.as_ref().and_then(|c| c.prev_look.as_deref()) == Some(name) || s.stack.iter().any(|n| n == name) {
            return Err(format!("{}: live. Fire another look first.", name));
        }
        let on_panel = [&s.cfg.dayparts, &s.cfg.specials, &s.cfg.presets].iter().any(|l| l.as_ref().map(|v| v.iter().any(|n| n == name)).unwrap_or(false));
        if on_panel { return Err(format!("{}: on panel. Cannot delete.", name)); }
        self.looks.get_mut(id).unwrap().shift_remove(name);
        self.update_looks_tag();
        self.looks_dirty = true;
        self.log("delete", json!({"space": id, "look": name, "versions": versions, "by": by}));
        self.changed = true;
        Ok(json!({"ok": true, "deleted": name}))
    }
    /// Show a look being edited live, in place of the look. None ends the preview.
    pub fn set_preview(&mut self, id: &str, def: Option<&LookDef>, o: &Opts, fade: Option<f64>) -> R {
        let name = self.space(id)?.cfg.name.clone();
        // On-air edit lock: Edit never reaches output while the space is on air, override or not.
        if def.is_some() && self.spaces[id].on_air {
            self.log("refused", json!({"space": id, "preview": true, "source": o.source, "by": o.by, "reason": "on-air edit lock"}));
            return Ok(json!({"ok": false, "refused": "on-air edit lock", "message": format!("{} ON AIR. Preview is locked until it is off air.", name)}));
        }
        let was = self.spaces[id].preview.is_some();
        {
            let s = self.space_mut(id);
            s.preview = def.map(|d| LookDef { groups: d.groups.clone(), channels: d.channels.clone(), palettes: d.palettes.clone(), work_lights: d.work_lights, ..Default::default() });
            if def.is_some() { if let Some(c) = s.chase.take() { s.look = c.prev_look; } }
        }
        self.touch_space(id);
        self.retarget(id, Some(fade.unwrap_or(0.3)));
        if was != def.is_some() { self.log("preview", json!({"space": id, "on": def.is_some(), "by": o.by})); }
        Ok(json!({"ok": true, "preview": def.is_some()}))
    }
    pub fn history(&self, id: &str, name: &str) -> Option<Value> {
        let rec = self.looks.get(id)?.get(name)?;
        Some(json!({"current": rec.current, "versions": rec.versions.iter().map(|v| json!({"v": v.v, "version": v.v, "at": v.at, "by": if v.by.is_empty() { "unknown".to_string() } else { v.by.clone() }, "note": v.note})).collect::<Vec<_>>()}))
    }

    // ---------- time ----------
    pub fn tick(&mut self) -> bool {
        let now = self.now();
        let dt = ((now - self.last_tick) / 1000.0).max(0.0);
        self.last_tick = now;
        let mut changed = false;
        let warn_ms = self.ctl.shutoff_warn_min.unwrap_or(5.0) * 60000.0;
        let ids: Vec<String> = self.spaces.keys().cloned().collect();
        for id in &ids {
            self.advance_chase(id, now);
            if !self.passive { self.advance_lists(id, now); }
            if !self.passive && self.advance_sub_fades(id, now) { changed = true; }
            if self.passive { if Self::step(self.space_mut(id), now) { changed = true; } continue; }
            // sensor smoothing (exponential, ~smoothingSec time constant)
            let (has_lux, tc, fade) = {
                let s = &self.spaces[id];
                (s.sensor.as_ref().map(|x| x.lux.is_some()).unwrap_or(false),
                 s.cfg.sensor.as_ref().and_then(|c| c.smoothing_sec).unwrap_or(60.0),
                 s.cfg.sensor.as_ref().and_then(|c| c.fade_sec).unwrap_or(3.0))
            };
            if has_lux {
                let (auto, panic) = {
                    let s = self.space_mut(id);
                    let p = s.panic;
                    let sen = s.sensor.as_mut().unwrap();
                    let lux = sen.lux.unwrap();
                    let sm = sen.smooth.unwrap_or(lux);
                    sen.smooth = Some(sm + (lux - sm) * (1.0 - (-dt / tc).exp()));
                    (sen.auto, p)
                };
                if auto && !panic && self.update_sensor_level(id, false) {
                    let sen = self.spaces[id].sensor.clone().unwrap();
                    if sen.applied.is_none() || (sen.level.unwrap() - sen.applied.unwrap()).abs() >= 0.5 {
                        self.space_mut(id).sensor.as_mut().unwrap().applied = sen.level;
                        self.retarget(id, Some(fade));
                    }
                }
            }
            // timed shutoff
            let s = &self.spaces[id];
            let min = s.cfg.idle_shutoff_min.unwrap_or(0.0);
            if min > 0.0 && s.look.is_some() && s.look.as_deref() != Some("off") && !s.on_air && !s.panic && s.chase.is_none() {
                let idle = now - s.last_activity;
                if !s.shutoff_warned && idle >= min * 60000.0 - warn_ms {
                    self.space_mut(id).shutoff_warned = true;
                    let in_min = js_round(((min * 60000.0 - idle) / 60000.0).max(0.0));
                    self.log("shutoff-warning", json!({"space": id, "inMin": num(in_min)}));
                }
                if idle >= min * 60000.0 {
                    let _ = self.fire(id, "off", &Opts::by("shutoff", "timer"), None);
                    self.log("shutoff", json!({"space": id, "afterMin": num(min)}));
                }
            }
            if Self::step(self.space_mut(id), now) { changed = true; }
        }
        changed
    }

    // ---------- redundancy: whole-state snapshot for the peer ----------
    // Levels are sent sparse (non-zero channels only) with the fade's remaining time, so a follower
    // that imports it tracks the leader's output exactly, mid-fade included.
    pub fn export_state(&self, with_looks: bool) -> Value {
        let now = self.now();
        let sparse = |f: &Frames| -> Value {
            let mut o = Map::new();
            for (u, a) in f {
                let mut m = Map::new();
                for (i, v) in a.iter().enumerate() { if *v > 0.001 { m.insert(i.to_string(), num(((*v as f64) * 100.0).round() / 100.0)); } }
                o.insert(u.to_string(), Value::Object(m));
            }
            Value::Object(o)
        };
        let mut spaces = Map::new();
        for s in self.spaces.values() {
            let remain = if s.fading { (s.fade_end - now).max(0.0) } else { 0.0 };
            spaces.insert(s.id.clone(), json!({
                "look": s.look, "onAir": s.on_air, "panic": s.panic, "linkedTo": s.linked_to,
                "trims": s.trims.iter().map(|(k, v)| (k.clone(), num(*v))).collect::<Map<_, _>>(),
                "cct": s.cct.map(num), "sensor": s.sensor.as_ref().map(|x| serde_json::to_value(x).unwrap()),
                "idleMs": num(now - s.last_activity), "shutoffWarned": s.shutoff_warned,
                "preview": s.preview.as_ref().map(|p| serde_json::to_value(p).unwrap()), "stack": s.stack, "held": s.held,
                "takenAt": s.taken_at, "lists": self.export_lists(s, now),
                "manual": s.manual.iter().map(|(k, v)| (k.clone(), num(*v))).collect::<Map<_, _>>(),
                "park": s.park.iter().map(|(k, v)| (k.clone(), num(*v))).collect::<Map<_, _>>(),
                "subLevel": s.sub_level.iter().map(|(k, v)| (k.clone(), num(*v))).collect::<Map<_, _>>(),
                "fadeRemainingMs": num(remain), "cur": sparse(&s.cur), "target": sparse(&s.target),
                "chase": s.chase.as_ref().map(|c| json!({
                    "name": c.name, "step": c.step, "stepElapsedMs": num(now - c.step_at), "runElapsedMs": num(now - c.started_at),
                    "remainingMs": c.ends_at.map(|e| num((e - now).max(0.0))), "loop": c.looped, "prevLook": c.prev_look, "source": c.source, "by": c.by,
                })),
            }));
        }
        let mut out = json!({"looksTag": self.looks_tag, "seq": self.seq, "spaces": spaces, "rundown": {
            "rows": self.rundown_rows.as_ref().map(|r| r.iter().map(|(s, l)| json!({"space": s, "look": l})).collect::<Vec<_>>()), "next": self.rundown_next}});
        if with_looks { out["looks"] = serde_json::to_value(&self.looks).unwrap(); out["rig"] = Value::Object(self.rig_state.clone()); out["cueLists"] = serde_json::to_value(&self.cue_lists).unwrap(); }
        out
    }

    pub fn import_state(&mut self, snap: &Value, resume_fades: bool) {
        let now = self.now();
        if let Some(r) = snap.get("rig").and_then(|v| v.as_object()) {
            // the leader's rig edits come with its looks
            if *r != self.rig_state { self.load_rig(&Value::Object(r.clone())); self.rig_dirty = true; self.rig_notes.push(Value::Null); }
        }
        if let Some(l) = snap.get("cueLists") {
            if let Ok(cl) = serde_json::from_value(l.clone()) { self.cue_lists = cl; self.lists_dirty = true; self.update_looks_tag(); }
        }
        if let Some(l) = snap.get("looks") {
            if let Ok(looks) = serde_json::from_value::<Looks>(l.clone()) { self.looks = looks; self.update_looks_tag(); }
        }
        if let Some(n) = snap.get("seq").and_then(|v| v.as_u64()) { self.seq = self.seq.max(n); }
        if let Some(r) = snap.get("rundown").filter(|v| v.is_object()) {
            self.rundown_rows = r.get("rows").and_then(|v| v.as_array()).map(|a| a.iter().map(|x| (
                x.get("space").and_then(|v| v.as_str()).unwrap_or("").to_string(), x.get("look").and_then(|v| v.as_str()).unwrap_or("").to_string())).collect());
            self.rundown_next = r.get("next").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
        }
        let Some(spaces) = snap.get("spaces").and_then(|v| v.as_object()) else { return };
        for (id, x) in spaces {
            if !self.spaces.contains_key(id) { continue; }
            let chase = x.get("chase").filter(|c| c.is_object()).and_then(|c| {
                let name = c.get("name")?.as_str()?.to_string();
                self.chase_def(id, &name)?;
                let f = |k: &str| c.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0);
                Some(Chase {
                    name, step: f("step") as usize, step_at: now - f("stepElapsedMs"), started_at: now - f("runElapsedMs"),
                    ends_at: c.get("remainingMs").and_then(|v| v.as_f64()).map(|r| now + r), looped: c.get("loop").and_then(|v| v.as_bool()).unwrap_or(false),
                    prev_look: c.get("prevLook").and_then(|v| v.as_str()).map(String::from),
                    source: c.get("source").and_then(|v| v.as_str()).unwrap_or("").into(), by: c.get("by").and_then(|v| v.as_str()).unwrap_or("").into(),
                })
            });
            let s = self.spaces.get_mut(id).unwrap();
            s.look = x.get("look").and_then(|v| v.as_str()).map(String::from);
            s.on_air = x.get("onAir").and_then(|v| v.as_bool()).unwrap_or(false);
            s.panic = x.get("panic").and_then(|v| v.as_bool()).unwrap_or(false);
            s.linked_to = x.get("linkedTo").and_then(|v| v.as_str()).map(String::from);
            if let Some(t) = x.get("trims").and_then(|v| v.as_object()) {
                for (g, v) in t { if s.trims.contains_key(g) { if let Some(f) = v.as_f64() { s.trims.insert(g.clone(), f); } } }
            }
            if s.cfg.cct.is_some() { if let Some(k) = x.get("cct").and_then(|v| v.as_f64()) { s.cct = Some(k); } }
            if let (Some(sen), Some(xs)) = (s.sensor.as_mut(), x.get("sensor").filter(|v| v.is_object())) {
                if let Ok(ns) = serde_json::from_value::<Sensor>(xs.clone()) { *sen = ns; }
            }
            s.last_activity = now - x.get("idleMs").and_then(|v| v.as_f64()).unwrap_or(0.0);
            s.shutoff_warned = x.get("shutoffWarned").and_then(|v| v.as_bool()).unwrap_or(false);
            s.chase = chase;
            s.preview = x.get("preview").filter(|v| v.is_object()).and_then(|v| serde_json::from_value::<LookDef>(v.clone()).ok());
            let vals = |k: &str| -> IndexMap<String, f64> { x.get(k).and_then(|v| v.as_object()).map(|m| m.iter().filter_map(|(a, v)| v.as_f64().map(|p| (a.clone(), p))).collect()).unwrap_or_default() };
            s.manual = vals("manual");
            s.park = vals("park");
            s.sub_level = vals("subLevel");
            s.sub_fade.clear();
            s.held = x.get("held").and_then(|v| v.as_object()).map(|m| m.iter().filter_map(|(k, v)| v.as_u64().map(|n| (k.clone(), n as u32))).collect()).unwrap_or_default();
            let stack: Vec<String> = x.get("stack").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|n| n.as_str().map(String::from)).collect()).unwrap_or_default();
            s.stack = stack.into_iter().filter(|n| self.looks.get(id).map(|l| l.contains_key(n)).unwrap_or(false)).collect();
            let fill = |dst: &mut Frames, src: Option<&Value>, universes: &[u16]| {
                for u in universes {
                    let a = dst.get_mut(u).unwrap();
                    a.iter_mut().for_each(|v| *v = 0.0);
                    if let Some(m) = src.and_then(|v| v.get(u.to_string())).and_then(|v| v.as_object()) {
                        for (i, v) in m { if let (Ok(i), Some(v)) = (i.parse::<usize>(), v.as_f64()) { if i < 512 { a[i] = v as f32; } } }
                    }
                }
            };
            let us = s.universes.clone();
            fill(&mut s.cur, x.get("cur"), &us);
            fill(&mut s.target, x.get("target"), &us);
            for u in &us { let c = s.cur[u].clone(); s.from.insert(*u, c); }
            let remain = if resume_fades { x.get("fadeRemainingMs").and_then(|v| v.as_f64()).unwrap_or(0.0) } else { 0.0 };
            Self::ensure_fade_bufs(s);
            for u in &us {
                s.fs.insert(*u, vec![now; 512]); s.fu.insert(*u, vec![remain; 512]); s.fd.insert(*u, vec![remain; 512]);
                s.fdu.insert(*u, vec![0.0; 512]); s.fdd.insert(*u, vec![0.0; 512]); s.ft.insert(*u, vec![0; 512]);
            }
            s.fade_start = now; s.fade_ms = remain; s.fade_up = remain; s.fade_down = remain; s.delay_up = 0.0; s.delay_down = 0.0; s.fade_end = now + remain; s.fading = remain > 0.0;
            if !s.fading { for u in &us { let t = s.target[u].clone(); s.cur.insert(*u, t); } }
            self.import_lists(id, x, now);
        }
        self.changed = true;
    }

    // ---------- output ----------
    /// Universe -> data and priority. Spaces sharing a universe merge highest-takes-precedence.
    pub fn outputs(&self) -> BTreeMap<u16, OutUniverse> {
        let mut out: BTreeMap<u16, OutUniverse> = BTreeMap::new();
        if self.output_role == "syncing" { return out; }
        let follower = self.output_role == "follower" || self.sacn_backup;
        let mut panic_on: std::collections::BTreeSet<u16> = Default::default();
        for s in self.spaces.values() {
            for u in &s.universes {
                let o = out.entry(*u).or_insert(OutUniverse { data: [0; 512], priority: 0 });
                let shaped = self.shaped(s, *u);
                let c = shaped.as_ref().unwrap_or(&s.cur[u]);
                for i in 0..512 { let v = js_round(c[i] as f64).clamp(0.0, 255.0) as u8; if v > o.data[i] { o.data[i] = v; } }
                if s.panic { panic_on.insert(*u); }
            }
        }
        // sACN priority per universe: the programmer's setting, else the station file's; panic and the backup copy follow it.
        for (u, o) in out.iter_mut() {
            let p = self.universe_priority(*u);
            let panic = panic_on.contains(u);
            let key = match (follower, panic) { (false, false) => "priority", (false, true) => "panic", (true, false) => "backup", (true, true) => "backupPanic" };
            o.priority = p[key].as_u64().unwrap_or(150) as u8;
        }
        out
    }

    fn base_priority(&self, u: u16) -> i64 {
        let best = self.spaces.values().filter(|s| s.universes.contains(&u)).map(|s| s.cfg.priority.unwrap_or(150) as i64).max().unwrap_or(0);
        if best == 0 { 150 } else { best }
    }
    /// A universe's sACN priority and what panic and the backup copy put out: the same spacing as the station's
    /// panicPriority (200) and backupPriority (140) keep from 150.
    pub fn universe_priority(&self, u: u16) -> Value {
        let set = self.rig_state.get("_universes").and_then(|m| m.get(u.to_string())).and_then(|x| x.get("priority")).and_then(|x| x.as_i64());
        let station = self.base_priority(u);
        let base = set.unwrap_or(station);
        let lift = self.ctl.sacn.panic_priority.unwrap_or(200) as i64 - 150;
        let drop = 150 - self.ctl.sacn.backup_priority.unwrap_or(140) as i64;
        let c = |v: i64| v.clamp(1, 200);
        json!({"priority": base, "set": set.is_some(), "stationDefault": station, "panic": c(base + lift), "backup": c(base - drop), "backupPanic": c(base + lift - drop)})
    }
    pub fn universe_priorities(&self) -> Map<String, Value> {
        let mut us: std::collections::BTreeSet<u16> = self.spaces.values().flat_map(|s| s.universes.iter().copied()).collect();
        if let Some(m) = self.rig_state.get("_universes").and_then(|m| m.as_object()) { for k in m.keys() { if let Ok(u) = k.parse() { us.insert(u); } } }
        us.into_iter().map(|u| (u.to_string(), self.universe_priority(u))).collect()
    }
    pub fn set_universe_priority(&mut self, u: i64, priority: Option<i64>, by: &str) -> R {
        if !(1..=63999).contains(&u) { return Err("Universe is 1 to 63999".into()); }
        if let Some(p) = priority { if !(11..=190).contains(&p) { return Err("Priority is 11 to 190, so the backup copy (10 lower) and a panic (50 higher, up to 200) still fit".into()); } }
        let u = u as u16;
        let before = self.universe_priority(u)["priority"].clone();
        let m = self.rig_state.entry("_universes").or_insert_with(|| json!({}));
        if let Some(o) = m.as_object_mut() {
            match priority { Some(p) => { o.insert(u.to_string(), json!({"priority": p})); } None => { o.remove(&u.to_string()); } }
            if o.is_empty() { self.rig_state.remove("_universes"); }
        }
        let now = self.universe_priority(u);
        self.update_looks_tag();
        self.rig_dirty = true;
        self.changed = true;
        let tail = if now["set"].as_bool() == Some(true) { "" } else { " (station file)" };
        let message = format!("Universe {u} sACN priority {before} to {}{tail}", now["priority"]);
        self.log("setup", json!({"by": by, "message": message}));
        let tell = format!("Universe {u} now sends at {} (panic {}, backup {})", now["priority"], now["panic"], now["backup"]);
        let mut r = json!({"ok": true, "universe": u, "message": tell});
        if let (Some(ro), Some(no)) = (r.as_object_mut(), now.as_object()) { for (k, v) in no { ro.insert(k.clone(), v.clone()); } }
        Ok(r)
    }
    /// A look's playback priority (1-10, 5 normal) and intensity merge, from Setup: saved as a new version of the look.
    pub fn set_look_playback(&mut self, id: &str, name: &str, priority: Option<&Value>, intensity: Option<&Value>, by: &str) -> R {
        let def = self.look_def(id, name).cloned().ok_or_else(|| format!("Unknown look: {name}"))?;
        let mut next = def.clone();
        match priority { Some(Value::Null) => next.priority = Some(LOOK_PRIORITY_DEFAULT), Some(v) => { let x = crate::rigedit::jn(Some(v)); next.priority = Some(Some(x).filter(|x| x.fract() == 0.0 && (1.0..=10.0).contains(x)).map(|x| x as i64).ok_or("Look priority is a whole number from 1 to 10 (5 is normal)")?) }, None => {} }
        match intensity { Some(Value::Null) => next.intensity = Some("ltp".into()), Some(v) => next.intensity = Some(v.as_str().unwrap_or("").to_lowercase()), None => {} }
        if let Some(i) = &next.intensity { if i != "ltp" && i != "htp" { return Err("Look intensity is ltp or htp".into()); } }
        let (p, i) = (next.playback_priority(), if next.htp() { "htp" } else { "ltp" });
        if p == def.playback_priority() && next.htp() == def.htp() {
            return Ok(json!({"ok": true, "unchanged": true, "priority": p, "intensity": i}));
        }
        let note = format!("Playback priority {p}, intensity {}", i.to_uppercase());
        let mut r = self.save_look(id, name, &next, by, &note)?;
        r["priority"] = json!(p); r["intensity"] = json!(i);
        if r.get("message").map(|m| !crate::util::truthy(m)).unwrap_or(true) {
            let lower = note.to_lowercase();
            r["message"] = json!(format!("{}: P{}", def.label.clone().filter(|l| !l.is_empty()).unwrap_or_else(|| name.to_string()), &lower[1..]));
        }
        Ok(r)
    }

    /// Group levels in percent for each space: what a visualizer needs.
    pub fn group_levels(&self) -> Map<String, Value> {
        let mut out = Map::new();
        for s in self.spaces.values() {
            let mut groups = Map::new();
            let (mut sum, mut n) = (0.0, 0.0);
            let cct_group = s.cfg.cct.as_ref().map(|c| c.group.as_str());
            for (g, grp) in &s.groups {
                let tot: f64 = grp.ch.iter().map(|c| s.cur[&grp.u][*c as usize - 1] as f64).sum();
                let pct = if grp.ch.is_empty() { 0.0 } else { round1(tot / grp.ch.len() as f64 / 2.55) };
                groups.insert(g.clone(), num(pct));
                if Some(g.as_str()) != cct_group && g != "work" && Some(g.as_str()) != s.cfg.work_lights.as_ref().map(|w| w.group.as_str()) { sum += pct; n += 1.0; }
            }
            out.insert(s.id.clone(), json!({"master": num(if n > 0.0 { round1(sum / n) } else { 0.0 }), "groups": groups, "cct": s.cct.map(num), "work": s.panic}));
        }
        out
    }

    pub fn state(&self) -> Value {
        let now = self.now();
        let spaces: Vec<Value> = self.spaces.values().map(|s| {
            let min = s.cfg.idle_shutoff_min.unwrap_or(0.0);
            let remain = if min > 0.0 && s.look.is_some() && s.look.as_deref() != Some("off") && !s.on_air && !s.panic {
                num(js_round(((min * 60000.0 - (now - s.last_activity)) / 1000.0).max(0.0)))
            } else { Value::Null };
            let def = s.look.as_deref().filter(|l| *l != "auto").and_then(|l| self.look_def(&s.id, l));
            let chase_label = |n: &str| s.chases.get(n).and_then(|d| d.label.clone()).unwrap_or_else(|| n.to_string());
            let look_label = if let Some(c) = &s.chase { json!(format!("FX: {}", chase_label(&c.name))) }
                else if s.look.as_deref() == Some("auto") { json!("Auto (sensor)") }
                else if s.cfg.ltp { self.stack_label(s) }
                else { def.and_then(|d| d.label.clone()).map(Value::from).unwrap_or(Value::Null) };
            json!({
                "id": s.id, "name": s.cfg.name, "kind": s.cfg.kind, "look": s.look, "groups": s.groups.keys().collect::<Vec<_>>(), "lookLabel": look_label,
                "onAir": s.on_air, "panic": s.panic, "linkedTo": s.linked_to, "preview": s.preview.is_some(),
                "held": s.held.iter().map(|(l, v)| json!({"look": l, "onOutput": v, "saved": self.looks.get(&s.id).and_then(|x| x.get(l)).map(|r| r.current)})).collect::<Vec<_>>(),
                "groupLabels": s.cfg.groups.iter().filter_map(|(g, d)| d.label.clone().map(|l| (g.clone(), json!(l)))).collect::<Map<_, _>>(),
                "stack": if s.cfg.ltp { json!(s.stack) } else { Value::Null }, "sections": s.cfg.sections,
                "subs": self.sub_state(&s.id),
                "lists": self.lists_state(&s.id),
                "manual": s.manual.iter().map(|(k, v)| (k.clone(), num(*v))).collect::<Map<_, _>>(),
                "park": s.park.iter().map(|(k, v)| (k.clone(), num(*v))).collect::<Map<_, _>>(),
                "fading": s.fading, "fadeProgress": num(if s.fading && s.fade_ms > 0.0 { round1(((now - s.fade_start) / s.fade_ms).min(1.0)) } else { 1.0 }),
                "trims": s.cfg.trims.as_ref().map(|t| t.iter().map(|(g, label)| (g.clone(), json!({"label": label, "value": num(s.trims[g])}))).collect::<Map<_, _>>()),
                "cct": s.cfg.cct.as_ref().map(|c| json!({"kelvin": s.cct.map(num), "min": num(c.min), "max": num(c.max)})),
                "sensor": s.sensor.as_ref().map(|x| json!({"auto": x.auto, "lux": x.lux.map(num), "smooth": x.smooth.map(|v| num(round1(v))), "level": x.level.map(|v| num(round1(v))),
                    "hold": x.hold, "trim": num(x.trim), "floor": num(x.floor), "ceiling": num(x.ceiling)})),
                "shutoff": if min > 0.0 { json!({"afterMin": num(min), "remainingSec": remain, "warning": s.shutoff_warned}) } else { Value::Null },
                "dayparts": s.cfg.dayparts, "specials": s.cfg.specials, "presets": s.cfg.presets,
                "hits": s.cfg.hits.as_ref().map(|h| h.iter().filter_map(|n| s.chases.get(n).map(|d| json!({
                    "name": n, "label": d.label.clone().unwrap_or_else(|| n.clone()), "loop": d.looped,
                    "runSec": if d.looped { Value::Null } else { num(d.run_sec.unwrap_or(20.0)) }, "steps": d.steps.len()}))).collect::<Vec<_>>()),
                "chase": s.chase.as_ref().map(|c| json!({"name": c.name, "label": chase_label(&c.name), "step": c.step + 1,
                    "steps": s.chases.get(&c.name).map(|d| d.steps.len()).unwrap_or(0), "loop": c.looped,
                    "remainingSec": c.ends_at.map(|e| num(js_round(((e - now) / 1000.0).max(0.0)))), "returnTo": c.prev_look})),
                "looks": self.looks[&s.id].iter().map(|(name, rec)| json!({"name": name,
                    "label": self.look_def(&s.id, name).and_then(|d| d.label.clone()).unwrap_or_else(|| name.clone()),
                    "layer": self.look_def(&s.id, name).and_then(|d| d.layer.clone()),
                    "priority": self.look_def(&s.id, name).map(|d| d.playback_priority()).unwrap_or(LOOK_PRIORITY_DEFAULT),
                    "intensity": if self.look_def(&s.id, name).map(|d| d.htp()).unwrap_or(false) { "htp" } else { "ltp" },
                    "version": rec.current, "versions": rec.versions.len(), "recorded": !s.cfg.looks.contains_key(name)})).collect::<Vec<_>>(),
            })
        }).collect();
        json!({"controller": self.product["name"], "product": self.product, "station": {"id": self.station.0, "name": self.station.1}, "panel": self.panel,
            "role": self.output_role, "time": iso(now), "rundown": self.rundown_state(), "spaces": spaces})
    }

    // ---------- shared rundown: one cue list for every panel, the Stream Deck and PCR triggers ----------
    fn studio_id(&self) -> Option<String> {
        self.panel["studio"].as_str().filter(|id| self.spaces.contains_key(*id)).map(String::from).or_else(|| self.spaces.keys().next().cloned())
    }
    fn rundown_rows(&self) -> Vec<(String, String)> {
        let rows = match &self.rundown_rows {
            Some(r) => r.clone(),
            None => self.studio_id().and_then(|id| self.spaces[&id].cfg.dayparts.clone().map(|d| d.into_iter().map(|l| (id.clone(), l)).collect())).unwrap_or_default(),
        };
        rows.into_iter().filter(|(s, l)| self.spaces.contains_key(s) && self.looks.get(s).map(|x| x.contains_key(l)).unwrap_or(false)).collect()
    }
    pub fn rundown_state(&self) -> Value {
        let rows = self.rundown_rows();
        let next = if rows.is_empty() { 0 } else { self.rundown_next.min(rows.len() - 1) };
        json!({"rows": rows.iter().map(|(s, l)| json!({"space": s, "look": l})).collect::<Vec<_>>(), "next": next, "custom": self.rundown_rows.is_some()})
    }
    pub fn set_rundown(&mut self, rows: Option<&Value>, by: &str) -> R {
        match rows.filter(|v| !v.is_null()) {
            None => self.rundown_rows = None,
            Some(v) => {
                let a = v.as_array().ok_or("rows must be a list of {space, look}")?;
                let mut clean = vec![];
                for r in a.iter().take(200) {
                    let (sp, lk) = (r.get("space").and_then(|v| v.as_str()).unwrap_or(""), r.get("look").and_then(|v| v.as_str()).unwrap_or(""));
                    if !self.spaces.contains_key(sp) || !self.looks.get(sp).map(|x| x.contains_key(lk)).unwrap_or(false) { return Err(format!("Unknown cue {} {}", sp, lk)); }
                    clean.push((sp.to_string(), lk.to_string()));
                }
                self.rundown_rows = Some(clean);
            }
        }
        let n = self.rundown_rows().len();
        if self.rundown_next >= n { self.rundown_next = 0; }
        self.log("rundown", json!({"rows": n, "custom": self.rundown_rows.is_some(), "by": by}));
        self.changed = true;
        let mut out = self.rundown_state(); out["ok"] = json!(true);
        Ok(out)
    }
    /// Move the NEXT pointer: to a row (1-based) or by a step.
    pub fn rundown_cue(&mut self, row: Option<f64>, step: f64) -> R {
        let n = self.rundown_rows().len() as i64;
        if n == 0 { return Ok(json!({"ok": false, "message": "Rundown is empty"})); }
        let cur = (self.rundown_next as i64).min(n - 1);
        let i = match row { Some(r) => r as i64 - 1, None => cur + step as i64 };
        if let Some(r) = row { if i < 0 || i >= n { return Ok(json!({"ok": false, "message": format!("No rundown row {}", num(r))})); } }
        self.rundown_next = (((i % n) + n) % n) as usize;
        self.changed = true;
        Ok(json!({"ok": true, "next": self.rundown_next + 1}))
    }
    /// GO: fire the NEXT row (or a given row) and move NEXT on. On-air lockout applies as for any fire.
    pub fn rundown_go(&mut self, row: Option<f64>, o: &Opts) -> R {
        let rows = self.rundown_rows();
        if rows.is_empty() { return Ok(json!({"ok": false, "message": "Rundown is empty"})); }
        let i = match row { Some(r) => r as i64 - 1, None => self.rundown_next.min(rows.len() - 1) as i64 };
        if i < 0 || i as usize >= rows.len() { return Ok(json!({"ok": false, "message": format!("No rundown row {}", num(row.unwrap_or(0.0)))})); }
        let (sp, lk) = rows[i as usize].clone();
        let mut r = self.fire(&sp, &lk, o, None)?;
        if r.get("ok").and_then(|v| v.as_bool()) == Some(true) { self.rundown_next = (i as usize + 1) % rows.len(); self.changed = true; }
        r["row"] = json!(i + 1); r["next"] = json!(self.rundown_next + 1);
        Ok(r)
    }
}

impl Engine {
    /// The shared programmer PIN record, kept with the rig (rig_state._access) so it is saved in rig.json and
    /// goes to the peer copy with the patch. None clears it.
    pub fn programmer_access(&self) -> Option<&Value> { self.rig_state.get("_access") }
    pub fn set_programmer_pin(&mut self, access: Option<&Value>, by: &str) -> Result<Value, String> {
        if let Some(a) = access { if !crate::access::valid_record(a) { return Err("Bad PIN record".into()); } }
        let had = self.rig_state.contains_key("_access");
        match access {
            Some(a) => { self.rig_state.insert("_access".into(), json!({"salt": a["salt"], "hash": a["hash"], "iter": a["iter"], "at": iso(self.now())})); }
            None => { self.rig_state.remove("_access"); }
        }
        self.update_looks_tag();
        self.rig_dirty = true;
        self.changed = true;
        let what = if access.is_none() { "Programmer PIN cleared" } else if had { "Programmer PIN changed" } else { "Programmer PIN set" };
        self.log("setup", json!({"by": by, "message": what}));
        Ok(json!({"ok": true, "message": what.replace("Programmer ", "")}))
    }
    /// Take the rig edits (rig.json, or the leader's): each space named uses its edited patch, groups and
    /// palettes, the others go back to the station file.
    pub fn load_rig(&mut self, v: &Value) {
        self.rig_state = v.as_object().cloned().unwrap_or_default();
        let ids: Vec<String> = self.spaces.keys().cloned().collect();
        for id in ids { self.rebuild_space(&id); }
        self.update_looks_tag();
        self.changed = true;
    }
}

// ---------- rig: patch, groups, palettes (Setup screens, programmer only), as src/engine.js ----------
impl Engine {
    /// A space's rig as Setup edits it: the edited copy (rig.json) or the station file's.
    pub fn rig_of(&self, id: &str) -> Value {
        let src = self.rig_state.get(id).or_else(|| self.station_rig.get(id)).cloned().unwrap_or(json!({}));
        let pick = |k: &str, d: Value| src.get(k).filter(|v| !v.is_null()).cloned().unwrap_or(d);
        json!({"fixtures": pick("fixtures", json!([])), "fixtureTypes": pick("fixtureTypes", json!({})), "groups": pick("groups", json!({})), "palettes": pick("palettes", json!({}))})
    }
    /// Groups as addresses and the fixtures each holds, from the space's rig. Universes only ever grow while running.
    pub fn rebuild_space(&mut self, id: &str) {
        let rig = self.rig_of(id);
        let Some(s) = self.spaces.get_mut(id) else { return };
        let mut groups = IndexMap::new();
        let mut cfg_groups = IndexMap::new();
        let mut universes = s.universes.clone();
        let add_u = |u: u16, us: &mut Vec<u16>| if !us.contains(&u) { us.push(u); };
        for (g, def) in rig["groups"].as_object().cloned().unwrap_or_default() {
            let ch = def.get("ch").cloned().unwrap_or(Value::Null);
            let gc = GroupCfg { u: def.get("u").filter(|v| !v.is_null()).cloned(), ch: ch.clone(), label: def.get("label").and_then(|l| l.as_str()).map(String::from) };
            let empty = match &ch { Value::Null => true, Value::String(x) => x.is_empty(), Value::Array(a) => a.is_empty(), _ => false };
            let uv = gc.u.as_ref().or(s.cfg.universe.as_ref()).map(crate::util::to_num).unwrap_or(f64::NAN);
            let valid = uv.fract() == 0.0 && (1.0..=63999.0).contains(&uv);
            if empty && !valid { groups.insert(g.clone(), Group { u: 0, ch: vec![] }); cfg_groups.insert(g, gc); continue; }
            if !valid { eprintln!("Space {}, group {}: no valid universe", id, g); continue; }
            let parsed = if empty { Ok(vec![]) } else { parse_channels(&ch) };
            let Ok(list) = parsed else { eprintln!("Space {}, group {}: bad channel list", id, g); continue };
            add_u(uv as u16, &mut universes);
            groups.insert(g.clone(), Group { u: uv as u16, ch: list });
            cfg_groups.insert(g, gc);
        }
        for f in rig["fixtures"].as_array().cloned().unwrap_or_default() {
            let u = crate::rigedit::jn(f.get(2));
            if u.fract() == 0.0 && (1.0..=63999.0).contains(&u) { add_u(u as u16, &mut universes); }
        }
        for u in &universes {
            for b in [&mut s.cur, &mut s.from, &mut s.target] { b.entry(*u).or_insert_with(|| vec![0f32; 512]); }
        }
        s.rig = crate::rig::Rig::from_value(&rig);
        let r = &s.rig;
        s.group_fx = groups.iter().map(|(g, d): (&String, &Group)| (g.clone(), r.group_fixtures(d.u, &d.ch))).collect();
        s.groups = groups;
        s.cfg.groups = cfg_groups;
        s.universes = universes;
    }
    /// The current version of every look in a space, for "what uses this" answers.
    pub fn looks_now(&self, id: &str) -> Map<String, Value> {
        self.looks.get(id).map(|m| m.keys().map(|n| (n.clone(), self.look_def(id, n).map(|d| serde_json::to_value(d).unwrap_or(json!({}))).unwrap_or(json!({})))).collect()).unwrap_or_default()
    }
    /// Groups the space's own settings depend on: those can't be deleted from Setup.
    pub fn locked_groups(&self, id: &str) -> Map<String, Value> {
        let mut out = Map::new();
        let Some(s) = self.spaces.get(id) else { return out };
        let c = &s.cfg;
        if let Some(cc) = &c.cct { out.insert(cc.group.clone(), json!("It sets colour temperature for this space. Change that in the station file first.")); }
        if let Some(w) = &c.work_lights { out.insert(w.group.clone(), json!("It is the work light group. Change that in the station file first.")); }
        if let Some(t) = &c.trims { for g in t.keys() { out.insert(g.clone(), json!("It has a trim on the panel. Change that in the station file first.")); } }
        for (n, ch) in &c.chases {
            let lab = ch.get("label").and_then(|l| l.as_str()).filter(|l| !l.is_empty()).unwrap_or(n);
            for st in ch.get("steps").and_then(|x| x.as_array()).cloned().unwrap_or_default() {
                for g in st.get("groups").and_then(|x| x.as_object()).map(|m| m.keys().cloned().collect::<Vec<_>>()).unwrap_or_default() {
                    out.entry(g).or_insert_with(|| json!(format!("Hit \"{}\" uses it. Change that in the station file first.", lab)));
                }
            }
        }
        out
    }
    /// What the Setup screens read (GET /api/setup/<space>/rig), as rigState in src/engine.js.
    pub fn rig_view(&self, id: &str) -> Result<Value, String> {
        let s = self.space(id)?;
        let rig = self.rig_of(id);
        let looks = self.looks_now(id);
        let locked = self.locked_groups(id);
        let groups: Map<String, Value> = rig["groups"].as_object().cloned().unwrap_or_default().into_iter().map(|(g, d)| {
            let mut d = if d.is_object() { d } else { json!({}) };
            if s.groups.contains_key(&g) {
                let fx: Vec<Value> = s.group_fx.get(&g).map(|l| l.iter().map(|i| json!(s.rig.fixtures[*i].ch)).collect()).unwrap_or_default();
                let used: Vec<Value> = looks.iter().filter(|(_, def)| def.get("groups").and_then(|x| x.get(&g)).map(|v| !v.is_null()).unwrap_or(false)
                    || def.get("palettes").and_then(|x| x.get(&g)).map(crate::util::truthy).unwrap_or(false)).map(|(n, _)| json!(n)).collect();
                d["fixtures"] = json!(fx); d["looks"] = json!(used); d["locked"] = locked.get(&g).cloned().unwrap_or(Value::Null);
            }
            (g, d)
        }).collect();
        let mut profiles: Map<String, Value> = self.library.iter().map(|(k, t)| { let mut t = t.clone(); t["library"] = json!(true); (k.clone(), t) }).collect();
        if let Some(ft) = rig["fixtureTypes"].as_object() { for (k, t) in ft { profiles.insert(k.clone(), t.clone()); } }
        let lk: Vec<Value> = looks.iter().map(|(n, d)| {
            let def: Option<&LookDef> = self.look_def(id, n);
            json!({"name": n, "label": d.get("label").filter(|l| crate::util::truthy(l)).cloned().unwrap_or(json!(n)), "layer": d.get("layer").cloned().unwrap_or(Value::Null),
                "base": d.get("base").map(crate::util::truthy).unwrap_or(false), "priority": def.map(|d| d.playback_priority()).unwrap_or(LOOK_PRIORITY_DEFAULT),
                "intensity": if def.map(|d| d.htp()).unwrap_or(false) { "htp" } else { "ltp" }})
        }).collect();
        // other spaces' fixtures, so the patch grid shows what is already taken on a shared universe
        let others: Vec<Value> = self.spaces.iter().filter(|(k, _)| k.as_str() != id).flat_map(|(k, o)| {
            let r = self.rig_of(k);
            r["fixtures"].as_array().cloned().unwrap_or_default().into_iter().map(|f| {
                let fp = crate::rigedit::jn(r["fixtureTypes"].get(crate::rigedit::js_str(f.get(1))).and_then(|t| t.get("footprint")));
                let n = if fp.is_nan() || fp == 0.0 { 1.0 } else { fp.max(1.0) };
                json!({"space": o.cfg.name, "ch": f[0], "u": f[2], "addr": f[3], "n": num(n), "label": f.get(4).filter(|l| crate::util::truthy(l)).cloned().unwrap_or(json!(""))})
            }).collect::<Vec<_>>()
        }).collect();
        let mine = self.rig_state.get(id);
        Ok(json!({"space": id, "name": s.cfg.name, "edited": mine.is_some(), "editedAt": mine.and_then(|r| r.get("at")).cloned().unwrap_or(Value::Null),
            "editedBy": mine.and_then(|r| r.get("by")).cloned().unwrap_or(Value::Null),
            "fixtures": rig["fixtures"], "fixtureTypes": rig["fixtureTypes"], "groups": groups, "palettes": rig["palettes"], "paletteKinds": crate::rigedit::palette_kinds(),
            "profiles": profiles, "looks": lk, "lookPriorityDefault": LOOK_PRIORITY_DEFAULT, "priorities": Value::Object(self.universe_priorities()), "others": others,
            "subPriorityDefault": SUB_PRIORITY_DEFAULT, "subs": self.sub_state(id),
            "manual": self.spaces[id].manual.iter().map(|(k, v)| (k.clone(), num(*v))).collect::<Map<_, _>>()}))
    }
    /// One edit from the Setup screens. Checks (args.check) only answer what would be affected.
    pub fn edit_rig(&mut self, id: &str, action: &str, args: &Value, by: &str, override_: bool) -> R {
        let (name, on_air) = { let s = self.space(id)?; (s.cfg.name.clone(), s.on_air) };
        if action == "reset" {
            if !self.rig_state.contains_key(id) { return Ok(json!({"ok": true, "message": "Already as the station file has it"})); }
            if on_air && !override_ { return Ok(json!({"ok": false, "refused": "on-air lockout", "message": format!("{} ON AIR. Resetting the patch changes the output now. Override?", name)})); }
            self.rig_state.remove(id);
            self.rig_changed(id, "reset", by, "Patch reset to the station file");
            return Ok(json!({"ok": true, "message": format!("{}: patch, groups and palettes back to the station file", name)}));
        }
        let old = self.rig_of(id);
        let mut work = old.clone();
        let others: Vec<Value> = self.spaces.iter().filter(|(k, _)| k.as_str() != id).map(|(k, o)| { let r = self.rig_of(k); json!({"space": o.cfg.name, "fixtures": r["fixtures"], "fixtureTypes": r["fixtureTypes"]}) }).collect();
        let looks = self.looks_now(id);
        let locked = self.locked_groups(id);
        let empty = json!({});
        let args = if args.is_object() { args } else { &empty };
        let r = crate::rigedit::edit_rig(&mut work, action, args, &crate::rigedit::EditOpts { library: &self.library, others: &others, looks: &looks, locked: &locked })?;
        if args.get("check").map(crate::util::truthy).unwrap_or(false) { return Ok(r); }
        // Most edits change what this space is putting out right now, so they follow the on-air lockout.
        if on_air && !override_ && action != "editGroup" {
            let words: String = action.chars().map(|c| if c.is_ascii_uppercase() { format!(" {}", c.to_ascii_lowercase()) } else { c.to_string() }).collect();
            return Ok(json!({"ok": false, "refused": "on-air lockout", "message": format!("{} ON AIR. This {} can change the output now. Override?", name, words)}));
        }
        work["at"] = json!(iso(self.now()));
        work["by"] = json!(by);
        self.rig_state.insert(id.to_string(), work);
        self.rig_changed(id, action, by, r["message"].as_str().unwrap_or(""));
        // A deleted fixture's recorded levels come out of the looks (new versions, so it can be rolled back).
        if action == "deleteFixture" {
            let ch = crate::rigedit::jn(r.get("deleted"));
            if let Some(f) = old["fixtures"].as_array().and_then(|a| a.iter().find(|f| crate::rigedit::jn(f.get(0)) == ch)) {
                let fp = crate::rigedit::jn(old["fixtureTypes"].get(crate::rigedit::js_str(f.get(1))).and_then(|t| t.get("footprint")));
                let n = if fp.is_nan() || fp == 0.0 { 1 } else { (fp as i64).max(1) };
                let (u, a0) = (crate::rigedit::js_str(f.get(2)), crate::rigedit::jn(f.get(3)) as i64);
                let dead: std::collections::HashSet<String> = (0..n).map(|i| format!("{}/{}", u, a0 + i)).collect();
                let note = format!("Channel {} deleted from the patch", crate::rigedit::js_str(r.get("deleted")));
                for l in r["looks"].as_array().cloned().unwrap_or_default() {
                    let look = l["look"].as_str().unwrap_or("").to_string();
                    let Some(def) = self.look_def(id, &look).cloned() else { continue };
                    let Some(chs) = def.channels.clone() else { continue };
                    let kept: IndexMap<String, f64> = chs.iter().filter(|(k, _)| !dead.contains(*k)).map(|(k, v)| (k.clone(), *v)).collect();
                    if kept.len() != chs.len() { let mut d = def.clone(); d.channels = Some(kept); self.save_look(id, &look, &d, by, &note)?; }
                }
            }
        }
        Ok(r)
    }
    fn rig_changed(&mut self, id: &str, action: &str, by: &str, note: &str) {
        self.rebuild_space(id);
        self.update_looks_tag();
        self.rig_dirty = true;
        self.changed = true;
        self.log("rig", json!({"space": id, "action": action, "by": by, "message": note}));
        self.retarget(id, Some(0.0));
        self.rig_notes.push(json!(id));
    }
}

// ---------- trigger-to-look log and TSL destinations (same as src/engine.js) ----------
impl Engine {
    /// commands::exec wraps each trigger so the log lines it causes are tied to the input that caused them, e.g.
    /// RossTalk "GPI 3" from 10.1.2.3 fired Studio Night, or was refused by the on-air lockout.
    pub fn begin_trigger(&mut self) -> Option<Vec<Value>> { self.cap.replace(vec![]) }
    pub fn end_trigger(&mut self, prev: Option<Vec<Value>>, input: Value, result: Option<&Value>, err: Option<&str>) -> Value {
        let caused = std::mem::replace(&mut self.cap, prev).unwrap_or_default();
        let s = |e: &Value, k: &str| e.get(k).and_then(|x| x.as_str()).map(|x| x.to_string());
        let mut did = vec![];
        for e in &caused {
            let sp = s(e, "space");
            let where_ = match sp.as_deref() {
                Some("all") => "All spaces".to_string(),
                Some(id) if !id.is_empty() => self.spaces.get(id).map(|x| x.cfg.name.clone()).unwrap_or_else(|| id.to_string()),
                _ => String::new(),
            };
            let spv = e.get("space").cloned().unwrap_or(Value::Null);
            let d = match s(e, "type").as_deref().unwrap_or("") {
                "fire" => {
                    let look = e.get("look").cloned().unwrap_or(Value::Null);
                    let ln = look.as_str().unwrap_or("");
                    let label = if !ln.is_empty() && self.spaces.contains_key(sp.as_deref().unwrap_or("")) {
                        self.look_def(sp.as_deref().unwrap_or(""), ln).and_then(|d| d.label.clone()).filter(|l| !l.is_empty()).unwrap_or_else(|| ln.to_string())
                    } else { crate::rigedit::js_str(Some(&look)) };
                    json!({"kind": "fire", "space": spv, "look": look, "text": format!("{}: {}", where_, label)})
                }
                "chase" => json!({"kind": "fx", "space": spv, "chase": e["chase"], "text": format!("{}: FX {}", where_, crate::rigedit::js_str(e.get("chase")))}),
                "onair" => json!({"kind": "onair", "space": spv, "text": format!("{}: {}", where_, if crate::util::truthy(&e["on"]) { "on air" } else { "off air" })}),
                "panic" => json!({"kind": "panic", "space": spv, "text": format!("{}: work light on", where_)}),
                "release" => json!({"kind": "release", "space": spv, "text": format!("{}: work light off", where_)}),
                "cue" => json!({"kind": "cue", "space": spv, "list": e["list"], "q": e["q"], "text": format!("{}: LIST {} cue {}{}", where_, crate::rigedit::js_str(e.get("list")), crate::rigedit::js_str(e.get("q")), e.get("label").and_then(|v| v.as_str()).map(|l| format!(" {l}")).unwrap_or_default())}),
                "cuelist" if ["hold", "resume", "release", "released", "delay started", "cut to end"].contains(&e["what"].as_str().unwrap_or("")) =>
                    json!({"kind": "cuelist", "space": spv, "list": e["list"], "text": format!("{}: LIST {} {}", where_, crate::rigedit::js_str(e.get("list")), e["what"].as_str().unwrap_or(""))}),
                "rundown" => json!({"kind": "rundown", "text": "Rundown changed"}),
                "refused" => json!({"kind": "refused", "space": spv, "text": format!("{}refused ({})", if where_.is_empty() { String::new() } else { format!("{}: ", where_) }, crate::rigedit::js_str(e.get("reason")))}),
                "unmapped" => json!({"kind": "unmapped", "text": "Not mapped to anything"}),
                _ => continue,
            };
            did.push(d);
        }
        let bad = did.iter().any(|d| d["kind"] == "refused" || d["kind"] == "unmapped");
        let ok = err.is_none() && result.map(|r| r.get("ok") != Some(&json!(false)) && !r.get("refused").map(crate::util::truthy).unwrap_or(false)).unwrap_or(true) && !bad;
        let mut entry = Map::new();
        entry.insert("t".into(), json!(iso(self.now())));
        if let Value::Object(i) = &input { for (k, v) in i { entry.insert(k.clone(), v.clone()); } }
        entry.insert("ok".into(), json!(ok));
        entry.insert("did".into(), json!(did));
        let rmsg = result.and_then(|r| r.get("message")).filter(|m| crate::util::truthy(m));
        let message = match err { Some(e) => Some(e.to_string()), None if did.is_empty() => rmsg.map(|m| crate::rigedit::js_str(Some(m))), _ => None };
        if let Some(m) = &message { entry.insert("message".into(), json!(m.chars().take(160).collect::<String>())); }
        let entry = Value::Object(entry);
        self.trigger_log.push(entry.clone());
        if self.trigger_log.len() > 300 { let n = self.trigger_log.len() - 300; self.trigger_log.drain(..n); }
        let texts: Vec<String> = did.iter().map(|d| d["text"].as_str().unwrap_or("").to_string()).collect();
        let summary = if !texts.is_empty() { texts.join("; ") } else { message.clone().map(|m| m.chars().take(160).collect()).unwrap_or_else(|| "nothing".into()) };
        self.log("trigger", json!({"source": input["source"], "input": input["input"], "by": input["by"], "ok": ok, "did": summary}));
        entry
    }
    /// The last n triggers (1 to 300), newest first, optionally from one source.
    pub fn triggers(&self, n: i64, source: Option<&str>) -> Vec<Value> {
        let l: Vec<&Value> = self.trigger_log.iter().filter(|e| source.map(|s| e["source"] == json!(s)).unwrap_or(true)).collect();
        let n = n.clamp(1, 300) as usize;
        l[l.len().saturating_sub(n)..].iter().rev().map(|v| (*v).clone()).collect()
    }

    /// Per space: {protocol: udp|tcp|off, host, port, version: 3.1|5, index, screen, label}. The station file's space
    /// "tsl" is the default; a programmer's Setup edit (rig _tsl) replaces it and goes to the peer copy.
    pub fn tsl_config(&self, id: &str) -> Option<Value> {
        let set = self.rig_state.get("_tsl").and_then(|m| m.get(id)).filter(|v| !v.is_null());
        let c = set.or_else(|| self.station_rig.get(id).and_then(|r| r.get("tsl")).filter(|v| !v.is_null()))?;
        let mut v = crate::tsl::norm_tsl(c);
        v["from"] = json!(if set.is_some() { "setup" } else { "station" });
        Some(v)
    }
    pub fn tsl_configs(&self) -> Map<String, Value> {
        self.spaces.keys().map(|id| (id.clone(), self.tsl_config(id).unwrap_or(Value::Null))).collect()
    }
    pub fn set_tsl(&mut self, id: &str, cfg: Option<&Value>, by: &str) -> R {
        let name = self.space(id)?.cfg.name.clone();
        let mut all = self.rig_state.get("_tsl").and_then(|m| m.as_object()).cloned().unwrap_or_default();
        let msg = match cfg {
            None => { all.remove(id); format!("{} tally back to the station file", name) }
            Some(cfg) => {
                let c = crate::tsl::norm_tsl(cfg);
                let (host, port, idx, v5) = (c["host"].as_str().unwrap_or(""), c["port"].as_f64().unwrap_or(0.0), c["index"].as_f64().unwrap_or(0.0), c["version"] == "5");
                let off = c["protocol"] == "off";
                if !off {
                    if host.is_empty() || host.len() > 253 || !host.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '.' || ch == '-') { return Err("TSL host is an IP address or host name".into()); }
                    if !(1.0..=65535.0).contains(&port) { return Err("TSL port is 1 to 65535".into()); }
                    if !(0.0..=(if v5 { 65534.0 } else { 126.0 })).contains(&idx) { return Err(if v5 { "TSL 5 index is 0 to 65534" } else { "TSL 3.1 address is 0 to 126" }.into()); }
                }
                let m = if off { format!("{} tally off", name) } else {
                    format!("{} tally to {}:{} ({}, TSL {}, index {})", name, host, c["port"], c["protocol"].as_str().unwrap_or("").to_uppercase(), c["version"].as_str().unwrap_or(""), c["index"])
                };
                all.insert(id.to_string(), c);
                m
            }
        };
        if all.is_empty() { self.rig_state.remove("_tsl"); } else { self.rig_state.insert("_tsl".into(), Value::Object(all)); }
        self.update_looks_tag();
        self.rig_dirty = true;
        self.log("setup", json!({"by": by, "message": msg}));
        self.rig_notes.push(Value::Null);
        self.changed = true;
        Ok(json!({"ok": true, "space": id, "tsl": self.tsl_config(id), "message": msg}))
    }

    /// The trigger map in force: a Setup edit (rig _triggers) replaces the station file's whole map.
    pub fn trigger_map(&self, station: &Value) -> Value {
        self.rig_state.get("_triggers").cloned().unwrap_or_else(|| station.clone())
    }

    pub fn set_triggers(&mut self, map: Option<&Value>, by: &str) -> R {
        let msg = match map {
            None => { self.rig_state.remove("_triggers"); "Triggers back to the station file".to_string() }
            Some(m) => {
                let t = norm_triggers(m)?;
                let n: usize = t.values().map(|v| v.as_object().map(|o| o.len()).unwrap_or(0)).sum();
                self.rig_state.insert("_triggers".into(), Value::Object(t));
                format!("Triggers edited ({} mapped)", n)
            }
        };
        self.update_looks_tag();
        self.rig_dirty = true;
        self.log("setup", json!({"by": by, "message": msg}));
        self.rig_notes.push(Value::Null);
        self.changed = true;
        Ok(json!({"ok": true, "triggers": self.rig_state.get("_triggers").cloned().unwrap_or(Value::Null), "message": msg}))
    }
}

// ---------- submasters (stack level 4), as src/engine.js ----------
impl Engine {
    fn subs_of(&self, id: &str) -> Map<String, Value> {
        self.rig_state.get("_subs").and_then(|v| v.get(id)).and_then(|v| v.as_object()).cloned().unwrap_or_default()
    }
    fn sub_default(d: &Value) -> f64 { if d.get("inhibit").and_then(|v| v.as_bool()).unwrap_or(false) { 100.0 } else { 0.0 } }
    fn sub_affecting(s: &Space, id: &str, d: &Value) -> bool {
        let inh = d.get("inhibit").and_then(|v| v.as_bool()).unwrap_or(false);
        let l = s.sub_level.get(id).copied();
        if inh { l.unwrap_or(100.0) < 100.0 } else { l.unwrap_or(0.0) > 0.0 }
    }
    pub fn sub_state(&self, id: &str) -> Value {
        let Some(s) = self.spaces.get(id) else { return json!([]) };
        let mut v: Vec<Value> = self.subs_of(id).iter().map(|(k, d)| json!({
            "id": k, "label": d.get("label").and_then(|x| x.as_str()).unwrap_or(k),
            "priority": d.get("priority").and_then(|x| x.as_i64()).unwrap_or(SUB_PRIORITY_DEFAULT),
            "intensity": if d.get("intensity").and_then(|x| x.as_str()) == Some("ltp") { "ltp" } else { "htp" },
            "channels": d.get("channels").cloned().unwrap_or(Value::Null), "fixtures": d.get("fixtures").cloned().unwrap_or(Value::Null),
            "groups": d.get("groups").cloned().unwrap_or(json!([])), "inhibit": d.get("inhibit").and_then(|x| x.as_bool()).unwrap_or(false),
            "level": num(s.sub_level.get(k).copied().unwrap_or(0.0)),
        })).collect();
        v.sort_by(|a, b| a["label"].as_str().unwrap_or("").to_lowercase().cmp(&b["label"].as_str().unwrap_or("").to_lowercase()));
        json!(v)
    }
    fn sub_id(&self, id: &str, spec: &Value) -> String {
        let src = spec.get("id").filter(|v| truthy(v)).or_else(|| spec.get("label").filter(|v| truthy(v)));
        let raw0 = src.map(|v| crate::rigedit::js_str(Some(v))).unwrap_or_default().trim().to_lowercase();
        let mut raw = String::new();
        let mut dash = false;
        for ch in raw0.chars() { if ch.is_ascii_lowercase() || ch.is_ascii_digit() { raw.push(ch); dash = false; } else if !dash { raw.push('-'); dash = true; } }
        let raw = raw.trim_matches('-').to_string();
        let subs = self.subs_of(id);
        if !raw.is_empty() { return raw; }
        if spec.get("id").map(truthy).unwrap_or(false) { return raw; }
        let mut n = subs.len() + 1;
        while subs.contains_key(&format!("sub{n}")) { n += 1; }
        format!("sub{n}")
    }
    pub fn save_sub(&mut self, id: &str, spec: &Value, by: &str, ovr: bool) -> R {
        self.space(id)?;
        let sid = self.sub_id(id, spec);
        let had = self.subs_of(id).get(&sid).cloned();
        let present = |v: Option<&Value>| v.filter(|x| !x.is_null()).cloned();
        let raw = present(spec.get("fixtures")).or_else(|| present(spec.get("channels")))
            .or_else(|| had.as_ref().and_then(|h| present(h.get("fixtures")))).or_else(|| had.as_ref().and_then(|h| present(h.get("channels")))).unwrap_or(Value::Null);
        let dmx = match &raw { Value::String(t) => t.contains('/'), Value::Object(m) => m.keys().any(|k| k.contains('/')), _ => false };
        let (ckey, content) = if dmx { ("channels", parse_address_list(&raw)?) } else { ("fixtures", parse_fixture_channels(&raw)?) };
        let s = &self.spaces[id];
        let groups: Vec<String> = match spec.get("groups").filter(|v| !v.is_null()) {
            Some(g) => { let mut out: Vec<String> = vec![]; let list = match g { Value::Array(a) => a.clone(), o => vec![o.clone()] };
                for x in list { let n = crate::rigedit::js_str(Some(&x)); if s.groups.contains_key(&n) && !out.contains(&n) { out.push(n); } } out }
            None => had.as_ref().and_then(|h| h.get("groups")).and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default(),
        };
        let priority = match spec.get("priority").filter(|v| !v.is_null()) {
            None => had.as_ref().and_then(|h| h.get("priority")).and_then(|v| v.as_i64()).unwrap_or(SUB_PRIORITY_DEFAULT),
            Some(v) => { let f = v.as_f64().or_else(|| v.as_str().and_then(|x| x.parse().ok())).unwrap_or(f64::NAN);
                if f.fract() != 0.0 || !(1.0..=10.0).contains(&f) { return Err("Submaster priority is a whole number from 1 to 10 (8 wins over a normal cue)".into()); } f as i64 }
        };
        let had_int = had.as_ref().and_then(|h| h.get("intensity")).and_then(|v| v.as_str()).map(String::from);
        let mut intensity = spec.get("intensity").filter(|v| !v.is_null()).map(|v| crate::rigedit::js_str(Some(v)).to_lowercase()).unwrap_or_else(|| had_int.clone().unwrap_or_else(|| "htp".into()));
        let had_inh = had.as_ref().and_then(|h| h.get("inhibit")).and_then(|v| v.as_bool()).unwrap_or(false);
        let mut inhibit = spec.get("inhibit").filter(|v| !v.is_null()).map(truthy).unwrap_or(had_inh);
        if intensity == "inhibit" { inhibit = true; intensity = if had_int.as_deref() == Some("ltp") { "ltp".into() } else { "htp".into() }; }
        if intensity != "ltp" && intensity != "htp" { return Err("Submaster intensity is ltp or htp".into()); }
        let affecting = { let l = s.sub_level.get(&sid).copied(); if inhibit { l.unwrap_or(100.0) < 100.0 } else { l.unwrap_or(0.0) > 0.0 } };
        if s.on_air && !ovr && had.is_some() && affecting {
            return Ok(json!({"ok": false, "refused": "on-air lockout", "message": format!("{} ON AIR. This submaster is affecting output. Override?", s.cfg.name)}));
        }
        let label: String = spec.get("label").filter(|v| truthy(v)).map(|v| crate::rigedit::js_str(Some(v)))
            .or_else(|| had.as_ref().and_then(|h| h.get("label")).and_then(|v| v.as_str()).map(String::from)).unwrap_or_else(|| sid.clone()).chars().take(40).collect();
        let mut rec = json!({"label": label, "priority": priority, "intensity": intensity});
        if inhibit { rec["inhibit"] = json!(true); }
        rec[ckey] = Value::Object(content.iter().map(|(k, v)| (k.clone(), num(*v))).collect());
        if !groups.is_empty() { rec["groups"] = json!(groups); }
        {
            let all = self.rig_state.entry("_subs").or_insert_with(|| json!({}));
            if !all.get(id).map(|v| v.is_object()).unwrap_or(false) { all[id] = json!({}); }
            all[id][&sid] = rec;
        }
        {
            let sp = self.space_mut(id);
            match sp.sub_level.get(&sid).copied() {
                None => { sp.sub_level.insert(sid.clone(), if inhibit { 100.0 } else { 0.0 }); }
                Some(l) => if inhibit && !had_inh && l == 0.0 { sp.sub_level.insert(sid.clone(), 100.0); },
            }
        }
        self.rig_dirty = true; self.changed = true;
        self.retarget(id, Some(0.0));
        let tag = if inhibit { "INHIBIT".to_string() } else { format!("P{} {}", priority, intensity.to_uppercase()) };
        self.log("setup", json!({"space": id, "by": by, "message": format!("Submaster {label} · {tag}")}));
        let level = num(self.spaces[id].sub_level[&sid]);
        Ok(json!({"ok": true, "id": sid, "label": label, "priority": priority, "intensity": intensity, "level": level, "message": format!("Submaster {label}")}))
    }
    pub fn delete_sub(&mut self, id: &str, sid: &str, by: &str, ovr: bool) -> R {
        self.space(id)?;
        let Some(d) = self.subs_of(id).get(sid).cloned() else { return Ok(json!({"ok": false, "message": format!("No submaster {sid}")})) };
        let s = &self.spaces[id];
        if s.on_air && !ovr && Self::sub_affecting(s, sid, &d) {
            return Ok(json!({"ok": false, "refused": "on-air lockout", "message": format!("{} ON AIR. This submaster is affecting output. Override?", s.cfg.name)}));
        }
        if let Some(all) = self.rig_state.get_mut("_subs").and_then(|v| v.as_object_mut()) {
            if let Some(m) = all.get_mut(id).and_then(|v| v.as_object_mut()) { m.remove(sid); if m.is_empty() { all.remove(id); } }
            if all.is_empty() { self.rig_state.remove("_subs"); }
        }
        { let sp = self.space_mut(id); sp.sub_level.shift_remove(sid); sp.sub_fade.shift_remove(sid); }
        self.rig_dirty = true; self.changed = true;
        self.retarget(id, Some(0.0));
        let label = d.get("label").and_then(|v| v.as_str()).unwrap_or(sid).to_string();
        self.log("setup", json!({"space": id, "by": by, "message": format!("Submaster {label} deleted")}));
        Ok(json!({"ok": true, "id": sid, "message": format!("Submaster {label} deleted")}))
    }
    /// time: seconds, "10", "10/3" (up/down). A hand fader move passes no time and is instant.
    pub fn set_sub_level(&mut self, id: &str, sid: &str, level: &Value, time: Option<&Value>, by: &str) -> R {
        self.space(id)?;
        let Some(d) = self.subs_of(id).get(sid).cloned() else { return Err(format!("Unknown submaster: {sid}")) };
        let l = level.as_f64().or_else(|| level.as_str().and_then(|x| x.trim().parse().ok())).unwrap_or(f64::NAN);
        if !l.is_finite() { return Err("Submaster level is 0 to 100".into()); }
        let n = round1(clamp(l, 0.0, 100.0));
        let from = self.spaces[id].sub_level.get(sid).copied().unwrap_or(Self::sub_default(&d));
        let secs = match time.filter(|v| !v.is_null()) {
            None => 0.0,
            Some(t) => {
                let txt = match t { Value::String(x) => x.clone(), v => crate::rigedit::js_str(Some(v)) };
                let first = txt.trim().split_whitespace().next().unwrap_or("").to_string();
                let (u, dn) = match first.split_once('/') { Some((a, b)) => { let a: f64 = a.parse().unwrap_or(0.0); (a, b.parse().unwrap_or(a)) }, None => { let a: f64 = first.parse().unwrap_or(0.0); (a, a) } };
                (if n >= from { u } else { dn }).max(0.0)
            }
        };
        let now = self.now();
        {
            let sp = self.space_mut(id);
            sp.sub_fade.shift_remove(sid);
            if secs > 0.0 && n != from { sp.sub_fade.insert(sid.to_string(), (from, n, now, secs * 1000.0)); }
            else { sp.sub_level.insert(sid.to_string(), n); }
        }
        self.touch_space(id);
        self.retarget(id, Some(0.0));
        let msg = if secs > 0.0 { format!("Sub {sid} to {} in {}s", num(n), num(secs)) } else { format!("Sub {sid} at {}", num(n)) };
        Ok(json!({"ok": true, "id": sid, "level": num(n), "time": num(secs), "by": by, "message": msg}))
    }
    fn advance_sub_fades(&mut self, id: &str, now: f64) -> bool {
        if self.spaces[id].sub_fade.is_empty() { return false; }
        {
            let sp = self.space_mut(id);
            let fades: Vec<(String, (f64, f64, f64, f64))> = sp.sub_fade.iter().map(|(k, v)| (k.clone(), *v)).collect();
            for (k, (from, to, t0, ms)) in fades {
                let p = ((now - t0) / ms).min(1.0);
                sp.sub_level.insert(k.clone(), round1(from + (to - from) * p));
                if p >= 1.0 { sp.sub_fade.shift_remove(&k); }
            }
        }
        self.retarget(id, Some(0.0));
        true
    }
    /// Each sub's addresses as (universe, index 0-511, full %), from its fixtures (intensity addresses) or DMX channels.
    fn sub_addrs(&self, s: &Space, d: &Value) -> Vec<(u16, usize, f64)> {
        let mut rows = vec![];
        if let Some(fx) = d.get("fixtures").and_then(|v| v.as_object()) {
            let rig = self.rig_of(&s.id);
            let fixtures = rig["fixtures"].as_array().cloned().unwrap_or_default();
            for (ch, full) in fx {
                let Ok(chn) = ch.parse::<f64>() else { continue };
                let Some(f) = fixtures.iter().find(|x| x.get(0).and_then(|v| v.as_f64()) == Some(chn)) else { continue };
                let tname = crate::rigedit::js_str(f.get(1));
                let t = rig["fixtureTypes"].get(&tname);
                let addrs = if t.is_some() { crate::rigedit::intensity_addrs(f, t) } else { vec![f.get(3).and_then(|v| v.as_f64()).unwrap_or(0.0) as i64] };
                let u = f.get(2).and_then(|v| v.as_f64()).unwrap_or(0.0) as u16;
                for a in addrs { if a >= 1 { rows.push((u, (a - 1) as usize, clamp(full.as_f64().unwrap_or(0.0), 0.0, 100.0))); } }
            }
        }
        if let Some(ch) = d.get("channels").and_then(|v| v.as_object()) {
            for (k, full) in ch {
                let Some((u, c)) = k.split_once('/').and_then(|(u, c)| Some((u.parse::<u16>().ok()?, c.parse::<usize>().ok()?))) else { continue };
                if c >= 1 { rows.push((u, c - 1, clamp(full.as_f64().unwrap_or(0.0), 0.0, 100.0))); }
            }
        }
        rows
    }
    /// Which playback priority owns each address now: the highest priority of the looks (or FX step) naming it.
    fn owners(&self, s: &Space) -> BTreeMap<u16, Vec<i64>> {
        let mut own: BTreeMap<u16, Vec<i64>> = s.universes.iter().map(|u| (*u, vec![0i64; 512])).collect();
        let items = if s.preview.is_some() { vec![] } else { self.level_two(s) };
        let mut defs: Vec<&LookDef> = vec![];
        if let Some(p) = &s.preview { defs.push(p); }
        else {
            let sensor_auto = !s.cfg.ltp && s.sensor.as_ref().map(|x| x.auto && x.level.is_some()).unwrap_or(false);
            defs.extend(items.iter().filter(|x| !(sensor_auto && x.kind == "look")).map(|x| x.def.as_ref()));
        }
        if let Some(c) = &s.chase { if let Some(step) = s.chases.get(&c.name).and_then(|d| d.steps.get(c.step)) { defs.push(step); } }
        for d in defs {
            let p = d.playback_priority();
            let mut mark: Frames = s.universes.iter().map(|u| (*u, vec![-1f32; 512])).collect();
            self.apply_def(s, d, &mut mark, true, true);
            for (u, m) in &mark { let w = own.entry(*u).or_insert_with(|| vec![0; 512]); for i in 0..512 { if m[i] != -1.0 && p >= w[i] { w[i] = p; } } }
        }
        own
    }
    fn apply_subs(&self, s: &Space, out: &mut Frames) {
        let subs = self.subs_of(&s.id);
        if subs.is_empty() { return; }
        let mut list: Vec<(&String, &Value)> = subs.iter().collect();
        let pri = |d: &Value| d.get("priority").and_then(|v| v.as_i64()).unwrap_or(SUB_PRIORITY_DEFAULT);
        list.sort_by(|a, b| pri(a.1).cmp(&pri(b.1)).then(a.0.cmp(b.0)));
        let mut own = self.owners(s);
        let mut scale: BTreeMap<(u16, usize), f64> = BTreeMap::new();
        for (sid, d) in list {
            let level = s.sub_level.get(sid).copied().unwrap_or(Self::sub_default(d)) / 100.0;
            if d.get("inhibit").and_then(|v| v.as_bool()).unwrap_or(false) {
                if level >= 1.0 { continue; }
                for (u, i, full) in self.sub_addrs(s, d) {
                    let f = 1.0 - (full / 100.0) * (1.0 - level);
                    let e = scale.entry((u, i)).or_insert(1.0); if f < *e { *e = f; }
                }
                continue;
            }
            if level <= 0.0 { continue; }
            let p = pri(d);
            let htp = d.get("intensity").and_then(|v| v.as_str()) != Some("ltp");
            for (u, i, full) in self.sub_addrs(s, d) {
                let x = (full * 2.55 * level) as f32;
                let (Some(o), Some(w)) = (out.get_mut(&u), own.get_mut(&u)) else { continue };
                if i > 511 { continue; }
                if p > w[i] { o[i] = x; w[i] = p; } else if p == w[i] { o[i] = if htp { o[i].max(x) } else { x }; }
            }
        }
        for ((u, i), f) in scale { if let Some(o) = out.get_mut(&u) { if i < 512 { o[i] = (o[i] as f64 * f) as f32; } } }
    }
}

// ---------- output shaping, the last step before DMX (after the whole priority stack), as src/engine.js ----------
impl Engine {
    /// Per intensity address: the fixture type's output {curve, min, max, rampUp, rampDown}, then the space's outputs override.
    fn out_profiles(&self, s: &Space) -> BTreeMap<(u16, usize), Map<String, Value>> {
        let mut map: BTreeMap<(u16, usize), Map<String, Value>> = BTreeMap::new();
        let rig = self.rig_of(&s.id);
        if let Some(fx) = rig["fixtures"].as_array() {
            for f in fx {
                let t = rig["fixtureTypes"].get(crate::rigedit::js_str(f.get(1)));
                let Some(out) = t.and_then(|t| t.get("output")).and_then(|v| v.as_object()) else { continue };
                let u = f.get(2).and_then(|v| v.as_f64()).unwrap_or(0.0) as u16;
                for a in crate::rigedit::intensity_addrs(f, t) { if a >= 1 { map.insert((u, (a - 1) as usize), out.clone()); } }
            }
        }
        for (k, o) in s.cfg.outputs.iter().flatten() {
            let Some((u, c)) = k.split_once('/').and_then(|(u, c)| Some((u.parse::<u16>().ok()?, c.parse::<usize>().ok()?))) else { continue };
            if c < 1 { continue; }
            let e = map.entry((u, c - 1)).or_default();
            if let Some(o) = o.as_object() { for (kk, vv) in o { e.insert(kk.clone(), vv.clone()); } }
        }
        map
    }
    fn shaped(&self, s: &Space, u: u16) -> Option<Vec<f32>> {
        let map = self.out_profiles(s);
        if map.is_empty() { return None; }
        let now = self.now();
        let mut out = s.cur[&u].clone();
        let mut st = s.ramp.lock().unwrap();
        let last = *st.0.entry(u).or_insert(now);
        let dt = (now - last) / 1000.0;
        let f = |p: &Map<String, Value>, k: &str| p.get(k).and_then(|v| v.as_f64());
        for ((pu, i), p) in &map {
            if *pu != u || *i > 511 { continue; }
            let mut x = clamp(out[*i] as f64 / 255.0, 0.0, 1.0);
            x = crate::config::shape_curve(p.get("curve"), x);
            let (lo, hi) = (clamp(f(p, "min").unwrap_or(0.0), 0.0, 100.0) / 100.0, clamp(f(p, "max").unwrap_or(100.0), 0.0, 100.0) / 100.0);
            x = lo + (hi - lo) * x;
            let (ru, rd) = (f(p, "rampUp").unwrap_or(0.0), f(p, "rampDown").unwrap_or(0.0));
            if ru > 0.0 || rd > 0.0 {
                let r = st.1.get(&(u, *i)).copied().unwrap_or(x);
                let d = x - r;
                let lim = if d > 0.0 { if ru > 0.0 { dt / ru } else { 1.0 } } else if rd > 0.0 { dt / rd } else { 1.0 };
                x = if d.abs() <= lim { x } else { r + d.signum() * lim };
                st.1.insert((u, *i), x);
            }
            out[*i] = (x * 255.0) as f32;
        }
        st.0.insert(u, now);
        Some(out)
    }
}

// ---------- SOURCE: which layer of the priority stack gives an address its value now, top layer first ----------
impl Engine {
    pub fn source_of(&self, id: &str, key: &str) -> R {
        let s = self.space(id)?;
        let (u, c) = key.split_once('/').and_then(|(u, c)| Some((u.parse::<u16>().ok()?, c.parse::<usize>().ok()?))).ok_or_else(|| format!("Bad address {key}"))?;
        let i = c.wrapping_sub(1);
        let value = num(round1(s.target.get(&u).and_then(|a| a.get(i)).copied().unwrap_or(0.0) as f64 / 2.55));
        let names = |d: &LookDef| -> bool {
            let mut m: Frames = s.universes.iter().map(|x| (*x, vec![-1f32; 512])).collect();
            m.entry(u).or_insert_with(|| vec![-1f32; 512]);
            self.apply_def(s, d, &mut m, true, true);
            m[&u].get(i).map(|v| *v != -1.0).unwrap_or(false)
        };
        let items: Vec<cuelists::Item> = if let Some(p) = &s.preview { vec![cuelists::Item { kind: "look", name: "preview".into(), q: None, def: std::borrow::Cow::Borrowed(p), order: 0.0 }] }
            else { self.level_two(s) };
        let mut looks = Value::Null;
        let mut best = -1i64;
        for it in items {
            let d = it.def.as_ref();
            if names(d) && d.playback_priority() >= best {
                best = d.playback_priority();
                if it.kind == "list" { looks = self.list_source(s, &it.name, it.q.as_deref().unwrap_or(""), key, u as u32 * 512 + i as u32); continue; }
                let name = self.look_def(id, &it.name).and_then(|x| x.label.clone()).unwrap_or(it.name.clone());
                looks = json!({"layer": if s.preview.is_some() { "preview" } else { "look" }, "name": name});
            }
        }
        let at = |layer: &str, name: String| Ok(json!({"key": key, "value": value, "layer": layer, "name": name, "under": looks}));
        if s.panic { return at("work light", "WORK LIGHT".into()); }
        if let Some(g) = self.work_lights_held(s) {
            if g.u == u && g.ch.contains(&(c as u16)) {
                let wg = s.cfg.work_lights.as_ref().map(|w| w.group.clone()).unwrap_or_default();
                let label = s.cfg.groups.get(&wg).and_then(|x| x.label.clone()).unwrap_or_else(|| "work lights".into());
                return at("work-light hold", label);
            }
        }
        if let Some(v) = s.park.get(key) { return at("park", format!("PARK {}%", num(*v))); }
        if let Some(v) = s.manual.get(key) { return at("manual", format!("MANUAL {}%", num(*v))); }
        for (sid, d) in self.subs_of(id) {
            let level = s.sub_level.get(&sid).copied().unwrap_or(Self::sub_default(&d));
            let inh = d.get("inhibit").and_then(|v| v.as_bool()).unwrap_or(false);
            if (if inh { level < 100.0 } else { level > 0.0 }) && self.sub_addrs(s, &d).iter().any(|(su, si, _)| *su == u && *si == i) {
                return at("sub", format!("SUB {} at {}%", d.get("label").and_then(|v| v.as_str()).unwrap_or(&sid), num(level)));
            }
        }
        if let Some(ch) = &s.chase {
            if let Some(step) = s.chases.get(&ch.name).and_then(|d| d.steps.get(ch.step)) {
                if names(step) { return at("fx", format!("FX {}", s.chases.get(&ch.name).and_then(|d| d.label.clone()).unwrap_or_else(|| ch.name.clone()))); }
            }
        }
        Ok(if looks.is_null() { json!({"key": key, "value": value, "layer": "none", "name": "nothing", "under": null}) }
           else { json!({"key": key, "value": value, "layer": looks["layer"], "name": looks["name"], "under": null}) })
    }
}

/// Trigger map from the Setup editor: only the four kinds, keys checked, each action a plain object. Same rules as Node.
pub fn norm_triggers(map: &Value) -> Result<Map<String, Value>, String> {
    let m = map.as_object().ok_or("Triggers are an object")?;
    let digits = |k: &str, max: usize| !k.is_empty() && k.len() <= max && k.chars().all(|c| c.is_ascii_digit());
    let mut out = Map::new();
    for (kind, name) in [("rosstalk", "RossTalk string"), ("gpi", "GPI number"), ("cc", "CC bank/page/button"), ("closures", "Closure number")] {
        let Some(v) = m.get(kind).filter(|v| !v.is_null()) else { continue };
        let km = v.as_object().ok_or(format!("{} is an object", kind))?;
        let mut o = Map::new();
        for (k, a) in km {
            let ok = match kind {
                "rosstalk" => !k.trim().is_empty() && k.chars().count() <= 120 && !k.contains(['\r', '\n']),
                "cc" => { let p: Vec<&str> = k.split('/').collect(); p.len() == 3 && p.iter().all(|x| digits(x, 9)) }
                _ => digits(k, 4),
            };
            if !ok { return Err(format!("Bad {}: {}", name, k)); }
            if !a.is_object() { return Err(format!("{} {} needs an action", name, k)); }
            o.insert(k.clone(), a.clone());
        }
        if !o.is_empty() { out.insert(kind.into(), Value::Object(o)); }
    }
    Ok(out)
}
