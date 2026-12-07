//! sACN (ANSI E1.31) sender and receiver, the same packets and timing as src/sacn.js.
use serde::Serialize;
use serde_json::{json, Map, Value};
use socket2::{Domain, Protocol, SockAddr, Socket, Type};
use std::collections::{BTreeMap, HashMap};
use std::net::{Ipv4Addr, SocketAddrV4, UdpSocket};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::engine::OutUniverse;
use crate::util::now_ms;

pub const SACN_PORT: u16 = 5568;
const ACN_ID: [u8; 12] = [0x41, 0x53, 0x43, 0x2d, 0x45, 0x31, 0x2e, 0x31, 0x37, 0x00, 0x00, 0x00];

pub fn multicast_address(universe: u16) -> Ipv4Addr { Ipv4Addr::new(239, 255, (universe >> 8) as u8, (universe & 0xff) as u8) }

pub fn build_packet(cid: &[u8; 16], source_name: &str, priority: u8, sequence: u8, universe: u16, data: &[u8], terminated: bool) -> Vec<u8> {
    let mut b = vec![0u8; 638];
    let put16 = |b: &mut Vec<u8>, at: usize, v: u16| b[at..at + 2].copy_from_slice(&v.to_be_bytes());
    put16(&mut b, 0, 0x0010);
    put16(&mut b, 2, 0x0000);
    b[4..16].copy_from_slice(&ACN_ID);
    put16(&mut b, 16, 0x7000 | (638 - 16));
    b[18..22].copy_from_slice(&4u32.to_be_bytes());
    b[22..38].copy_from_slice(cid);
    put16(&mut b, 38, 0x7000 | (638 - 38));
    b[40..44].copy_from_slice(&2u32.to_be_bytes());
    let name: Vec<u8> = source_name.chars().take(63).collect::<String>().into_bytes();
    let n = name.len().min(63);
    b[44..44 + n].copy_from_slice(&name[..n]);
    b[108] = priority.min(200);
    put16(&mut b, 109, 0);
    b[111] = sequence;
    b[112] = if terminated { 0x40 } else { 0x00 };
    put16(&mut b, 113, universe);
    put16(&mut b, 115, 0x7000 | (638 - 115));
    b[117] = 0x02;
    b[118] = 0xa1;
    put16(&mut b, 119, 0);
    put16(&mut b, 121, 1);
    put16(&mut b, 123, 513);
    b[125] = 0;
    let m = data.len().min(512);
    b[126..126 + m].copy_from_slice(&data[..m]);
    b
}

#[derive(Debug, Clone)]
pub struct Packet { pub cid: String, pub source_name: String, pub priority: u8, pub sequence: u8, pub preview: bool, pub terminated: bool, pub universe: u16, pub data: Vec<u8> }

pub fn parse_packet(b: &[u8]) -> Option<Packet> {
    if b.len() < 126 || b[4..16] != ACN_ID { return None; }
    let u32at = |i: usize| u32::from_be_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]]);
    let u16at = |i: usize| u16::from_be_bytes([b[i], b[i + 1]]);
    if u32at(18) != 4 || u32at(40) != 2 { return None; }
    if b[117] != 0x02 || b[125] != 0x00 { return None; }
    let count = (u16at(123) as usize).saturating_sub(1).min(512);
    let name = &b[44..108];
    let end = name.iter().position(|c| *c == 0).unwrap_or(64);
    let options = b[112];
    Some(Packet {
        cid: b[22..38].iter().map(|x| format!("{:02x}", x)).collect(),
        source_name: String::from_utf8_lossy(&name[..end]).into_owned(),
        priority: b[108], sequence: b[111], preview: options & 0x80 != 0, terminated: options & 0x40 != 0,
        universe: u16at(113),
        data: b[126..(126 + count).min(b.len())].to_vec(),
    })
}

/// A random-enough CID: no rand crate, so hash the time, the process id and a stack address.
pub fn new_cid() -> [u8; 16] {
    let mut h = sha1_smol::Sha1::new();
    let x = 0u8;
    h.update(format!("{}:{}:{:p}", now_ms(), std::process::id(), &x).as_bytes());
    let d = h.digest().bytes();
    let mut cid = [0u8; 16];
    cid.copy_from_slice(&d[..16]);
    cid[6] = (cid[6] & 0x0f) | 0x40; // shaped like a v4 UUID
    cid[8] = (cid[8] & 0x3f) | 0x80;
    cid
}

