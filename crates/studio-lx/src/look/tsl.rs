//! TSL UMD tally out (port of `src/tsl.js`): each space's live look as under-monitor text on the multiviewer, with
//! tallies for on air, live and the work light. TSL 3.1 (18-byte packets, 16 characters) and TSL 5.0 (UTF-16), over
//! UDP or TCP. The encoders are pure; [`TslOut`] keeps the sockets and sends on change plus a refresh.

use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::io::Write;
use std::net::{SocketAddr, TcpStream, ToSocketAddrs, UdpSocket};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Tally colours as TSL 5 numbers them.
pub const OFF: u16 = 0;
pub const RED: u16 = 1;
pub const GREEN: u16 = 2;
pub const AMBER: u16 = 3;

#[derive(Debug, Clone, PartialEq)]
pub struct Umd { pub text: String, pub left: u16, pub right: u16, pub text_tally: u16, pub on_air: bool, pub live: bool, pub panic: bool }

/// What a space shows (Node `S`): its name, live look (id and label), on-air flag, work light and a running FX label.
pub struct SpaceView<'a> { pub name: &'a str, pub look: Option<&'a str>, pub look_label: Option<&'a str>, pub on_air: bool, pub panic: bool, pub chase: Option<&'a str> }

pub fn umd_for(s: &SpaceView, label: Option<&str>) -> Umd {
    let live = matches!(s.look, Some(l) if !l.is_empty() && l != "off");
    let what = if s.panic { "WORK LIGHT".to_string() }
        else if let Some(c) = s.chase { format!("FX {c}") }
        else if live { s.look_label.filter(|l| !l.is_empty()).or(s.look).unwrap_or("").to_string() }
        else { "OFF".into() };
    let prefix = match label { Some(l) if !l.is_empty() => l, _ => s.name };
    let text = if prefix.is_empty() { what } else { format!("{prefix}: {what}") }.to_uppercase();
    let right = if s.panic { AMBER } else if live || s.chase.is_some() { GREEN } else { OFF };
    Umd { text, left: if s.on_air { RED } else { OFF }, right, text_tally: if s.on_air { RED } else { right },
        on_air: s.on_air, live: live || s.chase.is_some(), panic: s.panic }
}

/// NFKD-then-strip, as Node does, for the Latin letters a show label can plausibly carry.
fn ascii(s: &str) -> String {
    s.chars().filter_map(|c| {
        if (' '..='~').contains(&c) { return Some(c); }
        let f = match c {
            'à'|'á'|'â'|'ã'|'ä'|'å' => 'a', 'À'|'Á'|'Â'|'Ã'|'Ä'|'Å' => 'A', 'ç' => 'c', 'Ç' => 'C',
            'è'|'é'|'ê'|'ë' => 'e', 'È'|'É'|'Ê'|'Ë' => 'E', 'ì'|'í'|'î'|'ï' => 'i', 'Ì'|'Í'|'Î'|'Ï' => 'I',
            'ñ' => 'n', 'Ñ' => 'N', 'ò'|'ó'|'ô'|'õ'|'ö' => 'o', 'Ò'|'Ó'|'Ô'|'Õ'|'Ö' => 'O',
            'ù'|'ú'|'û'|'ü' => 'u', 'Ù'|'Ú'|'Û'|'Ü' => 'U', 'ý'|'ÿ' => 'y', 'Ý' => 'Y', _ => return None,
        };
        Some(f)
    }).collect()
}

/// TSL 3.1: byte 0 = 0x80 + address (0-126); byte 1 = tallies 1-4 in bits 0-3, brightness in bits 4-5; then 16 ASCII
/// characters, space padded. Tally 1 = on air, tally 2 = live, tally 3 = work light.
pub fn encode_v31(index: i64, umd: &Umd, brightness: u8) -> Vec<u8> {
    let mut b = vec![0x20u8; 18];
    b[0] = 0x80 + index.clamp(0, 126) as u8;
    b[1] = (umd.on_air as u8) | ((umd.live as u8) << 1) | ((umd.panic as u8) << 2) | ((brightness & 3) << 4);
    for (i, c) in ascii(&umd.text).bytes().take(16).enumerate() { b[2 + i] = c; }
    b
}

