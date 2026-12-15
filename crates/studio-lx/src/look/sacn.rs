//! sACN (ANSI E1.31) output for the look engine: the packets of `src/sacn.js` and the frame loop of
//! `SacnOutput` in `src/look/output.js` (multicast or unicast targets, per-universe priority, sync packets, stream
//! terminated on stop). Art-Net, per-NIC OUTPUTS targets, pair offsets and KILL plug in here next.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, UdpSocket};

use socket2::{Domain, Protocol, Socket, Type};

use super::show::Show;
use crate::util::now_ms;

pub const SACN_PORT: u16 = 5568;
const ACN_ID: [u8; 12] = [0x41, 0x53, 0x43, 0x2d, 0x45, 0x31, 0x2e, 0x31, 0x37, 0x00, 0x00, 0x00];

pub fn multicast_address(universe: u16) -> Ipv4Addr {
    Ipv4Addr::new(239, 255, (universe >> 8) as u8, (universe & 0xff) as u8)
}

pub struct Data<'a> {
    pub cid: &'a [u8; 16],
    pub source_name: &'a str,
    pub priority: i64,
    pub sequence: u8,
    pub universe: u16,
    pub data: &'a [u8],
    pub terminated: bool,
    pub sync_address: u16,
}

pub fn build_packet(p: &Data) -> Vec<u8> {
    let mut b = vec![0u8; 638];
    let put16 = |b: &mut Vec<u8>, at: usize, v: u16| b[at..at + 2].copy_from_slice(&v.to_be_bytes());
    put16(&mut b, 0, 0x0010);
    put16(&mut b, 2, 0x0000);
    b[4..16].copy_from_slice(&ACN_ID);
    put16(&mut b, 16, 0x7000 | (638 - 16));
    b[18..22].copy_from_slice(&4u32.to_be_bytes());
    b[22..38].copy_from_slice(p.cid);
    put16(&mut b, 38, 0x7000 | (638 - 38));
    b[40..44].copy_from_slice(&2u32.to_be_bytes());
    // Node writes String(name).slice(0, 63) as utf8; truncate on a character boundary so it never splits one
    let mut name: Vec<u8> = Vec::new();
    for c in p.source_name.chars().take(63) {
        let mut buf = [0u8; 4];
        let enc = c.encode_utf8(&mut buf).as_bytes();
        if 44 + name.len() + enc.len() > 108 {
            break;
        }
        name.extend_from_slice(enc);
    }
    b[44..44 + name.len()].copy_from_slice(&name);
    b[108] = p.priority.clamp(0, 200) as u8;
    put16(&mut b, 109, p.sync_address);
    b[111] = p.sequence;
    b[112] = if p.terminated { 0x40 } else { 0x00 };
    put16(&mut b, 113, p.universe);
    put16(&mut b, 115, 0x7000 | (638 - 115));
    b[117] = 0x02;
    b[118] = 0xa1;
    put16(&mut b, 119, 0);
    put16(&mut b, 121, 1);
    put16(&mut b, 123, 513);
    b[125] = 0;
    let m = p.data.len().min(512);
    b[126..126 + m].copy_from_slice(&p.data[..m]);
    b
}

/// E1.31 universe synchronization packet.
pub fn build_sync_packet(cid: &[u8; 16], sequence: u8, sync_address: u16) -> Vec<u8> {
    let mut b = vec![0u8; 49];
    b[0..2].copy_from_slice(&0x0010u16.to_be_bytes());
    b[4..16].copy_from_slice(&ACN_ID);
    b[16..18].copy_from_slice(&(0x7000u16 | (49 - 16)).to_be_bytes());
    b[18..22].copy_from_slice(&8u32.to_be_bytes());
    b[22..38].copy_from_slice(cid);
    b[38..40].copy_from_slice(&(0x7000u16 | (49 - 38)).to_be_bytes());
    b[40..44].copy_from_slice(&1u32.to_be_bytes());
    b[44] = sequence;
    b[45..47].copy_from_slice(&sync_address.to_be_bytes());
    b
}

/// One unicast target: an address, and the universes it takes (`None` = all).
#[derive(Clone, Debug, PartialEq)]
pub struct Unicast {
    pub ip: Ipv4Addr,
    pub universes: Option<HashSet<u16>>,
}

