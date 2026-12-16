//! SETUP > OUTPUTS: named network targets, each bound to one adapter of this machine, sending the show's universes
//! by sACN or Art-Net. Port of `src/look/outputs.js` (design: qlx-dev docs/handoff/qlx-multi-adapter-output-panel.md).
//!
//! The bind store is per machine, never in the show file and never copied to a pair peer: `<data folder>/outputs.json`.
//! A target whose adapter is gone stays in the list as DOWN; it never takes another adapter. KILL stays in the file
//! until RELEASE (a restart stays killed). `sacn-out.json` (the station controller's NIC list) is read once when
//! `outputs.json` does not exist, and kept up to date while it exists.

use std::collections::HashSet;
use std::net::Ipv4Addr;
use std::path::PathBuf;

use serde_json::{json, Map, Value};

use super::sacn::{SendTarget, Stats, TargetStats};

pub const NAME_MAX: usize = 24;
pub const OUT_MODES: [&str; 3] = ["on", "backup", "off"];

pub fn is_ipv4(s: &str) -> bool {
    let p: Vec<&str> = s.split('.').collect();
    p.len() == 4 && p.iter().all(|x| !x.is_empty() && x.len() <= 3 && x.bytes().all(|c| c.is_ascii_digit()) && x.parse::<u16>().map_or(false, |n| n <= 255))
}
fn ip_num(s: &str) -> u64 { s.split('.').fold(0u64, |n, x| n * 256 + x.parse::<u64>().unwrap_or(0)) }
fn num_ip(n: u64) -> String { [24, 16, 8, 0].iter().map(|s| ((n >> s) & 255).to_string()).collect::<Vec<_>>().join(".") }

struct Proto { id: &'static str, label: &'static str, rdm_capable: bool, priority: bool, serial: bool }
const PROTOS: [Proto; 4] = [
    Proto { id: "sacn", label: "sACN", rdm_capable: false, priority: true, serial: false },
    Proto { id: "artnet", label: "ART-NET", rdm_capable: true, priority: false, serial: false },
    Proto { id: "usbpro", label: "USB PRO", rdm_capable: false, priority: false, serial: true },
    Proto { id: "usbopen", label: "USB OPEN", rdm_capable: false, priority: false, serial: true },
];
fn is_serial(p: &str) -> bool { proto(p).map_or(false, |p| p.serial) }
fn proto(id: &str) -> Option<&'static Proto> { PROTOS.iter().find(|p| p.id == id) }

pub fn protocols_json() -> Value {
    json!({
        "sacn": { "id": "sacn", "label": "sACN", "kind": "net", "rdmCapable": false, "priority": true },
        "artnet": { "id": "artnet", "label": "ART-NET", "kind": "net", "rdmCapable": true, "priority": false },
        "usbpro": { "id": "usbpro", "label": "USB PRO", "kind": "serial", "rdmCapable": false, "priority": false },
        "usbopen": { "id": "usbopen", "label": "USB OPEN", "kind": "serial", "rdmCapable": false, "priority": false },
    })
}

/// (plant, control, optionalNet) by show type.
fn profile_row(kind: &str) -> Option<(Option<&'static str>, Option<&'static str>, bool)> {
    Some(match kind {
        "tv-studio" => (Some("ETC"), Some("PCR"), true),
        "corporate" => (Some("ETC"), Some("LOBBY"), false),
        "film" => (Some("ETC"), Some("VIDEO VILLAGE"), false),
        "remote" => (Some("ETC"), None, false),
        "other" => (Some("PLANT"), Some("CONTROL"), true),
        _ => return None,
    })
}
pub fn profiles_json() -> Value {
    let mut m = Map::new();
    for k in ["tv-studio", "corporate", "film", "remote", "other"] {
        let (p, c, o) = profile_row(k).unwrap();
        m.insert(k.into(), json!({ "plant": p, "control": c, "optionalNet": o }));
    }
    Value::Object(m)
}
struct Profile { kind: String, set: bool, plant: Option<&'static str>, control: Option<&'static str>, optional_net: bool }
fn profile_for(kind: &str) -> Profile {
    let r = profile_row(kind);
    let (plant, control, optional_net) = r.or_else(|| profile_row("tv-studio")).unwrap();
    Profile { kind: if r.is_some() { kind.into() } else { "tv-studio".into() }, set: r.is_some(), plant, control, optional_net }
}

fn pri_ok(v: i64) -> bool { (0..=200).contains(&v) }

/// A priority field from the panel: ''/null/show/none/- -> None, else a whole number 0-200.
pub fn parse_priority(v: &Value, what: &str) -> Result<Option<i64>, String> {
    match v {
        Value::Null => return Ok(None),
        Value::String(s) if s.is_empty() || matches!(s.trim().to_lowercase().as_str(), "show" | "none" | "-") => return Ok(None),
        _ => {}
    }
    let n = v.as_f64().or_else(|| v.as_str().and_then(|s| s.trim().parse().ok()));
    match n { Some(n) if n.fract() == 0.0 && pri_ok(n as i64) => Ok(Some(n as i64)), _ => Err(format!("{what}: 0-200")) }
}

fn clean_name(v: &Value) -> String {
    let s = match v { Value::Null => String::new(), Value::String(s) => s.clone(), o => o.to_string() };
    s.chars().filter(|c| !(*c as u32 <= 0x1f || *c as u32 == 0x7f)).collect::<String>().trim().to_uppercase().chars().take(NAME_MAX).collect()
}
fn slug(s: &str) -> String {
    let mut o = String::new();
    for c in s.to_lowercase().chars() { if c.is_ascii_alphanumeric() { o.push(c) } else if !o.ends_with('_') { o.push('_') } }
    let o = o.trim_matches('_').chars().take(24).collect::<String>();
    if o.is_empty() { "x".into() } else { o }
}

// ---------------------------------------------------------------- adapters

#[derive(Clone, Debug, PartialEq)]
pub struct Adapter { pub name: String, pub ip: String, pub netmask: Option<String> }

