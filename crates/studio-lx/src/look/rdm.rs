//! RDM (ANSI E1.20): packets, discovery search and the PIDs the panel uses. Pure: no I/O, so it is tested against
//! byte-exact packets and a simulated responder bus. Transport is `rdm_usb.rs`. Design: docs/design/rdm.md.

use std::fmt;

pub const SC_RDM: u8 = 0xCC;
pub const SC_SUB: u8 = 0x01;

pub const CC_DISC: u8 = 0x10;
pub const CC_DISC_RESP: u8 = 0x11;
pub const CC_GET: u8 = 0x20;
pub const CC_GET_RESP: u8 = 0x21;
pub const CC_SET: u8 = 0x30;
pub const CC_SET_RESP: u8 = 0x31;

pub const PID_DISC_UNIQUE_BRANCH: u16 = 0x0001;
pub const PID_DISC_MUTE: u16 = 0x0002;
pub const PID_DISC_UN_MUTE: u16 = 0x0003;
pub const PID_DEVICE_INFO: u16 = 0x0060;
pub const PID_MODEL_DESCRIPTION: u16 = 0x0080;
pub const PID_MANUFACTURER_LABEL: u16 = 0x0081;
pub const PID_DEVICE_LABEL: u16 = 0x0082;
pub const PID_DMX_PERSONALITY: u16 = 0x00E0;
pub const PID_DMX_PERSONALITY_DESC: u16 = 0x00E1;
pub const PID_DMX_START_ADDRESS: u16 = 0x00F0;
pub const PID_IDENTIFY: u16 = 0x1000;

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
pub struct Uid { pub man: u16, pub dev: u32 }
impl Uid {
    pub const ALL: Uid = Uid { man: 0xFFFF, dev: 0xFFFF_FFFF };
    pub const MAX: Uid = Uid { man: 0xFFFF, dev: 0xFFFF_FFFE };
    pub fn to_u64(self) -> u64 { ((self.man as u64) << 32) | self.dev as u64 }
    pub fn from_u64(n: u64) -> Uid { Uid { man: (n >> 32) as u16, dev: n as u32 } }
    pub fn bytes(self) -> [u8; 6] { let m = self.man.to_be_bytes(); let d = self.dev.to_be_bytes(); [m[0], m[1], d[0], d[1], d[2], d[3]] }
    pub fn from_bytes(b: &[u8]) -> Option<Uid> { (b.len() >= 6).then(|| Uid { man: u16::from_be_bytes([b[0], b[1]]), dev: u32::from_be_bytes([b[2], b[3], b[4], b[5]]) }) }
    pub fn parse(s: &str) -> Option<Uid> {
        let (m, d) = s.trim().split_once(':')?;
        Some(Uid { man: u16::from_str_radix(m, 16).ok()?, dev: u32::from_str_radix(d, 16).ok()? })
    }
}
impl fmt::Display for Uid { fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result { write!(f, "{:04X}:{:08X}", self.man, self.dev) } }

#[derive(Debug, Clone, PartialEq)]
pub struct Request { pub dest: Uid, pub src: Uid, pub tn: u8, pub port: u8, pub sub: u16, pub cc: u8, pub pid: u16, pub pd: Vec<u8> }

pub fn checksum(b: &[u8]) -> u16 { b.iter().fold(0u16, |s, x| s.wrapping_add(*x as u16)) }