/// TSL 5.0: PBC (u16 LE, bytes after it), VER 0, FLAGS (bit 0 = UTF-16LE text), SCREEN (u16 LE), then one display
/// message: INDEX, CONTROL (right tally bits 0-1, text tally 2-3, left tally 4-5, brightness 6-7), LENGTH, TEXT.
pub fn encode_v5(index: i64, umd: &Umd, screen: i64, brightness: u16) -> Vec<u8> {
    let text: Vec<u8> = umd.text.chars().take(128).collect::<String>().encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
    let mut body = vec![0u8, 1];
    body.extend((screen as u16).to_le_bytes());
    body.extend((index as u16).to_le_bytes());
    body.extend(((umd.right & 3) | ((umd.text_tally & 3) << 2) | ((umd.left & 3) << 4) | ((brightness & 3) << 6)).to_le_bytes());
    body.extend((text.len() as u16).to_le_bytes());
    body.extend(text);
    let mut pkt = (body.len() as u16).to_le_bytes().to_vec();
    pkt.extend(body);
    pkt
}

/// TSL 5.0 over TCP: DLE STX before each packet, and every DLE (0xFE) inside it doubled.
pub fn wrap_v5_tcp(pkt: &[u8]) -> Vec<u8> {
    let mut out = vec![0xfe, 0x02];
    for &b in pkt { out.push(b); if b == 0xfe { out.push(0xfe); } }
    out
}

/// One configured destination (`spaces.<id>.tsl` in the show, with Node's defaults).
#[derive(Debug, Clone)]
pub struct Target { pub space: String, pub protocol: String, pub host: String, pub port: u16, pub version: String, pub screen: i64, pub index: i64, pub umd: Umd }

impl Target {
    /// Node spreads `{ protocol: 'udp', version: 3.1, screen: 0, ...S.tsl }`; a present key wins, a missing one defaults.
    pub fn from_config(space: &str, t: &Value, umd: Umd) -> Option<Self> {
        let o = t.as_object()?;
        let ver = match o.get("version") { Some(Value::Null) | None => "3.1".to_string(), Some(Value::String(s)) => s.clone(), Some(v) => v.to_string() };
        Some(Target {
            space: space.into(), protocol: o.get("protocol").and_then(|v| v.as_str()).unwrap_or("udp").into(),
            host: o.get("host")?.as_str()?.into(), port: o.get("port")?.as_u64()? as u16, version: ver,
            screen: o.get("screen").and_then(|v| v.as_i64()).unwrap_or(0), index: o.get("index")?.as_i64()?, umd,
        })
    }
    pub fn packet(&self) -> Vec<u8> {
        if self.version == "5" {
            let p = encode_v5(self.index, &self.umd, self.screen, 3);
            if self.protocol == "tcp" { wrap_v5_tcp(&p) } else { p }
        } else { encode_v31(self.index, &self.umd, 3) }
    }
    fn key(&self) -> String { format!("{}|{}|{}|{}|{}|{}", self.protocol, self.host, self.port, self.version, self.screen, self.index) }
}

/// Why a show's `tsl` block is refused (Node `tslProblem`).
pub fn tsl_problem(t: Option<&Value>) -> Option<String> {
    let t = match t { None | Some(Value::Null) => return None, Some(t) => t };
    let Some(o) = t.as_object() else { return Some("must be { host, port, version, index }".into()) };
    if let Some(p) = o.get("protocol").filter(|v| !v.is_null()) { if !matches!(p.as_str(), Some("udp" | "tcp")) { return Some("protocol must be udp or tcp".into()); } }
    if !matches!(o.get("host").and_then(|v| v.as_str()), Some(h) if !h.trim().is_empty()) { return Some("needs a host".into()); }
    if !matches!(o.get("port").and_then(|v| v.as_i64()), Some(p) if p > 0 && p < 65536) { return Some("port must be 1..65535".into()); }
    if let Some(v) = o.get("version").filter(|v| !v.is_null()) {
        let n = match v { Value::String(s) => s.trim().parse::<f64>().ok(), v => v.as_f64() };
        if !matches!(n, Some(n) if n == 3.1 || n == 5.0) { return Some("version must be 3.1 or 5".into()); }
    }
    if !matches!(o.get("index").and_then(|v| v.as_i64()), Some(i) if (0..=65535).contains(&i)) { return Some("index must be 0..65535".into()); }
    None
}

struct Conn { state: Arc<Mutex<ConnState>>, at: Instant }
#[derive(Default)]
struct ConnState { sock: Option<TcpStream>, dead: bool, err: Option<String> }

/// Sends every configured space: on change, and again every `refresh` so a monitor that started late catches up.
pub struct TslOut {
    refresh: Duration,
    udp: Option<UdpSocket>,
    udp_err: Option<String>,
    resolved: HashMap<String, (SocketAddr, Instant)>,
    tcp: HashMap<String, Conn>,
    last: HashMap<String, (Vec<u8>, Instant)>,
    /// Per destination: `{ ok, at, space, text }` or `{ ok: false, error }` (health `tsl.destinations`).
    pub status: Map<String, Value>,
}