// ---------- output NICs ----------
// As src/sacn.js: one socket per chosen NIC, bound to its IP with IP_MULTICAST_IF set; each packet goes once on each.
// Kept per machine in the data folder (sacn-out.json): {mode: on|backup|off, nics: [ip, ...] | null}.
pub const OUT_MODES: [&str; 3] = ["on", "backup", "off"];

#[derive(Debug, Clone, PartialEq)]
pub struct OutCfg { pub mode: String, pub nics: Option<Vec<Ipv4Addr>> }
impl Default for OutCfg { fn default() -> Self { OutCfg { mode: "on".into(), nics: None } } }

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Nic { pub name: String, pub ip: Ipv4Addr }

/// IPv4 NICs on this machine, loopback left out, in IP order.
pub fn list_nics() -> Vec<Nic> {
    let mut v: Vec<Nic> = if_addrs::get_if_addrs().unwrap_or_default().into_iter()
        .filter_map(|i| match i.ip() { std::net::IpAddr::V4(ip) if !ip.is_loopback() => Some(Nic { name: i.name.clone(), ip }), _ => None })
        .collect();
    v.sort_by(|a, b| a.ip.cmp(&b.ip).then(a.name.cmp(&b.name)));
    v.dedup();
    v
}

fn ip_list(v: &Value) -> Option<Vec<Ipv4Addr>> {
    let mut l: Vec<Ipv4Addr> = v.as_array()?.iter().filter_map(|x| x.as_str().and_then(|s| s.parse().ok())).collect();
    l.sort(); l.dedup();
    Some(l)
}

pub fn normalize_out_cfg(c: &Value) -> OutCfg {
    let mode = c.get("mode").and_then(|m| m.as_str()).filter(|m| OUT_MODES.contains(m)).unwrap_or("on").to_string();
    OutCfg { mode, nics: c.get("nics").and_then(ip_list) }
}

pub fn out_cfg_json(c: &OutCfg) -> Value { json!({"mode": c.mode, "nics": c.nics.as_ref().map(|l| l.iter().map(|i| i.to_string()).collect::<Vec<_>>())}) }

/// What the sender binds: [None] for the OS route, else each chosen NIC that is up now; and the chosen ones not up.
pub fn out_targets(c: &OutCfg, nics: &[Nic]) -> (Vec<Option<Ipv4Addr>>, Vec<Ipv4Addr>) {
    match &c.nics {
        None => (vec![None], vec![]),
        Some(l) => (l.iter().filter(|ip| nics.iter().any(|n| n.ip == **ip)).map(|ip| Some(*ip)).collect(),
                    l.iter().filter(|ip| !nics.iter().any(|n| n.ip == **ip)).copied().collect()),
    }
}

/// The page's view: every NIC with on/off, plus chosen NICs that are not up.
pub fn out_view(c: &OutCfg, nics: &[Nic], stats: &Map<String, Value>) -> Value {
    let on = |ip: &Ipv4Addr| c.nics.as_ref().map(|l| l.contains(ip)).unwrap_or(false);
    let (targets, missing) = out_targets(c, nics);
    let st = |ip: &str| stats.get(ip).cloned().unwrap_or(json!({"packets": 0, "errors": 0, "lastError": null}));
    let row = |name: Value, ip: &Ipv4Addr, up: bool| {
        let mut r = json!({"name": name, "ip": ip.to_string(), "on": on(ip), "up": up});
        if let (Some(o), Value::Object(s)) = (r.as_object_mut(), st(&ip.to_string())) { o.extend(s); }
        (*ip, r)
    };
    let mut rows: Vec<(Ipv4Addr, Value)> = nics.iter().map(|n| row(json!(n.name), &n.ip, true)).collect();
    rows.extend(missing.iter().map(|ip| row(Value::Null, ip, false)));
    rows.sort_by(|a, b| a.0.cmp(&b.0));
    let sending: Vec<String> = if c.mode == "off" { vec![] } else { targets.iter().map(|t| t.map(|i| i.to_string()).unwrap_or_else(|| "OS ROUTE".into())).collect() };
    json!({"mode": c.mode, "osRoute": c.nics.is_none(), "nics": rows.into_iter().map(|r| r.1).collect::<Vec<_>>(), "sending": sending})
}

