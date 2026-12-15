//! RDM over an Enttec Pro class USB widget: labelled messages on a `SerialLink`, the discovery bus, and the few
//! operations the panel needs. Design: docs/design/rdm.md.
//!
//! UNVERIFIED ON HARDWARE. The labels (7 send RDM, 11 discovery, 5 received, 12 / 142 timeout, 10 serial) and the
//! convention that the widget adds the checksum come from the Enttec API sheet as QLC+ uses it. The reply reader is
//! lenient (it finds the 0xCC 0x01 or the 0xFE / 0xAA marker inside whatever the widget sends), so a framing detail
//! that differs shows up as NO ANSWER on the first real run, not as a wrong result.

use std::time::{Duration, Instant};

use super::rdm::*;
use super::usbdmx::SerialLink;

pub const LABEL_RECV: u8 = 5;
pub const LABEL_SEND_RDM: u8 = 7;
pub const LABEL_SERIAL: u8 = 10;
pub const LABEL_DISCOVERY: u8 = 11;
pub const LABEL_TIMEOUT: u8 = 12;
pub const LABEL_TIMEOUT2: u8 = 142;

pub struct ProRdm {
    link: Box<dyn SerialLink>,
    buf: Vec<u8>,
    pub controller: Uid,
    tn: u8,
    /// How long to wait for one reply (the widget answers or reports a timeout well inside this).
    pub wait: Duration,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Device {
    pub uid: Uid,
    pub manufacturer: String,
    pub model: String,
    pub label: String,
    pub info: DeviceInfo,
    pub mode: String,
    pub identify: Option<bool>,
    pub error: Option<String>,
}

impl Device {
    pub fn json(&self) -> serde_json::Value {
        serde_json::json!({ "uid": self.uid.to_string(), "manufacturer": self.manufacturer, "model": self.model, "label": self.label,
            "address": self.info.address, "footprint": self.info.footprint, "personality": self.info.personality, "personalities": self.info.personalities,
            "mode": self.mode, "identify": self.identify, "sensors": self.info.sensors, "error": self.error })
    }
}

impl ProRdm {
    pub fn new(link: Box<dyn SerialLink>) -> ProRdm {
        ProRdm { link, buf: vec![], controller: Uid { man: 0x7FF0, dev: 0x5158_4C58 }, tn: 0, wait: Duration::from_millis(400) }
    }
    pub fn into_link(self) -> Box<dyn SerialLink> { self.link }

    fn send(&mut self, label: u8, data: &[u8]) -> Result<(), RdmError> {
        let mut m = vec![0x7E, label, (data.len() & 0xff) as u8, (data.len() >> 8) as u8];
        m.extend_from_slice(data);
        m.push(0xE7);
        self.link.write_all(&m).map_err(|e| RdmError::Port(e.to_string()))
    }

    /// The next complete `7E label len data E7` message, or None at the deadline.
    fn frame(&mut self, deadline: Instant) -> Result<Option<(u8, Vec<u8>)>, RdmError> {
        loop {
            if let Some(i) = self.buf.iter().position(|b| *b == 0x7E) {
                self.buf.drain(..i);
                if self.buf.len() >= 4 {
                    let n = self.buf[2] as usize | ((self.buf[3] as usize) << 8);
                    if self.buf.len() >= 5 + n {
                        let m: Vec<u8> = self.buf.drain(..5 + n).collect();
                        if m[4 + n] == 0xE7 { return Ok(Some((m[1], m[4..4 + n].to_vec()))); }
                        continue; // damaged: resync on the next 7E
                    }
                }
            } else { self.buf.clear(); }
            if Instant::now() >= deadline { return Ok(None); }
            let mut b = [0u8; 600];
            let n = self.link.read(&mut b).map_err(|e| RdmError::Port(e.to_string()))?;
            if n == 0 { std::thread::sleep(Duration::from_millis(2)); } else { self.buf.extend_from_slice(&b[..n]); }
        }
    }

    /// What came back for the last request: the RDM bytes of a label 5 message, or None for a timeout.
    fn reply(&mut self) -> Result<Option<Vec<u8>>, RdmError> {
        let deadline = Instant::now() + self.wait;
        loop {
            match self.frame(deadline)? {
                None => return Ok(None),
                Some((LABEL_TIMEOUT | LABEL_TIMEOUT2, _)) => return Ok(None),
                Some((LABEL_RECV, d)) => return Ok(Some(d)),
                Some(_) => continue,
            }
        }
    }

