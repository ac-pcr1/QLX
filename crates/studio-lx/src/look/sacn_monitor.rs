//! sACN monitor (port of `src/sacn-monitor.js`): every source, every universe, priorities, packet rates, sequence
//! errors, sync and universe discovery, and the merged result per universe. Read only: it never sends.
//! Fed by its own UDP socket (multicast groups for the watched universes plus the discovery group) and by a tap
//! on this box's own output.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use socket2::{Domain, Protocol, Socket, Type};

use super::sacn::{multicast_address, SACN_PORT};
use crate::util::{b64_encode, now_ms};

const ACN_ID: [u8; 12] = [0x41, 0x53, 0x43, 0x2d, 0x45, 0x31, 0x2e, 0x31, 0x37, 0x00, 0x00, 0x00];
pub const DISCOVERY_UNIVERSE: u16 = 64214;
pub const DISCOVERY_ADDRESS: Ipv4Addr = Ipv4Addr::new(239, 255, 250, 214);
pub const LOSS_MS: f64 = 2500.0;
const DROP_MS: f64 = 30000.0;
const RATE_WINDOW_MS: f64 = 2000.0;

pub enum Kind {
    Data { source_name: String, priority: u8, sync_address: u16, sequence: u8, preview: bool, terminated: bool, universe: u16, start_code: u8, data: Vec<u8> },
    Sync { sequence: u8, sync_address: u16 },
    Discovery { source_name: String, page: u8, last_page: u8, universes: Vec<u16> },
}
pub struct Packet { pub cid: String, pub kind: Kind }

fn hex(b: &[u8]) -> String { b.iter().map(|x| format!("{x:02x}")).collect() }
fn be16(b: &[u8], i: usize) -> u16 { u16::from_be_bytes([b[i], b[i + 1]]) }
fn be32(b: &[u8], i: usize) -> u32 { u32::from_be_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]]) }
fn cstr(b: &[u8]) -> String {
    let end = b.iter().position(|&c| c == 0).unwrap_or(b.len());
    String::from_utf8_lossy(&b[..end]).into_owned()
}

/// Any E1.31 packet: data (any start code), sync, or universe discovery. None if it isn't E1.31.
pub fn parse_e131(buf: &[u8]) -> Option<Packet> {
    if buf.len() < 38 || buf[4..16] != ACN_ID { return None; }
    let root = be32(buf, 18);
    let cid = hex(&buf[22..38]);
    if root == 4 {
        if buf.len() < 126 || be32(buf, 40) != 2 { return None; }
        if buf[117] != 0x02 || buf[118] != 0xa1 { return None; }
        let count = (be16(buf, 123) as i64 - 1).clamp(0, 512) as usize;
        let options = buf[112];
        let end = (126 + count).min(buf.len());
        return Some(Packet { cid, kind: Kind::Data {
            source_name: cstr(&buf[44..108]), priority: buf[108], sync_address: be16(buf, 109), sequence: buf[111],
            preview: options & 0x80 != 0, terminated: options & 0x40 != 0, universe: be16(buf, 113), start_code: buf[125], data: buf[126..end].to_vec(),
        } });
    }
    if root == 8 && buf.len() >= 45 {
        let fv = be32(buf, 40);
        if fv == 1 && buf.len() >= 47 { return Some(Packet { cid, kind: Kind::Sync { sequence: buf[44], sync_address: be16(buf, 45) } }); }
        if fv == 2 && buf.len() >= 120 && be32(buf, 114) == 1 {
            let n = (buf.len().min(120 + 1024) - 120) / 2;
            let universes = (0..n).map(|k| be16(buf, 120 + 2 * k)).collect();
            return Some(Packet { cid, kind: Kind::Discovery { source_name: cstr(&buf[44..108]), page: buf[118], last_page: buf[119], universes } });
        }
    }
    None
}

#[derive(Default)]
struct Rate(Vec<f64>);
impl Rate {
    fn hit(&mut self, now: f64) { self.0.push(now); if self.0.len() > 400 { let n = self.0.len() - 400; self.0.drain(..n); } }
    fn get(&mut self, now: f64) -> f64 {
        let from = now - RATE_WINDOW_MS;
        self.0.retain(|t| *t >= from);
        (self.0.len() as f64 * 10000.0 / RATE_WINDOW_MS).round() / 10.0
    }
}

/// E1.31 6.7.2: out of order when the sequence is behind the last by 0..19 (mod 256).
pub fn out_of_order(last: Option<u8>, seq: u8) -> bool {
    match last { None => false, Some(l) => { let d = seq.wrapping_sub(l) as i8 as i32; d <= 0 && d > -20 } }
}