/// `10.0.0.5,10.0.0.6@3,10.0.0.7@4-6+9` → targets. Errors name the bad entry, so a typo stops the start instead of
/// quietly sending a universe nowhere.
pub fn parse_unicast(spec: &str) -> Result<Option<Vec<Unicast>>, String> {
    let mut out = Vec::new();
    for raw in spec.split(',') {
        let e = raw.trim();
        if e.is_empty() {
            continue;
        }
        let parts: Vec<&str> = e.split('@').collect();
        let bad = || format!("--unicast: \"{e}\" is not an IPv4 address (optionally @universes, e.g. 10.0.0.7@4-6+9)");
        if parts.len() > 2 {
            return Err(bad());
        }
        let octets: Vec<&str> = parts[0].split('.').collect();
        if octets.len() != 4 || !octets.iter().all(|p| !p.is_empty() && p.len() <= 3 && p.bytes().all(|c| c.is_ascii_digit()) && p.parse::<u16>().map_or(false, |n| n <= 255)) {
            return Err(bad());
        }
        let ip: Ipv4Addr = parts[0].parse().map_err(|_| bad())?;
        let mut universes = None;
        if let Some(us) = parts.get(1) {
            let mut set = HashSet::new();
            for r in us.split('+') {
                let r = r.trim();
                let (a, b) = r.split_once('-').map_or((r, r), |(a, b)| (a, b));
                let (a, b): (u32, u32) = match (a.parse(), b.parse()) {
                    (Ok(a), Ok(b)) if a >= 1 && b <= 63999 && b >= a && !r.is_empty() => (a, b),
                    _ => return Err(format!("--unicast: bad universe \"{r}\" in \"{e}\"")),
                };
                set.extend((a..=b).map(|u| u as u16));
            }
            universes = Some(set);
        }
        out.push(Unicast { ip, universes });
    }
    Ok(if out.is_empty() { None } else { Some(out) })
}

#[derive(Clone, Default, Debug)]
pub struct SacnConfig {
    pub unicast: Option<Vec<Unicast>>,
    /// The adapter multicast leaves by (`--iface`); `None` is the OS route.
    pub iface: Option<Ipv4Addr>,
    /// Destination port (5568; tests use another).
    pub port: Option<u16>,
}

#[derive(Default, Clone, Debug)]
pub struct Stats {
    pub frames: u64,
    pub packets: u64,
    pub errors: u64,
    pub last_error: Option<String>,
}

pub struct SacnOut {
    cfg: SacnConfig,
    sock: UdpSocket,
    cid: [u8; 16],
    seq: HashMap<u16, u8>,
    sync_seq: HashMap<u16, u8>,
    pub stats: Stats,
    /// When the last frame went out and what priority each universe carried (not updated while nothing is sent).
    pub last_send: Option<(f64, BTreeMap<u16, Vec<i64>>)>,
    /// Nothing is sent while held (a copy still syncing) or killed.
    pub hold: bool,
    pub killed: bool,
}

fn random_cid() -> [u8; 16] {
    let mut c = [0u8; 16];
    getrandom::getrandom(&mut c).expect("system random");
    c
}