impl Request {
    /// The packet from start code through parameter data. `with_checksum` appends the 16 bit sum (a Pro widget adds it itself).
    pub fn encode(&self, with_checksum: bool) -> Vec<u8> {
        let mut p = vec![SC_RDM, SC_SUB, (24 + self.pd.len()) as u8];
        p.extend_from_slice(&self.dest.bytes());
        p.extend_from_slice(&self.src.bytes());
        p.extend_from_slice(&[self.tn, self.port, 0]);
        p.extend_from_slice(&self.sub.to_be_bytes());
        p.push(self.cc);
        p.extend_from_slice(&self.pid.to_be_bytes());
        p.push(self.pd.len() as u8);
        p.extend_from_slice(&self.pd);
        if with_checksum { let c = checksum(&p); p.extend_from_slice(&c.to_be_bytes()); }
        p
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum RespType { Ack, AckTimer(u16), Nack(u16), Overflow }

#[derive(Debug, Clone, PartialEq)]
pub struct Response { pub src: Uid, pub dest: Uid, pub tn: u8, pub rtype: RespType, pub cc: u8, pub pid: u16, pub pd: Vec<u8> }

#[derive(Debug, Clone, PartialEq)]
pub enum RdmError { Short, Start, Length, Checksum, Timeout, Nack(u16), Busy, Port(String) }
impl fmt::Display for RdmError {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        match self {
            RdmError::Short => write!(f, "REPLY TOO SHORT"), RdmError::Start => write!(f, "NOT AN RDM REPLY"), RdmError::Length => write!(f, "BAD LENGTH"),
            RdmError::Checksum => write!(f, "BAD CHECKSUM"), RdmError::Timeout => write!(f, "NO ANSWER"), RdmError::Busy => write!(f, "FIXTURE BUSY"),
            RdmError::Nack(c) => write!(f, "REFUSED: {}", nack_text(*c)), RdmError::Port(e) => write!(f, "{e}"),
        }
    }
}
pub fn nack_text(c: u16) -> &'static str {
    match c { 0 => "UNKNOWN PID", 1 => "FORMAT ERROR", 2 => "HARDWARE FAULT", 3 => "PROOF FAIL", 4 => "WRITE PROTECT", 5 => "UNSUPPORTED CLASS", 6 => "DATA OUT OF RANGE", 7 => "BUFFER FULL", 8 => "PACKET SIZE", 9 => "SUB-DEVICE OUT OF RANGE", 10 => "PROXY BUFFER FULL", _ => "NACK" }
}

/// A reply packet. The checksum is checked when the bytes carry it (a Pro widget may strip it).
pub fn decode_response(b: &[u8]) -> Result<Response, RdmError> {
    if b.len() < 24 { return Err(RdmError::Short); }
    if b[0] != SC_RDM || b[1] != SC_SUB { return Err(RdmError::Start); }
    let len = b[2] as usize;
    if len < 24 || b.len() < len { return Err(RdmError::Length); }
    if b.len() >= len + 2 && checksum(&b[..len]) != u16::from_be_bytes([b[len], b[len + 1]]) { return Err(RdmError::Checksum); }
    let pdl = b[23] as usize;
    if 24 + pdl > len { return Err(RdmError::Length); }
    let pd = b[24..24 + pdl].to_vec();
    let rtype = match b[16] {
        0 => RespType::Ack,
        1 => RespType::AckTimer(if pd.len() >= 2 { u16::from_be_bytes([pd[0], pd[1]]) } else { 0 }),
        2 => RespType::Nack(if pd.len() >= 2 { u16::from_be_bytes([pd[0], pd[1]]) } else { 0 }),
        3 => RespType::Overflow,
        _ => return Err(RdmError::Length),
    };
    Ok(Response { dest: Uid::from_bytes(&b[3..9]).unwrap(), src: Uid::from_bytes(&b[9..15]).unwrap(), tn: b[15], rtype, cc: b[20], pid: u16::from_be_bytes([b[21], b[22]]), pd })
}

/// A response packet as a responder sends it (for the simulated bus and for tests).
pub fn encode_response(r: &Response, with_checksum: bool) -> Vec<u8> {
    let (rt, pd) = match r.rtype { RespType::Ack => (0u8, r.pd.clone()), RespType::AckTimer(t) => (1, t.to_be_bytes().to_vec()), RespType::Nack(c) => (2, c.to_be_bytes().to_vec()), RespType::Overflow => (3, r.pd.clone()) };
    let mut p = vec![SC_RDM, SC_SUB, (24 + pd.len()) as u8];
    p.extend_from_slice(&r.dest.bytes());
    p.extend_from_slice(&r.src.bytes());
    p.extend_from_slice(&[r.tn, rt, 0, 0, 0, r.cc]);
    p.extend_from_slice(&r.pid.to_be_bytes());
    p.push(pd.len() as u8);
    p.extend_from_slice(&pd);
    if with_checksum { let c = checksum(&p); p.extend_from_slice(&c.to_be_bytes()); }
    p
}

// ---------------------------------------------------------------- discovery

/// What a responder sends to a DISC_UNIQUE_BRANCH it matches: preamble, separator, the UID and its sum, each byte twice-encoded.
pub fn encode_disc_reply(uid: Uid, preamble: usize) -> Vec<u8> {
    let mut v = vec![0xFE; preamble];
    v.push(0xAA);
    let ub = uid.bytes();
    let mut enc = vec![];
    for b in ub { enc.push(b | 0xAA); enc.push(b | 0x55); }
    let c = checksum(&enc);
    let cb = c.to_be_bytes();
    v.extend_from_slice(&enc);
    for b in cb { v.push(b | 0xAA); v.push(b | 0x55); }
    v
}

