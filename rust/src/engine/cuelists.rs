//! Cue lists and tracking (docs/design/tracking-spec.md), the same as the cue list section of src/engine.js.
//! A list is one more layer in the looks level: its state at the current cue is merged with the look stack by
//! priority, then by when it last took (base looks sit underneath). The state is worked out from the list's data
//! alone, never by replaying cues, so GO, BACK, GOTO and a restart all land on the same output.
use super::*;
use crate::config::Fade;
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

fn is_false(b: &bool) -> bool { !*b }
fn d_mode() -> String { "cue-only".into() }
fn d_pri() -> i64 { LOOK_PRIORITY_DEFAULT }
fn d_role() -> String { "layer".into() }
pub const LIST_MODES: [&str; 3] = ["cue-only", "track", "clock"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CueList {
    #[serde(default)]
    pub label: String,
    #[serde(default = "d_mode")]
    pub mode: String,
    #[serde(default = "d_pri")]
    pub priority: i64,
    #[serde(default = "d_role")]
    pub role: String,
    #[serde(default, rename = "releaseOnBase")]
    pub release_on_base: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub intensity: Option<String>,
    #[serde(default)]
    pub cues: Vec<Cue>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct Cue {
    pub q: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub look: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub only: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub moves: Option<IndexMap<String, f64>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blocked: Option<IndexMap<String, f64>>,
    /// {up, down, delayUp, delayDown}
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time: Option<Value>,
    /// [{target, attr, up, down, delayUp, delayDown}]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub discrete: Option<Vec<Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub follow: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hang: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
    /// a count, or "inf"
    #[serde(default, rename = "loop", skip_serializing_if = "Option::is_none")]
    pub loop_: Option<Value>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub block: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub allfade: bool,
}

/// A list's playback in one space.
#[derive(Debug, Clone, Default)]
pub struct ListRt {
    pub q: Option<String>,
    pub taken_at: u64,
    pub started_at: f64,
    pub complete_at: f64,
    pub follow_at: Option<f64>,
    pub hang_at: Option<f64>,
    /// when HOLD froze it
    pub held: Option<f64>,
    pub rushed: bool,
    pub loops: IndexMap<String, i64>,
}

/// Which addresses a retarget restarts even where the level does not change.
pub enum Touch { None, All, Marks(Frames) }

/// One layer of the looks level, in merge order.
pub struct Item<'a> { pub kind: &'static str, pub name: String, pub q: Option<String>, pub def: Cow<'a, LookDef>, pub order: f64 }

type State = BTreeMap<u32, f32>;

fn js_num(x: f64) -> String { if x.fract() == 0.0 && x.abs() < 9.0e15 { format!("{}", x as i64) } else { format!("{}", x) } }
/// Cue numbers are strings compared as numbers: "1", "2.5", up to 3 decimal places.
pub fn norm_q(v: &Value) -> Result<String, String> {
    let s = match v { Value::String(x) => x.trim().to_string(), Value::Number(n) => js_num(n.as_f64().unwrap_or(f64::NAN)), _ => String::new() };
    let (a, b) = match s.split_once('.') { Some((a, b)) => (a, Some(b)), None => (s.as_str(), None) };
    let digits = |x: &str| !x.is_empty() && x.bytes().all(|c| c.is_ascii_digit());
    if !digits(a) || b.map(|b| !digits(b) || b.len() > 3).unwrap_or(false) {
        return Err(format!("Bad cue number {}. Use 1, 2.5 or 14.125", match v { Value::String(x) => x.clone(), o => o.to_string() }));
    }
    Ok(js_num(s.parse::<f64>().unwrap_or(0.0)))
}
fn qn(q: &str) -> f64 { q.parse().unwrap_or(0.0) }
fn akey(s: &str) -> Option<u32> { let (u, c) = s.split_once('/')?; Some(u.parse::<u32>().ok()? * 512 + c.parse::<u32>().ok()? - 1) }
fn astr(k: u32) -> String { format!("{}/{}", k / 512, k % 512 + 1) }
fn pct_of(v: f32) -> f64 { ((v as f64 / 2.55) * 1000.0).round() / 1000.0 }
fn parse_moves(m: &Value, q: &str) -> Result<IndexMap<String, f64>, String> {
    let mut out = IndexMap::new();
    for (k, v) in m.as_object().into_iter().flatten() {
        let ok = k.split_once('/').and_then(|(u, c)| Some((u.parse::<u32>().ok()?, c.parse::<u32>().ok()?))).filter(|(u, c)| *u >= 1 && (1..=512).contains(c));
        let Some((u, c)) = ok else { return Err(format!("Cue {q}: bad address {k}")) };
        let p = v.as_f64().or_else(|| v.as_str().and_then(|x| x.trim().parse().ok())).unwrap_or(f64::NAN);
        if !(0.0..=100.0).contains(&p) { return Err(format!("Cue {q}: level for {k} is 0 to 100")); }
        out.insert(format!("{u}/{c}"), (p * 1000.0).round() / 1000.0);
    }
    Ok(out)
}
fn fade_json(f: &Fade) -> Value { json!({"up": num(f.up), "down": num(f.down), "delayUp": num(f.delay_up), "delayDown": num(f.delay_down)}) }
fn span(f: &Fade) -> f64 { (f.delay_up + f.up).max(f.delay_down + f.down) }
fn vstr(v: Option<&Value>) -> Option<String> { v.filter(|x| !x.is_null()).map(|x| match x { Value::String(s) => s.clone(), o => o.to_string() }).filter(|s| !s.is_empty()) }

impl Engine {
    pub fn list_def(&self, sp: &str, id: &str) -> Option<&CueList> { self.cue_lists.get(sp)?.get(id) }
    fn list_of(&self, sp: &str, id: &str) -> Result<&CueList, String> {
        let name = self.space(sp)?.cfg.name.clone();
        self.list_def(sp, id).ok_or_else(|| format!("No cue list {id} in {name}"))
    }
    fn rt_mut(&mut self, sp: &str, id: &str) -> &mut ListRt { self.space_mut(sp).lists.entry(id.to_string()).or_default() }
    fn rt(&self, sp: &str, id: &str) -> ListRt { self.spaces.get(sp).and_then(|s| s.lists.get(id)).cloned().unwrap_or_default() }
    /// Fades started by a list carry its tag, so HOLD can freeze them and GO can start a delay or cut to the end.
    fn tag_of(&mut self, sp: &str, id: &str) -> u16 {
        let s = self.space_mut(sp);
        if let Some(n) = s.tags.iter().position(|t| t == id) { if n > 0 { return n as u16; } }
        s.tags.push(id.to_string());
        (s.tags.len() - 1) as u16
    }

    pub fn save_list(&mut self, sp: &str, id: &str, data: &Value, by: &str) -> R {
        let id = id.trim();
        if id.is_empty() || id.len() > 20 || !id.chars().all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c)) {
            return Err("A list number is up to 20 letters, digits, dots, dashes or underscores".into());
        }
        let mut l = self.norm_list(self.space(sp)?, data)?;
        self.materialize_blocks(&self.spaces[sp], &mut l);
        let n = l.cues.len();
        self.cue_lists.entry(sp.to_string()).or_default().insert(id.to_string(), l);
        self.lists_changed(sp, Some(id), by, "save");
        Ok(json!({"ok": true, "space": sp, "list": id, "cues": n}))
    }
    pub fn delete_list(&mut self, sp: &str, id: &str, by: &str) -> R {
        self.list_of(sp, id)?;
        self.cue_lists.get_mut(sp).unwrap().shift_remove(id);
        if self.rt(sp, id).q.is_some() {
            self.reset_rt(sp, id);
            let tag = self.tag_of(sp, id);
            self.retarget_opts(sp, Fade::uniform(self.ctl.default_fade_sec.unwrap_or(3.0)), tag, None, None, Touch::None);
        }
        self.space_mut(sp).lists.shift_remove(id);
        self.lists_changed(sp, None, by, &format!("delete list {id}"));
        Ok(json!({"ok": true, "space": sp, "list": id, "deleted": true}))
    }
    fn norm_list(&self, s: &Space, d: &Value) -> Result<CueList, String> {
        let mode = d.get("mode").and_then(|v| v.as_str()).unwrap_or("cue-only").to_string();
        if !LIST_MODES.contains(&mode.as_str()) { return Err(format!("List mode is {}", LIST_MODES.join(", "))); }
        let role = if d.get("role").and_then(|v| v.as_str()) == Some("hold") { "hold" } else { "layer" };
        let priority = match d.get("priority").filter(|v| !v.is_null()) { None => if role == "hold" { 8.0 } else { LOOK_PRIORITY_DEFAULT as f64 }, Some(v) => crate::util::to_num(v) };
        if !(priority.fract() == 0.0 && (1.0..=10.0).contains(&priority)) { return Err("List priority is a whole number from 1 to 10 (5 is normal)".into()); }
        if role == "hold" && priority < 8.0 { return Err("A Hold list plays at priority 8 or above".into()); }
        let mut cues = vec![];
        for c in d.get("cues").and_then(|v| v.as_array()).into_iter().flatten() { cues.push(self.norm_cue(s, c)?); }
        cues.sort_by(|a, b| qn(&a.q).partial_cmp(&qn(&b.q)).unwrap_or(std::cmp::Ordering::Equal));
        for w in cues.windows(2) { if w[0].q == w[1].q { return Err(format!("Cue {} is in the list twice", w[1].q)); } }
        Ok(CueList {
            label: vstr(d.get("label")).unwrap_or_default(), mode, priority: priority as i64, role: role.into(),
            release_on_base: d.get("releaseOnBase").map(truthy).unwrap_or(false),
            intensity: if d.get("intensity").and_then(|v| v.as_str()) == Some("htp") { Some("htp".into()) } else { None }, cues,
        })
    }
    fn norm_cue(&self, s: &Space, c: &Value) -> Result<Cue, String> {
        let q = norm_q(c.get("q").unwrap_or(&Value::Null))?;
        let mut out = Cue { q: q.clone(), label: vstr(c.get("label")), ..Default::default() };
        if let Some(l) = vstr(c.get("look")) {
            if self.look_def(&s.id, &l).is_none() { return Err(format!("Cue {q}: no look {l}")); }
            out.look = Some(l);
            out.only = c.get("only").and_then(|v| v.as_array()).filter(|a| !a.is_empty()).map(|a| a.iter().map(|x| vstr(Some(x)).unwrap_or_default()).collect());
        }
        for (k, dst) in [("moves", &mut out.moves), ("blocked", &mut out.blocked)] {
            if let Some(m) = c.get(k).filter(|v| v.as_object().map(|o| !o.is_empty()).unwrap_or(false)) { *dst = Some(parse_moves(m, &q)?); }
        }
        if let Some(t) = c.get("time").filter(|v| !v.is_null() && v.as_str() != Some("")) { out.time = Some(fade_json(&Fade::parse(Some(t), self.ctl.default_fade_sec.unwrap_or(3.0)))); }
        if let Some(a) = c.get("discrete").and_then(|v| v.as_array()).filter(|a| !a.is_empty()) {
            let mut list = vec![];
            for x in a {
                let target = vstr(x.get("target")).ok_or_else(|| format!("Cue {q}: a discrete time names a target (group:NAME, a channel or u/ch)"))?;
                let attr = x.get("attr").and_then(|v| v.as_str()).unwrap_or("all");
                if !["all", "intensity", "colour", "beam", "focus"].contains(&attr) { return Err(format!("Cue {q}: discrete attr is all, intensity, colour, beam or focus")); }
                let mut v = json!({"target": target, "attr": attr});
                if let (Value::Object(m), Value::Object(f)) = (&mut v, fade_json(&Fade::parse(Some(x), 0.0))) { m.extend(f); }
                list.push(v);
            }
            out.discrete = Some(list);
        }
        for (k, dst) in [("follow", &mut out.follow), ("hang", &mut out.hang)] {
            if let Some(v) = c.get(k).filter(|v| !v.is_null() && v.as_str() != Some("")) {
                let n = crate::util::to_num(v);
                if !(n >= 0.0) { return Err(format!("Cue {q}: {} is seconds, 0 or more", k.to_uppercase())); }
                *dst = Some(n);
            }
        }
        if let Some(l) = c.get("link").filter(|v| !v.is_null() && v.as_str() != Some("")) { out.link = Some(norm_q(l)?); }
        if let Some(l) = c.get("loop").filter(|v| !v.is_null() && v.as_str() != Some("")) {
            let inf = matches!(l.as_str(), Some("inf") | Some("∞"));
            let n = crate::util::to_num(l);
            if !inf && !(n.fract() == 0.0 && n >= 1.0) { return Err(format!("Cue {q}: LOOP is a count of 1 or more, or inf")); }
            out.loop_ = Some(if inf { json!("inf") } else { json!(n as i64) });
        }
        out.block = c.get("block").map(truthy).unwrap_or(false);
        out.allfade = c.get("allfade").map(truthy).unwrap_or(false);
        Ok(out)
    }
    /// A BLOCK cue stores every value the list asserts at that point, so a later TRACK edit to an earlier cue stops at it.
    fn materialize_blocks(&self, s: &Space, l: &mut CueList) {
        if l.mode != "track" { return; }
        for i in 1..l.cues.len() {
            if !l.cues[i].block || l.cues[i].blocked.is_some() { continue; }
            let prev = self.list_state(s, l, &l.cues[i - 1].q).unwrap_or_default();
            let own = self.cue_contrib(s, &l.cues[i]);
            let b: IndexMap<String, f64> = prev.iter().filter(|(k, _)| !own.contains_key(k)).map(|(k, v)| (astr(*k), pct_of(*v))).collect();
            if !b.is_empty() { l.cues[i].blocked = Some(b); }
        }
    }
    fn lists_changed(&mut self, sp: &str, id: Option<&str>, by: &str, what: &str) {
        self.lists_dirty = true;
        self.update_looks_tag();
        self.log("cuelist", json!({"space": sp, "list": id, "what": what, "by": by}));
        // A list on output shows its edit straight away, as a live look does.
        if let Some(id) = id {
            let rt = self.rt(sp, id);
            if let (Some(q), Some(l)) = (rt.q.clone(), self.list_def(sp, id).cloned()) {
                if !l.cues.iter().any(|c| c.q == q) { self.rt_mut(sp, id).q = l.cues.iter().rev().find(|c| qn(&c.q) < qn(&q)).map(|c| c.q.clone()); }
                let tag = self.tag_of(sp, id);
                self.retarget_opts(sp, Fade::uniform(1.0), tag, None, None, Touch::None);
            }
        }
        self.changed = true;
    }

    /// What one cue asserts by itself: its look (or part of it), then its blocked values, then its own moves.
    fn cue_contrib(&self, s: &Space, cue: &Cue) -> State {
        let mut m = State::new();
        if let Some(d) = cue.look.as_deref().and_then(|l| self.live_def(s, l)) {
            let mk = self.marks(s, &[d]);
            let allow = cue.only.as_ref().map(|o| self.target_keys(s, o));
            for (u, a) in &mk { for i in 0..512 { if a[i] != -1.0 { let k = *u as u32 * 512 + i as u32; if allow.as_ref().map(|x| x.contains(&k)).unwrap_or(true) { m.insert(k, a[i]); } } } }
        }
        for src in [&cue.blocked, &cue.moves] {
            for (key, pct) in src.iter().flatten() { if let Some(k) = akey(key) { m.insert(k, (clamp(*pct, 0.0, 100.0) * 2.55) as f32); } }
        }
        m
    }
    /// The addresses some looks name: -1 where none of them writes.
    pub(super) fn marks(&self, s: &Space, defs: &[&LookDef]) -> Frames {
        let mut m: Frames = s.universes.iter().map(|u| (*u, vec![-1f32; 512])).collect();
        for d in defs { self.apply_def(s, d, &mut m, true, true); }
        m
    }
    /// Addresses for "group:NAME", "u/ch" or a fixture channel ("143" or "ch:143").
    fn target_keys(&self, s: &Space, targets: &[String]) -> HashSet<u32> {
        let mut set = HashSet::new();
        let fx = |set: &mut HashSet<u32>, f: &crate::rig::Fixture| {
            if let Some(t) = s.rig.types.get(&f.ty) {
                for p in &t.params {
                    let mut offs: Vec<i64> = (0..p.bytes.max(1)).map(|k| p.off + k).collect();
                    if let Some(l) = p.lsb { offs.push(l); }
                    for o in offs { let a = f.addr + o - 1; if (1..=512).contains(&a) { set.insert(f.u as u32 * 512 + a as u32 - 1); } }
                }
            }
        };
        for o in targets {
            if let Some(g) = o.strip_prefix("group:") {
                if let Some(grp) = s.groups.get(g) {
                    for c in &grp.ch { set.insert(grp.u as u32 * 512 + *c as u32 - 1); }
                    for i in s.group_fx.get(g).into_iter().flatten() { fx(&mut set, &s.rig.fixtures[*i]); }
                }
            } else if let Some(k) = akey(o) { set.insert(k); }
            else if let Ok(n) = o.trim_start_matches("ch:").parse::<i64>() { for f in s.rig.fixtures.iter().filter(|f| f.ch == n) { fx(&mut set, f); } }
        }
        set
    }
    /// The list's state once cue q has completed. CUE ONLY: that cue's contents. TRACK: every address moved in
    /// cues up to q at its latest value, starting again at an ALLFADE cue.
    fn list_state(&self, s: &Space, l: &CueList, q: &str) -> Option<State> {
        let idx = l.cues.iter().position(|c| c.q == q)?;
        if l.mode != "track" { return Some(self.cue_contrib(s, &l.cues[idx])); }
        let mut st = State::new();
        for c in &l.cues[..=idx] { let own = self.cue_contrib(s, c); if c.allfade { st = own; } else { st.extend(own); } }
        Some(st)
    }
    /// The cue that gave an address its value at cue q (itself, or the earlier cue it tracks from).
    fn list_origin<'a>(&self, s: &Space, l: &'a CueList, q: &str, k: u32) -> Option<&'a Cue> {
        let idx = l.cues.iter().position(|c| c.q == q)?;
        for j in (0..=idx).rev() {
            if self.cue_contrib(s, &l.cues[j]).contains_key(&k) { return Some(&l.cues[j]); }
            if l.mode != "track" || l.cues[j].allfade { break; }
        }
        None
    }
    pub(super) fn active_lists<'a>(&'a self, s: &Space) -> Vec<Item<'a>> {
        let mut out = vec![];
        for (id, rt) in &s.lists {
            let Some(q) = &rt.q else { continue };
            let Some(l) = self.list_def(&s.id, id) else { continue };
            let Some(st) = self.list_state(s, l, q) else { continue };
            let def = LookDef { priority: Some(l.priority), intensity: l.intensity.clone(), raw: Some(st.into_iter().collect()), ..Default::default() };
            out.push(Item { kind: "list", name: id.clone(), q: Some(q.clone()), def: Cow::Owned(def), order: rt.taken_at as f64 });
        }
        out
    }
    /// The looks level in merge order: base looks at the bottom, then the looks and lists by when each took.
    pub(super) fn level_two<'a>(&'a self, s: &'a Space) -> Vec<Item<'a>> {
        let mut items = vec![];
        if s.cfg.ltp {
            let mut last = f64::NEG_INFINITY;
            for name in &s.stack {
                let Some(def) = self.live_def(s, name) else { continue };
                let base = def.base == Some(true) || name == "off";
                let order = if base { f64::NEG_INFINITY } else { last.max(s.taken_at.get(name).map(|x| *x as f64).unwrap_or(last)) };
                if !base { last = order; }
                items.push(Item { kind: "look", name: name.clone(), q: None, def: Cow::Borrowed(def), order });
            }
        } else if let Some(l) = &s.look {
            if let Some(def) = self.live_def(s, l) { items.push(Item { kind: "look", name: l.clone(), q: None, def: Cow::Borrowed(def), order: f64::NEG_INFINITY }); }
        }
        items.extend(self.active_lists(s));
        items.sort_by(|a, b| a.order.partial_cmp(&b.order).unwrap_or(std::cmp::Ordering::Equal));
        items
    }
    pub(super) fn release_on_base(&mut self, sp: &str) {
        let ids: Vec<String> = self.spaces[sp].lists.iter().filter(|(id, rt)| rt.q.is_some() && self.list_def(sp, id).map(|l| l.release_on_base).unwrap_or(false)).map(|(id, _)| id.clone()).collect();
        for id in ids {
            self.reset_rt(sp, &id);
            self.log("cuelist", json!({"space": sp, "list": id, "what": "released", "note": "base look taken"}));
        }
    }
    fn reset_rt(&mut self, sp: &str, id: &str) {
        if self.rt(sp, id).held.is_some() { let t = self.tag_of(sp, id); self.space_mut(sp).frozen.remove(&t); }
        *self.rt_mut(sp, id) = ListRt::default();
    }

    // ---------- playback ----------
    /// The space a list lives in: the one named, else the first space that has a list with that number.
    pub fn find_list(&self, id: &str, sp: Option<&str>) -> Result<String, String> {
        if let Some(sp) = sp.filter(|x| !x.is_empty()) { self.space(sp)?; return Ok(sp.to_string()); }
        self.spaces.keys().find(|k| self.list_def(k, id).is_some()).cloned().ok_or_else(|| format!("No cue list {id}"))
    }
    /// One entry point for panels, RossTalk, Companion and the command line: go | back | goto | hold | release.
    pub fn list_command(&mut self, sp: Option<&str>, id: &str, verb: &str, q: Option<&Value>, time: Option<f64>, o: &Opts) -> R {
        let sp = self.find_list(id, sp)?;
        match verb.to_lowercase().as_str() {
            "go" | "" => self.go_list(&sp, id, o, false, false),
            "back" => self.back_list(&sp, id, o),
            "goto" => self.goto_cue(&sp, id, q.unwrap_or(&Value::Null), time, o),
            "hold" => self.hold_list(&sp, id, o),
            "release" => self.release_list(&sp, id, time, o),
            _ => Err("A list command is go, back, goto, hold or release".into()),
        }
    }
    /// On air: automation (RossTalk, closures, rundown, FOLLOW/HANG) never asks. A manual command follows
    /// manualGoOnAir: ask (refused with ask: true until sent with override), allow, or block.
    fn list_gate(&mut self, sp: &str, id: &str, verb: &str, o: &Opts, auto: bool) -> Option<Value> {
        let s = &self.spaces[sp];
        if !s.on_air || auto || Self::allowed_on_air(&o.source) { return None; }
        let mode = self.ctl.manual_go_on_air.clone().unwrap_or_else(|| "ask".into());
        if mode == "allow" || (mode == "ask" && o.override_) { return None; }
        let name = s.cfg.name.clone();
        self.log("refused", json!({"space": sp, "list": id, "verb": verb, "source": o.source, "by": o.by, "reason": "on-air lockout"}));
        Some(if mode == "block" { json!({"ok": false, "refused": "on-air lockout", "message": format!("{name} ON AIR. {verb} on list {id} is blocked.")}) }
            else { json!({"ok": false, "refused": "on-air lockout", "ask": true, "message": format!("{name} is ON AIR. {verb} list {id} anyway?")}) })
    }
    fn next_q(l: &CueList, q: Option<&str>, loops: &mut IndexMap<String, i64>, consume: bool) -> Option<String> {
        let first = l.cues.first()?;
        let Some(q) = q else { return Some(first.q.clone()) };
        if let Some(cur) = l.cues.iter().find(|c| c.q == q) {
            if let Some(link) = cur.link.as_ref().filter(|k| l.cues.iter().any(|c| &c.q == *k)) {
                match cur.loop_.as_ref() {
                    None => return Some(link.clone()),
                    Some(v) if v.as_str() == Some("inf") => return Some(link.clone()),
                    Some(v) => {
                        let n = v.as_i64().unwrap_or(1);
                        let done = loops.get(&cur.q).copied().unwrap_or(0);
                        if done < n { if consume { loops.insert(cur.q.clone(), done + 1); } return Some(link.clone()); }
                        if consume { loops.shift_remove(&cur.q); }
                    }
                }
            }
        }
        l.cues.iter().find(|c| qn(&c.q) > qn(q)).map(|c| c.q.clone())
    }
    fn list_result(&self, sp: &str, id: &str, extra: Value) -> Value {
        let rt = self.rt(sp, id);
        let l = self.list_def(sp, id);
        let label = l.and_then(|l| l.cues.iter().find(|c| Some(&c.q) == rt.q.as_ref())).and_then(|c| c.label.clone());
        let next = l.and_then(|l| Self::next_q(l, rt.q.as_deref(), &mut rt.loops.clone(), false));
        let mut v = json!({"ok": true, "space": sp, "list": id, "q": rt.q, "label": label, "next": next, "held": rt.held.is_some()});
        if let (Value::Object(m), Value::Object(x)) = (&mut v, extra) { m.extend(x); }
        v
    }
    pub fn go_list(&mut self, sp: &str, id: &str, o: &Opts, auto: bool, advance: bool) -> R {
        let l = self.list_of(sp, id)?.clone();
        if l.cues.is_empty() { return Ok(json!({"ok": false, "message": format!("List {id} has no cues")})); }
        if let Some(g) = self.list_gate(sp, id, "GO", o, auto) { return Ok(g); }
        let now = self.now();
        let tag = self.tag_of(sp, id);
        let rt = self.rt(sp, id);
        if rt.held.is_some() && !advance {
            self.resume(sp, id);
            self.log("cuelist", json!({"space": sp, "list": id, "what": "resume", "q": rt.q, "source": o.source, "by": o.by}));
            return Ok(self.list_result(sp, id, json!({"resumed": true})));
        }
        if !advance && rt.q.is_some() && now < rt.complete_at {
            // GO during a delay starts the delayed part now; GO again during that fade cuts to the end.
            if !rt.rushed && self.start_delayed(sp, tag, now) {
                self.rt_mut(sp, id).rushed = true; self.recomplete(sp, id, now);
                self.log("cuelist", json!({"space": sp, "list": id, "what": "delay started", "q": rt.q, "source": o.source, "by": o.by}));
                return Ok(self.list_result(sp, id, json!({"delayStarted": true})));
            }
            if rt.rushed {
                self.cut_fades(sp, tag); self.rt_mut(sp, id).rushed = false; self.recomplete(sp, id, now);
                self.log("cuelist", json!({"space": sp, "list": id, "what": "cut to end", "q": rt.q, "source": o.source, "by": o.by}));
                return Ok(self.list_result(sp, id, json!({"cut": true})));
            }
        }
        let mut loops = rt.loops.clone();
        let q = Self::next_q(&l, rt.q.as_deref(), &mut loops, true);
        self.rt_mut(sp, id).loops = loops;
        let Some(q) = q else { return Ok(json!({"ok": false, "end": true, "space": sp, "list": id, "q": rt.q, "message": format!("List {id} is on its last cue")})) };
        self.take(sp, id, &q, None, o, "go")
    }
    pub fn back_list(&mut self, sp: &str, id: &str, o: &Opts) -> R {
        let l = self.list_of(sp, id)?.clone();
        let Some(q) = self.rt(sp, id).q else { return Ok(json!({"ok": false, "space": sp, "list": id, "message": format!("List {id} is not running")})) };
        let Some(prev) = l.cues.iter().rev().find(|c| qn(&c.q) < qn(&q)) else { return Ok(json!({"ok": false, "space": sp, "list": id, "q": q, "message": format!("List {id} is on its first cue")})) };
        if let Some(g) = self.list_gate(sp, id, "BACK", o, false) { return Ok(g); }
        let t = self.ctl.back_time_sec.unwrap_or(1.0);
        self.take(sp, id, &prev.q, Some(Fade::uniform(t)), o, "back")
    }
    pub fn goto_cue(&mut self, sp: &str, id: &str, q: &Value, time: Option<f64>, o: &Opts) -> R {
        let l = self.list_of(sp, id)?;
        let q = norm_q(q)?;
        if !l.cues.iter().any(|c| c.q == q) { return Err(format!("List {id} has no cue {q}")); }
        if let Some(g) = self.list_gate(sp, id, "GOTO", o, false) { return Ok(g); }
        self.take(sp, id, &q, time.map(|t| Fade::uniform(t.max(0.0))), o, "goto")
    }
    pub fn hold_list(&mut self, sp: &str, id: &str, o: &Opts) -> R {
        self.list_of(sp, id)?;
        let rt = self.rt(sp, id);
        if rt.q.is_none() { return Ok(json!({"ok": false, "space": sp, "list": id, "message": format!("List {id} is not running")})); }
        if rt.held.is_none() {
            let now = self.now();
            let tag = self.tag_of(sp, id);
            self.rt_mut(sp, id).held = Some(now);
            let s = self.space_mut(sp); s.frozen.insert(tag); s.fading = true;
            self.log("cuelist", json!({"space": sp, "list": id, "what": "hold", "q": rt.q, "source": o.source, "by": o.by}));
        }
        Ok(self.list_result(sp, id, json!({})))
    }
    pub fn release_list(&mut self, sp: &str, id: &str, time: Option<f64>, o: &Opts) -> R {
        self.list_of(sp, id)?;
        if self.rt(sp, id).q.is_none() { return Ok(json!({"ok": true, "space": sp, "list": id, "q": null, "unchanged": true})); }
        if let Some(g) = self.list_gate(sp, id, "RELEASE", o, false) { return Ok(g); }
        self.reset_rt(sp, id);
        self.touch_space(sp);
        let tag = self.tag_of(sp, id);
        let f = time.unwrap_or(self.ctl.default_fade_sec.unwrap_or(3.0)).max(0.0);
        self.retarget_opts(sp, Fade::uniform(f), tag, None, None, Touch::None);
        self.log("cuelist", json!({"space": sp, "list": id, "what": "release", "source": o.source, "by": o.by}));
        Ok(json!({"ok": true, "space": sp, "list": id, "q": null, "released": true}))
    }
    fn take(&mut self, sp: &str, id: &str, q: &str, fade: Option<Fade>, o: &Opts, verb: &str) -> R {
        let now = self.now();
        let tag = self.tag_of(sp, id);
        if self.rt(sp, id).held.is_some() { self.resume(sp, id); }
        let l = self.list_of(sp, id)?.clone();
        let cue = l.cues.iter().find(|c| c.q == q).cloned().ok_or_else(|| format!("List {id} has no cue {q}"))?;
        self.seq += 1;
        let seq = self.seq;
        { let rt = self.rt_mut(sp, id); rt.q = Some(q.to_string()); rt.taken_at = seq; rt.started_at = now; rt.rushed = false; }
        let own_times = fade.is_none();
        let pf = fade.unwrap_or_else(|| Fade::parse(cue.time.as_ref(), self.ctl.default_fade_sec.unwrap_or(3.0)));
        let discrete = if own_times { self.discrete_map(&self.spaces[sp], &cue) } else { None };
        self.touch_space(sp);
        // The cue's own contents take its times even where the level does not change; tracked values sit still.
        let touch = {
            let s = &self.spaces[sp];
            let d = LookDef { raw: Some(self.cue_contrib(s, &cue).into_iter().collect()), ..Default::default() };
            Touch::Marks(self.marks(s, &[&d]))
        };
        self.retarget_opts(sp, pf, tag, discrete.as_ref(), None, touch);
        let mut longest = span(&pf);
        if own_times { for d in cue.discrete.iter().flatten() { longest = longest.max(span(&Fade::parse(Some(d), 0.0))); } }
        {
            let rt = self.rt_mut(sp, id);
            rt.complete_at = now + longest * 1000.0;
            rt.follow_at = cue.follow.map(|f| rt.complete_at + f * 1000.0);
            rt.hang_at = cue.hang.map(|h| now + h * 1000.0);
        }
        let mut e = json!({"space": sp, "list": id, "q": q, "verb": verb, "source": o.source, "by": o.by});
        if let Some(lb) = &cue.label { e["label"] = json!(lb); }
        self.log("cue", e);
        Ok(self.list_result(sp, id, json!({})))
    }
    fn discrete_map(&self, s: &Space, cue: &Cue) -> Option<HashMap<u32, Fade>> {
        let list = cue.discrete.as_ref().filter(|a| !a.is_empty())?;
        let ni = s.rig.non_intensity();
        let mut m = HashMap::new();
        for d in list {
            let attr = d.get("attr").and_then(|v| v.as_str()).unwrap_or("all");
            let target = d.get("target").and_then(|v| v.as_str()).unwrap_or("").to_string();
            for k in self.target_keys(s, &[target]) {
                let (u, i) = ((k / 512) as u16, (k % 512) as usize);
                let intensity = !ni.contains(&(u, i)) && Self::is_intensity(s, u, i);
                if attr != "all" && (attr == "intensity") != intensity { continue; }
                m.insert(k, Fade::parse(Some(d), 0.0));
            }
        }
        Some(m)
    }
    fn tagged(s: &Space, tag: u16) -> Vec<(u16, usize)> {
        let mut out = vec![];
        for u in &s.universes {
            let (Some(ft), Some(c), Some(t)) = (s.ft.get(u), s.cur.get(u), s.target.get(u)) else { continue };
            for i in 0..512 { if ft[i] == tag && c[i] != t[i] { out.push((*u, i)); } }
        }
        out
    }
    fn start_delayed(&mut self, sp: &str, tag: u16, now: f64) -> bool {
        let s = self.space_mut(sp);
        let mut n = 0;
        for (u, i) in Self::tagged(s, tag) {
            let up = s.target[&u][i] >= s.from[&u][i];
            let d = if up { s.fdu[&u][i] } else { s.fdd[&u][i] };
            if now - s.fs[&u][i] >= d { continue; }
            let c = s.cur[&u][i];
            s.from.get_mut(&u).unwrap()[i] = c;
            s.fs.get_mut(&u).unwrap()[i] = now;
            s.fdu.get_mut(&u).unwrap()[i] = 0.0; s.fdd.get_mut(&u).unwrap()[i] = 0.0;
            let len = if up { s.fu[&u][i] } else { s.fd[&u][i] };
            s.fade_end = s.fade_end.max(now + len);
            n += 1;
        }
        n > 0
    }
    fn cut_fades(&mut self, sp: &str, tag: u16) {
        let s = self.space_mut(sp);
        for (u, i) in Self::tagged(s, tag) { let t = s.target[&u][i]; s.cur.get_mut(&u).unwrap()[i] = t; }
        self.changed = true;
    }
    /// When the list's fades now end (after GO started a delay or cut), and FOLLOW from there.
    fn recomplete(&mut self, sp: &str, id: &str, now: f64) {
        let tag = self.tag_of(sp, id);
        let s = &self.spaces[sp];
        let mut end = now;
        for (u, i) in Self::tagged(s, tag) {
            let up = s.target[&u][i] >= s.from[&u][i];
            end = end.max(s.fs[&u][i] + if up { s.fdu[&u][i] + s.fu[&u][i] } else { s.fdd[&u][i] + s.fd[&u][i] });
        }
        let follow = self.list_def(sp, id).and_then(|l| l.cues.iter().find(|c| Some(&c.q) == s.lists.get(id).and_then(|r| r.q.as_ref()))).and_then(|c| c.follow);
        let rt = self.rt_mut(sp, id);
        rt.complete_at = end;
        rt.follow_at = follow.map(|f| end + f * 1000.0);
    }
    fn resume(&mut self, sp: &str, id: &str) {
        let now = self.now();
        let tag = self.tag_of(sp, id);
        let Some(at) = self.rt(sp, id).held else { return };
        let dt = now - at;
        let s = self.space_mut(sp);
        for u in s.universes.clone() {
            let (Some(ft), Some(fs)) = (s.ft.get(&u).cloned(), s.fs.get_mut(&u)) else { continue };
            for i in 0..512 { if ft[i] == tag { fs[i] += dt; } }
        }
        s.fade_end += dt;
        s.frozen.remove(&tag);
        s.fading = true;
        let rt = self.rt_mut(sp, id);
        rt.complete_at += dt; rt.started_at += dt;
        if let Some(f) = rt.follow_at.as_mut() { *f += dt; }
        if let Some(h) = rt.hang_at.as_mut() { *h += dt; }
        rt.held = None;
        self.changed = true;
    }
    /// FOLLOW and HANG, from tick.
    pub(super) fn advance_lists(&mut self, sp: &str, now: f64) {
        let ids: Vec<String> = self.spaces[sp].lists.keys().cloned().collect();
        for id in ids {
            let rt = self.rt(sp, &id);
            if rt.q.is_none() || rt.held.is_some() { continue; }
            let why = if rt.hang_at.map(|h| now >= h).unwrap_or(false) { "hang" } else if rt.follow_at.map(|f| now >= f).unwrap_or(false) { "follow" } else { continue };
            { let r = self.rt_mut(sp, &id); r.hang_at = None; r.follow_at = None; }
            if self.list_def(sp, &id).is_some() { let _ = self.go_list(sp, &id, &Opts::by("system", why), true, true); }
        }
    }

    // ---------- recording ----------
    fn manual_values(&self, sp: &str) -> Value { json!(self.spaces[sp].manual.iter().map(|(k, v)| (k.clone(), num(*v))).collect::<Map<_, _>>()) }
    /// values: {"u/ch": percent}, MANUAL unless given. mode: "track" or "cue-only" for this one command.
    pub fn record_cue(&mut self, sp: &str, id: &str, q: Option<&Value>, values: Option<&Value>, mode: Option<&str>, label: Option<&str>, time: Option<&Value>, by: &str) -> R {
        self.space(sp)?;
        if self.list_def(sp, id).is_none() { self.save_list(sp, id, &json!({}), by)?; }
        let mut l = self.list_of(sp, id)?.clone();
        let q = match q.filter(|v| !v.is_null() && v.as_str() != Some("")) { Some(v) => norm_q(v)?, None => js_num(l.cues.last().map(|c| qn(&c.q).floor()).unwrap_or(0.0) + 1.0) };
        let vals = parse_moves(&values.cloned().unwrap_or_else(|| self.manual_values(sp)), &q)?;
        let created = !l.cues.iter().any(|c| c.q == q);
        let prev_q = if created { l.cues.iter().rev().find(|c| qn(&c.q) < qn(&q)).map(|c| c.q.clone()) } else { Some(q.clone()) };
        let s = &self.spaces[sp];
        let before = prev_q.and_then(|p| self.list_state(s, &l, &p)).unwrap_or_default();
        let mut changed = IndexMap::new();
        for (k, pct) in &vals {
            let old = akey(k).and_then(|x| before.get(&x)).copied();
            if old.map(|o| ((o as f64) - pct * 2.55).abs() > 0.01).unwrap_or(true) { changed.insert(k.clone(), *pct); }
        }
        if created { l.cues.push(Cue { q: q.clone(), ..Default::default() }); l.cues.sort_by(|a, b| qn(&a.q).partial_cmp(&qn(&b.q)).unwrap_or(std::cmp::Ordering::Equal)); }
        let ix = l.cues.iter().position(|c| c.q == q).unwrap();
        if let Some(lb) = label { l.cues[ix].label = Some(lb.to_string()); }
        if let Some(t) = time.filter(|v| !v.is_null() && v.as_str() != Some("")) { l.cues[ix].time = Some(fade_json(&Fade::parse(Some(t), self.ctl.default_fade_sec.unwrap_or(3.0)))); }
        let mut moves = if l.mode != "track" && created {
            // a cue-only cue holds its whole state: what the list showed at the cue before, plus the changes
            before.iter().map(|(k, v)| (astr(*k), pct_of(*v))).collect::<IndexMap<_, _>>()
        } else { l.cues[ix].moves.clone().unwrap_or_default() };
        moves.extend(changed.clone());
        l.cues[ix].moves = if moves.is_empty() { None } else { Some(moves) };
        if l.mode == "track" && mode.unwrap_or(&l.mode) == "cue-only" { self.restore_after(s, &mut l, &q, &changed, &before); }
        let n = changed.len();
        self.cue_lists.get_mut(sp).unwrap().insert(id.to_string(), l);
        self.lists_changed(sp, Some(id), by, if created { "record" } else { "re-record" });
        Ok(json!({"ok": true, "space": sp, "list": id, "q": q, "created": created, "moves": n}))
    }
    /// UPDATE: TRACK writes each value into the cue that gives the address its value (it then tracks on);
    /// CUE ONLY writes into this cue and restores the old value in the next one.
    pub fn update_cue(&mut self, sp: &str, id: &str, q: Option<&Value>, values: Option<&Value>, mode: Option<&str>, by: &str) -> R {
        let mut l = self.list_of(sp, id)?.clone();
        let q = match q.filter(|v| !v.is_null() && v.as_str() != Some("")) { Some(v) => Some(norm_q(v)?), None => self.rt(sp, id).q };
        let Some(q) = q.filter(|q| l.cues.iter().any(|c| &c.q == q)) else { return Err(format!("List {id}: no cue to update")) };
        let vals = parse_moves(&values.cloned().unwrap_or_else(|| self.manual_values(sp)), &q)?;
        let s = &self.spaces[sp];
        let before = self.list_state(s, &l, &q).unwrap_or_default();
        let m = if l.mode == "track" { mode.unwrap_or("track").to_string() } else { "cue-only".into() };
        for (k, pct) in &vals {
            let owner = if m == "track" { akey(k).and_then(|x| self.list_origin(s, &l, &q, x)).map(|c| c.q.clone()) } else { None }.unwrap_or_else(|| q.clone());
            let ix = l.cues.iter().position(|c| c.q == owner).unwrap();
            l.cues[ix].moves.get_or_insert_with(IndexMap::new).insert(k.clone(), *pct);
        }
        if l.mode == "track" && m == "cue-only" { self.restore_after(s, &mut l, &q, &vals, &before); }
        let n = vals.len();
        self.cue_lists.get_mut(sp).unwrap().insert(id.to_string(), l);
        self.lists_changed(sp, Some(id), by, &format!("update {m}"));
        Ok(json!({"ok": true, "space": sp, "list": id, "q": q, "mode": m, "moves": n}))
    }
    fn restore_after(&self, s: &Space, l: &mut CueList, q: &str, changed: &IndexMap<String, f64>, before: &State) {
        let Some(ix) = l.cues.iter().position(|c| c.q == q).map(|i| i + 1).filter(|i| *i < l.cues.len()) else { return };
        if l.cues[ix].allfade { return; }
        let own = self.cue_contrib(s, &l.cues[ix]);
        for k in changed.keys() {
            let Some(key) = akey(k) else { continue };
            if own.contains_key(&key) { continue; }
            let Some(v) = before.get(&key) else { continue };
            l.cues[ix].moves.get_or_insert_with(IndexMap::new).insert(k.clone(), pct_of(*v));
        }
    }
    /// DELETE in a TRACK list: cue-only (default) pushes the cue's values into the next cue where it does not move
    /// the address, so later cues keep their look; track lets them vanish.
    pub fn delete_cue(&mut self, sp: &str, id: &str, q: &Value, mode: &str, by: &str) -> R {
        let mut l = self.list_of(sp, id)?.clone();
        let q = norm_q(q)?;
        let ix = l.cues.iter().position(|c| c.q == q).ok_or_else(|| format!("List {id} has no cue {q}"))?;
        if l.mode == "track" && mode != "track" && ix + 1 < l.cues.len() && !l.cues[ix + 1].allfade {
            let s = &self.spaces[sp];
            let (own, nown) = (self.cue_contrib(s, &l.cues[ix]), self.cue_contrib(s, &l.cues[ix + 1]));
            for (k, v) in own { if !nown.contains_key(&k) { l.cues[ix + 1].moves.get_or_insert_with(IndexMap::new).insert(astr(k), pct_of(v)); } }
        }
        l.cues.remove(ix);
        let what = format!("delete cue {q}{}", if l.mode == "track" { format!(" {mode}") } else { String::new() });
        self.cue_lists.get_mut(sp).unwrap().insert(id.to_string(), l);
        self.lists_changed(sp, Some(id), by, &what);
        Ok(json!({"ok": true, "space": sp, "list": id, "deleted": q}))
    }
    /// Change a cue's label, look, times or flags, or add a blank point cue (in TRACK it shows the cue before it).
    pub fn edit_cue(&mut self, sp: &str, id: &str, q: &Value, patch: &Value, by: &str) -> R {
        let mut l = self.list_of(sp, id)?.clone();
        let q = norm_q(q)?;
        let ix = l.cues.iter().position(|c| c.q == q);
        let old = ix.map(|i| serde_json::to_value(&l.cues[i]).unwrap()).unwrap_or_else(|| json!({"q": q}));
        let mut merged = old.clone();
        if let (Value::Object(m), Some(p)) = (&mut merged, patch.as_object()) { for (k, v) in p { m.insert(k.clone(), v.clone()); } }
        merged["q"] = json!(q);
        let mut next = self.norm_cue(&self.spaces[sp], &merged)?;
        // a cue newly marked BLOCK takes the values it shows now; unmarked, it lets earlier cues track through again
        let was_block = old.get("block").map(truthy).unwrap_or(false);
        if !next.block || (!was_block && patch.get("blocked").is_none()) { next.blocked = None; }
        match ix { Some(i) => l.cues[i] = next, None => l.cues.push(next) }
        l.cues.sort_by(|a, b| qn(&a.q).partial_cmp(&qn(&b.q)).unwrap_or(std::cmp::Ordering::Equal));
        self.materialize_blocks(&self.spaces[sp], &mut l);
        self.cue_lists.get_mut(sp).unwrap().insert(id.to_string(), l);
        self.lists_changed(sp, Some(id), by, &if ix.is_none() { format!("add cue {q}") } else { format!("edit cue {q}") });
        Ok(json!({"ok": true, "space": sp, "list": id, "q": q, "created": ix.is_none()}))
    }
    pub fn set_list_options(&mut self, sp: &str, id: &str, opts: &Value, by: &str) -> R {
        let l = self.list_of(sp, id)?.clone();
        let mut cur = serde_json::to_value(&l).unwrap();
        if let (Value::Object(m), Some(p)) = (&mut cur, opts.as_object()) { for (k, v) in p { if k != "cues" { m.insert(k.clone(), v.clone()); } } }
        cur["cues"] = json!([]);
        let n = self.norm_list(&self.spaces[sp], &cur)?;
        let nl = CueList { cues: l.cues, ..n };
        let r = json!({"ok": true, "space": sp, "list": id, "mode": nl.mode, "priority": nl.priority, "role": nl.role, "releaseOnBase": nl.release_on_base});
        self.cue_lists.get_mut(sp).unwrap().insert(id.to_string(), nl);
        self.lists_changed(sp, Some(id), by, "options");
        Ok(r)
    }

    // ---------- views ----------
    pub fn lists_state(&self, sp: &str) -> Value {
        let Some(s) = self.spaces.get(sp) else { return json!([]) };
        let now = self.now();
        Value::Array(self.cue_lists.get(sp).into_iter().flatten().map(|(id, l)| {
            let rt = s.lists.get(id).cloned().unwrap_or_default();
            let cue = rt.q.as_ref().and_then(|q| l.cues.iter().find(|c| &c.q == q));
            json!({"id": id, "label": l.label, "mode": l.mode, "priority": l.priority, "role": l.role, "releaseOnBase": l.release_on_base, "cues": l.cues.len(),
                "q": rt.q, "cueLabel": cue.and_then(|c| c.label.clone()), "next": Self::next_q(l, rt.q.as_deref(), &mut rt.loops.clone(), false),
                "held": rt.held.is_some(), "running": rt.q.is_some() && rt.held.is_none() && now < rt.complete_at})
        }).collect())
    }
    /// Every cue with the list's state at it: {"u/ch": {v: percent, t: true if tracked from an earlier cue}}.
    pub fn cue_sheet(&self, sp: &str, id: &str) -> R {
        let l = self.list_of(sp, id)?;
        let s = &self.spaces[sp];
        let mut st = State::new();
        let mut cues = vec![];
        for c in &l.cues {
            let own = self.cue_contrib(s, c);
            if l.mode != "track" || c.allfade { st = own.clone(); } else { st.extend(own.iter().map(|(k, v)| (*k, *v))); }
            let mut vals = Map::new();
            for (k, v) in &st { let mut e = json!({"v": num(round1(*v as f64 / 2.55))}); if !own.contains_key(k) { e["t"] = json!(true); } vals.insert(astr(*k), e); }
            let mut cv = serde_json::to_value(c).unwrap();
            cv["values"] = Value::Object(vals);
            cues.push(cv);
        }
        let mut out = serde_json::to_value(l).unwrap();
        out["space"] = json!(sp); out["list"] = json!(id); out["q"] = json!(s.lists.get(id).and_then(|r| r.q.clone())); out["cues"] = Value::Array(cues);
        Ok(out)
    }
    /// SOURCE for an address a list gives: "LIST 2 cue 4 · T from cue 3 (look DESK)".
    pub(super) fn list_source(&self, s: &Space, id: &str, q: &str, key: &str, k: u32) -> Value {
        let Some(l) = self.list_def(&s.id, id) else { return Value::Null };
        let from = self.list_origin(s, l, q, k);
        let lk = from.filter(|f| f.moves.as_ref().map(|m| !m.contains_key(key)).unwrap_or(true) && f.blocked.as_ref().map(|m| !m.contains_key(key)).unwrap_or(true))
            .and_then(|f| f.look.as_ref()).map(|lk| format!(" (look {})", self.look_def(&s.id, lk).and_then(|d| d.label.clone()).unwrap_or_else(|| lk.clone()))).unwrap_or_default();
        let tracked = from.map(|f| f.q != q).unwrap_or(false);
        json!({"layer": "list", "name": format!("LIST {id} cue {q}{}{lk}", if tracked { format!(" · T from cue {}", from.unwrap().q) } else { String::new() }),
            "list": id, "q": q, "from": from.map(|f| f.q.clone()), "tracked": tracked})
    }
    pub(super) fn export_lists(&self, s: &Space, now: f64) -> Value {
        Value::Object(s.lists.iter().filter(|(_, r)| r.q.is_some()).map(|(id, r)| (id.clone(), json!({
            "q": r.q, "takenAt": r.taken_at, "held": r.held.is_some(), "completeInMs": num((r.complete_at - now).max(0.0)),
            "followInMs": r.follow_at.map(|f| num(f - now)), "hangInMs": r.hang_at.map(|h| num(h - now)), "loops": r.loops,
        }))).collect())
    }
    pub(super) fn import_lists(&mut self, sp: &str, x: &Value, now: f64) {
        { let s = self.space_mut(sp); s.frozen.clear(); s.lists.clear(); s.taken_at.clear(); }
        if let Some(t) = x.get("takenAt").and_then(|v| v.as_object()) {
            let m: std::collections::HashMap<String, u64> = t.iter().filter_map(|(k, v)| v.as_u64().map(|n| (k.clone(), n))).collect();
            for n in m.values() { self.seq = self.seq.max(*n); }
            self.space_mut(sp).taken_at = m;
        }
        for (id, r) in x.get("lists").and_then(|v| v.as_object()).into_iter().flatten() {
            let Some(q) = r.get("q").and_then(|v| v.as_str()) else { continue };
            if !self.list_def(sp, id).map(|l| l.cues.iter().any(|c| c.q == q)).unwrap_or(false) { continue; }
            let f = |k: &str| r.get(k).and_then(|v| v.as_f64());
            let held = r.get("held").map(truthy).unwrap_or(false);
            let rt = ListRt {
                q: Some(q.to_string()), taken_at: r.get("takenAt").and_then(|v| v.as_u64()).unwrap_or(0), started_at: now,
                complete_at: now + f("completeInMs").unwrap_or(0.0), follow_at: f("followInMs").map(|x| now + x), hang_at: f("hangInMs").map(|x| now + x),
                held: if held { Some(now) } else { None }, rushed: false,
                loops: r.get("loops").and_then(|v| v.as_object()).map(|m| m.iter().filter_map(|(k, v)| v.as_i64().map(|n| (k.clone(), n))).collect()).unwrap_or_default(),
            };
            self.seq = self.seq.max(rt.taken_at);
            if held { let t = self.tag_of(sp, id); self.space_mut(sp).frozen.insert(t); }
            self.space_mut(sp).lists.insert(id.clone(), rt);
        }
    }
}