impl SacnOut {
    pub fn new(cfg: SacnConfig) -> std::io::Result<SacnOut> {
        let s = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))?;
        s.set_reuse_address(true)?;
        s.bind(&SocketAddr::V4(SocketAddrV4::new(cfg.iface.unwrap_or(Ipv4Addr::UNSPECIFIED), 0)).into())?;
        s.set_multicast_ttl_v4(8)?;
        if let Some(i) = cfg.iface {
            s.set_multicast_if_v4(&i)?;
        }
        Ok(SacnOut { cfg, sock: s.into(), cid: random_cid(), seq: HashMap::new(), sync_seq: HashMap::new(), stats: Stats::default(), last_send: None, hold: false, killed: false })
    }

    fn port(&self) -> u16 {
        self.cfg.port.unwrap_or(SACN_PORT)
    }

    /// Destinations for a packet about `universes`, sent as universe/sync address `u`: unicast targets that take any
    /// of them, plus multicast for what no unicast target takes (or everything with no unicast).
    fn dests(&self, u: u16, universes: &[u16], all_universes: &[u16]) -> Vec<Ipv4Addr> {
        let Some(targets) = &self.cfg.unicast else { return vec![multicast_address(u)] };
        let mut to: Vec<Ipv4Addr> = targets.iter().filter(|t| t.universes.as_ref().map_or(true, |s| universes.iter().any(|x| s.contains(x)))).map(|t| t.ip).collect();
        let unsent: HashSet<u16> = all_universes.iter().copied().filter(|x| !targets.iter().any(|t| t.universes.as_ref().map_or(true, |s| s.contains(x)))).collect();
        if universes.iter().any(|x| unsent.contains(x)) {
            to.push(multicast_address(u));
        }
        to
    }

    fn send(&mut self, buf: &[u8], u: u16, universes: &[u16], all: &[u16]) {
        for ip in self.dests(u, universes, all) {
            match self.sock.send_to(buf, SocketAddrV4::new(ip, self.port())) {
                Ok(_) => self.stats.packets += 1,
                Err(e) => {
                    self.stats.errors += 1;
                    self.stats.last_error = Some(e.to_string());
                }
            }
        }
    }

    /// One output frame: every universe of every space, then sync packets (Node `SacnOutput.tick`).
    pub fn tick(&mut self, show: &Show, frames: &HashMap<String, HashMap<u16, Vec<u8>>>) {
        if self.hold || self.killed {
            return;
        }
        let all: Vec<u16> = {
            let mut v: Vec<u16> = show.spaces.values().flat_map(|s| s.universes.keys().copied()).collect();
            v.sort();
            v.dedup();
            v
        };
        self.stats.frames += 1;
        let mut sent: BTreeMap<u16, Vec<i64>> = BTreeMap::new();
        let source = show.output.source_name.clone();
        for S in show.spaces.values() {
            let sync = S.sync.unwrap_or(0);
            let empty = HashMap::new();
            let fr = frames.get(&S.id).unwrap_or(&empty);
            let mut us: Vec<u16> = fr.keys().copied().collect();
            us.sort();
            for u in &us {
                let seq = self.seq.get(u).map_or(0, |s| s.wrapping_add(1));
                self.seq.insert(*u, seq);
                let priority = S.universes.get(u).map_or(100, |m| m.priority);
                let pkt = build_packet(&Data { cid: &self.cid, source_name: &source, priority, sequence: seq, universe: *u, data: &fr[u], terminated: false, sync_address: sync });
                self.send(&pkt, *u, &[*u], &all);
                sent.entry(*u).or_default().push(priority);
            }
            if sync != 0 {
                let s = self.sync_seq.get(&sync).map_or(0, |s| s.wrapping_add(1));
                self.sync_seq.insert(sync, s);
                let pkt = build_sync_packet(&self.cid, s, sync);
                self.send(&pkt, sync, &us, &all);
            }
        }
        if !sent.is_empty() {
            self.last_send = Some((now_ms(), sent));
        }
    }

    /// Stream terminated, three times (E1.31 6.2.6), so a backup takes over at once.
    pub fn terminate(&mut self, show: &Show) {
        if self.killed {
            return;
        }
        let all: Vec<u16> = show.spaces.values().flat_map(|s| s.universes.keys().copied()).collect();
        let source = show.output.source_name.clone();
        for S in show.spaces.values() {
            for (u, meta) in &S.universes {
                let seq = self.seq.get(u).map_or(0, |s| s.wrapping_add(1));
                let pkt = build_packet(&Data { cid: &self.cid, source_name: &source, priority: meta.priority, sequence: seq, universe: *u, data: &[0u8; 512], terminated: true, sync_address: 0 });
                for _ in 0..3 {
                    self.send(&pkt, *u, &[*u], &all);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unicast_specs() {
        let t = parse_unicast("10.0.0.5,10.0.0.6@3,10.0.0.7@4-6+9").unwrap().unwrap();
        assert_eq!(t.len(), 3);
        assert_eq!(t[0].universes, None);
        assert_eq!(t[1].universes, Some([3].into()));
        assert_eq!(t[2].universes, Some([4, 5, 6, 9].into()));
        assert!(parse_unicast("10.0.0").is_err());
        assert!(parse_unicast("10.0.0.1@0").is_err());
        assert!(parse_unicast("10.0.0.1@5-3").is_err());
        assert_eq!(parse_unicast("").unwrap(), None);
    }

    #[test]
    fn packet_layout() {
        let cid = [7u8; 16];
        let p = build_packet(&Data { cid: &cid, source_name: "QLX", priority: 250, sequence: 9, universe: 258, data: &[1, 2, 3], terminated: true, sync_address: 6 });
        assert_eq!(p.len(), 638);
        assert_eq!(&p[44..47], b"QLX");
        assert_eq!((p[108], p[111], p[112]), (200, 9, 0x40)); // priority clamps to 200
        assert_eq!(u16::from_be_bytes([p[109], p[110]]), 6);
        assert_eq!(u16::from_be_bytes([p[113], p[114]]), 258);
        assert_eq!(&p[126..129], &[1, 2, 3]);
        assert_eq!(multicast_address(258), Ipv4Addr::new(239, 255, 1, 2));
        assert_eq!(build_sync_packet(&cid, 3, 6).len(), 49);
    }
}