impl TslOut {
    pub fn new() -> Self { Self { refresh: Duration::from_millis(2000), udp: None, udp_err: None, resolved: HashMap::new(), tcp: HashMap::new(), last: HashMap::new(), status: Map::new() } }

    fn addr(&mut self, host: &str, port: u16) -> Result<SocketAddr, String> {
        let k = format!("{host}:{port}");
        if let Some((a, at)) = self.resolved.get(&k) { if at.elapsed() < Duration::from_secs(60) { return Ok(*a); } }
        let a = (host, port).to_socket_addrs().map_err(|e| format!("ENOTFOUND {host} ({e})"))?.find(|a| a.is_ipv4()).ok_or_else(|| format!("ENOTFOUND {host}"))?;
        self.resolved.insert(k, (a, Instant::now()));
        Ok(a)
    }

    fn connect(&mut self, host: &str, port: u16) -> Arc<Mutex<ConnState>> {
        let k = format!("{host}:{port}");
        if let Some(c) = self.tcp.get(&k) {
            let dead = c.state.lock().unwrap().dead;
            if !dead || c.at.elapsed() < Duration::from_secs(5) { return Arc::clone(&c.state); } // wait before reconnecting
        }
        let st = Arc::new(Mutex::new(ConnState::default()));
        let (st2, h) = (Arc::clone(&st), format!("{host}:{port}"));
        std::thread::spawn(move || {
            let r = h.to_socket_addrs().map_err(|e| e.to_string()).and_then(|mut a| a.next().ok_or("ENOTFOUND".to_string()))
                .and_then(|a| TcpStream::connect_timeout(&a, Duration::from_secs(3)).map_err(|e| e.to_string()));
            let mut g = st2.lock().unwrap();
            match r {
                Ok(s) => { s.set_nodelay(true).ok(); s.set_write_timeout(Some(Duration::from_millis(500))).ok(); g.sock = Some(s); }
                Err(e) => { g.err = Some(e); g.dead = true; }
            }
        });
        self.tcp.insert(k, Conn { state: Arc::clone(&st), at: Instant::now() });
        st
    }

    pub fn send(&mut self, targets: &[Target], force: bool) {
        let now = Instant::now();
        let at_ms = crate::util::now_ms();
        let mut seen = std::collections::HashSet::new();
        for t in targets {
            let key = t.key();
            seen.insert(key.clone());
            let pkt = t.packet();
            let same = matches!(self.last.get(&key), Some((p, at)) if *p == pkt && now.duration_since(*at) < self.refresh);
            if same && !force { continue; }
            // `same` past the refresh still goes out; `force` is the 2 s heartbeat the caller asks for.
            if t.protocol == "tcp" {
                let st = self.connect(&t.host, t.port);
                let mut g = st.lock().unwrap();
                let err = match g.sock.as_mut() {
                    None => { self.status.insert(key.clone(), json!({ "ok": false, "error": g.err.clone().unwrap_or_else(|| "connecting".into()) })); continue; }
                    Some(s) => s.write_all(&pkt).err(),
                };
                if let Some(e) = err { g.sock = None; g.dead = true; g.err = Some(e.to_string()); self.status.insert(key.clone(), json!({ "ok": false, "error": e.to_string() })); continue; }
            } else {
                if self.udp.is_none() {
                    match UdpSocket::bind(("0.0.0.0", 0)) { Ok(s) => self.udp = Some(s), Err(e) => { self.udp_err = Some(e.to_string()); } }
                }
                let res = match self.addr(&t.host, t.port) { Ok(a) => self.udp.as_ref().ok_or_else(|| self.udp_err.clone().unwrap_or_default()).and_then(|u| u.send_to(&pkt, a).map(|_| ()).map_err(|e| e.to_string())), Err(e) => Err(e) };
                if let Err(e) = res { self.status.insert(key.clone(), json!({ "ok": false, "error": e })); continue; }
            }
            self.last.insert(key.clone(), (pkt, now));
            self.status.insert(key, json!({ "ok": true, "at": at_ms, "space": t.space, "text": t.umd.text }));
        }
        self.last.retain(|k, _| seen.contains(k));
        let drop: Vec<String> = self.status.keys().filter(|k| !seen.contains(*k)).cloned().collect();
        for k in drop { self.status.remove(&k); }
    }
}

impl Default for TslOut { fn default() -> Self { Self::new() } }