    fn next_tn(&mut self) -> u8 { self.tn = self.tn.wrapping_add(1); self.tn }

    /// One GET or SET and its answer. ACK_TIMER waits and asks again once; a timeout is tried three times.
    pub fn request(&mut self, dest: Uid, cc: u8, pid: u16, pd: &[u8]) -> Result<Response, RdmError> {
        let mut last = RdmError::Timeout;
        for _ in 0..3 {
            let r = Request { dest, src: self.controller, tn: self.next_tn(), port: 1, sub: 0, cc, pid, pd: pd.to_vec() };
            self.buf.clear();
            self.send(LABEL_SEND_RDM, &r.encode(false))?;
            let Some(d) = self.reply()? else { last = RdmError::Timeout; continue };
            let Some(at) = d.windows(2).position(|w| w == [SC_RDM, SC_SUB]) else { last = RdmError::Start; continue };
            let resp = match decode_response(&d[at..]) { Ok(r) => r, Err(e) => { last = e; continue } };
            if resp.src != dest || resp.pid != pid { last = RdmError::Start; continue; }
            match resp.rtype {
                RespType::Ack | RespType::Overflow => return Ok(resp),
                RespType::Nack(c) => return Err(RdmError::Nack(c)),
                RespType::AckTimer(t) => { std::thread::sleep(Duration::from_millis((t as u64 * 100).min(2000))); last = RdmError::Busy; }
            }
        }
        Err(last)
    }

    fn get(&mut self, uid: Uid, pid: u16, pd: &[u8]) -> Result<Vec<u8>, RdmError> { Ok(self.request(uid, CC_GET, pid, pd)?.pd) }

    pub fn discover(&mut self) -> Result<Vec<Uid>, RdmError> { discover(self, 512) }

    /// Everything the table shows for one fixture. A PID it does not answer leaves that column empty.
    pub fn read_device(&mut self, uid: Uid) -> Device {
        let mut d = Device { uid, manufacturer: manufacturer_name(uid.man).map(String::from).unwrap_or_else(|| format!("{:04X}", uid.man)), model: String::new(), label: String::new(), info: DeviceInfo::default(), mode: String::new(), identify: None, error: None };
        match self.get(uid, PID_DEVICE_INFO, &[]).and_then(|p| parse_device_info(&p).ok_or(RdmError::Length)) {
            Ok(i) => d.info = i,
            Err(e) => { d.error = Some(e.to_string()); return d; }
        }
        if let Ok(p) = self.get(uid, PID_MANUFACTURER_LABEL, &[]) { let t = text(&p); if !t.is_empty() { d.manufacturer = t; } }
        if let Ok(p) = self.get(uid, PID_MODEL_DESCRIPTION, &[]) { d.model = text(&p); }
        if let Ok(p) = self.get(uid, PID_DEVICE_LABEL, &[]) { d.label = text(&p); }
        if let Ok(p) = self.get(uid, PID_IDENTIFY, &[]) { d.identify = p.first().map(|b| *b != 0); }
        d.mode = match self.get(uid, PID_DMX_PERSONALITY_DESC, &[d.info.personality]) {
            Ok(p) if p.len() > 3 => format!("{} / {}", text(&p[3..]), d.info.footprint),
            _ => format!("MODE {} / {}", d.info.personality, d.info.footprint),
        };
        d
    }

    pub fn set_identify(&mut self, uid: Uid, on: bool) -> Result<bool, RdmError> {
        self.request(uid, CC_SET, PID_IDENTIFY, &[on as u8])?;
        Ok(self.get(uid, PID_IDENTIFY, &[])?.first().map_or(false, |b| *b != 0))
    }

    /// SET the start address and read it back; the value the fixture reports is the answer.
    pub fn set_address(&mut self, uid: Uid, address: u16) -> Result<u16, RdmError> {
        if !(1..=512).contains(&address) { return Err(RdmError::Nack(6)); }
        self.request(uid, CC_SET, PID_DMX_START_ADDRESS, &address.to_be_bytes())?;
        let p = self.get(uid, PID_DMX_START_ADDRESS, &[])?;
        if p.len() < 2 { return Err(RdmError::Length); }
        Ok(u16::from_be_bytes([p[0], p[1]]))
    }