/// The UID in a discovery reply, or None when it is damaged (two responders talking at once look like this).
pub fn decode_disc_reply(b: &[u8]) -> Option<Uid> {
    let at = b.iter().position(|x| *x == 0xAA)?;
    if b[..at].iter().any(|x| *x != 0xFE) || at > 7 { return None; }
    let d = &b[at + 1..];
    if d.len() < 16 { return None; }
    let un = |i: usize| d[i] & d[i + 1];
    let mut ub = [0u8; 6];
    for i in 0..6 { ub[i] = un(2 * i); }
    let sum = checksum(&d[..12]);
    let got = u16::from_be_bytes([un(12), un(14)]);
    (sum == got).then(|| Uid::from_bytes(&ub)).flatten()
}

#[derive(Debug, Clone, PartialEq)]
pub enum Branch { None, One(Uid), Collision }

/// The bus the search talks to.
pub trait RdmBus {
    fn branch(&mut self, lo: Uid, hi: Uid) -> Result<Branch, RdmError>;
    /// DISC_MUTE (`on`) or DISC_UN_MUTE to one UID or to everyone (broadcast gets no answer). true when it answered.
    fn mute(&mut self, uid: Uid, on: bool) -> Result<bool, RdmError>;
}

/// The E1.20 binary search: unmute all, then split the UID range until each branch has one answer, mute it, ask again.
pub fn discover(bus: &mut dyn RdmBus, limit: usize) -> Result<Vec<Uid>, RdmError> {
    let _ = bus.mute(Uid::ALL, false);
    let mut found: Vec<Uid> = vec![];
    let mut stack: Vec<(u64, u64)> = vec![(0, Uid::MAX.to_u64())];
    let mut guard = 0usize;
    while let Some((lo, hi)) = stack.pop() {
        guard += 1;
        if guard > 20_000 { break; }
        match bus.branch(Uid::from_u64(lo), Uid::from_u64(hi))? {
            Branch::None => {}
            Branch::One(u) => {
                let mut ok = false;
                for _ in 0..3 { if bus.mute(u, true)? { ok = true; break; } }
                if ok && !found.contains(&u) { found.push(u); if found.len() >= limit { break; } }
                if ok || lo != hi { stack.push((lo, hi)); }
            }
            Branch::Collision => {
                if lo == hi {
                    // One UID answering badly: try to mute it, then move on.
                    let u = Uid::from_u64(lo);
                    if bus.mute(u, true)? && !found.contains(&u) { found.push(u); }
                } else {
                    let mid = lo + (hi - lo) / 2;
                    stack.push((mid + 1, hi));
                    stack.push((lo, mid));
                }
            }
        }
    }
    found.sort();
    Ok(found)
}

// ---------------------------------------------------------------- parameters

pub fn text(pd: &[u8]) -> String { String::from_utf8_lossy(pd).trim_end_matches(['\0', ' ']).chars().filter(|c| !c.is_control()).collect() }

#[derive(Debug, Clone, PartialEq, Default)]
pub struct DeviceInfo { pub rdm_version: u16, pub model_id: u16, pub category: u16, pub software: u32, pub footprint: u16, pub personality: u8, pub personalities: u8, pub address: u16, pub sub_devices: u16, pub sensors: u8 }
pub fn parse_device_info(pd: &[u8]) -> Option<DeviceInfo> {
    if pd.len() < 19 { return None; }
    let w = |i: usize| u16::from_be_bytes([pd[i], pd[i + 1]]);
    Some(DeviceInfo { rdm_version: w(0), model_id: w(2), category: w(4), software: u32::from_be_bytes([pd[6], pd[7], pd[8], pd[9]]), footprint: w(10), personality: pd[12], personalities: pd[13], address: w(14), sub_devices: w(16), sensors: pd[18] })
}
pub fn device_info_bytes(d: &DeviceInfo) -> Vec<u8> {
    let mut v = vec![];
    for w in [d.rdm_version, d.model_id, d.category] { v.extend_from_slice(&w.to_be_bytes()); }
    v.extend_from_slice(&d.software.to_be_bytes());
    v.extend_from_slice(&d.footprint.to_be_bytes());
    v.extend_from_slice(&[d.personality, d.personalities]);
    v.extend_from_slice(&d.address.to_be_bytes());
    v.extend_from_slice(&d.sub_devices.to_be_bytes());
    v.push(d.sensors);
    v
}