/// One change from the page or the command line: {mode}, {nics: [ip]|null}, or {nic: ip, on: bool}.
pub fn edit_out_cfg(c: &OutCfg, b: &Value, nics: &[Nic]) -> Result<OutCfg, String> {
    let mut next = c.clone();
    if let Some(m) = b.get("mode").filter(|m| !m.is_null()) {
        let m = m.as_str().map(|s| s.to_string()).unwrap_or_else(|| m.to_string()).to_lowercase();
        if !OUT_MODES.contains(&m.as_str()) { return Err("Mode is ON, BACKUP or OFF".into()); }
        next.mode = m;
    }
    if let Some(l) = b.get("nics") {
        if l.is_null() { next.nics = None; }
        else {
            let ok = l.as_array().map(|a| a.iter().all(|x| x.as_str().map(|s| s.parse::<Ipv4Addr>().is_ok()).unwrap_or(false))).unwrap_or(false);
            if !ok { return Err("nics is a list of IPv4 addresses, or null for the OS route".into()); }
            next.nics = ip_list(l);
        }
    }
    if let Some(n) = b.get("nic").filter(|n| !n.is_null()) {
        let s = n.as_str().map(|s| s.to_string()).unwrap_or_else(|| n.to_string());
        let ip: Ipv4Addr = s.parse().map_err(|_| format!("Bad IP {}", s))?;
        let known = nics.iter().any(|x| x.ip == ip) || next.nics.as_ref().map(|l| l.contains(&ip)).unwrap_or(false);
        if !known { return Err(format!("No NIC {}", ip)); }
        let mut l = next.nics.clone().unwrap_or_default();
        let on = crate::util::truthy(&b["on"]);
        if on { if !l.contains(&ip) { l.push(ip); } } else { l.retain(|x| *x != ip); }
        l.sort(); l.dedup();
        next.nics = Some(l);
    }
    Ok(next)
}

struct Out { sock: Option<UdpSocket>, packets: u64, errors: u64, last_error: Option<String> }

fn open_out(ip: Option<Ipv4Addr>) -> std::io::Result<UdpSocket> {
    let s = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))?;
    s.set_reuse_address(true)?;
    s.bind(&SockAddr::from(SocketAddrV4::new(ip.unwrap_or(Ipv4Addr::UNSPECIFIED), 0)))?;
    s.set_multicast_ttl_v4(8)?;
    if let Some(i) = ip { s.set_multicast_if_v4(&i)?; }
    Ok(s.into())
}

pub struct SacnSender {
    pub cid: [u8; 16],
    pub source_name: String,
    outs: BTreeMap<Option<Ipv4Addr>, Out>,
    pub unicast: Option<Ipv4Addr>,
    seq: HashMap<u16, u8>,
    last: HashMap<u16, (u8, [u8; 512])>,
    sent_at: HashMap<u16, f64>,
    pub packets: u64,
    pub errors: u64,
    pub last_error: Option<String>,
}