struct Source {
    cid: String, name: String, ip: String, first: f64, last: f64, packets: u64, seq_errors: u64, sync_packets: u64,
    rate: Rate, universes: BTreeSet<u16>, own: bool, wire_at: Option<f64>,
    discovered: Option<Vec<u16>>, discovery_next: Option<BTreeSet<u16>>,
}
#[derive(Default)]
struct Stream {
    cid: String, universe: u16, packets: u64, seq_errors: u64, rate: Rate, seq: Option<u8>, last: f64,
    preview: bool, sync_address: u16, terminated: bool, priority: Option<u8>, data: Option<Vec<u8>>, slots: usize, data_at: f64,
    pap: Option<Vec<u8>>, pap_at: f64, other_code: Option<u8>,
}
struct Sync { cids: BTreeSet<String>, packets: u64, rate: Rate, last: f64 }

#[derive(Default)]
struct Inner {
    own_cid: Option<String>,
    sources: HashMap<String, Source>,
    streams: HashMap<(String, u16), Stream>,
    syncs: HashMap<u16, Sync>,
    watched: BTreeSet<u16>,
    joined: HashSet<u16>,
    packets: u64, bad: u64, ignored_own: u64, started: f64, last_error: Option<String>,
}

pub struct SacnMonitor {
    inner: Mutex<Inner>,
    sock: Option<Arc<UdpSocket>>,
    iface: Option<Ipv4Addr>,
    stop: Arc<AtomicBool>,
}