/// The ESTA manufacturer ids we are sure of; anything else shows as its hex id (a fuller table is a data file later).
pub fn manufacturer_name(id: u16) -> Option<&'static str> {
    Some(match id { 0x454E => "ENTTEC", 0x6574 => "ETC", 0x7FF0 => "PROTOTYPE", _ => return None })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn uid_text_and_bytes() {
        let u = Uid { man: 0x454E, dev: 0x0A12 };
        assert_eq!(u.to_string(), "454E:00000A12");
        assert_eq!(Uid::parse("454e:00000a12"), Some(u));
        assert_eq!(u.bytes(), [0x45, 0x4E, 0, 0, 0x0A, 0x12]);
        assert_eq!(Uid::from_u64(u.to_u64()), u);
        assert_eq!(Uid::parse("nope"), None);
    }

    #[test]
    fn request_layout_and_checksum() {
        let r = Request { dest: Uid { man: 0x1234, dev: 0x5678_9ABC }, src: Uid { man: 0x454E, dev: 1 }, tn: 7, port: 1, sub: 0, cc: CC_SET, pid: PID_DMX_START_ADDRESS, pd: vec![0x01, 0x65] };
        let p = r.encode(true);
        assert_eq!(&p[..3], &[0xCC, 0x01, 26]);
        assert_eq!(&p[3..9], &[0x12, 0x34, 0x56, 0x78, 0x9A, 0xBC]);
        assert_eq!(&p[9..15], &[0x45, 0x4E, 0, 0, 0, 1]);
        assert_eq!(&p[15..23], &[7, 1, 0, 0, 0, 0x30, 0x00, 0xF0]);
        assert_eq!((p[23], p[24], p[25]), (2, 1, 0x65));
        assert_eq!(p.len(), 28);
        let sum: u16 = p[..26].iter().map(|b| *b as u16).sum();
        assert_eq!(u16::from_be_bytes([p[26], p[27]]), sum);
        assert_eq!(r.encode(false).len(), 26);
    }

    #[test]
    fn response_round_trip_and_damage() {
        let r = Response { src: Uid { man: 1, dev: 2 }, dest: Uid { man: 3, dev: 4 }, tn: 9, rtype: RespType::Ack, cc: CC_GET_RESP, pid: PID_DMX_START_ADDRESS, pd: vec![0, 101] };
        for with in [true, false] {
            assert_eq!(decode_response(&encode_response(&r, with)).unwrap(), r);
        }
        let mut bad = encode_response(&r, true);
        bad[25] ^= 1;
        assert_eq!(decode_response(&bad), Err(RdmError::Checksum));
        assert_eq!(decode_response(&[1, 2, 3]), Err(RdmError::Short));
        let n = Response { rtype: RespType::Nack(4), pd: vec![], ..r.clone() };
        assert_eq!(decode_response(&encode_response(&n, true)).unwrap().rtype, RespType::Nack(4));
        assert_eq!(nack_text(4), "WRITE PROTECT");
        let t = Response { rtype: RespType::AckTimer(30), pd: vec![], ..r };
        assert_eq!(decode_response(&encode_response(&t, true)).unwrap().rtype, RespType::AckTimer(30));
    }

    #[test]
    fn discovery_reply_encoding() {
        let u = Uid { man: 0x454E, dev: 0x0000_0A12 };
        let e = encode_disc_reply(u, 7);
        assert_eq!(e.len(), 7 + 1 + 12 + 4);
        assert_eq!(&e[..8], &[0xFE, 0xFE, 0xFE, 0xFE, 0xFE, 0xFE, 0xFE, 0xAA]);
        assert_eq!(decode_disc_reply(&e), Some(u));
        assert_eq!(decode_disc_reply(&encode_disc_reply(u, 0)), Some(u));
        let mut bad = e.clone();
        bad[12] ^= 0x0F;
        assert_eq!(decode_disc_reply(&bad), None);
        assert_eq!(decode_disc_reply(&[0xFE, 0xFE]), None);
    }

    /// Byte vectors that ETCLabs' open-source E1.20 library (ETCLabs/RDM, Apache-2.0) tests with, retyped as facts about
    /// the wire format: a GET request, its ACK response, and a discovery reply for UID 2000:400000. Reference only; no code is shared.
    #[test]
    fn matches_the_etclabs_reference_vectors() {
        let req = Request { dest: Uid { man: 3, dev: 4 }, src: Uid { man: 1, dev: 2 }, tn: 5, port: 6, sub: 7, cc: CC_GET, pid: 0x0050, pd: vec![] };
        assert_eq!(req.encode(true), vec![0xCC, 0x01, 0x18, 0, 3, 0, 0, 0, 4, 0, 1, 0, 0, 0, 2, 5, 6, 0, 0, 7, 0x20, 0x00, 0x50, 0x00, 0x01, 0x71]);
        let resp = vec![0xCC, 0x01, 0x1C, 0, 1, 0, 0, 0, 2, 0, 3, 0, 0, 0, 4, 5, 0, 6, 0, 7, 0x21, 0x00, 0x50, 0x04, 0x00, 0x40, 0x00, 0x50, 0x02, 0x0A];
        let r = decode_response(&resp).unwrap();
        assert_eq!((r.src, r.dest, r.tn, r.rtype, r.cc, r.pid, r.pd.clone()), (Uid { man: 3, dev: 4 }, Uid { man: 1, dev: 2 }, 5, RespType::Ack, CC_GET_RESP, 0x0050, vec![0, 0x40, 0, 0x50]));
        let d = encode_disc_reply(Uid { man: 2000, dev: 400_000 }, 7);
        assert_eq!(&d[..], &[0xFE, 0xFE, 0xFE, 0xFE, 0xFE, 0xFE, 0xFE, 0xAA, 0xAF, 0x57, 0xFA, 0xD5, 0xAA, 0x55, 0xAE, 0x57, 0xBA, 0x5F, 0xAA, 0xD5, 0xAF, 0x57, 0xFB, 0x75][..]);
        assert_eq!(decode_disc_reply(&d), Some(Uid { man: 2000, dev: 400_000 }));
    }

    #[test]
    fn device_info_round_trip() {
        let d = DeviceInfo { rdm_version: 0x0100, model_id: 5, category: 0x0101, software: 0x0102_0304, footprint: 36, personality: 2, personalities: 4, address: 101, sub_devices: 0, sensors: 1 };
        let b = device_info_bytes(&d);
        assert_eq!(b.len(), 19);
        assert_eq!(parse_device_info(&b), Some(d));
        assert_eq!(parse_device_info(&b[..18]), None);
        assert_eq!(text(b"KEY L\0\0 "), "KEY L");
    }

    /// A bus of responders: the branch answer a real line would give.
    struct Sim { all: Vec<Uid>, muted: HashSet<Uid>, calls: usize }
    impl RdmBus for Sim {
        fn branch(&mut self, lo: Uid, hi: Uid) -> Result<Branch, RdmError> {
            self.calls += 1;
            let hit: Vec<Uid> = self.all.iter().copied().filter(|u| !self.muted.contains(u) && u.to_u64() >= lo.to_u64() && u.to_u64() <= hi.to_u64()).collect();
            Ok(match hit.len() { 0 => Branch::None, 1 => Branch::One(hit[0]), _ => Branch::Collision })
        }
        fn mute(&mut self, uid: Uid, on: bool) -> Result<bool, RdmError> {
            if uid == Uid::ALL { if !on { self.muted.clear(); } return Ok(false); }
            if !self.all.contains(&uid) { return Ok(false); }
            if on { self.muted.insert(uid); } else { self.muted.remove(&uid); }
            Ok(true)
        }
    }

    #[test]
    fn discovery_finds_every_responder_including_the_edges() {
        let mut all = vec![Uid { man: 0, dev: 0 }, Uid { man: 0xFFFF, dev: 0xFFFF_FFFE }, Uid { man: 0x454E, dev: 1 }, Uid { man: 0x454E, dev: 2 }, Uid { man: 0x454E, dev: 3 }, Uid { man: 0x7FF0, dev: 0x1234_5678 }];
        for i in 0..40u32 { all.push(Uid { man: 0x4C43, dev: 1000 + i * 3 }); }
        let mut bus = Sim { all: all.clone(), muted: HashSet::from([Uid { man: 0x454E, dev: 1 }]), calls: 0 };
        let found = discover(&mut bus, 512).unwrap();
        all.sort();
        assert_eq!(found, all, "stale mutes from an earlier session are cleared first");
        assert!(bus.calls < 2000, "{} branch requests", bus.calls);
        let mut empty = Sim { all: vec![], muted: HashSet::new(), calls: 0 };
        assert_eq!(discover(&mut empty, 512).unwrap(), vec![]);
        assert_eq!(empty.calls, 1);
    }

    #[test]
    fn discovery_stops_at_the_limit() {
        let all: Vec<Uid> = (0..10).map(|i| Uid { man: 1, dev: i }).collect();
        let mut bus = Sim { all, muted: HashSet::new(), calls: 0 };
        assert_eq!(discover(&mut bus, 4).unwrap().len(), 4);
    }
}