#[cfg(test)]
mod tests {
    use super::*;
    fn s(on_air: bool, panic: bool, chase: Option<&'static str>, look: &'static str, label: &'static str) -> SpaceView<'static> {
        SpaceView { name: "Studio", look: Some(look), look_label: Some(label), on_air, panic, chase }
    }
    #[test]
    fn umd_text_and_tallies() {
        let u = umd_for(&s(true, false, None, "night", "Night + ATG"), None);
        assert_eq!((u.text.as_str(), u.left, u.right, u.text_tally), ("STUDIO: NIGHT + ATG", RED, GREEN, RED));
        assert_eq!(umd_for(&s(true, true, None, "night", "x"), None).text, "STUDIO: WORK LIGHT");
        assert_eq!(umd_for(&s(true, true, None, "night", "x"), None).right, AMBER);
        let off = umd_for(&s(false, false, None, "off", "x"), None);
        assert_eq!((off.text.as_str(), off.right), ("STUDIO: OFF", OFF));
        assert_eq!(umd_for(&s(true, false, Some("Niners"), "night", "x"), None).text, "STUDIO: FX NINERS");
        assert_eq!(umd_for(&s(true, false, None, "night", "Night + ATG"), Some("STB")).text, "STB: NIGHT + ATG");
    }
    #[test]
    fn v31_packet() {
        let u = umd_for(&s(true, false, None, "night", "Night + ATG"), None);
        let b = encode_v31(5, &u, 3);
        assert_eq!(b.len(), 18);
        assert_eq!(b[0], 0x85);
        assert_eq!(b[1], 0b110011);
        assert_eq!(&b[2..], b"STUDIO: NIGHT + ");
        assert_eq!(encode_v31(200, &u, 3)[0], 0x80 + 126);
    }
    #[test]
    fn v5_packet_and_dle() {
        let u = umd_for(&s(true, false, None, "night", "Night + ATG"), None);
        let p = encode_v5(12, &u, 2, 3);
        assert_eq!(u16::from_le_bytes([p[0], p[1]]) as usize, p.len() - 2);
        assert_eq!(p[3], 1);
        assert_eq!(u16::from_le_bytes([p[4], p[5]]), 2);
        assert_eq!(u16::from_le_bytes([p[6], p[7]]), 12);
        let ctl = u16::from_le_bytes([p[8], p[9]]);
        assert_eq!((ctl & 3, (ctl >> 2) & 3, (ctl >> 4) & 3, (ctl >> 6) & 3), (GREEN, RED, RED, 3));
        let n = u16::from_le_bytes([p[10], p[11]]) as usize;
        let t: Vec<u16> = p[12..12 + n].chunks(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        assert_eq!(String::from_utf16(&t).unwrap(), "STUDIO: NIGHT + ATG");
        assert_eq!(wrap_v5_tcp(&[1, 0xfe, 2]), vec![0xfe, 0x02, 1, 0xfe, 0xfe, 2]);
    }
    #[test]
    fn problems() {
        assert_eq!(tsl_problem(None), None);
        assert_eq!(tsl_problem(Some(&json!({ "host": "mv", "port": 4003, "index": 3 }))), None);
        assert_eq!(tsl_problem(Some(&json!({ "host": "mv", "port": 4003, "index": 3, "version": "5", "protocol": "tcp" }))), None);
        assert_eq!(tsl_problem(Some(&json!({ "port": 4003, "index": 3 }))).as_deref(), Some("needs a host"));
        assert_eq!(tsl_problem(Some(&json!({ "host": "x", "port": 0, "index": 3 }))).as_deref(), Some("port must be 1..65535"));
        assert_eq!(tsl_problem(Some(&json!({ "host": "x", "port": 1, "index": 3, "version": 4 }))).as_deref(), Some("version must be 3.1 or 5"));
        assert_eq!(tsl_problem(Some(&json!({ "host": "x", "port": 1, "index": 70000 }))).as_deref(), Some("index must be 0..65535"));
        assert_eq!(tsl_problem(Some(&json!("x"))).as_deref(), Some("must be { host, port, version, index }"));
    }
    #[test]
    fn sends_on_change_over_udp() {
        let sock = UdpSocket::bind("127.0.0.1:0").unwrap();
        sock.set_read_timeout(Some(Duration::from_millis(300))).unwrap();
        let port = sock.local_addr().unwrap().port();
        let mk = |label| Target { space: "main".into(), protocol: "udp".into(), host: "127.0.0.1".into(), port, version: "3.1".into(), screen: 0, index: 1,
            umd: umd_for(&s(true, false, None, "night", label), None) };
        let mut out = TslOut::new();
        out.send(&[mk("Night + ATG")], false);
        out.send(&[mk("Night + ATG")], false); // unchanged: not again until the refresh
        out.send(&[mk("Morning")], false);
        let mut buf = [0u8; 64];
        let mut got = vec![];
        while let Ok(n) = sock.recv(&mut buf) { got.push(buf[..n].to_vec()); }
        assert_eq!(got.len(), 2);
        assert_eq!(String::from_utf8_lossy(&got[1][2..]).trim(), "STUDIO: MORNING");
    }
}