impl SacnMonitor {
    /// `port` 0 = the standard 5568; `bind` false for tests that only ingest.
    pub fn new(universes: &[u16], iface: Option<Ipv4Addr>, port: Option<u16>, bind: bool) -> Arc<SacnMonitor> {
        let mut inner = Inner { started: now_ms(), ..Default::default() };
        let mut sock = None;
        if bind {
            let mk = || -> std::io::Result<UdpSocket> {
                let s = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))?;
                s.set_reuse_address(true)?;
                s.bind(&SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, port.unwrap_or(SACN_PORT))).into())?;
                let u: UdpSocket = s.into();
                u.set_read_timeout(Some(std::time::Duration::from_millis(200)))?;
                Ok(u)
            };
            match mk() { Ok(s) => sock = Some(Arc::new(s)), Err(e) => inner.last_error = Some(e.to_string()) }
        }
        let m = Arc::new(SacnMonitor { inner: Mutex::new(inner), sock, iface, stop: Arc::new(AtomicBool::new(false)) });
        m.join(DISCOVERY_UNIVERSE, DISCOVERY_ADDRESS);
        for u in universes { m.watch(*u as i64); }
        if let Some(s) = m.sock.clone() {
            let w = m.clone();
            std::thread::spawn(move || {
                let mut buf = [0u8; 2048];
                while !w.stop.load(Ordering::SeqCst) {
                    match s.recv_from(&mut buf) {
                        Ok((n, from)) => { w.ingest(&buf[..n], Some(from.ip().to_string()), false); }
                        Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => {}
                        Err(e) => { w.inner.lock().unwrap().last_error = Some(e.to_string()); std::thread::sleep(std::time::Duration::from_millis(200)); }
                    }
                }
            });
        }
        m
    }

    fn join(&self, u: u16, addr: Ipv4Addr) {
        let Some(s) = &self.sock else { return };
        let mut g = self.inner.lock().unwrap();
        if g.joined.contains(&u) { return; }
        match s.join_multicast_v4(&addr, &self.iface.unwrap_or(Ipv4Addr::UNSPECIFIED)) {
            Ok(_) => { g.joined.insert(u); }
            Err(e) => g.last_error = Some(e.to_string()),
        }
    }

    /// Listen to a universe (1..63999). False for one out of range.
    pub fn watch(&self, u: i64) -> bool {
        if !(1..=63999).contains(&u) { return false; }
        self.inner.lock().unwrap().watched.insert(u as u16);
        self.join(u as u16, multicast_address(u as u16));
        true
    }
    pub fn unwatch(&self, u: i64) {
        if !(1..=63999).contains(&u) { return; }
        let u = u as u16;
        let mut g = self.inner.lock().unwrap();
        if !g.watched.remove(&u) { return; }
        if g.joined.remove(&u) { if let Some(s) = &self.sock { let _ = s.leave_multicast_v4(&multicast_address(u), &self.iface.unwrap_or(Ipv4Addr::UNSPECIFIED)); } }
    }
    pub fn watched_len(&self) -> usize { self.inner.lock().unwrap().watched.len() }
    pub fn is_watched(&self, u: i64) -> bool { u > 0 && u < 65536 && self.inner.lock().unwrap().watched.contains(&(u as u16)) }
    pub fn set_own_cid(&self, cid: &[u8; 16]) { self.inner.lock().unwrap().own_cid = Some(hex(cid)); }
    pub fn close(&self) { self.stop.store(true, Ordering::SeqCst); }

    /// One datagram. `ip` is the sender's address; `tap` marks this box's own output.
    pub fn ingest(&self, msg: &[u8], ip: Option<String>, tap: bool) {
        self.ingest_at(msg, ip, tap, now_ms());
    }
    pub fn ingest_at(&self, msg: &[u8], ip: Option<String>, tap: bool, now: f64) {
        let mut g = self.inner.lock().unwrap();
        let Some(p) = parse_e131(msg) else { g.bad += 1; return };
        let own = g.own_cid.as_deref() == Some(p.cid.as_str());
        if own && !tap {
            if let Some(s) = g.sources.get_mut(&p.cid) { s.wire_at = Some(now); }
            g.ignored_own += 1;
            return;
        }
        g.packets += 1;
        let name = match &p.kind { Kind::Data { source_name, .. } | Kind::Discovery { source_name, .. } => Some(source_name.clone()), _ => None };
        {
            let s = g.sources.entry(p.cid.clone()).or_insert_with(|| Source {
                cid: p.cid.clone(), name: String::new(), ip: String::new(), first: now, last: 0.0, packets: 0, seq_errors: 0, sync_packets: 0,
                rate: Rate::default(), universes: BTreeSet::new(), own, wire_at: None, discovered: None, discovery_next: None });
            if let Some(n) = name { s.name = n; }
            s.ip = if tap { if !s.ip.is_empty() && s.ip != "THIS BOX" { s.ip.clone() } else { "THIS BOX".into() } } else { ip.clone().unwrap_or_else(|| s.ip.clone()) };
            s.last = now; s.packets += 1; s.rate.hit(now);
        }
        match p.kind {
            Kind::Discovery { page, last_page, universes, .. } => {
                let s = g.sources.get_mut(&p.cid).unwrap();
                if page == 0 { s.discovery_next = Some(BTreeSet::new()); }
                s.discovery_next.get_or_insert_with(BTreeSet::new).extend(universes);
                if page >= last_page { s.discovered = s.discovery_next.take().map(|v| v.into_iter().collect()); }
            }
            Kind::Sync { sync_address, .. } => {
                let y = g.syncs.entry(sync_address).or_insert_with(|| Sync { cids: BTreeSet::new(), packets: 0, rate: Rate::default(), last: 0.0 });
                y.cids.insert(p.cid.clone()); y.packets += 1; y.rate.hit(now); y.last = now;
                g.sources.get_mut(&p.cid).unwrap().sync_packets += 1;
            }
            Kind::Data { priority, sync_address, sequence, preview, terminated, universe, start_code, data, .. } => {
                let key = (p.cid.clone(), universe);
                let mut t = g.streams.remove(&key).unwrap_or_else(|| Stream { cid: p.cid.clone(), universe, ..Default::default() });
                let bad_seq = out_of_order(t.seq, sequence);
                if bad_seq { t.seq_errors += 1; } else { t.seq = Some(sequence); }
                t.packets += 1; t.rate.hit(now); t.last = now;
                t.preview = preview; t.sync_address = sync_address; t.terminated = terminated;
                if start_code == 0 { t.priority = Some(priority); t.slots = data.len(); t.data = Some(data); t.data_at = now; }
                else if start_code == 0xdd { t.pap = Some(data); t.pap_at = now; }
                else { t.other_code = Some(start_code); }
                g.streams.insert(key, t);
                let s = g.sources.get_mut(&p.cid).unwrap();
                if bad_seq { s.seq_errors += 1; }
                s.universes.insert(universe);
            }
        }
    }

    fn prune(g: &mut Inner, now: f64) {
        g.streams.retain(|_, t| now - t.last <= DROP_MS);
        g.sources.retain(|_, s| now - s.last <= DROP_MS);
        g.syncs.retain(|_, y| now - y.last <= DROP_MS);
    }

    fn is_live(t: &Stream, now: f64) -> bool { t.data.is_some() && !t.terminated && !t.preview && now - t.data_at <= LOSS_MS }

    /// (cid, priority, name) of every live foreign stream on a universe (the RIG warnings use this).
    pub fn live_foreign(&self, u: u16) -> Vec<(String, Option<u8>, String)> {
        let g = self.inner.lock().unwrap();
        let now = now_ms();
        let mut v: Vec<&Stream> = g.streams.values().filter(|t| t.universe == u && Self::is_live(t, now) && Some(&t.cid) != g.own_cid.as_ref()).collect();
        v.sort_by(|a, b| a.cid.cmp(&b.cid));
        v.iter().map(|t| (t.cid.clone(), t.priority, g.sources.get(&t.cid).map(|s| s.name.clone()).unwrap_or_default())).collect()
    }

    /// Merged levels of one universe from other sources only (this box's own output is left out), when one is live.
    pub fn merged(&self, u: u16) -> Option<[u8; 512]> {
        let g = self.inner.lock().unwrap();
        let now = now_ms();
        let (cids, levels, _, _) = Self::merge_ex(&g, u, now, true);
        if cids.is_empty() { None } else { Some(levels) }
    }
    /// Universes with a live source now, ascending.
    pub fn live_universes(&self) -> Vec<u16> {
        let g = self.inner.lock().unwrap();
        let now = now_ms();
        let mut v: Vec<u16> = g.streams.values().filter(|t| Self::is_live(t, now) && t.universe != DISCOVERY_UNIVERSE && g.own_cid.as_deref() != Some(t.cid.as_str())).map(|t| t.universe).collect();
        v.sort(); v.dedup(); v
    }

    fn merge(g: &Inner, u: u16, now: f64) -> (Vec<String>, [u8; 512], [u8; 512], [u8; 512]) { Self::merge_ex(g, u, now, false) }
    fn merge_ex(g: &Inner, u: u16, now: f64, foreign_only: bool) -> (Vec<String>, [u8; 512], [u8; 512], [u8; 512]) {
        let mut live: Vec<&Stream> = g.streams.values().filter(|t| t.universe == u && Self::is_live(t, now) && !(foreign_only && g.own_cid.as_deref() == Some(t.cid.as_str()))).collect();
        live.sort_by(|a, b| a.first_key().cmp(&b.first_key()));
        let (mut levels, mut prio, mut winner) = ([0u8; 512], [0u8; 512], [255u8; 512]);
        for (i, t) in live.iter().enumerate() {
            let pap = t.pap.as_ref().filter(|_| now - t.pap_at <= LOSS_MS);
            let data = t.data.as_ref().unwrap();
            for k in 0..data.len() {
                let pr = match pap { Some(p) => p.get(k).copied().unwrap_or(0), None => t.priority.unwrap_or(0) };
                if pap.is_some() && pr == 0 { continue; }
                let v = data[k];
                if winner[k] == 255 || pr > prio[k] || (pr == prio[k] && v > levels[k]) { prio[k] = pr; levels[k] = v; winner[k] = i as u8; }
            }
        }
        (live.iter().map(|t| t.cid.clone()).collect(), levels, prio, winner)
    }

    /// A snapshot for the page: every source, every universe, and the selected universe's slots.
    pub fn snapshot(&self, universe: Option<u16>, mini: bool) -> Value {
        let mut g = self.inner.lock().unwrap();
        let now = now_ms();
        Self::prune(&mut g, now);
        let own_cid = g.own_cid.clone();
        let _ = own_cid;
        let mut sources: Vec<Value> = vec![];
        let mut order: Vec<(bool, String, String)> = vec![];
        let cids: Vec<String> = g.sources.keys().cloned().collect();
        for c in &cids {
            let s = g.sources.get_mut(c).unwrap();
            let on_wire = if s.own { json!(s.wire_at.map_or(false, |w| now - w <= LOSS_MS)) } else { Value::Null };
            sources.push(json!({
                "cid": s.cid, "name": s.name, "ip": s.ip, "own": s.own, "onWire": on_wire,
                "pps": s.rate.get(now), "packets": s.packets, "seqErrors": s.seq_errors, "syncPackets": s.sync_packets,
                "universes": s.universes.iter().collect::<Vec<_>>(), "discovered": s.discovered,
                "first": s.first, "ageMs": now - s.last, "online": now - s.last <= LOSS_MS,
            }));
            order.push((s.own, s.name.clone(), s.cid.clone()));
        }
        let mut idx: Vec<usize> = (0..sources.len()).collect();
        idx.sort_by(|&a, &b| order[b].0.cmp(&order[a].0).then_with(|| order[a].1.cmp(&order[b].1)).then_with(|| order[a].2.cmp(&order[b].2)));
        let sources: Vec<Value> = idx.iter().map(|&i| sources[i].clone()).collect();

        let mut by_u: HashMap<u16, Vec<(String, u16)>> = HashMap::new();
        for k in g.streams.keys() { by_u.entry(k.1).or_default().push(k.clone()); }
        let mut all: BTreeSet<u16> = by_u.keys().copied().collect();
        all.extend(g.watched.iter().copied());
        for s in g.sources.values() { for u in s.discovered.iter().flatten() { if !by_u.contains_key(u) { all.insert(*u); } } }
        let mut universes = vec![];
        for u in all {
            let mut keys = by_u.get(&u).cloned().unwrap_or_default();
            keys.sort();
            let mut live_n = 0usize;
            let mut top = 0u8;
            let mut live_prios: Vec<u8> = vec![];
            let mut srcs = vec![];
            let mut pps_sum = 0.0;
            for k in &keys {
                let name = g.sources.get(&k.0).map(|s| s.name.clone()).unwrap_or_default();
                let t = g.streams.get_mut(k).unwrap();
                let live = Self::is_live(t, now);
                if live { live_n += 1; top = top.max(t.priority.unwrap_or(0)); live_prios.push(t.priority.unwrap_or(0)); }
                let pps = t.rate.get(now);
                pps_sum += pps;
                srcs.push(json!({ "cid": t.cid, "name": name, "priority": t.priority, "pap": t.pap.is_some() && now - t.pap_at <= LOSS_MS,
                    "pps": pps, "packets": t.packets, "seqErrors": t.seq_errors, "sync": t.sync_address, "preview": t.preview, "terminated": t.terminated,
                    "slots": t.slots, "otherStartCode": t.other_code, "ageMs": now - t.last, "live": live }));
            }
            let mut disc: Vec<String> = g.sources.values().filter(|s| s.discovered.as_ref().map_or(false, |d| d.contains(&u))).map(|s| s.cid.clone()).collect();
            disc.sort();
            let mut o = json!({
                "universe": u, "watched": g.watched.contains(&u), "joined": g.joined.contains(&u), "sources": srcs,
                "live": live_n, "topPriority": if live_n > 0 { json!(top) } else { Value::Null },
                "contention": live_prios.iter().filter(|p| **p == top).count() > 1,
                "pps": (pps_sum * 10.0).round() / 10.0, "discoveredBy": disc,
            });
            if mini {
                o["mini"] = if live_n > 0 { json!(b64_encode(&Self::merge(&g, u, now).1)) } else { Value::Null };
            }
            universes.push(o);
        }
        let mut syncs = vec![];
        let mut addrs: Vec<u16> = g.syncs.keys().copied().collect();
        addrs.sort();
        for a in addrs {
            let y = g.syncs.get_mut(&a).unwrap();
            syncs.push(json!({ "address": a, "sources": y.cids.iter().collect::<Vec<_>>(), "pps": y.rate.get(now), "packets": y.packets, "ageMs": now - y.last }));
        }
        let mut out = json!({ "at": now, "uptimeMs": now - g.started, "packets": g.packets, "bad": g.bad, "lastError": g.last_error,
            "listening": self.sock.is_some(), "sources": sources, "universes": universes, "syncs": syncs });
        if let Some(u) = universe {
            let (cids, levels, prio, winner) = Self::merge(&g, u, now);
            out["slots"] = json!({ "universe": u, "sources": cids, "levels": b64_encode(&levels), "prio": b64_encode(&prio), "winner": b64_encode(&winner) });
        }
        out
    }
}

impl Stream {
    fn first_key(&self) -> (String, u16) { (self.cid.clone(), self.universe) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::look::sacn::{build_packet, Data};

    #[test]
    fn merge_and_sources() {
        let m = SacnMonitor::new(&[1], None, None, false);
        let cid = [7u8; 16];
        let mut d = [0u8; 512];
        d[0] = 200;
        let p = build_packet(&Data { cid: &cid, source_name: "TEST", priority: 100, sequence: 1, universe: 1, data: &d, terminated: false, sync_address: 0 });
        m.ingest(&p, Some("10.0.0.5".into()), false);
        let s = m.snapshot(Some(1), true);
        assert_eq!(s["sources"][0]["name"], "TEST");
        assert_eq!(s["universes"][0]["live"], 1);
        assert_eq!(s["universes"][0]["topPriority"], 100);
        assert!(!m.live_foreign(1).is_empty());
        assert!(out_of_order(Some(5), 4));
        assert!(!out_of_order(Some(5), 6));
    }
}