impl SacnSender {
    /// Sends every universe at least once a second, and as often as the main loop runs while levels change.
    /// One socket per output NIC (None is the OS route).
    pub fn new(source_name: &str, unicast: Option<Ipv4Addr>, ifaces: Vec<Option<Ipv4Addr>>) -> std::io::Result<SacnSender> {
        let mut s = SacnSender { cid: new_cid(), source_name: source_name.into(), outs: BTreeMap::new(), unicast, seq: HashMap::new(), last: HashMap::new(), sent_at: HashMap::new(), packets: 0, errors: 0, last_error: None };
        s.set_interfaces(&ifaces);
        Ok(s)
    }
    fn dest(&self, u: u16) -> SocketAddrV4 { SocketAddrV4::new(self.unicast.unwrap_or_else(|| multicast_address(u)), SACN_PORT) }
    /// Rebinds to these NICs; sockets for NICs still in the list stay open. A NIC taken off hears stream terminated first.
    pub fn set_interfaces(&mut self, list: &[Option<Ipv4Addr>]) {
        let want: Vec<Option<Ipv4Addr>> = if self.unicast.is_some() { vec![None] } else { list.to_vec() };
        let gone: Vec<Option<Ipv4Addr>> = self.outs.keys().filter(|k| !want.contains(k)).copied().collect();
        for k in gone {
            if let Some(o) = self.outs.remove(&k) { if let Some(sock) = &o.sock {
                for (u, s) in self.seq.clone() {
                    let pkt = build_packet(&self.cid, &self.source_name, 100, s.wrapping_add(1), u, &[0u8; 512], true);
                    for _ in 0..3 { let _ = sock.send_to(&pkt, self.dest(u)); }
                }
            } }
        }
        for k in want {
            if self.outs.contains_key(&k) { continue; }
            let o = match open_out(k) {
                Ok(s) => Out { sock: Some(s), packets: 0, errors: 0, last_error: None },
                Err(e) => { self.errors += 1; self.last_error = Some(e.to_string()); Out { sock: None, packets: 0, errors: 1, last_error: Some(e.to_string()) } }
            };
            self.outs.insert(k, o);
        }
    }
    pub fn interfaces(&self) -> Vec<Option<Ipv4Addr>> { self.outs.keys().copied().collect() }
    pub fn nic_stats(&self) -> Map<String, Value> {
        self.outs.iter().map(|(k, o)| (k.map(|i| i.to_string()).unwrap_or_default(), json!({"packets": o.packets, "errors": o.errors, "lastError": o.last_error}))).collect()
    }
    fn emit(&mut self, pkt: &[u8], u: u16) {
        let dest = self.dest(u);
        for o in self.outs.values_mut() {
            let Some(sock) = &o.sock else { continue };
            match sock.send_to(pkt, dest) {
                Ok(_) => { o.packets += 1; self.packets += 1; }
                Err(e) => { o.errors += 1; o.last_error = Some(e.to_string()); self.errors += 1; self.last_error = Some(e.to_string()); }
            }
        }
    }
    pub fn send(&mut self, outputs: &BTreeMap<u16, OutUniverse>, force: bool) {
        let now = now_ms();
        for (u, o) in outputs {
            let same = self.last.get(u).map(|(p, d)| *p == o.priority && d[..] == o.data[..]).unwrap_or(false);
            if !force && same && now - self.sent_at.get(u).copied().unwrap_or(0.0) < 1000.0 { continue; }
            self.last.insert(*u, (o.priority, o.data));
            self.sent_at.insert(*u, now);
            let seq = self.seq.get(u).map(|s| s.wrapping_add(1)).unwrap_or(0);
            self.seq.insert(*u, seq);
            let pkt = build_packet(&self.cid, &self.source_name, o.priority, seq, *u, &o.data, false);
            self.emit(&pkt, *u);
        }
    }
    /// Stream terminated, three times, on every NIC: receivers drop this source at once. The sockets stay open.
    pub fn terminate(&mut self, universes: &[u16]) {
        for u in universes {
            let seq = self.seq.get(u).map(|s| s.wrapping_add(1)).unwrap_or(1);
            self.seq.insert(*u, seq);
            let pkt = build_packet(&self.cid, &self.source_name, 100, seq, *u, &[0u8; 512], true);
            for _ in 0..3 { self.emit(&pkt, *u); }
            self.last.remove(u);
        }
    }
    /// Tell receivers we are leaving (stream terminated), so the other copy takes over at once.
    pub fn close(&mut self, universes: &[u16]) { self.terminate(universes); }
    pub fn stats(&self) -> Value { json!({"packets": self.packets, "errors": self.errors, "lastError": self.last_error}) }
}

struct Frame { cid: String, priority: u8, data: Vec<u8>, at: f64 }
struct Source { source_name: String, universes: std::collections::BTreeSet<u16>, at: f64, priority: u8 }
#[derive(Default)]
struct Seen { frames: HashMap<u16, Frame>, sources: HashMap<String, Source> }

/// Listens for other consoles (e.g. Eos) so a look can be captured, and for health monitoring.
pub struct SacnReceiver { state: Arc<Mutex<Seen>>, pub error: Arc<Mutex<Option<String>>> }