    pub fn set_personality(&mut self, uid: Uid, personality: u8) -> Result<u8, RdmError> {
        self.request(uid, CC_SET, PID_DMX_PERSONALITY, &[personality])?;
        let p = self.get(uid, PID_DMX_PERSONALITY, &[])?;
        p.first().copied().ok_or(RdmError::Length)
    }
}

impl RdmBus for ProRdm {
    fn branch(&mut self, lo: Uid, hi: Uid) -> Result<Branch, RdmError> {
        let mut pd = lo.bytes().to_vec();
        pd.extend_from_slice(&hi.bytes());
        let r = Request { dest: Uid::ALL, src: self.controller, tn: self.next_tn(), port: 1, sub: 0, cc: CC_DISC, pid: PID_DISC_UNIQUE_BRANCH, pd };
        self.buf.clear();
        self.send(LABEL_DISCOVERY, &r.encode(false))?;
        let Some(d) = self.reply()? else { return Ok(Branch::None) };
        if d.is_empty() { return Ok(Branch::None) }
        Ok(match decode_disc_reply(&d) { Some(u) => Branch::One(u), None => Branch::Collision })
    }

    fn mute(&mut self, uid: Uid, on: bool) -> Result<bool, RdmError> {
        let pid = if on { PID_DISC_MUTE } else { PID_DISC_UN_MUTE };
        if uid == Uid::ALL {
            let r = Request { dest: uid, src: self.controller, tn: self.next_tn(), port: 1, sub: 0, cc: CC_DISC, pid, pd: vec![] };
            self.buf.clear();
            self.send(LABEL_SEND_RDM, &r.encode(false))?;
            let _ = self.reply()?;
            return Ok(false);
        }
        match self.request(uid, CC_DISC, pid, &[]) { Ok(_) => Ok(true), Err(RdmError::Timeout) | Err(RdmError::Start) | Err(RdmError::Checksum) => Ok(false), Err(e) => Err(e) }
    }
}

#[cfg(test)]
pub mod sim {
    //! A Pro widget with fixtures behind it, as far as the Enttec API sheet describes one.
    use super::*;
    use std::collections::VecDeque;
    use std::io;
    use std::sync::{Arc, Mutex};