/// Every IPv4 adapter that is up, with its mask, no loopback, in address order.
pub fn list_adapters() -> Vec<Adapter> {
    let mut v: Vec<Adapter> = if_addrs::get_if_addrs().unwrap_or_default().into_iter().filter(|i| !i.is_loopback()).filter_map(|i| match i.addr {
        if_addrs::IfAddr::V4(a) => Some(Adapter { name: i.name, ip: a.ip.to_string(), netmask: Some(a.netmask.to_string()) }),
        _ => None,
    }).collect();
    v.sort_by(|a, b| ip_num(&a.ip).cmp(&ip_num(&b.ip)).then(a.name.cmp(&b.name)));
    v
}
pub fn adapters_json(a: &[Adapter]) -> Value { json!(a.iter().map(|n| json!({ "name": n.name, "ip": n.ip, "netmask": n.netmask })).collect::<Vec<_>>()) }

pub fn parse_cidr(s: &str) -> Option<(String, u32)> {
    let (b, n) = s.trim().split_once('/')?;
    let bits: u32 = n.parse().ok().filter(|_| n.len() <= 2)?;
    (is_ipv4(b) && bits <= 32).then(|| (b.to_string(), bits))
}
pub fn in_cidr(ip: &str, cidr: &str) -> bool {
    let Some((base, bits)) = parse_cidr(cidr) else { return false };
    if !is_ipv4(ip) { return false; }
    let host = 1u64 << (32 - bits);
    ip_num(ip) / host == ip_num(&base) / host
}
pub fn directed_broadcast(ip: &str, mask: Option<&str>) -> String {
    match mask { Some(m) if is_ipv4(ip) && is_ipv4(m) => { let (i, m) = (ip_num(ip), ip_num(m)); num_ip((i & m) | (!m & 0xffff_ffff)) } _ => "255.255.255.255".into() }
}

// ---------------------------------------------------------------- universes

/// "ALL"/null -> None; "1-4,9" / "1-4+9" / [1,2] -> sorted unique list.
pub fn parse_universes(v: &Value) -> Result<Option<Vec<u16>>, String> {
    let parts: Vec<String> = match v {
        Value::Null => return Ok(None),
        Value::String(s) if s.is_empty() || s.trim().eq_ignore_ascii_case("all") => return Ok(None),
        Value::String(s) => s.split(|c: char| c == ',' || c == '+' || c.is_whitespace()).filter(|x| !x.is_empty()).map(String::from).collect(),
        Value::Array(a) => a.iter().map(|x| x.as_str().map(String::from).unwrap_or_else(|| x.to_string())).collect(),
        o => vec![o.to_string()],
    };
    let mut set = std::collections::BTreeSet::new();
    for p in &parts {
        let bad = || format!("UNIVERSES: BAD \"{p}\" (ALL, OR E.G. 1-4,9)");
        let t = p.trim();
        let (a, b) = t.split_once('-').map_or((t, t), |(a, b)| (a, b));
        let (a, b): (i64, i64) = match (a.parse(), b.parse()) { (Ok(a), Ok(b)) => (a, b), _ => return Err(bad()) };
        if a < 1 || b > 63999 || b < a || b - a > 4096 { return Err(bad()); }
        set.extend((a..=b).map(|u| u as u16));
    }
    Ok(if set.is_empty() { None } else { Some(set.into_iter().collect()) })
}
pub fn universes_text(list: &Option<Vec<u16>>) -> String {
    let Some(l) = list else { return "ALL".into() };
    let mut out = vec![];
    let mut i = 0;
    while i < l.len() {
        let mut j = i;
        while j + 1 < l.len() && l[j + 1] == l[j] + 1 { j += 1; }
        out.push(if j > i { format!("{}-{}", l[i], l[j]) } else { l[i].to_string() });
        i = j + 1;
    }
    out.join(",")
}

// ---------------------------------------------------------------- config