impl SacnReceiver {
    pub fn start(universes: &[u16], ignore_cid: [u8; 16]) -> SacnReceiver {
        let state = Arc::new(Mutex::new(Seen::default()));
        let error = Arc::new(Mutex::new(None));
        let ignore: String = ignore_cid.iter().map(|x| format!("{:02x}", x)).collect();
        let (st, err, us) = (state.clone(), error.clone(), universes.to_vec());
        std::thread::Builder::new().name("sacn-in".into()).spawn(move || {
            let sock = (|| -> std::io::Result<UdpSocket> {
                let s = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))?;
                s.set_reuse_address(true)?;
                s.bind(&SockAddr::from(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, SACN_PORT)))?;
                // join on every NIC, so sources on the lighting network and the LAN both show
                let nics: Vec<Ipv4Addr> = list_nics().into_iter().map(|n| n.ip).collect();
                let on: Vec<Ipv4Addr> = if nics.is_empty() { vec![Ipv4Addr::UNSPECIFIED] } else { nics };
                for u in &us { for ip in &on { if let Err(e) = s.join_multicast_v4(&multicast_address(*u), ip) { *err.lock().unwrap() = Some(e.to_string()); } } }
                Ok(s.into())
            })();
            let sock = match sock { Ok(s) => s, Err(e) => { *err.lock().unwrap() = Some(e.to_string()); return; } };
            sock.set_read_timeout(Some(Duration::from_millis(500))).ok();
            let mut buf = [0u8; 1500];
            loop {
                let n = match sock.recv_from(&mut buf) { Ok((n, _)) => n, Err(_) => continue };
                let Some(p) = parse_packet(&buf[..n]) else { continue };
                if p.preview || p.cid == ignore { continue; }
                let now = now_ms();
                let mut s = st.lock().unwrap_or_else(|e| e.into_inner());
                let src = s.sources.entry(p.cid.clone()).or_insert_with(|| Source { source_name: p.source_name.clone(), universes: Default::default(), at: 0.0, priority: p.priority });
                src.at = now; src.priority = p.priority; src.universes.insert(p.universe);
                if p.terminated { s.frames.remove(&p.universe); continue; }
                // keep the highest-priority foreign source for each universe
                let take = match s.frames.get(&p.universe) { None => true, Some(c) => c.cid == p.cid || p.priority >= c.priority || now - c.at > 2500.0 };
                if take { s.frames.insert(p.universe, Frame { cid: p.cid, priority: p.priority, data: p.data, at: now }); }
            }
        }).ok();
        SacnReceiver { state, error }
    }
    pub fn snapshot(&self, universes: &[u16]) -> BTreeMap<u16, Vec<u8>> {
        let now = now_ms();
        let s = self.state.lock().unwrap_or_else(|e| e.into_inner());
        universes.iter().filter_map(|u| s.frames.get(u).filter(|f| now - f.at < 2500.0).map(|f| (*u, f.data.clone()))).collect()
    }
    pub fn seen(&self) -> Value {
        let now = now_ms();
        let s = self.state.lock().unwrap_or_else(|e| e.into_inner());
        Value::Array(s.sources.values().filter(|x| now - x.at < 5000.0)
            .map(|x| json!({"sourceName": x.source_name, "priority": x.priority, "universes": x.universes.iter().collect::<Vec<_>>()})).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn packet_round_trip() {
        let cid = new_cid();
        let mut data = [0u8; 512];
        data[0] = 255; data[511] = 7;
        let p = parse_packet(&build_packet(&cid, "WXYZ LX-A", 150, 9, 3, &data, false)).unwrap();
        assert_eq!((p.source_name.as_str(), p.priority, p.sequence, p.universe, p.terminated), ("WXYZ LX-A", 150, 9, 3, false));
        assert_eq!((p.data[0], p.data[511], p.data.len()), (255, 7, 512));
        assert_eq!(multicast_address(258), Ipv4Addr::new(239, 255, 1, 2));
        assert!(parse_packet(&build_packet(&cid, "x", 100, 0, 1, &data, true)).unwrap().terminated);
    }
    fn nics() -> Vec<Nic> { vec![Nic { name: "LX".into(), ip: "10.101.1.5".parse().unwrap() }, Nic { name: "LAN".into(), ip: "172.16.4.166".parse().unwrap() }, Nic { name: "CR VLAN".into(), ip: "192.168.50.20".parse().unwrap() }] }
    fn ip(s: &str) -> Ipv4Addr { s.parse().unwrap() }

    #[test]
    fn out_cfg_as_node() {
        assert_eq!(normalize_out_cfg(&json!(null)), OutCfg { mode: "on".into(), nics: None });
        assert_eq!(normalize_out_cfg(&json!({"mode": "loud", "nics": ["172.16.4.166", "x", "10.101.1.5", "10.101.1.5"]})), OutCfg { mode: "on".into(), nics: Some(vec![ip("10.101.1.5"), ip("172.16.4.166")]) });
        assert_eq!(out_targets(&OutCfg::default(), &nics()), (vec![None], vec![]));
        assert_eq!(out_targets(&OutCfg { mode: "on".into(), nics: Some(vec![ip("10.0.0.9"), ip("10.101.1.5")]) }, &nics()), (vec![Some(ip("10.101.1.5"))], vec![ip("10.0.0.9")]));
        let mut c = OutCfg::default();
        c = edit_out_cfg(&c, &json!({"nic": "172.16.4.166", "on": true}), &nics()).unwrap();
        c = edit_out_cfg(&c, &json!({"nic": "10.101.1.5", "on": true}), &nics()).unwrap();
        assert_eq!(out_cfg_json(&c), json!({"mode": "on", "nics": ["10.101.1.5", "172.16.4.166"]}));
        c = edit_out_cfg(&c, &json!({"mode": "BACKUP"}), &nics()).unwrap();
        assert_eq!(c.mode, "backup");
        c = edit_out_cfg(&c, &json!({"nic": "172.16.4.166", "on": false}), &nics()).unwrap();
        assert_eq!(c.nics, Some(vec![ip("10.101.1.5")]));
        assert_eq!(edit_out_cfg(&c, &json!({"mode": "loud"}), &nics()).unwrap_err(), "Mode is ON, BACKUP or OFF");
        assert_eq!(edit_out_cfg(&c, &json!({"nic": "10.9.9.9", "on": true}), &nics()).unwrap_err(), "No NIC 10.9.9.9");
        assert_eq!(edit_out_cfg(&c, &json!({"nic": "lx", "on": true}), &nics()).unwrap_err(), "Bad IP lx");
        assert!(edit_out_cfg(&c, &json!({"nics": ["x"]}), &nics()).unwrap_err().contains("list of IPv4"));
        assert_eq!(edit_out_cfg(&c, &json!({"nics": null}), &nics()).unwrap().nics, None);
        let down = OutCfg { mode: "on".into(), nics: Some(vec![ip("10.0.0.9")]) };
        assert_eq!(edit_out_cfg(&down, &json!({"nic": "10.0.0.9", "on": false}), &nics()).unwrap().nics, Some(vec![]));
        let mut st = Map::new(); st.insert("172.16.4.166".into(), json!({"packets": 5, "errors": 0, "lastError": null}));
        let v = out_view(&OutCfg { mode: "on".into(), nics: Some(vec![ip("10.0.0.9"), ip("172.16.4.166")]) }, &nics(), &st);
        let rows: Vec<Value> = v["nics"].as_array().unwrap().iter().map(|n| json!([n["ip"], n["on"], n["up"], n["packets"]])).collect();
        assert_eq!(rows, vec![json!(["10.0.0.9", true, false, 0]), json!(["10.101.1.5", false, true, 0]), json!(["172.16.4.166", true, true, 5]), json!(["192.168.50.20", false, true, 0])]);
        assert_eq!(v["sending"], json!(["172.16.4.166"]));
        assert_eq!(out_view(&OutCfg { mode: "off".into(), nics: None }, &nics(), &Map::new())["sending"], json!([]));
        assert_eq!(out_view(&OutCfg::default(), &nics(), &Map::new())["sending"], json!(["OS ROUTE"]));
    }

    /// Real sockets: one packet per NIC, sent from that NIC's address (loopback, plus the first real NIC if any).
    #[test]
    fn sends_once_per_nic() {
        let group = multicast_address(4092);
        let rx = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP)).unwrap();
        rx.set_reuse_address(true).unwrap();
        rx.bind(&SockAddr::from(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, SACN_PORT))).unwrap();
        let mut ips = vec![Ipv4Addr::LOCALHOST];
        ips.extend(list_nics().into_iter().take(1).map(|n| n.ip));
        let joined: Vec<Ipv4Addr> = ips.into_iter().filter(|i| rx.join_multicast_v4(&group, i).is_ok()).collect();
        if !joined.contains(&Ipv4Addr::LOCALHOST) { return; }
        let rx: UdpSocket = rx.into();
        rx.set_read_timeout(Some(Duration::from_millis(300))).unwrap();
        let mut s = SacnSender::new("T", None, joined.iter().map(|i| Some(*i)).collect()).unwrap();
        let mut out = BTreeMap::new();
        out.insert(4092u16, OutUniverse { data: [9; 512], priority: 150 });
        s.send(&out, true);
        let mut from = vec![];
        let mut buf = [0u8; 1500];
        while let Ok((n, a)) = rx.recv_from(&mut buf) {
            if let Some(p) = parse_packet(&buf[..n]) { if p.universe == 4092 { assert_eq!(p.priority, 150); from.push(a.ip().to_string()); } }
        }
        from.sort();
        let mut want: Vec<String> = joined.iter().map(|i| i.to_string()).collect(); want.sort();
        assert_eq!(from, want);
        assert_eq!(s.packets, joined.len() as u64);
    }

}