    #[derive(Clone)]
    pub struct Fix { pub uid: Uid, pub label: String, pub model: String, pub mfr: String, pub info: DeviceInfo, pub identify: bool, pub muted: bool, pub write_protect: bool, pub modes: Vec<(String, u16)> }
    pub fn fix(dev: u32, label: &str, addr: u16) -> Fix {
        Fix { uid: Uid { man: 0x454E, dev }, label: label.into(), model: "SPOT 700".into(), mfr: "TESTCO".into(), info: DeviceInfo { rdm_version: 0x100, model_id: 1, category: 0x0101, software: 1, footprint: 36, personality: 2, personalities: 2, address: addr, sub_devices: 0, sensors: 0 }, identify: false, muted: false, write_protect: false, modes: vec![("STD".into(), 24), ("EXT".into(), 36)] }
    }
    pub struct Widget { pub fixtures: Arc<Mutex<Vec<Fix>>>, out: VecDeque<u8>, pub writes: Arc<Mutex<Vec<(u8, Vec<u8>)>>>, pub dead: bool }
    impl Widget {
        pub fn new(f: Vec<Fix>) -> (Widget, Arc<Mutex<Vec<Fix>>>) {
            let fx = Arc::new(Mutex::new(f));
            (Widget { fixtures: fx.clone(), out: VecDeque::new(), writes: Arc::new(Mutex::new(vec![])), dead: false }, fx)
        }
        fn queue(&mut self, label: u8, data: &[u8]) {
            self.out.extend([0x7E, label, (data.len() & 0xff) as u8, (data.len() >> 8) as u8]);
            self.out.extend(data.iter().copied());
            self.out.push_back(0xE7);
        }
        fn answer(&mut self, f: &Fix, req: &Request, rtype: RespType, pd: Vec<u8>) {
            let r = Response { src: f.uid, dest: req.src, tn: req.tn, rtype, cc: req.cc + 1, pid: req.pid, pd };
            let mut d = vec![0u8]; // status byte, as the widget prefixes it
            d.extend(encode_response(&r, false));
            self.queue(LABEL_RECV, &d);
        }
    }
    fn parse_req(p: &[u8]) -> Request {
        Request { dest: Uid::from_bytes(&p[3..9]).unwrap(), src: Uid::from_bytes(&p[9..15]).unwrap(), tn: p[15], port: p[16], sub: 0, cc: p[20], pid: u16::from_be_bytes([p[21], p[22]]), pd: p[24..24 + p[23] as usize].to_vec() }
    }
    impl SerialLink for Widget {
        fn write_all(&mut self, buf: &[u8]) -> io::Result<()> {
            if self.dead { return Err(io::Error::new(io::ErrorKind::BrokenPipe, "unplugged")); }
            assert_eq!((buf[0], *buf.last().unwrap()), (0x7E, 0xE7));
            let (label, data) = (buf[1], buf[4..buf.len() - 1].to_vec());
            self.writes.lock().unwrap().push((label, data.clone()));
            if label != LABEL_SEND_RDM && label != LABEL_DISCOVERY { return Ok(()); }
            let req = parse_req(&data);
            let mut fx = self.fixtures.lock().unwrap().clone();
            if req.cc == CC_DISC && req.pid == PID_DISC_UNIQUE_BRANCH {
                let (lo, hi) = (Uid::from_bytes(&req.pd[..6]).unwrap().to_u64(), Uid::from_bytes(&req.pd[6..]).unwrap().to_u64());
                let hit: Vec<&Fix> = fx.iter().filter(|f| !f.muted && f.uid.to_u64() >= lo && f.uid.to_u64() <= hi).collect();
                match hit.len() {
                    0 => self.queue(LABEL_TIMEOUT, &[]),
                    1 => { let e = encode_disc_reply(hit[0].uid, 7); self.queue(LABEL_RECV, &[&[0u8][..], &e].concat()); }
                    _ => { let mut e = encode_disc_reply(hit[0].uid, 7); e[12] ^= 0x0F; self.queue(LABEL_RECV, &[&[0u8][..], &e].concat()); }
                }
                return Ok(());
            }
            if req.dest == Uid::ALL {
                if req.pid == PID_DISC_UN_MUTE { for f in self.fixtures.lock().unwrap().iter_mut() { f.muted = false; } }
                self.queue(LABEL_TIMEOUT, &[]);
                return Ok(());
            }
            let Some(i) = fx.iter().position(|f| f.uid == req.dest) else { self.queue(LABEL_TIMEOUT, &[]); return Ok(()) };
            let f = &mut fx[i];
            let (rt, pd): (RespType, Vec<u8>) = match (req.cc, req.pid) {
                (CC_DISC, PID_DISC_MUTE) => { f.muted = true; (RespType::Ack, vec![0, 0]) }
                (CC_DISC, PID_DISC_UN_MUTE) => { f.muted = false; (RespType::Ack, vec![0, 0]) }
                (CC_GET, PID_DEVICE_INFO) => (RespType::Ack, device_info_bytes(&f.info)),
                (CC_GET, PID_MANUFACTURER_LABEL) => (RespType::Ack, f.mfr.clone().into_bytes()),
                (CC_GET, PID_MODEL_DESCRIPTION) => (RespType::Ack, f.model.clone().into_bytes()),
                (CC_GET, PID_DEVICE_LABEL) => (RespType::Ack, f.label.clone().into_bytes()),
                (CC_GET, PID_IDENTIFY) => (RespType::Ack, vec![f.identify as u8]),
                (CC_SET, PID_IDENTIFY) => { f.identify = req.pd[0] != 0; (RespType::Ack, vec![]) }
                (CC_GET, PID_DMX_START_ADDRESS) => (RespType::Ack, f.info.address.to_be_bytes().to_vec()),
                (CC_SET, PID_DMX_START_ADDRESS) if f.write_protect => (RespType::Nack(4), vec![]),
                (CC_SET, PID_DMX_START_ADDRESS) => { f.info.address = u16::from_be_bytes([req.pd[0], req.pd[1]]); (RespType::Ack, vec![]) }
                (CC_GET, PID_DMX_PERSONALITY) => (RespType::Ack, vec![f.info.personality, f.info.personalities]),
                (CC_SET, PID_DMX_PERSONALITY) => { f.info.personality = req.pd[0]; f.info.footprint = f.modes[req.pd[0] as usize - 1].1; (RespType::Ack, vec![]) }
                (CC_GET, PID_DMX_PERSONALITY_DESC) => { let (n, fp) = &f.modes[req.pd[0] as usize - 1]; let mut v = vec![req.pd[0]]; v.extend(fp.to_be_bytes()); v.extend(n.bytes()); (RespType::Ack, v) }
                _ => (RespType::Nack(0), vec![]),
            };
            let f2 = f.clone();
            *self.fixtures.lock().unwrap() = fx;
            self.answer(&f2, &req, rt, pd);
            Ok(())
        }
        fn set_break(&mut self, _on: bool) -> io::Result<()> { Ok(()) }
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            let n = buf.len().min(self.out.len()).min(7); // dribble, so frames span reads
            for b in buf.iter_mut().take(n) { *b = self.out.pop_front().unwrap(); }
            Ok(n)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::sim::*;
    use super::*;