#[derive(Clone, Debug, PartialEq)]
pub enum Bind {
    Route,
    Ipv4 { ipv4: Option<String>, subnet: Option<String>, ifname: Option<String> },
}
impl Bind {
    fn unbound() -> Bind { Bind::Ipv4 { ipv4: None, subnet: None, ifname: None } }
    fn json(&self) -> Value {
        match self {
            Bind::Route => json!({ "strategy": "route" }),
            Bind::Ipv4 { ipv4, subnet, ifname } => json!({ "strategy": "ipv4", "ipv4": ipv4, "subnet": subnet, "ifname": ifname }),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Target {
    pub id: String,
    pub role: Option<String>,
    pub name: String,
    pub enabled: bool,
    pub rdm: bool,
    pub protocol: String,
    pub universes: Option<Vec<u16>>,
    pub bind: Bind,
    pub dest: Option<String>,
    pub priority: Option<i64>,
    /// USB DMX: the serial port (`COM3`, `/dev/ttyUSB0`). One universe per adapter.
    pub port: Option<String>,
}
impl Target {
    fn json(&self) -> Value {
        json!({ "id": self.id, "role": self.role, "name": self.name, "enabled": self.enabled, "rdm": self.rdm, "kind": if is_serial(&self.protocol) { "serial" } else { "net" }, "protocol": self.protocol,
            "universes": self.universes, "bind": self.bind.json(), "dest": self.dest, "priority": self.priority, "port": self.port })
    }
    fn is_route(&self) -> bool { self.bind == Bind::Route }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Cfg {
    pub mode: String,
    pub other: Option<(String, i64)>,
    pub kill: Option<Value>,
    pub targets: Vec<Target>,
}
impl Cfg {
    pub fn json(&self) -> Value {
        json!({ "version": 1, "mode": self.mode, "other": self.other.as_ref().map(|(n, p)| json!({ "name": n, "priority": p })),
            "kill": self.kill, "targets": self.targets.iter().map(|t| t.json()).collect::<Vec<_>>() })
    }
    pub fn other_json(&self) -> Value { self.other.as_ref().map_or(Value::Null, |(n, p)| json!({ "name": n, "priority": p })) }
}

const ROLES: [&str; 4] = ["route", "plant", "control", "optional"];

fn str_of(v: &Value) -> Option<&str> { v.as_str() }

fn norm_target(t: &Value, i: usize) -> Option<Target> {
    let o = t.as_object()?;
    let protocol = o.get("protocol").and_then(str_of).filter(|p| proto(p).is_some()).unwrap_or("sacn").to_string();
    let b = o.get("bind").cloned().unwrap_or(Value::Null);
    let route = b.get("strategy").and_then(str_of) == Some("route");
    let universes = parse_universes(o.get("universes").unwrap_or(&Value::Null)).unwrap_or(None);
    let preset = proto(&protocol).unwrap();
    let id = o.get("id").and_then(str_of).filter(|s| !s.is_empty() && s.len() <= 40 && s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')).map(String::from).unwrap_or_else(|| format!("t_{}", i + 1));
    let name = clean_name(o.get("name").unwrap_or(&Value::Null));
    let name = if !name.is_empty() { name } else if route { "OS ROUTE".into() } else { format!("TARGET {}", i + 1) };
    Some(Target {
        id, role: o.get("role").and_then(str_of).filter(|r| ROLES.contains(r)).map(String::from), name,
        enabled: o.get("enabled") != Some(&json!(false)),
        rdm: preset.rdm_capable && o.get("rdm") == Some(&json!(true)),
        protocol: protocol.clone(), universes,
        bind: if route { Bind::Route } else {
            Bind::Ipv4 {
                ipv4: b.get("ipv4").and_then(str_of).filter(|s| is_ipv4(s)).map(String::from),
                subnet: b.get("subnet").and_then(str_of).filter(|s| parse_cidr(s).is_some()).map(|s| s.trim().to_string()),
                ifname: b.get("ifname").and_then(str_of).filter(|s| !s.trim().is_empty()).map(|s| s.trim().chars().take(64).collect()),
            }
        },
        dest: if protocol == "artnet" { o.get("dest").and_then(str_of).filter(|s| is_ipv4(s)).map(String::from) } else { None },
        priority: if preset.priority { o.get("priority").and_then(|v| v.as_i64()).filter(|p| pri_ok(*p)) } else { None },
        port: if preset.serial { o.get("port").and_then(str_of).map(|s| s.trim()).filter(|s| !s.is_empty()).map(|s| s.chars().take(80).collect()) } else { None },
    })
}

pub fn route_target(enabled: bool) -> Target {
    Target { id: "t_route".into(), role: Some("route".into()), name: "OS ROUTE".into(), enabled, rdm: false, protocol: "sacn".into(), universes: None, bind: Bind::Route, dest: None, priority: None, port: None }
}
fn nic_target(ip: &str) -> Target {
    Target { id: format!("t_nic_{}", slug(ip)), role: None, name: format!("NIC {ip}"), enabled: true, rdm: false, protocol: "sacn".into(), universes: None,
        bind: Bind::Ipv4 { ipv4: Some(ip.into()), subnet: None, ifname: None }, dest: None, priority: None, port: None }
}

pub fn normalize(c: &Value) -> Cfg {
    let mut seen: HashSet<String> = HashSet::new();
    let mut names: HashSet<String> = HashSet::new();
    let mut targets: Vec<Target> = vec![];
    for (i, raw) in c.get("targets").and_then(|t| t.as_array()).cloned().unwrap_or_default().iter().enumerate() {
        let Some(mut t) = norm_target(raw, i) else { continue };
        while seen.contains(&t.id) { t.id = format!("{}_{}", t.id, i); }
        if t.is_route() && targets.iter().any(|x| x.is_route()) { continue; }
        if names.contains(&t.name) { t.name = format!("{} {}", t.name.chars().take(NAME_MAX - 3).collect::<String>(), i + 1); }
        seen.insert(t.id.clone());
        names.insert(t.name.clone());
        targets.push(t);
    }
    let mode = c.get("mode").and_then(str_of).filter(|m| OUT_MODES.contains(m)).unwrap_or("on").to_string();
    let other = c.get("other").filter(|o| o.is_object()).and_then(|o| {
        let p = o.get("priority").and_then(|v| v.as_f64()).filter(|p| p.fract() == 0.0 && pri_ok(*p as i64))? as i64;
        let n = clean_name(o.get("name").unwrap_or(&Value::Null));
        Some((if n.is_empty() { "OTHER".to_string() } else { n }, p))
    });
    let kill = c.get("kill").filter(|k| k.get("how").and_then(str_of).map_or(false, |h| h == "stop" || h == "terminate")).map(|k| {
        let cut = |key: &str, n: usize| k.get(key).and_then(str_of).map(|s| s.chars().take(n).collect::<String>());
        json!({ "how": k["how"], "at": cut("at", 40), "by": cut("by", 60) })
    });
    Cfg { mode, other, kill, targets }
}

/// No outputs.json yet: today's behaviour (OS route, or the --iface address).
pub fn default_outputs(iface: Option<&str>) -> Cfg {
    let mut c = Cfg { mode: "on".into(), other: None, kill: None, targets: vec![route_target(true)] };
    if let Some(i) = iface.filter(|i| is_ipv4(i)) { c.targets = vec![route_target(false), nic_target(i)]; }
    normalize(&c.json())
}
pub fn migrate_sacn_out(old: &Value) -> Cfg {
    let mode = old.get("mode").and_then(str_of).filter(|m| OUT_MODES.contains(m)).unwrap_or("on");
    let nics: Option<Vec<String>> = old.get("nics").and_then(|n| n.as_array()).map(|a| {
        let mut v: Vec<String> = a.iter().filter_map(|x| x.as_str()).filter(|s| is_ipv4(s)).map(String::from).collect();
        v.sort_by_key(|s| ip_num(s)); v.dedup(); v
    });
    let mut targets = vec![];
    match nics { None => targets.push(route_target(true)), Some(n) => { targets.push(route_target(false)); targets.extend(n.iter().map(|ip| nic_target(ip))); } }
    normalize(&Cfg { mode: mode.into(), other: None, kill: None, targets }.json())
}
/// What sacn-out.json says for this config: the enabled sACN addresses, or null (OS route) when only the route sends.
pub fn sacn_out_projection(cfg: &Cfg) -> Value {
    let on: Vec<&Target> = cfg.targets.iter().filter(|t| t.enabled && t.protocol == "sacn").collect();
    let mut ips: Vec<String> = on.iter().filter_map(|t| match &t.bind { Bind::Ipv4 { ipv4: Some(i), .. } => Some(i.clone()), _ => None }).collect();
    ips.sort_by_key(|s| ip_num(s)); ips.dedup();
    let nics = if ips.is_empty() && on.iter().any(|t| t.is_route()) { Value::Null } else { json!(ips) };
    json!({ "mode": cfg.mode, "nics": nics })
}

// ---------------------------------------------------------------- resolve

#[derive(Clone, Debug)]
pub struct Resolved { pub state: &'static str, pub ip: Option<String>, pub ifname: Option<String>, pub netmask: Option<String> }

pub fn resolve_target(t: &Target, adapters: &[Adapter]) -> Resolved {
    if is_serial(&t.protocol) {
        let one = t.universes.as_ref().map_or(false, |u| u.len() == 1);
        let state = if !t.enabled { "disabled" } else if t.port.is_none() { "unbound" } else if !one { "nouniverse" } else { "ok" };
        return Resolved { state, ip: None, ifname: None, netmask: None };
    }
    let Bind::Ipv4 { ipv4, subnet, ifname } = &t.bind else {
        return Resolved { state: if t.enabled { "ok" } else { "disabled" }, ip: None, ifname: None, netmask: None };
    };
    let mut hit: Option<&Adapter> = None;
    let mut state: Option<&'static str> = None;
    if let Some(ip) = ipv4 { hit = adapters.iter().find(|n| &n.ip == ip); }
    if hit.is_none() { if let Some(s) = subnet {
        let m: Vec<&Adapter> = adapters.iter().filter(|n| in_cidr(&n.ip, s)).collect();
        if m.len() == 1 { hit = Some(m[0]) } else if m.len() > 1 { state = Some("ambiguous") }
    } }
    if hit.is_none() && state.is_none() { if let Some(n) = ifname { hit = adapters.iter().find(|a| &a.name == n); } }
    if hit.is_none() && state.is_none() { state = Some(if ipv4.is_some() || subnet.is_some() || ifname.is_some() { "down" } else { "unbound" }); }
    Resolved {
        state: if !t.enabled { "disabled" } else if hit.is_some() { "ok" } else { state.unwrap() },
        ip: hit.map(|h| h.ip.clone()), ifname: hit.map(|h| h.name.clone()), netmask: hit.and_then(|h| h.netmask.clone()),
    }
}

fn label(p: &str) -> &'static str { proto(p).map_or("SACN", |p| p.label) }

/// Two enabled targets on one adapter (or both on the OS route) with one protocol and a shared universe.
pub fn conflict(cfg: &Cfg, adapters: &[Adapter]) -> Option<String> {
    let mut serial: Vec<&Target> = vec![];
    for t in cfg.targets.iter().filter(|t| t.enabled && is_serial(&t.protocol) && t.port.is_some()) {
        if let Some(o) = serial.iter().find(|o| o.port == t.port) { return Some(format!("CONFLICT: {} AND {} BOTH USE {}", o.name, t.name, t.port.clone().unwrap_or_default())); }
        serial.push(t);
    }
    let on: Vec<(&Target, String)> = cfg.targets.iter().filter(|t| t.enabled && !is_serial(&t.protocol)).filter_map(|t| {
        let r = resolve_target(t, adapters);
        let key = if t.is_route() { Some("route".to_string()) } else { r.ip.or_else(|| match &t.bind { Bind::Ipv4 { ipv4, .. } => ipv4.clone(), _ => None }) };
        key.map(|k| (t, k))
    }).collect();
    for i in 0..on.len() { for j in i + 1..on.len() {
        let (a, b) = (&on[i], &on[j]);
        if a.1 != b.1 || a.0.protocol != b.0.protocol { continue; }
        let shared = match (&a.0.universes, &b.0.universes) { (Some(x), Some(y)) => x.iter().any(|u| y.contains(u)), _ => true };
        if shared {
            return Some(format!("CONFLICT: {} AND {} BOTH SEND {} {}", a.0.name, b.0.name, label(&a.0.protocol),
                if a.1 == "route" { "ON THE OS ROUTE".to_string() } else { format!("FROM {}", a.1) }));
        }
    } }
    None
}

/// The sender's list: enabled targets that resolve, while the mode is not OFF.
pub fn sender_targets(cfg: &Cfg, adapters: &[Adapter]) -> Vec<SendTarget> {
    if cfg.mode == "off" { return vec![]; }
    cfg.targets.iter().filter_map(|t| {
        let r = resolve_target(t, adapters);
        if r.state != "ok" { return None; }
        if is_serial(&t.protocol) {
            return Some(SendTarget { id: t.id.clone(), ip: None, protocol: t.protocol.clone(), universes: t.universes.as_ref().map(|u| u.iter().copied().collect()), priority: None, dest: None, serial: t.port.clone() });
        }
        let dest = if t.protocol == "artnet" {
            Some(t.dest.clone().unwrap_or_else(|| directed_broadcast(r.ip.as_deref().unwrap_or(""), r.netmask.as_deref()))).and_then(|d| d.parse::<Ipv4Addr>().ok())
        } else { None };
        Some(SendTarget { id: t.id.clone(), ip: r.ip.and_then(|i| i.parse().ok()), protocol: t.protocol.clone(),
            universes: t.universes.as_ref().map(|u| u.iter().copied().collect()), priority: t.priority, dest, serial: None })
    }).collect()
}

// ---------------------------------------------------------------- edit

fn next_id(cfg: &Cfg, base: &str) -> String {
    let mut id = format!("t_{}", slug(base));
    let mut n = 2;
    while cfg.targets.iter().any(|t| t.id == id) { id = format!("t_{}_{}", slug(base), n); n += 1; }
    id
}
fn check_name(cfg: &Cfg, name: &Value, me: Option<&str>) -> Result<String, String> {
    let n = clean_name(name);
    if n.is_empty() { return Err("NAME NEEDED".into()); }
    if cfg.targets.iter().any(|t| Some(t.id.as_str()) != me && t.name == n) { return Err(format!("NAME {n} IN USE")); }
    Ok(n)
}
fn set_rdm(t: &mut Target, v: Option<&Value>) -> Result<(), String> {
    let Some(v) = v.filter(|v| !v.is_null()) else { return Ok(()) };
    if !proto(&t.protocol).unwrap().rdm_capable { return Err(format!("RDM: NOT ON {}", label(&t.protocol))); }
    t.rdm = v == &json!(true) || v.as_str().map_or(false, |s| s.eq_ignore_ascii_case("on"));
    Ok(())
}
fn set_bind_ip(t: &mut Target, ip: Option<&Value>) -> Result<(), String> {
    match ip.and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
        None if ip.map_or(true, |v| v.is_null() || v.as_str() == Some("")) => { t.bind = Bind::unbound(); Ok(()) }
        Some(s) if is_ipv4(s) => {
            let subnet = match &t.bind { Bind::Ipv4 { subnet, .. } => subnet.clone(), _ => None };
            t.bind = Bind::Ipv4 { ipv4: Some(s.into()), subnet, ifname: None };
            Ok(())
        }
        _ => Err(format!("BAD ADDRESS {}", ip.map(|v| v.as_str().map(String::from).unwrap_or_else(|| v.to_string())).unwrap_or_default())),
    }
}
fn set_port(t: &mut Target, v: Option<&Value>) -> Result<(), String> {
    let Some(v) = v else { return Ok(()) };
    if !is_serial(&t.protocol) { return Err("PORT IS FOR USB DMX".into()); }
    match v.as_str().map(|s| s.trim()) {
        None if v.is_null() => { t.port = None; Ok(()) }
        Some("") => { t.port = None; Ok(()) }
        Some(s) if s.len() <= 80 && !s.chars().any(|c| c.is_control()) => { t.port = Some(s.into()); Ok(()) }
        _ => Err("BAD PORT".into()),
    }
}
fn check_serial_universes(t: &Target) -> Result<(), String> {
    if is_serial(&t.protocol) && t.universes.as_ref().map_or(false, |u| u.len() != 1) { return Err(format!("{} IS ONE UNIVERSE", label(&t.protocol))); }
    Ok(())
}
fn proto_arg(v: &Value) -> Result<String, String> {
    let p: String = v.as_str().unwrap_or("").to_lowercase().chars().filter(|c| c.is_ascii_lowercase()).collect();
    if proto(&p).is_some() { Ok(p) } else { Err("PROTOCOL IS SACN, ARTNET, USBPRO OR USBOPEN".into()) }
}

/// Profile rows for this show type that are not there yet (by role), unbound until REMAP.
pub fn apply_profile(cfg: &Cfg, kind: &str) -> (Cfg, Vec<String>) {
    let p = profile_for(kind);
    let mut next = normalize(&cfg.json());
    let mut added = vec![];
    for (role, lab) in [("plant", p.plant), ("control", p.control)] {
        let Some(lab) = lab else { continue };
        if next.targets.iter().any(|t| t.role.as_deref() == Some(role)) { continue; }
        let name = if next.targets.iter().any(|t| t.name == lab) { format!("{lab} 2") } else { lab.to_string() };
        let t = norm_target(&json!({ "id": next_id(&next, role), "role": role, "name": name, "enabled": true, "protocol": "sacn", "bind": { "strategy": "ipv4" } }), next.targets.len()).unwrap();
        added.push(t.name.clone());
        next.targets.push(t);
    }
    (next, added)
}

/// One change from the panel. Returns the new config and the message, or the reason it was refused.
pub fn edit_outputs(cfg0: &Cfg, op: &Value, adapters: &[Adapter]) -> Result<(Cfg, String), String> {
    let mut cfg = normalize(&cfg0.json());
    let message: String;
    let Some(op) = op.as_object().filter(|o| !o.is_empty() || true) else { return Err("NOTHING TO CHANGE".into()) };
    let has = |k: &str| op.contains_key(k);
    if has("other") {
        let o = &op["other"];
        if o.is_null() || o.get("priority").map_or(true, |p| p.is_null() || p == &json!("")) { cfg.other = None; message = "OTHER CONSOLE CLEARED".into(); }
        else {
            let n = clean_name(o.get("name").unwrap_or(&Value::Null));
            let p = parse_priority(&o["priority"], "OTHER CONSOLE PRIORITY")?.ok_or("OTHER CONSOLE PRIORITY: 0-200")?;
            let n = if n.is_empty() { "OTHER".to_string() } else { n };
            message = format!("OTHER CONSOLE {n} {p}");
            cfg.other = Some((n, p));
        }
    } else if has("kill") {
        let how = op["kill"].get("how").and_then(str_of).unwrap_or("stop").to_lowercase();
        if how != "stop" && how != "terminate" { return Err("KILL IS STOP OR TERMINATE".into()); }
        let by = op["kill"].get("by").and_then(str_of).map(|s| s.chars().take(60).collect::<String>());
        cfg.kill = Some(json!({ "how": how, "at": crate::util::iso(crate::util::now_ms()), "by": by }));
        message = format!("OUTPUT KILLED \u{b7} {}", if how == "stop" { "STOPPED" } else { "STREAM TERMINATED" });
    } else if has("release") {
        cfg.kill = None; message = "OUTPUT RELEASED".into();
    } else if !op.get("mode").map_or(true, |m| m.is_null()) {
        let m = op["mode"].as_str().map(|s| s.to_lowercase()).unwrap_or_else(|| op["mode"].to_string());
        if !OUT_MODES.contains(&m.as_str()) { return Err("MODE IS ON, BACKUP OR OFF".into()); }
        message = format!("OUTPUT {}", m.to_uppercase());
        cfg.mode = m;
    } else if has("applyProfile") {
        let (c, added) = apply_profile(&cfg, op["applyProfile"].as_str().unwrap_or(""));
        message = if added.is_empty() { "PROFILE ROWS PRESENT".into() } else { format!("ADDED {}", added.join(", ")) };
        cfg = c;
    } else if let Some(a) = op.get("add").filter(|a| a.is_object() || a.as_bool() == Some(true)) {
        let protocol = match a.get("protocol") { None | Some(Value::Null) => "sacn".to_string(), Some(p) => proto_arg(p)? };
        let route = a.get("route") == Some(&json!(true));
        if route && cfg.targets.iter().any(|t| t.is_route()) { return Err("OS ROUTE ALREADY LISTED".into()); }
        let name = if route { check_name(&cfg, a.get("name").filter(|n| !n.is_null() && **n != json!("")).unwrap_or(&json!("OS ROUTE")), None)? } else { check_name(&cfg, a.get("name").unwrap_or(&Value::Null), None)? };
        let role = a.get("role").and_then(str_of).filter(|r| ROLES.contains(r) && *r != "route").map(String::from).or_else(|| route.then(|| "route".to_string()));
        if let Some(r) = role.as_deref().filter(|r| *r != "route") { if cfg.targets.iter().any(|t| t.role.as_deref() == Some(r)) { return Err(format!("{} ROW ALREADY LISTED", r.to_uppercase())); } }
        let mut t = Target { id: next_id(&cfg, if route { "route" } else { role.as_deref().unwrap_or(&name) }), role, name: name.clone(), enabled: a.get("enabled") != Some(&json!(false)), rdm: false,
            protocol: protocol.clone(), universes: parse_universes(a.get("universes").unwrap_or(&Value::Null))?, bind: if route { Bind::Route } else { Bind::unbound() }, dest: None, priority: None, port: None };
        if is_serial(&protocol) { set_port(&mut t, a.get("port"))?; } else if !route { set_bind_ip(&mut t, a.get("ipv4"))?; }
        if let Some(d) = a.get("dest").filter(|d| !d.is_null() && *d != &json!("")) {
            if protocol != "artnet" { return Err("DEST IS FOR ART-NET".into()); }
            let d = d.as_str().filter(|s| is_ipv4(s)).ok_or_else(|| format!("BAD ADDRESS {}", d))?;
            t.dest = Some(d.into());
        }
        set_rdm(&mut t, a.get("rdm"))?;
        check_serial_universes(&t)?;
        cfg.targets.push(t);
        message = format!("ADDED {name}");
    } else if let Some(id) = op.get("id").filter(|v| !v.is_null()) {
        let id = id.as_str().map(String::from).unwrap_or_else(|| id.to_string());
        let pos = cfg.targets.iter().position(|x| x.id == id).ok_or_else(|| format!("NO TARGET {id}"))?;
        if op.get("remove").map_or(false, |r| r.as_bool() != Some(false) && !r.is_null()) {
            message = format!("REMOVED {}", cfg.targets[pos].name);
            cfg.targets.remove(pos);
        } else if has("remap") {
            if cfg.targets[pos].is_route() { return Err("OS ROUTE HAS NO ADAPTER".into()); }
            if is_serial(&cfg.targets[pos].protocol) { return Err("USB DMX HAS NO ADAPTER (SET PORT)".into()); }
            let ip = op["remap"].get("ipv4").filter(|v| !v.is_null()).cloned();
            if let Some(s) = ip.as_ref().and_then(|v| v.as_str()).filter(|s| !s.is_empty()) { if !adapters.iter().any(|n| n.ip == s) { return Err(format!("NO ADAPTER {s}")); } }
            let t = &mut cfg.targets[pos];
            set_bind_ip(t, ip.as_ref())?;
            message = match ip.as_ref().and_then(|v| v.as_str()).filter(|s| !s.is_empty()) { Some(s) => format!("{} \u{2192} {s}", t.name), None => format!("{} UNBOUND", t.name) };
        } else if let Some(s) = op.get("set").and_then(|s| s.as_object()) {
            let mut t = cfg.targets[pos].clone();
            if let Some(n) = s.get("name").filter(|n| !n.is_null()) { t.name = check_name(&cfg, n, Some(&t.id))?; }
            if let Some(e) = s.get("enabled").filter(|e| !e.is_null()) { t.enabled = !(e == &json!(false) || e.as_f64() == Some(0.0) || e.as_str() == Some("")); }
            if let Some(p) = s.get("protocol").filter(|p| !p.is_null()) {
                let p = proto_arg(p)?;
                t.protocol = p.clone();
                let preset = proto(&p).unwrap();
                if !preset.rdm_capable { t.rdm = false; }
                if p != "artnet" { t.dest = None; }
                if !preset.priority { t.priority = None; }
                if !preset.serial { t.port = None; }
                if preset.serial && t.is_route() { return Err("OS ROUTE IS A NETWORK TARGET".into()); }
            }
            if s.contains_key("universes") { t.universes = parse_universes(&s["universes"])?; }
            if s.contains_key("port") { set_port(&mut t, s.get("port"))?; }
            if s.contains_key("priority") {
                let blank = s["priority"].is_null() || s["priority"] == json!("");
                if !proto(&t.protocol).unwrap().priority && !blank { return Err(format!("PRIORITY: NOT ON {}", label(&t.protocol))); }
                t.priority = parse_priority(&s["priority"], "PRIORITY")?;
            }
            if s.contains_key("subnet") {
                let Bind::Ipv4 { subnet, .. } = &mut t.bind else { return Err("OS ROUTE HAS NO ADAPTER".into()) };
                if is_serial(&t.protocol) { return Err("USB DMX HAS NO SUBNET".into()); }
                match s["subnet"].as_str().filter(|x| !x.is_empty()) {
                    Some(x) if parse_cidr(x).is_none() => return Err(format!("BAD SUBNET {x} (E.G. 10.0.0.0/8)")),
                    Some(x) => *subnet = Some(x.trim().to_string()),
                    None => *subnet = None,
                }
            }
            if s.contains_key("dest") {
                match s["dest"].as_str().filter(|x| !x.is_empty()) {
                    Some(x) if t.protocol != "artnet" => { let _ = x; return Err("DEST IS FOR ART-NET".into()) }
                    Some(x) if !is_ipv4(x) => return Err(format!("BAD ADDRESS {x}")),
                    Some(x) => t.dest = Some(x.into()),
                    None => t.dest = None,
                }
            }
            set_rdm(&mut t, s.get("rdm"))?;
            check_serial_universes(&t)?;
            let only = |k: &str| s.len() == 1 && s.contains_key(k);
            message = if only("priority") { format!("{} PRIORITY {}", t.name, t.priority.map_or("SHOW".to_string(), |p| p.to_string())) }
                else if only("rdm") && s["rdm"] != Value::Null { format!("{} RDM {}", t.name, if t.rdm { "ON" } else { "OFF" }) }
                else if only("enabled") && s["enabled"] != Value::Null { format!("{} {}", t.name, if t.enabled { "ON" } else { "OFF" }) }
                else { format!("{} SAVED", t.name) };
            cfg.targets[pos] = t;
        } else { return Err("NOTHING TO CHANGE".into()); }
    } else { return Err("NOTHING TO CHANGE".into()); }
    let cfg = normalize(&cfg.json());
    if let Some(c) = conflict(&cfg, adapters) { return Err(c); }
    Ok((cfg, message))
}

// ---------------------------------------------------------------- view

fn state_text(s: &str) -> String {
    match s { "ok" => "SENDING", "disabled" => "OFF", "down" => "DOWN", "unbound" => "UNBOUND", "nouniverse" => "NEEDS 1 UNIVERSE", "ambiguous" => "AMBIGUOUS", "held" => "HELD", "off" => "MODE OFF", "killed" => "KILLED", o => return o.to_uppercase() }.into()
}

pub struct ViewOpts<'a> { pub stats: &'a [(String, TargetStats)], pub show_kind: &'a str, pub held: bool, pub artnet_held: bool, pub ports: &'a [(String, String)] }

pub fn outputs_view(cfg: &Cfg, adapters: &[Adapter], o: &ViewOpts) -> Value {
    let p = profile_for(o.show_kind);
    let mut used: Vec<(String, Vec<String>)> = vec![];
    let targets: Vec<Value> = cfg.targets.iter().map(|t| {
        let r = resolve_target(t, adapters);
        let mut state = r.state;
        if state == "ok" && cfg.kill.is_some() { state = "killed" }
        else if state == "ok" && cfg.mode == "off" { state = "off" }
        else if state == "ok" && (o.held || (o.artnet_held && (t.protocol == "artnet" || is_serial(&t.protocol)))) { state = "held" }
        let st = o.stats.iter().find(|(id, _)| id == &t.id).map(|x| x.1.clone()).unwrap_or_default();
        let serial = is_serial(&t.protocol);
        if serial && state == "ok" && !st.ready && st.last_error.is_some() { state = "down" }
        let preset = proto(&t.protocol).unwrap();
        let mut resolved = json!({ "ip": r.ip, "ifname": r.ifname });
        if t.protocol == "artnet" { if let Some(ip) = &r.ip { resolved["dest"] = json!(t.dest.clone().unwrap_or_else(|| directed_broadcast(ip, r.netmask.as_deref()))); } }
        let bind_text = if serial { t.port.clone().unwrap_or_else(|| "\u{2014}".into()) } else { match &t.bind {
            Bind::Route => "OS ROUTE".to_string(),
            Bind::Ipv4 { ipv4, subnet, .. } => match &r.ip {
                Some(ip) => format!("{ip}{}", r.ifname.as_ref().map_or(String::new(), |n| format!(" \u{b7} {n}"))),
                None => ipv4.clone().or_else(|| subnet.as_ref().map(|s| format!("SUBNET {s}"))).unwrap_or_else(|| "\u{2014}".into()),
            },
        } };
        if let Some(ip) = &r.ip { match used.iter_mut().find(|(k, _)| k == ip) { Some(u) => u.1.push(t.name.clone()), None => used.push((ip.clone(), vec![t.name.clone()])) } }
        json!({
            "id": t.id, "role": t.role, "name": t.name, "enabled": t.enabled, "kind": if serial { "serial" } else { "net" }, "port": t.port, "protocol": t.protocol, "protocolLabel": preset.label,
            "universes": t.universes, "universesText": universes_text(&t.universes),
            "bind": t.bind.json(), "dest": t.dest, "priority": t.priority, "priorityCapable": preset.priority,
            "resolved": resolved, "bindText": bind_text,
            "state": state, "stateText": state_text(state),
            "rdmCapable": preset.rdm_capable, "rdm": if preset.rdm_capable { json!(t.rdm) } else { Value::Null },
            "rdmText": if preset.rdm_capable { json!(if t.rdm { "ARMED \u{b7} NO RDM ENGINE" } else { "OFF" }) } else { Value::Null },
            "live": r.ip.is_some() || t.is_route() || (serial && state == "ok"),
            "packets": st.packets, "errors": st.errors, "lastError": st.last_error,
        })
    }).collect();
    let sending = targets.iter().filter(|t| t["state"] == "ok" && t["kind"] == "net").count();
    let sending_usb = targets.iter().filter(|t| t["state"] == "ok" && t["kind"] == "serial").count();
    let missing: Vec<Value> = [("plant", p.plant), ("control", p.control)].iter()
        .filter(|(role, lab)| lab.is_some() && !cfg.targets.iter().any(|t| t.role.as_deref() == Some(role)))
        .map(|(role, lab)| json!({ "role": role, "label": lab })).collect();
    json!({
        "mode": cfg.mode, "other": cfg.other_json(), "kill": cfg.kill,
        "profile": { "kind": p.kind, "set": p.set, "plant": p.plant, "control": p.control, "optionalNet": p.optional_net },
        "optionalSlot": p.optional_net && !cfg.targets.iter().any(|t| t.role.as_deref() == Some("optional")),
        "missingRoles": missing, "targets": targets,
        "adapters": adapters.iter().map(|n| json!({ "name": n.name, "ip": n.ip, "netmask": n.netmask, "usedBy": used.iter().find(|(k, _)| k == &n.ip).map(|u| u.1.clone()).unwrap_or_default() })).collect::<Vec<_>>(),
        "summary": if cfg.kill.is_some() { "KILLED".to_string() } else if sending > 0 && sending_usb > 0 { format!("SENDING {sending} NET \u{b7} {sending_usb} USB") } else if sending_usb > 0 { format!("SENDING {sending_usb} USB") } else if sending > 0 { format!("SENDING {sending} NET") } else { "NONE".to_string() },
        "serialPorts": o.ports.iter().map(|(n, w)| json!({ "name": n, "what": w, "usedBy": cfg.targets.iter().filter(|t| t.port.as_deref() == Some(n.as_str())).map(|t| t.name.clone()).collect::<Vec<_>>() })).collect::<Vec<_>>(),
    })
}

// ---------------------------------------------------------------- host

/// The file and the adapters; the look server keeps one.
pub struct OutputsHost {
    pub file: PathBuf,
    legacy: PathBuf,
    keep_legacy: bool,
    pub cfg: Cfg,
    pub nics: Vec<Adapter>,
}

impl OutputsHost {
    pub fn new(dir: &std::path::Path, iface: Option<&str>, adapters: Vec<Adapter>) -> OutputsHost {
        let file = dir.join("outputs.json");
        let legacy = dir.join("sacn-out.json");
        let read = |f: &std::path::Path| std::fs::read_to_string(f).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok());
        let mut h = OutputsHost { file: file.clone(), legacy: legacy.clone(), keep_legacy: false, cfg: default_outputs(iface), nics: adapters };
        if let Some(cur) = read(&file) { h.keep_legacy = legacy.exists(); h.cfg = normalize(&cur); }
        else if let Some(old) = read(&legacy) { h.keep_legacy = true; h.cfg = migrate_sacn_out(&old); let _ = h.write(&h.cfg.clone()); }
        h
    }
    fn write(&self, cfg: &Cfg) -> Result<(), String> {
        super::files::write_json_atomic(&self.file, &cfg.json()).map_err(|e| e.to_string())?;
        if self.keep_legacy { let _ = super::files::write_json_atomic(&self.legacy, &sacn_out_projection(cfg)); }
        Ok(())
    }
    /// The pair leader's kill, copied on the follower. Saved, so a restart keeps it. true when changed.
    pub fn adopt_kill(&mut self, k: &Value) -> bool {
        let next = normalize(&json!({ "kill": k })).kill;
        if next == self.cfg.kill { return false; }
        let mut c = self.cfg.clone();
        c.kill = next;
        let _ = self.write(&c);
        self.cfg = c;
        true
    }
    pub fn edit(&mut self, op: &Value) -> Result<String, String> {
        let (c, m) = edit_outputs(&self.cfg, op, &self.nics)?;
        self.write(&c).map_err(|e| format!("NOT SAVED: {e}"))?;
        self.cfg = c;
        Ok(m)
    }
    pub fn sender_targets(&self) -> Vec<SendTarget> { sender_targets(&self.cfg, &self.nics) }
}

pub fn stats_json(s: &Stats) -> Value { json!({ "frames": s.frames, "packets": s.packets, "errors": s.errors, "lastError": s.last_error }) }

/// What each universe goes out at, live and standby, against the other console (Node `priorityPlan`).
/// `targets`: enabled live sACN targets `(name, priority, universes)`.
pub fn priority_plan(universes: &[(u16, i64)], targets: &[(String, Option<i64>, Option<Vec<u16>>)], mode: &str, backup_offset: i64, pair_offset: Option<i64>, other: &Option<(String, i64)>) -> Value {
    let mode_off = if mode == "backup" { backup_offset } else { 0 };
    let mut us: Vec<(u16, i64)> = universes.to_vec();
    us.sort_by_key(|x| x.0);
    struct Row { u: u16, show: i64, live: Vec<i64>, standby: Option<Vec<i64>>, sent: bool }
    let uniq = |mut v: Vec<i64>| { v.sort(); v.dedup(); v };
    let rows: Vec<Row> = us.iter().map(|&(u, priority)| {
        let on: Vec<_> = targets.iter().filter(|t| t.2.as_ref().map_or(true, |l| l.contains(&u))).collect();
        let bases: Vec<i64> = on.iter().map(|t| t.1.unwrap_or(priority)).collect();
        Row { u, show: priority, live: uniq(bases.iter().map(|p| (p - mode_off).max(0)).collect()),
            standby: pair_offset.map(|po| uniq(bases.iter().map(|p| (p - po.max(mode_off)).max(0)).collect())), sent: !on.is_empty() }
    }).collect();
    let mut warnings: Vec<String> = vec![];
    let group = |pick: &dyn Fn(&Row) -> Option<&Vec<i64>>, test: &dyn Fn(i64) -> bool| -> Vec<(i64, Vec<u16>)> {
        let mut hit: Vec<(i64, Vec<u16>)> = vec![];
        for r in &rows {
            let Some(v) = pick(r).filter(|v| !v.is_empty()) else { continue };
            let lo = *v.iter().min().unwrap();
            if !test(lo) { continue; }
            match hit.iter_mut().find(|h| h.0 == lo) { Some(h) => h.1.push(r.u), None => hit.push((lo, vec![r.u])) }
        }
        hit
    };
    let ut = |l: &[u16]| universes_text(&Some(l.to_vec()));
    if let Some((name, op)) = other {
        for (p, us) in group(&|r| Some(&r.live), &|lo| lo <= *op) {
            warnings.push(format!("U {}: LIVE {p} {} {name} {op} \u{b7} {}", ut(&us), if p == *op { "=" } else { "<" },
                if p == *op { format!("HTP MERGE WITH {name}") } else { format!("{name} KEEPS CONTROL") }));
        }
        if pair_offset.is_some() {
            for (p, us) in group(&|r| r.standby.as_ref(), &|lo| lo <= *op) {
                warnings.push(format!("U {}: STANDBY {p} {} {name} {op} \u{b7} {name} TAKES THE RIG BEFORE THE BACKUP DOES", ut(&us), if p == *op { "=" } else { "<" }));
            }
        }
    }
    if pair_offset.is_some() {
        for (_, us) in group(&|r| r.standby.as_ref(), &|lo| lo <= 0) { warnings.push(format!("U {}: STANDBY PRIORITY 0", ut(&us))); }
    }
    let lows: Vec<i64> = rows.iter().filter(|r| !r.live.is_empty()).map(|r| *r.live.iter().min().unwrap()).collect();
    let max_offset = match other { Some((_, op)) if !lows.is_empty() => json!((lows.iter().min().unwrap() - op - 1).max(0)), _ => Value::Null };
    let unsent: Vec<u16> = rows.iter().filter(|r| !r.sent).map(|r| r.u).collect();
    if !unsent.is_empty() { warnings.push(format!("U {}: NO TARGET SENDS IT", ut(&unsent))); }
    json!({ "rows": rows.iter().map(|r| json!({ "u": r.u, "show": r.show, "live": r.live, "standby": r.standby, "sent": r.sent })).collect::<Vec<_>>(),
        "warnings": warnings, "maxOffset": max_offset })
}