    fn bus(f: Vec<Fix>) -> (ProRdm, std::sync::Arc<std::sync::Mutex<Vec<Fix>>>) {
        let (w, fx) = Widget::new(f);
        let mut r = ProRdm::new(Box::new(w));
        r.wait = Duration::from_millis(200);
        (r, fx)
    }

    #[test]
    fn discovers_and_reads_fixtures_through_the_widget() {
        let (mut r, _) = bus(vec![fix(0xA12, "KEY L", 101), fix(0xA13, "KEY R", 137), fix(0xA14, "BACK", 1)]);
        let found = r.discover().unwrap();
        assert_eq!(found.iter().map(|u| u.dev).collect::<Vec<_>>(), vec![0xA12, 0xA13, 0xA14]);
        let d = r.read_device(found[0]);
        assert_eq!((d.manufacturer.as_str(), d.model.as_str(), d.label.as_str(), d.info.address, d.mode.as_str(), d.identify, d.error.clone()), ("TESTCO", "SPOT 700", "KEY L", 101, "EXT / 36", Some(false), None));
        assert_eq!(d.json()["uid"], "454E:00000A12");
    }

    #[test]
    fn no_fixtures_is_an_empty_list_not_an_error() {
        let (mut r, _) = bus(vec![]);
        assert_eq!(r.discover().unwrap(), vec![]);
    }

    #[test]
    fn set_address_reads_back_and_refuses_what_the_fixture_refuses() {
        let mut p = fix(0xB01, "PROTECTED", 5);
        p.write_protect = true;
        let (mut r, fx) = bus(vec![fix(0xA12, "KEY L", 101), p]);
        let u = Uid { man: 0x454E, dev: 0xA12 };
        assert_eq!(r.set_address(u, 201).unwrap(), 201);
        assert_eq!(fx.lock().unwrap()[0].info.address, 201);
        assert_eq!(r.set_address(u, 0), Err(RdmError::Nack(6)));
        assert_eq!(r.set_address(u, 513), Err(RdmError::Nack(6)));
        assert_eq!(r.set_address(Uid { man: 0x454E, dev: 0xB01 }, 9), Err(RdmError::Nack(4)));
        assert_eq!(fx.lock().unwrap()[1].info.address, 5);
        assert_eq!(r.set_address(Uid { man: 0x454E, dev: 0xFFFF }, 9), Err(RdmError::Timeout), "a fixture that is not there");
    }

    #[test]
    fn identify_and_personality() {
        let (mut r, fx) = bus(vec![fix(0xA12, "KEY L", 101)]);
        let u = Uid { man: 0x454E, dev: 0xA12 };
        assert_eq!(r.set_identify(u, true).unwrap(), true);
        assert!(fx.lock().unwrap()[0].identify);
        assert_eq!(r.set_identify(u, false).unwrap(), false);
        assert_eq!(r.set_personality(u, 1).unwrap(), 1);
        assert_eq!(r.read_device(u).mode, "STD / 24");
    }

    #[test]
    fn a_dead_port_is_reported_as_the_port() {
        let (mut w, _) = Widget::new(vec![fix(1, "A", 1)]);
        w.dead = true;
        let mut r = ProRdm::new(Box::new(w));
        assert!(matches!(r.discover(), Err(RdmError::Port(m)) if m == "unplugged"));
    }

    #[test]
    fn requests_go_out_as_label_7_without_a_checksum_and_discovery_as_label_11() {
        let (w, _) = Widget::new(vec![fix(0xA12, "KEY L", 101)]);
        let writes = w.writes.clone();
        let mut r = ProRdm::new(Box::new(w));
        r.wait = Duration::from_millis(200);
        let _ = r.discover();
        r.set_identify(Uid { man: 0x454E, dev: 0xA12 }, true).unwrap();
        let w = writes.lock().unwrap();
        assert!(w.iter().any(|(l, d)| *l == LABEL_DISCOVERY && d.len() == 24 + 12 && d[0] == 0xCC));
        let (l, d) = w.iter().rev().find(|(_, d)| d.len() > 21 && u16::from_be_bytes([d[21], d[22]]) == PID_IDENTIFY && d[20] == CC_SET).unwrap();
        assert_eq!((*l, d.len(), d[24]), (LABEL_SEND_RDM, 25, 1));
    }
}
